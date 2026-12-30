import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { arch, platform, release } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { argvOf, createCheckCommandHandlers } from "./check-commands-host.ts";
import { checkoutCheckCopy, withCheckCopy } from "./check-workspace-restore.ts";
import type { GitLaunch } from "./projects-repo-facts-host.ts";
import { PERFORMANCE_BUDGET_MS, PERFORMANCE_STDOUT_BYTES, type PerformanceScenario } from "./quality-performance-policy.ts";
import { missingLocalScript, performanceHead, trustedPerformanceFiles, unpinnedPerformancePaths } from "./quality-performance-copy.ts";
import { withPerformanceCopies } from "./quality-performance-recovery.ts";
import { cpuTimeAvailable, readCpuTime } from "./quality-process-time.ts";
import { performanceTree } from "./quality-performance-tree.ts";
import { strictParse } from "./strict-json.ts";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const units = z.number().int().nonnegative().max(60_000_000_000);
const metric = z.strictObject({ value: z.number().nonnegative().max(1_000_000) });
const revision = z.string().regex(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u);
const samples = { samples: z.array(units).max(500), wallUs: z.array(units).max(500).optional(), errors: z.number().int().nonnegative().max(500), tree: hash, exitCode: z.number().int().nullable().optional() };
const lane = z.strictObject(samples);
export const performanceHostResult = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("ok"), base: lane, candidate: lane, environment: hash, networkIsolated: z.literal(false),
    revisions: z.strictObject({ base: revision, candidate: revision, trusted: revision }).optional(),
    scriptPaths: z.array(z.string().max(2000)).max(1000).optional() }),
  z.strictObject({ status: z.enum(["busy", "unavailable", "tree_changed", "head_changed", "base_missing_script", "invalid_stdout", "cpu_unavailable", "background_cpu", "budget", "network", "not_in_policy"]) }),
]);
type Result = z.infer<typeof performanceHostResult>;
type Lane = z.infer<typeof lane>;
type Context = Parameters<ReturnType<typeof createCheckCommandHandlers>["runCheckCommand"]>[1];
type Copies = { readonly base: string; readonly candidate: string };
type Run = { readonly scenario: PerformanceScenario; readonly remainingMs: number; readonly repository: string;
  readonly branch: string; readonly git: string; readonly launch: GitLaunch; readonly heads: Copies; readonly trusted: string };

const runner = createCheckCommandHandlers();
let measuring = false;
const environment = createHash("sha256").update(JSON.stringify([platform(), arch(), release(), process.versions.node])).digest("hex");

function readValue(chunks: Buffer[], bytes: number): number | undefined {
  if (bytes > PERFORMANCE_STDOUT_BYTES) return undefined;
  try {
    const parsed = metric.safeParse(strictParse(Buffer.concat(chunks), PERFORMANCE_STDOUT_BYTES, { decimals: true }));
    return parsed.success ? Math.round(parsed.data.value * 1000) : undefined;
  } catch {
    return undefined;
  }
}

type Sample = number | { readonly cpuUs: number; readonly wallUs: number } | { readonly exitCode: number | null; readonly missing: boolean } | "invalid_stdout" | "cpu_unavailable" | "background_cpu" | "budget";

async function sample(scenario: PerformanceScenario, cwd: string, context: Context, deadline: number, key: string): Promise<Sample> {
  const timeoutMs = Math.min(Math.floor(deadline - performance.now()), scenario.timeoutMs);
  if (timeoutMs <= 0 || context.signal.aborted) return "budget";
  const root = await mkdtemp(join(context.experimental_paths.tempDir ?? context.experimental_paths.dataDir, "imperium-perf-out-"));
  const outputDir = join(root, "output");
  const cpuTimeFile = join(root, "time");
  try {
    await mkdir(outputDir);
    let background = false;
    const chunks: Buffer[] = [];
    let bytes = 0;
    let elapsed = 0;
    const outcome = await runner.runCheckCommand({ cwd, command: scenario.command, timeoutMs }, context, key, {
      outputDir,
      ...(scenario.metric === "time" ? { cpuTimeFile, background: (found: boolean) => { background = found; } } : {}),
      elapsed: (us) => { elapsed = us; },
      stdout: (chunk) => {
        if (scenario.metric !== "stdout") return;
        bytes += chunk.length;
        if (bytes <= PERFORMANCE_STDOUT_BYTES) chunks.push(chunk);
      },
    });
    if (context.signal.aborted) return "budget";
    if (outcome.exitCode !== 0) return { exitCode: outcome.exitCode, missing: outcome.missing };
    if (scenario.metric === "stdout") return readValue(chunks, bytes) ?? "invalid_stdout";
    if (background) return "background_cpu";
    const cpuUs = await readCpuTime(cpuTimeFile);
    return cpuUs === undefined || elapsed <= 0 ? "cpu_unavailable" : { cpuUs, wallUs: elapsed };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function add(target: Lane, value: Exclude<Sample, string>) {
  if (typeof value === "number") target.samples.push(value);
  else if ("cpuUs" in value) {
    target.samples.push(value.cpuUs);
    (target.wallUs ??= []).push(value.wallUs);
  } else {
    target.errors += 1;
    target.exitCode ??= value.exitCode;
  }
}

async function unchanged(cwd: string, before: Awaited<ReturnType<typeof performanceTree>>, signal: AbortSignal) {
  const after = await performanceTree(cwd, signal);
  return before.tree === after.tree && before.writes === after.writes;
}

async function pair(run: Run, copies: Copies, context: Context, deadline: number, key: string): Promise<Result> {
  const before = {
    base: await performanceTree(copies.base, context.signal),
    candidate: await performanceTree(copies.candidate, context.signal),
  };
  const lane = (tree: string): Lane => ({ tree, samples: [], errors: 0,
    ...(run.scenario.metric === "time" ? { wallUs: [] } : {}) });
  const base = lane(before.base.tree);
  const candidate = lane(before.candidate.tree);
  const sampling = await collectPairs(run, copies, { base, candidate }, context, deadline, key);
  if (sampling !== undefined) return { status: sampling };
  if (!(await unchanged(copies.base, before.base, context.signal)) || !(await unchanged(copies.candidate, before.candidate, context.signal))) {
    return { status: "tree_changed" };
  }
  return { status: "ok", base, candidate, environment, networkIsolated: false, revisions: { ...run.heads, trusted: run.trusted } };
}

async function collectPairs(run: Run, copies: Copies, lanes: { base: Lane; candidate: Lane }, context: Context, deadline: number, key: string) {
  const heads = {
    base: await performanceHead(copies.base, run.heads.base),
    candidate: await performanceHead(copies.candidate, run.heads.candidate),
  };
  if (heads.base === undefined || heads.candidate === undefined) return "head_changed" as const;
  for (let i = 0; i < run.scenario.iterations + run.scenario.warmup; i += 1) {
    for (const side of ["base", "candidate"] as const) {
      const cwd = copies[side];
      const value = await sample(run.scenario, cwd, context, deadline, key);
      if (typeof value === "string") return value;
      // HEAD при checkout отделён. Смена ссылки может не затронуть ни одного файла дерева.
      if (await performanceHead(cwd, run.heads[side]) !== heads[side]) return "head_changed" as const;
      if (side === "base" && typeof value === "object" && "missing" in value && value.missing) return "base_missing_script" as const;
      if (i >= run.scenario.warmup) add(lanes[side], value);
    }
  }
}

async function onCleanCopies(run: Run, context: Context, deadline: number): Promise<Result> {
  const result = await withPerformanceCopies(context.experimental_paths.dataDir, (scratch, key) =>
    withCheckCopy(scratch, (base) => withCheckCopy(scratch, async (candidate): Promise<Result> => {
      const copies = [[base, run.heads.base], [candidate, run.heads.candidate]] as const;
      for (const [cwd, head] of copies) {
        await checkoutCheckCopy(run.repository, cwd, head, run.git, run.launch, context.signal, run.branch);
      }
      const argv = argvOf(run.scenario.command)!;
      const scriptPaths = await unpinnedPerformancePaths(run.repository, [base, candidate], argv, run.scenario.files);
      for (const [cwd] of copies) {
        const place = { cwd, command: run.git, launch: run.launch, signal: context.signal };
        if (!(await trustedPerformanceFiles(place, run.trusted, run.scenario.files))) return { status: "base_missing_script" };
      }
      const program = argv[0];
      if (program !== undefined && await missingLocalScript(base, program)) return { status: "base_missing_script" };
      const scoped = { ...context, experimental_paths: { ...context.experimental_paths, tempDir: scratch } };
      const measured = await pair(run, { base, candidate }, scoped, deadline, key);
      return measured.status === "ok" ? { ...measured, scriptPaths } : measured;
    })));
  return result ?? { status: "busy" };
}

export async function runPerformance(run: Run, context: Context): Promise<Result> {
  if (measuring) return { status: "busy" };
  if (argvOf(run.scenario.command) === null) return { status: "not_in_policy" };
  if (platform() === "linux" && run.scenario.network === "closed") return { status: "network" };
  measuring = true;
  const budgetMs = Math.min(PERFORMANCE_BUDGET_MS, run.remainingMs);
  const signal = AbortSignal.any([context.signal, AbortSignal.timeout(budgetMs)]);
  try {
    if (run.scenario.metric === "time" && !(await cpuTimeAvailable())) return { status: "cpu_unavailable" };
    return await onCleanCopies(run, { ...context, signal }, performance.now() + budgetMs);
  } catch {
    return { status: signal.aborted ? "budget" : "unavailable" };
  } finally {
    measuring = false;
  }
}
