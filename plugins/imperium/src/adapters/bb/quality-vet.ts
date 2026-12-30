import { copyFile, lstat, readFile, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { servicePlace } from "../../core/domain/service-paths.ts";
import type { QualityVetFinding } from "../../core/ports/quality-measure.ts";
import { inside, qualityProcess } from "./quality-process.ts";
import { qualityProgram } from "./quality-program.ts";
import { existingModuleCache, isolatedEnv, qualityScratch, type QualityToolContext, type ToolReason } from "./quality-source.ts";
import { listed, worktrees, type Git, type createRequestGit } from "./request-branch-git.ts";

export interface GoChange {
  readonly path: string;
  readonly previous: string | null;
  readonly added: boolean;
}

interface VetGap {
  readonly path: string;
  readonly reason: ToolReason;
}
export interface VetFacts {
  readonly findings?: QualityVetFinding[];
  readonly gaps: VetGap[];
}

type GitOutput = (args: readonly string[]) => Promise<string>;
type Lines = readonly (readonly [first: number, last: number])[];
type VetPlace = { readonly repository: string; readonly requestGit: ReturnType<typeof createRequestGit>; readonly git: GitOutput };
type CheckedCopy = { readonly git: Git; readonly gitDir: string };

const VET_MS = 120_000;
const VET_MAX_ENTRIES = 50_000;
const gitDirectoryOptions = new Set([".git", "node_modules"]);

export function skippedVet(files: readonly GoChange[], reason: ToolReason): VetFacts {
  return { gaps: files.map(({ path }) => ({ path, reason })) };
}

async function gitDirectory(copy: string, repository: string): Promise<string | undefined> {
  const marker = join(copy, ".git");
  const info = await lstat(marker).catch(() => undefined);
  if (!info?.isFile() || info.size > 4096) return undefined;
  const name = /^gitdir: ([^\r\n]+)\r?\n?$/.exec(await readFile(marker, "utf8"))?.[1];
  if (name === undefined) return undefined;
  const parent = join(repository, ".git", "worktrees");
  const canonical = await realpath(resolve(copy, name)).catch(() => undefined);
  return canonical !== undefined && dirname(canonical) === parent ? canonical : undefined;
}

async function copyGit(place: VetPlace, copy: string): Promise<CheckedCopy | undefined> {
  const gitDir = await gitDirectory(copy, place.repository);
  if (gitDir === undefined || !(await worktrees(place.requestGit.repository)).some(({ path }) => path === copy)) return undefined;
  return { git: place.requestGit.card({ directory: copy, gitDirectory: gitDir }), gitDir };
}

async function cleanAt(place: VetPlace, { git, gitDir }: CheckedCopy, head: string): Promise<boolean> {
  try {
    await place.requestGit.checkCopySettings(join(gitDir, "config.worktree"));
  } catch {
    return false;
  }
  const answer = await git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  if (answer.code !== 0 || answer.stdout.trim() !== head) return false;
  const status = await listed(git, ["status", "--porcelain", "-z", "--untracked-files=all", "--ignore-submodules=dirty", "--no-renames"]);
  // Служебное редакторов и помощников компилятор не читает, в ветку оно не попадает.
  return status.every((entry) => servicePlace(entry.slice(3)) !== null);
}

/** Компилятор читает исходники и embed-ресурсы. Копии со ссылками или специальными файлами не анализируем. */
async function regularTree(root: string, signal: AbortSignal): Promise<boolean> {
  const pending = [root];
  let entries = 0;
  while (pending.length > 0) {
    if (signal.aborted) return false;
    const directory = pending.pop()!;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (++entries > VET_MAX_ENTRIES || !(entry.isDirectory() || entry.isFile())) return false;
      if (entry.isDirectory()) pending.push(join(directory, entry.name));
    }
  }
  return true;
}

async function moduleOf(directory: string, copy: string): Promise<string | undefined> {
  for (let at = directory; inside(at, copy); at = dirname(at)) {
    if ((await lstat(join(at, "go.mod")).catch(() => undefined))?.isFile()) return at;
    if (at === copy) break;
  }
  return undefined;
}

const modJson = z.object({
  Replace: z.array(z.object({ New: z.object({ Path: z.string().min(1), Version: z.string().optional() }) })).optional().nullable(),
});
const diagnostic = z.object({ posn: z.string(), message: z.string().min(1) });
const analyzer = z.union([z.array(diagnostic), z.object({ error: z.string() })]);
const vetJson = z.record(z.string(), z.record(z.string(), analyzer));
const goIssue = z.object({ Err: z.string() });
const packageJson = z.object({
  IgnoredGoFiles: z.array(z.string()).nullish(),
  Error: goIssue.nullish(),
  DepsErrors: z.array(goIssue).nullish(),
});

const GO_VERSION = /(?:requires go\s*>=|requires a newer version of Go|toolchain not available)/i;
const GO_DEPENDENCY = /(?:missing go\.sum entry|no required module provides package|module lookup disabled|cannot find (?:module|package)|package [^\r\n]+ is not in std|updates to go\.mod needed|inconsistent vendoring|replacement directory [^\r\n]+ does not exist|missing (?:module|dependency)|GOPROXY=off)/i;

function goFailure(message: string): ToolReason {
  if (GO_VERSION.test(message)) return "tool_version";
  if (GO_DEPENDENCY.test(message)) return "deps_missing";
  return "parse_error";
}

function parseJson<T>(schema: z.ZodType<T>, text: string): T | undefined {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    return undefined;
  }
}

async function allowedReplacements(json: z.infer<typeof modJson>, module: string, copy: string): Promise<boolean> {
  for (const { New: next } of json.Replace ?? []) {
    if (next.Version) continue;
    const resolved = resolve(module, next.Path);
    if (!inside(resolved, copy) || resolved.split(sep).some((part) => gitDirectoryOptions.has(part))) return false;
  }
  return true;
}

async function vetFlags(
  command: string, module: string, copy: string, scratch: string, env: Record<string, string>, signal: AbortSignal,
): Promise<{ flags: string[] } | { reason: ToolReason }> {
  const options = { cwd: module, env, signal, timeoutMs: VET_MS };
  const doc = await qualityProcess(command, ["mod", "edit", "-json"], options);
  if ("reason" in doc) return doc;
  const manifest = parseJson(modJson, doc.stdout);
  if (doc.code !== 0 || manifest === undefined) return { reason: goFailure(doc.stderr) };
  if (!(await allowedReplacements(manifest, module, copy))) return { reason: "deps_missing" };
  const vendor = await lstat(join(module, "vendor", "modules.txt")).catch(() => undefined);
  if (vendor?.isFile()) return { flags: ["-mod=vendor"] };
  const alternate = join(scratch, "vet-alternate.mod");
  await copyFile(join(module, "go.mod"), alternate);
  const sum = join(module, "go.sum");
  if ((await lstat(sum).catch(() => undefined))?.isFile()) await copyFile(sum, join(scratch, "vet-alternate.sum"));
  else await rm(join(scratch, "vet-alternate.sum"), { force: true });
  return { flags: ["-mod=readonly", `-modfile=${alternate}`] };
}

function readDiagnostics(output: string, dir: string, root: string): QualityVetFinding[] | undefined {
  const findings: QualityVetFinding[] = [];
  for (const block of output.split(/^#[^\n]*\n/m).map((text) => text.trim()).filter(Boolean)) {
    const data = parseJson(vetJson, block);
    if (data === undefined) return undefined;
    for (const result of Object.values(data)) {
      for (const entries of Object.values(result)) {
        if (!Array.isArray(entries)) return undefined;
        findings.push(...located(entries, dir, root));
      }
    }
  }
  return findings;
}

function located(entries: z.infer<typeof diagnostic>[], dir: string, root: string): QualityVetFinding[] {
  return entries.flatMap(({ posn, message }) => {
    const match = /^(.*):(\d+):\d+$/.exec(posn);
    if (!match) return [];
    const file = resolve(dir, match[1]!);
    return inside(file, root) ? [{ path: relative(root, file).split(sep).join("/"), line: Number(match[2]), message }] : [];
  });
}

function changedLines(diff: string): Lines {
  return [...diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)].map(([, first, size = "1"]) =>
    [Number(first), Number(first) + Number(size) - 1] as const);
}

async function ranges(git: GitOutput, base: string, head: string, files: readonly GoChange[]) {
  const diff = ["diff", "-U0", "--no-ext-diff", "--no-textconv", "--no-color"];
  const values = new Map<string, Lines>();
  for (const { path, previous, added } of files) {
    const text = added ? await git(["--literal-pathspecs", ...diff, base, head, "--", path]) :
      await git([...diff, `${base}:${previous ?? path}`, `${head}:${path}`, "--"]);
    values.set(path, changedLines(text));
  }
  return values;
}

type PackageOptions = {
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  readonly cache: string;
};

async function inspectPackage(
  command: string, options: PackageOptions, flags: readonly string[],
): Promise<{ ignored: Set<string>; problem?: ToolReason } | { reason: ToolReason }> {
  const run = await qualityProcess(command, ["list", "-e", "-json", "-buildvcs=false", ...flags, "."], options);
  if ("reason" in run) return run;
  const manifest = parseJson(packageJson, run.stdout);
  if (run.code !== 0 || manifest === undefined) return { reason: goFailure(run.stderr) };
  const problem = manifest.Error?.Err ?? manifest.DepsErrors?.[0]?.Err;
  const ignored = new Set(manifest.IgnoredGoFiles ?? []);
  return { ignored, ...(problem === undefined ? {} : { problem: goFailure(problem) }) };
}

async function findingsInPackage(
  command: string, options: PackageOptions, flags: readonly string[], copy: string, files: readonly GoChange[],
): Promise<VetFacts> {
  const listedPackage = await inspectPackage(command, options, flags);
  if ("reason" in listedPackage) return skippedVet(files, listedPackage.reason);
  // Имена с точки и подчёркивания Go пропускает молча, в IgnoredGoFiles их нет.
  const skipped = ({ path }: GoChange) => /^[._]/.test(basename(path)) || listedPackage.ignored.has(basename(path));
  const ignored = files.filter(skipped);
  const active = files.filter((file) => !skipped(file));
  const { gaps } = skippedVet(ignored, "excluded");
  if (active.length === 0) return { gaps };
  const measured = await runVet(command, options, flags, copy, active, listedPackage.problem);
  return { ...measured, gaps: [...gaps, ...measured.gaps] };
}

async function runVet(
  command: string, options: PackageOptions, flags: readonly string[], copy: string, active: readonly GoChange[], problem?: ToolReason,
): Promise<VetFacts> {
  if (problem !== undefined) return skippedVet(active, problem);
  const run = await qualityProcess(command, ["vet", "-json", "-buildvcs=false", ...flags, "."], options);
  if ("reason" in run) return skippedVet(active, run.reason);
  const output = [run.stdout, run.stderr].filter(Boolean).join("\n");
  const findings = readDiagnostics(output, options.cwd, copy);
  return findings !== undefined && (run.code === 0 || findings.length > 0) ? { findings, gaps: [] } : skippedVet(active, goFailure(output));
}

async function vetPackage(
  command: string, cwd: string, copy: string, scratch: string, env: Record<string, string>, signal: AbortSignal, files: readonly GoChange[],
): Promise<VetFacts> {
  const module = await moduleOf(cwd, copy);
  if (module === undefined) return skippedVet(files, "deps_missing");
  const mode = await vetFlags(command, module, copy, scratch, env, signal);
  if ("reason" in mode) return skippedVet(files, mode.reason);
  return findingsInPackage(command, { cwd, env, signal, timeoutMs: VET_MS, cache: env.GOCACHE! }, mode.flags, copy, files);
}

function groups(files: readonly GoChange[]): Map<string, GoChange[]> {
  const byDir = new Map<string, GoChange[]>();
  for (const file of files) {
    const directory = dirname(file.path);
    const group = byDir.get(directory) ?? [];
    group.push(file);
    byDir.set(directory, group);
  }
  return byDir;
}

async function measurePackages(command: string, copy: string, scratch: string, env: Record<string, string>, files: readonly GoChange[], signal: AbortSignal) {
  const collected: VetFacts = { gaps: [] };
  const findings: QualityVetFinding[] = [];
  let measured = false;
  for (const [dir, selected] of groups(files)) {
    const one = await vetPackage(command, join(copy, dir), copy, scratch, env, signal, selected);
    collected.gaps.push(...one.gaps);
    if (one.findings !== undefined) {
      findings.push(...one.findings);
      measured = true;
    }
  }
  return measured ? { ...collected, findings } : collected;
}

function keepChanges(findings: QualityVetFinding[], changed: Map<string, Lines>): QualityVetFinding[] {
  const selected = findings.filter(({ path, line }) => changed.get(path)?.some(([first, last]) => line >= first && line <= last));
  return [...new Map(selected.map((finding) => [JSON.stringify(finding), finding])).values()];
}

interface VetInput {
  readonly copy: string | null;
  readonly base: string;
  readonly head: string;
  readonly files: readonly GoChange[];
}

async function runVettedPackages(
  place: VetPlace, input: VetInput, context: QualityToolContext, command: string, copy: string, checked: CheckedCopy,
): Promise<VetFacts> {
  const { files, head, base } = input;
  const roots = [place.repository, copy];
  const scratch = await qualityScratch(context, roots);
  try {
    const env = isolatedEnv(scratch);
    const modules = await existingModuleCache(roots);
    if (modules !== undefined) env.GOMODCACHE = modules;
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(VET_MS)]);
    const result = await measurePackages(command, copy, scratch, env, files, signal);
    if (!(await cleanAt(place, checked, head))) return skippedVet(files, "no_copy");
    if (result.findings === undefined) return result;
    return { ...result, findings: keepChanges(result.findings, await ranges(place.git, base, head, files)) };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function canonicalCopy(copy: string | null): Promise<string | undefined> {
  if (copy === null || !isAbsolute(copy)) return undefined;
  return realpath(copy).catch(() => undefined);
}

export async function qualityVet(place: VetPlace, input: VetInput, context: QualityToolContext): Promise<VetFacts> {
  const copy = await canonicalCopy(input.copy);
  const roots = copy === undefined ? [place.repository] : [place.repository, copy];
  const command = await qualityProgram("go", roots, context.signal);
  if (typeof command !== "string") return skippedVet(input.files, command?.reason ?? "tool_missing");
  if (copy === undefined) return skippedVet(input.files, "no_copy");
  const checked = await copyGit(place, copy);
  if (checked === undefined || !(await cleanAt(place, checked, input.head))) return skippedVet(input.files, "no_copy");
  if (!(await regularTree(copy, context.signal))) return skippedVet(input.files, "no_copy");
  return runVettedPackages(place, input, context, command, copy, checked);
}
