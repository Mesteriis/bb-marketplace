// К-Q2: на машине проекта читаются только коммиты и блобы Git. Рабочая копия в измерение не входит.
import { realpath } from "node:fs/promises";
import { createHash } from "node:crypto";
import { z } from "zod";
import { IMPERIUM_QUALITY_PATH } from "../../core/domain/card-scope.ts";
import { REPO_REFUSALS } from "../../core/application/projects/repo-refusals.ts";
import {
  collectRepoFacts, commonArgs, createGitLaunch, findGit, GIT_DIRECTORIES, gitEnv, type GitLaunch, type GitResult,
} from "./projects-repo-facts-host.ts";
import { BRANCH_NAME, createRequestGit, MAX_REQUEST_TEXT, resolved, SHA, type Git } from "./request-branch-git.ts";

import { qualitySource, sourceToolsContract, toolReason, type QualityToolContext } from "./quality-source.ts";
import { qualityVet } from "./quality-vet.ts";
import { qualityTargetNames } from "./quality-layer-git.ts";
import { MAX_LAYER_QUERIES } from "./quality-layer-paths.ts";

import { recoverPerformance } from "./quality-performance-recovery.ts";
import { performanceHostResult, runPerformance } from "./quality-performance-host.ts";
import { matchesPerformancePaths, PERFORMANCE_BUDGET_MS, performanceScopeSchema, readPerformancePolicy, scenarioId } from "./quality-performance-policy.ts";
import { readQualityPolicy } from "./quality-policy-file.ts";
import { performancePlanSchema } from "../../core/domain/quality-performance.ts";

const MAX_BLOB_BYTES = 1_048_576;
export const MAX_CATALOG_BYTES = 128 * 1024;
// На единицу UTF-16 текста файла заявки приходится не больше трёх байтов UTF-8.
const MAX_RESULT_BYTES = 3 * MAX_REQUEST_TEXT;
export const MAX_RESULT_FILES = 25;
const POLICY_PATH = ".bb/quality-guard.json";
const COMMAND_MS = 10_000;
export const QUALITY_READ_BATCH = 8;

const repository = z.string().min(1);
const commit = z.string().regex(SHA);
const branchName = z.string().regex(BRANCH_NAME);
const isGitPath = (path: string): boolean => !path.includes("\0") && path.split("/").every((part) => part !== "" && part !== "." && part !== "..");
const gitPath = z.string().refine(isGitPath);
const changeStatus = z.enum(["A", "D", "M", "R", "T"]);
const changed = z.strictObject({ path: gitPath, previous: gitPath.nullable(), status: changeStatus });
const refusalReason = z.enum([...REPO_REFUSALS, "base_missing", "path_invalid"]);
const refusal = z.strictObject({ ok: z.literal(false), reason: refusalReason });
const blob = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("text"), text: z.string() }),
  z.strictObject({ kind: z.enum(["missing", "binary", "symlink", "too_large"]) }),
]);
export type QualityBlob = z.infer<typeof blob>;
const imperiumPolicyBlob = z.union([blob, z.strictObject({ kind: z.literal("unreadable") })]);
export type ImperiumPolicyBlob = z.infer<typeof imperiumPolicyBlob>;

const snapshotInput = { repository, branch: branchName, defaultBranch: branchName, head: commit };
const performanceInput = z.strictObject({
  ...snapshotInput, scope: performanceScopeSchema, scenario: scenarioId,
  remainingMs: z.number().int().positive().max(PERFORMANCE_BUDGET_MS),
});
export const qualityHostContract = {
  qualityPerformanceCleanup: { input: z.strictObject({}), output: z.strictObject({ ok: z.boolean() }) },
  qualityPerformancePlan: {
    input: z.strictObject({ repository, branch: branchName, defaultBranch: branchName }),
    output: z.union([z.strictObject({ ok: z.literal(true), plan: z.union([performancePlanSchema, z.literal("invalid"), z.null()]) }), refusal]),
  },
  qualityPerformance: {
    input: performanceInput,
    output: z.union([performanceHostResult, refusal]),
  },
  qualitySource: sourceToolsContract,
  qualityVet: {
    input: z.strictObject({
      repository, base: commit, head: commit, copy: z.string().min(1).nullable(),
      files: z.array(z.strictObject({ path: gitPath, previous: gitPath.nullable(), added: z.boolean() })).max(200),
    }),
    output: z.union([z.strictObject({
      ok: z.literal(true),
      findings: z.array(z.strictObject({ path: gitPath, line: z.number().int().positive(), message: z.string() })).optional(),
      gaps: z.array(z.strictObject({ path: gitPath, reason: toolReason })),
    }), refusal]),
  },
  qualitySnapshot: {
    input: z.strictObject({ ...snapshotInput, performanceOnly: z.literal(true).optional() }),
    output: z.union([z.strictObject({ ok: z.literal(true), base: commit, changed: z.array(changed), policy: blob, imperiumPolicy: imperiumPolicyBlob.optional() }), refusal]),
  },
  qualityRead: {
    input: z.strictObject({ repository, commit, path: gitPath, resultFile: z.literal(true).optional(), catalog: z.literal(true).optional() }),
    output: z.union([z.strictObject({ ok: z.literal(true), blob }), refusal]),
  },
  qualityReadBatch: {
    input: z.strictObject({ repository, commit, paths: z.array(gitPath).min(1).max(QUALITY_READ_BATCH) }),
    output: z.union([z.strictObject({ ok: z.literal(true), blobs: z.array(blob.nullable()).max(QUALITY_READ_BATCH) }), refusal]),
  },
  qualityPaths: {
    input: z.strictObject({ repository, commit, queries: z.array(z.strictObject({
      candidates: z.array(gitPath).min(1).max(32), directory: gitPath.nullable(),
    })).min(1).max(MAX_LAYER_QUERIES) }),
    output: z.union([z.strictObject({ ok: z.literal(true), paths: z.array(gitPath), directories: z.array(gitPath), limited: z.boolean() }), refusal]),
  },
  verifyResultFiles: {
    input: z.strictObject({ repository, files: z.array(z.strictObject({ commit, path: gitPath })).min(1).max(MAX_RESULT_FILES) }),
    output: z.union([z.strictObject({ ok: z.literal(true), files: z.array(z.union([
      z.strictObject({ sha256: z.string().regex(/^[a-f0-9]{64}$/u).nullable() }),
      z.strictObject({ unavailable: z.literal(true) }),
      z.strictObject({ commitMissing: z.literal(true) }),
    ])) }), refusal]),
  },
};

type RunGit = (args: readonly string[], input?: string) => Promise<GitResult>;
type SnapshotInput = z.infer<typeof qualityHostContract.qualitySnapshot.input>;
type VetInput = z.infer<typeof qualityHostContract.qualityVet.input>;
type BlobInput = z.infer<typeof qualityHostContract.qualityRead.input>;
type BatchInput = z.infer<typeof qualityHostContract.qualityReadBatch.input>;
type PathsInput = z.infer<typeof qualityHostContract.qualityPaths.input>;
type ResultFiles = z.infer<typeof qualityHostContract.verifyResultFiles.input>;

class Refused extends Error {
  constructor(readonly reason: z.infer<typeof refusalReason>) {
    super(reason);
  }
}

function check(result: GitResult): string {
  if (result.code !== 0 || result.utf8 === false) throw new Refused("git_failed");
  return result.stdout;
}

async function mergeBase(git: RunGit, left: string, right: string): Promise<string> {
  const result = await git(["merge-base", left, right]);
  const id = result.stdout.trim();
  if (result.code !== 0 || !SHA.test(id)) throw new Refused("base_missing");
  return id;
}

function readChange(status: string, path: string | undefined, previous: string | null) {
  const kind = changeStatus.safeParse(status);
  if (!kind.success || path === undefined || !isGitPath(path)) throw new Refused("git_failed");
  if (previous !== null && !isGitPath(previous)) throw new Refused("git_failed");
  return { path, previous, status: kind.data };
}

function readChanges(output: string): Array<z.infer<typeof changed>> {
  if (output === "") return [];
  const fields = output.split("\0");
  if (fields.pop() !== "") throw new Refused("git_failed");
  const list: Array<z.infer<typeof changed>> = [];
  for (let at = 0; at < fields.length;) {
    const status = fields[at++] ?? "";
    if (/^R(?:09\d|100)$/.test(status)) {
      const previous = fields[at++];
      if (previous === undefined) throw new Refused("git_failed");
      list.push(readChange("R", fields[at++], previous));
    } else {
      list.push(readChange(status, fields[at++], null));
    }
  }
  return list;
}

async function treeEntry(git: RunGit, id: string, path: string): Promise<string> {
  return check(await git(["--literal-pathspecs", "ls-tree", "-z", id, "--", path]));
}

/** Проверка размера до чтения. NUL-разделители сохраняют пробелы и переносы в пути. */
async function readBlob(git: RunGit, id: string, path: string, maxBytes = MAX_BLOB_BYTES): Promise<QualityBlob> {
  if (!isGitPath(path)) throw new Refused("path_invalid");
  if ((await treeEntry(git, id, path)).startsWith("120000 blob ")) return { kind: "symlink" };
  return blobContent(git, id, path, maxBytes);
}

async function blobContent(git: RunGit, id: string, path: string, maxBytes: number): Promise<QualityBlob> {
  const key = `${id}:${path}`;
  const header = check(await git(["cat-file", "--batch-check=%(objecttype) %(objectsize)", "-Z"], `${key}\0`));
  if (header === `${key} missing\0`) return { kind: "missing" };
  const entry = /^(\w+) (\d+)\0$/.exec(header);
  if (entry === null) throw new Refused("git_failed");
  if (entry[1] !== "blob") return { kind: "binary" };
  if (Number(entry[2]) > maxBytes) return { kind: "too_large" };
  return readText(git, key);
}

async function readText(git: RunGit, key: string): Promise<QualityBlob> {
  const body = await git(["cat-file", "blob", key]);
  if (body.code !== 0) throw new Refused("git_failed");
  if (body.utf8 === false || body.stdout.includes("\0")) return { kind: "binary" };
  return { kind: "text", text: body.stdout };
}

async function readImperiumPolicy(git: RunGit, trusted: string): Promise<ImperiumPolicyBlob | undefined> {
  try {
    const entry = await treeEntry(git, trusted, IMPERIUM_QUALITY_PATH);
    if (entry === "") return undefined;
    if (entry.startsWith("120000 blob ")) return { kind: "symlink" };
    return await blobContent(git, trusted, IMPERIUM_QUALITY_PATH, MAX_CATALOG_BYTES);
  } catch {
    return { kind: "unreadable" };
  }
}

type TreeBlob = { mode: string; kind: string; object: string; bytes: string };

async function readBatchEntry(git: RunGit, entry: TreeBlob | undefined): Promise<QualityBlob | null> {
  if (entry === undefined) return { kind: "missing" };
  if (entry.mode === "120000") return { kind: "symlink" };
  if (entry.kind !== "blob") return { kind: "binary" };
  if (Number(entry.bytes) > MAX_BLOB_BYTES) return { kind: "too_large" };
  return readText(git, entry.object).catch(() => null);
}

async function readBatch(git: RunGit, { commit, paths }: BatchInput) {
  const tree = check(await git(["--literal-pathspecs", "ls-tree", "--full-tree", "-z", "-l", commit, "--", ...paths]));
  const entries = new Map<string, TreeBlob>();
  for (const field of tree.split("\0")) {
    const row = /^(?<mode>\d+) (?<kind>\w+) (?<object>[0-9a-f]+) +(?<bytes>\d+|-)\t(?<path>[\s\S]+)$/u.exec(field);
    if (row?.groups) entries.set(row.groups.path!, row.groups as TreeBlob);
  }
  const blobs: (QualityBlob | null)[] = [];
  for (const path of paths) blobs.push(await readBatchEntry(git, entries.get(path)));
  return blobs;
}

async function missingResultCommit(git: RunGit, id: string): Promise<boolean> {
  const key = `${id}^{commit}`;
  try {
    const header = check(await git(["cat-file", "--batch-check", "-Z"], `${key}\0`));
    return header === `${key} missing\0`;
  } catch {
    return false;
  }
}

async function digestResult(git: RunGit, file: ResultFiles["files"][number]) {
  try {
    const blob = await readBlob(git, file.commit, file.path, MAX_RESULT_BYTES);
    return { sha256: blob.kind === "text" ? createHash("sha256").update(blob.text).digest("hex") : null };
  } catch {
    return await missingResultCommit(git, file.commit) ? { commitMissing: true as const } : { unavailable: true as const };
  }
}

async function qualityRefs(input: Omit<SnapshotInput, "head">, refs: Git, git: RunGit) {
  const request = await resolved(refs, `refs/heads/${input.branch}`);
  const trunk = await resolved(refs, `refs/heads/${input.defaultBranch}`);
  if (request === null || trunk === null) throw new Refused("base_missing");
  return { request, trusted: await mergeBase(git, request, trunk) };
}

async function changedBetween(git: RunGit, base: string, head: string) {
  return readChanges(check(await git(["diff", "--name-status", "-z", "-M90%", "--no-ext-diff", "--no-textconv",
    "--ignore-submodules=none", base, head, "--"])));
}

async function allowedScenario(git: RunGit, refs: Git, input: z.infer<typeof performanceInput>,
  policyAt: (trusted: string) => Promise<ReturnType<typeof readPerformancePolicy>>) {
  const { request, trusted } = await qualityRefs(input, refs, git);
  const parsed = await policyAt(trusted);
  if (parsed.kind !== "enabled" || (input.scope === "card") !== parsed.value.onEachCard) return undefined;
  if (input.scope === "final" && input.head !== request) return undefined;
  const scenario = parsed.value.scenarios.find(({ id }) => id === input.scenario);
  if (scenario === undefined) return undefined;
  const base = input.scope === "final" ? trusted : await mergeBase(git, input.head, request);
  const changes = await changedBetween(git, base, input.head);
  if (!matchesPerformancePaths(scenario, changes)) return undefined;
  return { scenario, base, trusted, budget: parsed.value.budgetMs };
}

export function createQualityHostHandlers(launch: GitLaunch = createGitLaunch()) {
  const policies = new Map<string, { file: ImperiumPolicyBlob | undefined; performance: ReturnType<typeof readPerformancePolicy> }>();
  const policyKey = (root: string, commit: string) => JSON.stringify([root, commit]);
  async function policyAt(git: RunGit, root: string, trusted: string) {
    const key = policyKey(root, trusted);
    const saved = policies.get(key);
    if (saved !== undefined) return saved;
    const file = await readImperiumPolicy(git, trusted);
    const result = { file, performance: readPerformancePolicy(readQualityPolicy(file)) };
    if (file?.kind === "unreadable") return result;
    policies.set(key, result);
    const oldest = policies.keys().next().value;
    if (policies.size > 16 && oldest !== undefined) policies.delete(oldest);
    return result;
  }
  async function onRepo<T>(input: { readonly repository: string }, signal: AbortSignal, action: (git: RunGit, refs: Git, root: string, requestGit: ReturnType<typeof createRequestGit>, command: string) => Promise<T>) {
    try {
      const facts = await collectRepoFacts({ path: input.repository }, { launch, signal });
      if (!facts.ok) throw new Refused(facts.reason);
      const root = await realpath(input.repository);
      const command = await findGit(GIT_DIRECTORIES, root);
      const prefix = commonArgs(root);
      const env = gitEnv(root);
      const git: RunGit = (args, stdin) => launch([...prefix, ...args], { command, cwd: "/", env, timeoutMs: COMMAND_MS, signal, input: stdin });
      const requestGit = createRequestGit(launch, root, command, signal);
      return await action(git, requestGit.repository, root, requestGit, command);
    } catch (error) {
      const reason = refusalReason.safeParse(error instanceof Error ? error.message : undefined);
      return { ok: false as const, reason: reason.data ?? "git_failed" };
    }
  }

  return {
    qualityPerformanceCleanup: async (_input: object, context: QualityToolContext) =>
      ({ ok: await recoverPerformance(context.experimental_paths.dataDir) }),
    qualityPerformancePlan: (input: z.infer<typeof qualityHostContract.qualityPerformancePlan.input>, { signal }: { readonly signal: AbortSignal }) =>
      onRepo(input, signal, async (git, refs, root) => {
        const { trusted } = await qualityRefs(input, refs, git);
        const { file, performance } = await policyAt(git, root, trusted);
        if (file?.kind === "unreadable") throw new Refused("git_failed");
        if (performance.kind === "invalid") return { ok: true as const, plan: "invalid" as const };
        if (performance.kind === "missing") return { ok: true as const, plan: null };
        const { budgetMs, onEachCard } = performance.value;
        return { ok: true as const, plan: { budgetMs, onEachCard } };
      }),
    qualityPerformance: (input: z.infer<typeof performanceInput>, context: QualityToolContext) => onRepo(input, context.signal, async (git, refs, root) => {
      const elapsedFrom = performance.now();
      const allowed = await allowedScenario(git, refs, input, async (trusted) => (await policyAt(git, root, trusted)).performance);
      if (allowed === undefined) return { status: "not_in_policy" } as const;
      const remainingMs = Math.floor(Math.min(input.remainingMs, allowed.budget) - (performance.now() - elapsedFrom));
      if (remainingMs <= 0) return { status: "budget" } as const;
      return runPerformance({ repository: root, branch: input.branch, git: await findGit(GIT_DIRECTORIES, root),
        launch, scenario: allowed.scenario, trusted: allowed.trusted, heads: { base: allowed.base, candidate: input.head }, remainingMs }, context);
    }),
    qualitySource,
    qualityVet: (input: VetInput, context: QualityToolContext) => onRepo(input, context.signal, async (git, _refs, root, requestGit) => {
      const result = await qualityVet({ repository: root, requestGit, git: async (args) => check(await git(args)) }, input, context);
      return { ok: true as const, ...result };
    }),
    qualitySnapshot: (input: SnapshotInput, { signal }: { readonly signal: AbortSignal }) => onRepo(input, signal, async (git, refs, root) => {
      const { request, trusted } = await qualityRefs(input, refs, git);
      const { file: imperiumPolicy, performance: parsed } = await policyAt(git, root, trusted);
      if (input.performanceOnly) {
        const enabled = parsed.kind === "enabled" && !parsed.value.onEachCard;
        const changed = enabled ? await changedBetween(git, trusted, input.head) : [];
        const policy = enabled ? await readBlob(git, trusted, POLICY_PATH) : { kind: "missing" as const };
        return { ok: true as const, base: trusted, changed, policy,
          ...(imperiumPolicy ? { imperiumPolicy } : {}) };
      }
      const base = await mergeBase(git, input.head, request);
      const changed = await changedBetween(git, base, input.head);
      const policy = await readBlob(git, trusted, POLICY_PATH);
      return { ok: true as const, base, changed, policy, ...(imperiumPolicy ? { imperiumPolicy } : {}) };
    }),
    qualityRead: (input: BlobInput, { signal }: { readonly signal: AbortSignal }) => onRepo(input, signal, async (git) =>
      ({ ok: true as const, blob: await readBlob(git, input.commit, input.path, input.catalog ? MAX_CATALOG_BYTES : input.resultFile ? MAX_RESULT_BYTES : MAX_BLOB_BYTES) })),
    qualityReadBatch: (input: BatchInput, { signal }: { readonly signal: AbortSignal }) => onRepo(input, signal, async (git) =>
      ({ ok: true as const, blobs: await readBatch(git, input) })),
    qualityPaths: (input: PathsInput, { signal }: { readonly signal: AbortSignal }) => onRepo(input, signal, async (git, _refs, root, _request, command) =>
      ({ ok: true as const, ...await qualityTargetNames(git, input.commit, input.queries, { root, command, signal, timeoutMs: COMMAND_MS }) })),
    verifyResultFiles: (input: ResultFiles, { signal }: { readonly signal: AbortSignal }) => onRepo(input, signal, async (git) => {
      const files = [];
      for (const file of input.files) {
        if (signal.aborted) throw new Refused("git_failed");
        files.push(await digestResult(git, file));
      }
      return { ok: true as const, files };
    }),
  };
}
