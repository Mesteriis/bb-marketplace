import { protectedChanges } from "../../core/domain/card-scope-assessment.ts";
import { ScopePaths, type ScopeProtection } from "../../core/domain/card-scope.ts";
import { cardDiff } from "./card-diff.ts";
// К3 (T1575): host-вход ветки заявки. Репозиторий считается враждебным, как в фактах репозитория: сначала те же проверки
// раскладки и настроек, затем только перечисленные формы git. Ветка заявки меняется в объектной базе и не должна быть
// выписана ни в одной рабочей копии. Рабочую копию владельца меняет только «влить итог», копию карточки — только фиксация
// её работы; push не делается.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { CheckCommand } from "../../core/domain/pipeline-commands.ts";
import { configWithoutScratch, createGitLaunch, GIT_DIRECTORIES, hostConfigDetails, inspectRepo, RepoGitRefused, type CollectDeps, type GitLaunch } from "./projects-repo-facts-host.ts";
import { assertSpecialistCopy, commitWork, copyChanges, inspectCardCopy, readCopyChangedPaths, schemeGraphBasis } from "./request-branch-card.ts";
import {
  bounded, BRANCH_NAME, BRANCH_PREFIX, changes, CONTENT_FILE, createRequestGit, createRequestGitLaunch, filtered, IDENTITY, KEY, listed, MAX_FILES, ownerAuthor, refuse,
  isDiscussionFile, isRequestFilePath, MAX_REQUEST_TEXT, REQUEST_BRANCH_REFUSALS, resolved, SHA, worktrees, written, type Change, type Git, type Identity, type Place,
} from "./request-branch-git.ts";
import { same } from "./request-branch-disk.ts";
import { finish, mergedInto } from "./request-branch-owner.ts";
import { MERGE_CALL_MS, mergePermits } from "./result-merge-window.ts";
import type { ExperimentalHostWorkerLease } from "@get-bb/plugin-sdk/host";
import { tidyAttemptHead, tidyRequestRef } from "./request-branch-tidy.ts";
import { discardResultCopy, prepareResultCopy, resultCheck, resultCopy, runResultCommand } from "./request-result-check-host.ts";

import { prepareProductRepository, ProductRepositoryError } from "./product-repository.ts";

export { createRequestGit, REQUEST_BRANCH_REFUSALS };

/** Путь файла в дереве: относительный, без выхода вверх, служебных каталогов и управляющих знаков. */
const filePath = z.string().refine(isRequestFilePath);
const note = z.string().min(1).max(2000).refine((value) => !value.includes("\0"));
const commit = z.string().regex(SHA);
const branchName = z.string().regex(BRANCH_NAME);
const submission = z.strictObject({ branch: branchName, head: commit, accepted: z.boolean().optional() });
const mergedResult = z.strictObject({ defaultBranch: branchName, head: commit });
const signature = z.string().min(1).max(500).refine((value) => !value.includes("\0"));
const identity = z.strictObject({ name: signature, email: signature });
/** Кого записать автором; `null` — «Империум». Настройки git действия сами не читают. */
const author = identity.nullable();
const target = { repository: z.string(), request: z.string().regex(KEY) };
const refusal = z.strictObject({ ok: z.literal(false), reason: z.enum(REQUEST_BRANCH_REFUSALS), ...hostConfigDetails });
const files = z.array(z.string()).max(MAX_FILES);
const stopped = <const O extends readonly [string, ...string[]]>(outcomes: O) => z.strictObject({ ok: z.literal(true), outcome: z.enum(outcomes), files, head: commit });

export const requestBranchContract = {
  openRequestBranch: {
    input: z.strictObject({ ...target, base: commit }),
    output: z.union([z.strictObject({ ok: z.literal(true), branch: z.string(), head: commit, created: z.boolean() }), refusal]),
  },
  mergeIntoRequestBranch: {
    input: z.strictObject({ ...target, source: z.string().regex(BRANCH_NAME), discussion: z.strictObject({ requiredFile: filePath.optional() }).optional(),
      protection: z.strictObject({ protectedPaths: ScopePaths, allowedPaths: z.array(z.string()) }).optional() }),
    output: z.union([
      z.strictObject({ ok: z.literal(true), outcome: z.enum(["merged", "already"]), head: commit }),
      stopped(["conflict", "merge_filter_required", "required_file_missing", "required_file_unchanged"]),
      z.strictObject({ ok: z.literal(true), outcome: z.literal("protected_paths"), files: z.array(z.string()), head: commit }),
      refusal,
    ]),
  },
  reserveRequestMerge: {
    input: z.strictObject({ ...target, remainingMs: z.number().int().positive().max(MERGE_CALL_MS) }),
    output: z.union([z.strictObject({ ok: z.literal(true), ticket: z.string().uuid() }), refusal]),
  },
  mergeRequestResult: {
    input: z.strictObject({ ...target, into: z.string().regex(BRANCH_NAME), author, head: commit.optional(), ticket: z.string().uuid(), remainingMs: z.number().int().positive().max(MERGE_CALL_MS) }),
    output: z.union([
      z.strictObject({ ok: z.literal(true), outcome: z.enum(["merged", "already"]), head: commit, author: z.string(), hooksSkipped: z.boolean() }),
      z.strictObject({ ok: z.literal(true), outcome: z.enum(["busy", "moved"]), head: commit }),
      stopped(["dirty", "conflict", "merge_filter_required", "incomplete"]),
      refusal,
    ]),
  },
  requestResultMerged: {
    input: z.strictObject({ ...target, into: z.string().regex(BRANCH_NAME), head: commit }),
    output: z.union([z.strictObject({ ok: z.literal(true), merged: z.boolean(), author: z.string(), hooksSkipped: z.boolean() }), refusal]),
  },
  readProofCommit: {
    input: z.strictObject({ ...target, sha: commit }),
    output: z.union([z.strictObject({
      ok: z.literal(true), sha: commit, parent: commit.nullable(), subject: z.string().max(512), files, truncated: z.boolean(),
    }), refusal]),
  },
  readProjectChoice: {
    input: z.strictObject({ ...target, path: filePath, shown: commit.optional() }),
    output: z.union([z.strictObject({
      ok: z.literal(true), head: commit, parent: commit.nullable(), brief: z.string().nullable(), result: z.string().nullable(),
      written: z.string().nullable(), compare: z.string().nullable(), trial: z.string().nullable(),
    }), refusal]),
  },
  prepareProductRepository: {
    input: z.union([
      z.strictObject({ ...target, path: z.string(), phase: z.literal("check"), source: z.string().max(4096).optional() }),
      z.strictObject({ ...target, path: z.string(), phase: z.literal("stage"), temp: z.string(), source: z.string().max(4096).optional() }),
      z.strictObject({ ...target, path: z.string(), phase: z.literal("publish"), staged: z.strictObject({ temp: z.string(), head: commit }) }),
      z.strictObject({ ...target, path: z.string(), phase: z.literal("discard"), temp: z.string(), mayBePublished: z.boolean() }),
    ]),
    output: z.union([
      z.strictObject({ ok: z.literal(true), path: z.string(), staged: z.strictObject({ temp: z.string(), head: commit }).optional(), published: z.boolean().optional() }),
      z.strictObject({ ok: z.literal(true), problem: z.enum(["not_absolute", "not_local", "not_repository", "directory", "git"]) }),
      refusal,
    ]),
  },
  putRequestFile: {
    input: z.strictObject({ ...target, path: filePath, text: z.string().max(MAX_REQUEST_TEXT), message: note, author, expected: commit.optional(), resultBase: commit.optional() }),
    output: z.union([z.strictObject({ ok: z.literal(true), head: commit }), refusal]),
  },
  checkRequestResult: {
    input: z.discriminatedUnion("phase", [
      z.strictObject({ ...target, phase: z.literal("prepare"), head: commit, baselineOf: commit.optional() }),
      z.strictObject({ ...target, phase: z.literal("run"), copy: resultCopy, head: commit, command: CheckCommand, projectCheck: z.literal(true).optional() }),
      z.strictObject({ ...target, phase: z.literal("discard"), copy: resultCopy }),
    ]),
    output: z.union([resultCheck, refusal]),
  },
  commitCardWork: {
    /** `keep` — точные служебные пути, названные карточкой. */
    input: z.strictObject({ ...target, path: z.string().min(1), message: note, author, keep: z.array(z.string().max(4096)), since: commit.optional() }),
    output: z.union([
      z.strictObject({
        ok: z.literal(true), outcome: z.enum(["committed", "clean", "busy"]), head: commit,
        skipped: z.strictObject({ paths: z.array(z.string()), count: z.number().int().positive() }).optional(),
        /** Полный перечень снятых путей, чтобы итог мог посчитать остаток. */
        stripped: z.array(z.string()).optional(),
      }),
      stopped(["merge_filter_required", "nested_repository", "conflict_markers", "excluded_only"]),
      refusal,
    ]),
  },
  cardScope: {
    input: z.strictObject({ ...target, head: commit, inherited: commit.optional() }),
    output: z.union([z.strictObject({ ok: z.literal(true), files: z.array(z.strictObject({
      path: z.string(), previous: z.string().nullable(), lines: z.number().int().nonnegative().nullable(),
      kind: z.enum(["source", "test", "lock", "generated", "binary", "link"]),
    })) }), refusal]),
  },
  copyChanges: {
    input: z.strictObject({ ...target, path: z.string().min(1), since: commit, submittedHead: commit.optional() }),
    output: z.union([
      z.strictObject({ ok: z.literal(true), changes: z.array(z.strictObject({
        path: z.string(), kind: z.enum(["new", "extended", "reduced", "deleted"]), line: z.number().int().positive().optional(),
      })) }),
      refusal,
    ]),
  },
  readCopyChangedPaths: {
    input: z.strictObject({ ...target, path: z.string().min(1), since: commit }),
    output: z.union([z.strictObject({ ok: z.literal(true), paths: z.array(z.string()).max(20_000) }), refusal]),
  },
  schemeGraphBasis: {
    input: z.union([z.strictObject({ ...target, path: z.string().min(1), head: commit.optional() }),
      z.strictObject({ ...target, base: commit, head: commit })]),
    output: z.union([z.strictObject({ ok: z.literal(true), base: commit, paths: z.array(z.string()).max(20_000),
      added: z.array(z.string()).max(20_000), inherited: commit.optional() }), refusal]),
  },
  inspectCardCopy: {
    input: z.strictObject({ ...target, path: z.string().min(1), submission: submission.optional(), result: mergedResult.optional() }),
    output: z.union([z.strictObject({ ok: z.literal(true), files: z.number().int().nonnegative(), unmerged: z.boolean() }), refusal]),
  },
  tidyRequestRef: {
    input: z.discriminatedUnion("kind", [
      z.strictObject({ ...target, ...mergedResult.shape, kind: z.literal("request") }),
      z.strictObject({ ...target, ...submission.shape, kind: z.literal("card"), defaultBranch: branchName, resultHead: commit.optional() }),
      z.strictObject({ ...target, kind: z.literal("attempt"), branch: branchName, head: commit, defaultBranch: branchName, resultHead: commit.optional() }),
    ]),
    output: z.union([z.strictObject({ ok: z.literal(true), outcome: z.enum(["keep", "in_use", "missing", "deleted"]) }), refusal]),
  },
  tidyAttemptHead: {
    input: z.strictObject({ ...target, branch: branchName }),
    output: z.union([z.strictObject({ ok: z.literal(true), head: commit.nullable() }), refusal]),
  },
  requestBranchAuthor: {
    input: z.strictObject(target),
    output: z.union([z.strictObject({ ok: z.literal(true), author }), refusal]),
  },
  requestBranchHead: {
    input: z.strictObject(target),
    output: z.union([z.strictObject({ ok: z.literal(true), head: commit.nullable() }), refusal]),
  },
  specialistEvidence: {
    input: z.strictObject({ ...target, path: z.string().min(1), head: commit }),
    output: z.union([z.strictObject({ ok: z.literal(true), runHead: commit, base: commit, diff: z.string().max(6000) }), refusal]),
  },
  requestBranchAhead: {
    input: z.strictObject({ ...target, source: z.string().regex(BRANCH_NAME), base: z.string().regex(BRANCH_NAME).nullable() }),
    output: z.union([z.strictObject({ ok: z.literal(true), ahead: z.boolean() }), refusal]),
  },
};

// ── Ветка заявки: только объектная база. ──

const ref = (place: Place) => `refs/heads/${place.branch}`;
const head = (place: Place) => resolved(place.git.repository, ref(place));

/** Ветку, выписанную в рабочей копии, не двигают: дерево той копии разошлось бы с ней. */
async function requireFree(place: Place): Promise<void> {
  if ((await worktrees(place.git.repository)).some((copy) => copy.branch === ref(place))) refuse("branch_in_use");
}

/** Ставит ветку на новый коммит, только если она всё ещё на прежнем. */
async function move(place: Place, to: string, from: string, checkMoved = false): Promise<void> {
  if (await updateRef(place, to, from)) return;
  if (checkMoved && await head(place) !== from) refuse("branch_moved");
  refuse("git_write_failed");
}

async function updateRef(place: Place, to: string, from: string): Promise<boolean> {
  const current = () => place.configCurrent().catch(() => false);
  const write = (next: string, expected: string) => place.sure.repository(["update-ref", "--no-deref", ref(place), next, expected]);
  // Проверка касается записи ссылки: подмена .git между чтениями, во время слияния или фиксации карточки остаётся возможной.
  if (!(await current())) return refuse("repo_config_changed");
  const { code } = await write(to, from);
  if (await current()) return code === 0;
  if (code === 0 && (await write(from, to).catch(() => undefined))?.code !== 0) return refuse("repo_config_rollback_failed");
  return refuse("repo_config_changed");
}

/** Один вывод-идентификатор: объект, дерево или коммит. */

async function open(place: Place, base: string) {
  const existing = await head(place);
  if (existing !== null) return { ok: true as const, branch: place.branch, head: existing, created: false };
  if ((await resolved(place.git.repository, base)) !== base) refuse("base_missing");
  // Старое значение из нулей: ветка создаётся, только если её всё ещё нет.
  const created = await updateRef(place, base, "0".repeat(base.length));
  const now = await head(place);
  if (now === null) return refuse("git_write_failed");
  return { ok: true as const, branch: place.branch, head: now, created };
}

/** Есть ли в ветке `source` коммиты, которых нет в `base` (`null` — в ветке заявки). Только чтение. */
async function ahead(place: Place, source: string, base: string | null) {
  const git = place.git.repository;
  const tip = await resolved(git, `refs/heads/${source}`);
  const from = base === null ? await head(place) : await resolved(git, `refs/heads/${base}`);
  const behind = tip === null || from === null || (await git(["merge-base", "--is-ancestor", tip, from])).code === 0;
  return { ok: true as const, ahead: !behind };
}

const difference = (git: Git, base: string, work: string) =>
  changes(git, ["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-commit-id", base, work]);

const inDiscussion = (place: Place, path: string): boolean =>
  isDiscussionFile(path) && path.startsWith(`docs/imperium/${place.request}/`);

const regular = (mode: string): boolean => mode === "100644" || mode === "100755";

function discussionChanges(place: Place, paths: readonly Change[]): Change[] {
  return paths.filter(({ path, oldMode, newMode }) =>
    inDiscussion(place, path) && (newMode === "000000" ? regular(oldMode) : regular(newMode)));
}

async function applyDocument(git: Git, index: string, change: Change): Promise<void> {
  const { newMode, newId, path } = change;
  const args = newMode === "000000" ? ["update-index", "--force-remove", "--", path]
    : ["update-index", "--add", "--cacheinfo", `${newMode},${newId},${path}`];
  if ((await git(args, { index })).code !== 0) refuse("git_failed");
}

/** Точные пути переносятся в отдельный индекс от общей основы. История работы остаётся в копии. */
async function discussionCommit(git: Git, scratch: string, base: string, paths: readonly Change[]): Promise<string> {
  if (paths.length === 0) return base;
  const dir = await mkdtemp(join(scratch, "imperium-discussion-"));
  const index = join(dir, "index");
  try {
    if ((await git(["read-tree", base], { index })).code !== 0) refuse("git_failed");
    for (const change of paths) await applyDocument(git, index, change);
    const tree = await written(git(["write-tree"], { index }));
    return await written(git(["commit-tree", tree, "-p", base, "-m", "Империум: материалы обсуждения"]));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

interface DiscussionMerge {
  readonly scratch: string;
  readonly requiredFile?: string | undefined;
}

async function discussionFileExists(place: Place, work: string, path: string): Promise<boolean> {
  if (!inDiscussion(place, path)) return false;
  const [entry] = await listed(place.git.repository, ["ls-tree", "-z", work, "--", path]);
  return entry !== undefined && /^100(?:644|755) blob /.test(entry);
}

async function requiredFileFault(place: Place, tip: string, path: string | undefined, changes: readonly Change[]) {
  if (path === undefined) return undefined;
  if (!await discussionFileExists(place, tip, path)) return "required_file_missing" as const;
  if (!changes.some((one) => one.path === path && one.oldId !== one.newId)) return "required_file_unchanged" as const;
  return undefined;
}

async function mergeDiscussion(place: Place, source: string, current: string, tip: string, { requiredFile, scratch }: DiscussionMerge, protection?: ScopeProtection) {
  const git = place.git.repository;
  const base = await written(git(["merge-base", current, tip]));
  const paths = discussionChanges(place, await difference(git, base, tip));
  const fault = await requiredFileFault(place, tip, requiredFile, paths);
  if (fault !== undefined) return { ok: true as const, outcome: fault, files: [requiredFile!], head: current };
  const work = await discussionCommit(git, scratch, base, paths);
  return mergeCommit(place, current, work, source, true, protection);
}

async function merge(place: Place, source: string, discussion?: DiscussionMerge, protection?: ScopeProtection) {
  const git = place.git.repository;
  const current = (await head(place)) ?? refuse("branch_missing");
  const tip = (await resolved(git, SHA.test(source) ? source : `refs/heads/${source}`)) ?? refuse("source_missing");
  await requireFree(place);
  return discussion === undefined ? mergeCommit(place, current, tip, source, false, protection)
    : mergeDiscussion(place, source, current, tip, discussion, protection);
}

async function mergeCommit(place: Place, current: string, work: string, source: string, projected: boolean, protection?: ScopeProtection) {
  const git = place.git.repository;
  if ((await git(["merge-base", "--is-ancestor", work, current])).code === 0) return { ok: true as const, outcome: "already" as const, head: current };
  const trial = await git(["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", current, work]);
  const [tree = "", ...clashes] = trial.stdout.split("\0").filter((part) => part !== "");
  const stop = (outcome: "conflict" | "merge_filter_required", list: readonly string[]) =>
    ({ ok: true as const, outcome, files: bounded(list), head: current });
  if (trial.code === 1 && clashes.length > 0) return stop("conflict", clashes);
  if (trial.code !== 0 || !SHA.test(tree)) refuse("git_failed");
  if (projected && tree === await resolved(git, current, "tree")) return { ok: true as const, outcome: "already" as const, head: current };
  // `-z` у diff-tree: запись состояния и путь чередуются.
  const paths = (await listed(git, ["diff-tree", "-r", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-commit-id", current, tree])).filter((_, i) => i % 2 === 1);
  const converted = await filtered(git, paths, [current, tree]);
  if (converted.length > 0) return stop("merge_filter_required", converted);
  const touched = protectedChanges(paths, protection);
  if (touched.length) return { ok: true as const, outcome: "protected_paths" as const, files: touched, head: current };
  const next = await written(git(["commit-tree", tree, "-p", current, "-p", work, "-m", `Империум: слияние ${source}`], { author: IDENTITY }));
  await move(place, next, current);
  return { ok: true as const, outcome: "merged" as const, head: next };
}

/** Записи деревьев `trees` с именем `part`, каким его видит диск владельца. */
async function entriesNamed(git: Git, trees: readonly string[], part: string) {
  const found: Array<{ mode: string; type: string; id: string; name: string }> = [];
  for (const tree of trees) {
    for (const entry of await listed(git, ["ls-tree", "-z", tree])) {
      const [, mode = "", type = "", id = "", name = ""] = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]*)$/.exec(entry) ?? [];
      if (same(name) === same(part)) found.push({ mode, type, id, name });
    }
  }
  return found;
}

/**
 * Режим, с которым писать `path` поверх дерева коммита. Имя, отличающееся от записываемого только регистром или формой Unicode,
 * на диске владельца — тот же файл: его запись переписала бы, поэтому отказ. Каталоги, различающиеся так же, не мешают.
 */
async function modeFor(git: Git, from: string, path: string): Promise<string> {
  const parts = path.split("/");
  let trees = [from];
  let mode = "100644";
  for (const [depth, part] of parts.entries()) {
    const last = depth === parts.length - 1;
    const found = await entriesNamed(git, trees, part);
    if (found.some((entry) => entry.name !== part && (last || entry.type !== "tree"))) refuse("path_invalid");
    if (last && found.some((entry) => entry.name === part && entry.mode === "100755")) mode = "100755";
    trees = found.filter((entry) => entry.type === "tree").map((entry) => entry.id);
  }
  return mode;
}

async function put(place: Place, input: z.infer<typeof requestBranchContract.putRequestFile.input>, tempDir: string) {
  const { path, text, expected, resultBase } = input;
  const current = (await head(place)) ?? refuse("branch_missing");
  if (expected !== undefined && expected !== current) refuse("branch_moved");
  if (resultBase !== undefined && resultBase !== current) return confirmResultFile(place, path, text, current, resultBase);
  return putAt(place, input, tempDir, current, expected !== undefined || resultBase !== undefined);
}

async function putAt(place: Place, input: z.infer<typeof requestBranchContract.putRequestFile.input>, tempDir: string, current: string, checkMoved: boolean) {
  const { path, text, message, author: by } = input;
  const git = place.git.repository;
  await requireFree(place);
  const scratch = await mkdtemp(join(tempDir, "imperium-put-"));
  try {
    await writeFile(join(scratch, CONTENT_FILE), text);
    const blob = await written(git(["hash-object", "-w", "--no-filters", "--", join(scratch, CONTENT_FILE)]));
    // Свой временный индекс: ни один индекс рабочих копий не трогается.
    const index = join(scratch, "index");
    if ((await git(["read-tree", current], { index })).code !== 0) refuse("git_failed");
    const before = (await resolved(git, current, "tree")) ?? refuse("git_failed");
    const mode = await modeFor(git, before, path);
    if ((await git(["update-index", "--add", "--cacheinfo", `${mode},${blob},${path}`], { index })).code !== 0) refuse("path_invalid");
    const tree = await written(git(["write-tree"], { index }));
    // Тот же текст — повтор после перезапуска, нового коммита нет.
    if (tree === before) return { ok: true as const, head: current };
    const next = await written(git(["commit-tree", tree, "-p", current, "-m", message], { author: by ?? IDENTITY }));
    await move(place, next, current, checkMoved);
    return { ok: true as const, head: next };
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Если запись уже состоялась, держит силу только этот файл поверх одного проверенного родителя. */
async function confirmResultFile(place: Place, path: string, text: string, current: string, checked: string) {
  if (await decisionParent(place, path, current, checked) === null) refuse("branch_moved");
  const blob = await place.git.repository(["cat-file", "blob", `${current}:${path}`]);
  if (blob.code !== 0 || blob.utf8 === false || blob.stdout !== text || await head(place) !== current) refuse("branch_moved");
  return { ok: true as const, head: current };
}

async function decisionParent(place: Place, path: string, current: string, shown: string): Promise<string | null> {
  if (current === shown) return null;
  const git = place.git.repository;
  const parents = (await git(["rev-list", "--parents", "--max-count=1", current])).stdout.trim();
  if (parents !== `${current} ${shown}`) return null;
  const diff = await git(["diff-tree", "-r", "--name-only", "--no-commit-id", "--no-ext-diff", "--no-textconv", "-z", shown, current]);
  return diff.code === 0 && diff.stdout === `${path}\0` ? shown : null;
}

async function readChoice(place: Place, path: string, shown?: string) {
  const git = place.git.repository;
  const current = (await head(place)) ?? refuse("branch_missing");
  const selected = shown ?? current;
  const file = async (sha: string, name: string) => {
    const blob = await git(["cat-file", "blob", `${sha}:${name}`]);
    return blob.code === 0 && blob.utf8 !== false ? blob.stdout : null;
  };
  const doc = (name: string) => file(selected, `docs/imperium/${place.request}/${name}.md`);
  const parent = await decisionParent(place, path, current, selected);
  const [brief, result, written, compare, trial] = await Promise.all([
    doc("brief"), file(selected, path), parent === null ? null : file(current, path), doc("compare"), doc("trial"),
  ]);
  return { ok: true as const, head: current, parent, brief, result, written, compare, trial };
}

// ── Вход. ──

export interface RequestBranchDeps {
  readonly launch?: GitLaunch;
  readonly gitDirectories?: readonly string[];
  readonly elapsed?: () => number;
}

interface Context {
  readonly signal: AbortSignal;
  readonly experimental_paths: { readonly dataDir: string; readonly tempDir?: string };
  readonly lifecycle?: { readonly signal: AbortSignal };
  experimental_retainWorker?(): ExperimentalHostWorkerLease;
}

type Target = { readonly repository: string; readonly request: string };
type Signed = { readonly author: Identity | null };

const queues = new Map<string, Promise<unknown>>();

/** Действия с одним репозиторием идут по очереди: ветки и рабочие копии у него общие. */
function inTurn<T>(key: string, task: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(task, task);
  const settled = next.catch(() => undefined).then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });
  queues.set(key, settled);
  return next;
}

async function placeOf(input: Target, deps: RequestBranchDeps, context: Context, configDirectory?: CollectDeps["configDirectory"]): Promise<Place & { readonly command: string }> {
  const launch = deps.launch ?? createGitLaunch();
  const gitDirectories = deps.gitDirectories ?? GIT_DIRECTORIES;
  // Раскладка и настройки репозитория — по тем же правилам, что и при его связывании с проектом.
  const { repository, command, configCurrent } = await inspectRepo({ path: input.repository }, { launch, gitDirectories, signal: context.signal, configDirectory });
  const branchLaunch = deps.launch ?? createRequestGitLaunch();
  return {
    repository, command, configCurrent, request: input.request, branch: `${BRANCH_PREFIX}${input.request}`,
    git: createRequestGit(branchLaunch, repository, command, context.signal, configDirectory),
    sure: createRequestGit(branchLaunch, repository, command),
  };
}

const WRITE_ERRORS = new Set(["EACCES", "EPERM", "EROFS", "EIO"]);

async function answered<T>(
  input: Target, deps: RequestBranchDeps, context: Context, act: (place: Awaited<ReturnType<typeof placeOf>>) => Promise<T>,
  configDirectory?: CollectDeps["configDirectory"],
): Promise<T | z.infer<typeof refusal>> {
  try {
    return await inTurn(input.repository, async () => act(await placeOf(input, deps, context, configDirectory)));
  } catch (error) {
    if (error instanceof RepoGitRefused) return { ok: false, reason: error.reason, ...error.details };
    // Отказы запуска git несут причину из перечня фактов репозитория в тексте ошибки.
    const code = (error as { code?: string } | null)?.code;
    if (code === "ENOSPC" || code === "EDQUOT") return { ok: false, reason: "git_disk_full" };
    if (code !== undefined && WRITE_ERRORS.has(code)) return { ok: false, reason: "git_write_failed" };
    const text = error instanceof Error ? error.message : "";
    return { ok: false, reason: REQUEST_BRANCH_REFUSALS.find((reason) => reason === text) ?? "git_failed" };
  }
}

export function createRequestBranchHandlers(deps: RequestBranchDeps = {}) {
  const on = <T>(input: Target, context: Context, act: (place: Place) => Promise<T>) => answered(input, deps, context, act);
  const permits = mergePermits(deps.elapsed);
  return {
    openRequestBranch: (input: Target & { readonly base: string }, context: Context) => on(input, context, (place) => open(place, input.base)),
    mergeIntoRequestBranch: (input: z.infer<typeof requestBranchContract.mergeIntoRequestBranch.input>, context: Context) =>
      on(input, context, (place) => merge(place, input.source, input.discussion && {
        scratch: context.experimental_paths.tempDir ?? context.experimental_paths.dataDir, requiredFile: input.discussion.requiredFile,
      }, input.protection)),
    reserveRequestMerge: (input: z.infer<typeof requestBranchContract.reserveRequestMerge.input>, context: Context) => {
      if (context.signal.aborted || context.lifecycle?.signal.aborted) return { ok: false as const, reason: "merge_window_closed" as const };
      return { ok: true as const, ticket: permits.reserve(input, input.remainingMs, context.experimental_retainWorker?.(), context.lifecycle?.signal) };
    },
    mergeRequestResult: (input: z.infer<typeof requestBranchContract.mergeRequestResult.input>, context: Context) => {
      let writable: () => void;
      try { writable = permits.use(input, input.ticket, input.remainingMs, context.signal); }
      catch { return { ok: false as const, reason: "merge_window_closed" as const }; }
      return on(input, context, (place) => finish(place, input.into, input.author ?? IDENTITY, context.experimental_paths.tempDir ?? context.experimental_paths.dataDir, writable, input.head));
    },
    requestResultMerged: (input: Target & { readonly into: string; readonly head: string }, context: Context) =>
      on(input, context, (place) => mergedInto(place, input.into, input.head)),
    readProofCommit: (input: Target & {sha:string}, context: Context) =>
      on(input, context, place => proofCommit(place.git.repository, input.sha)),
    readProjectChoice: (input: z.infer<typeof requestBranchContract.readProjectChoice.input>, context: Context) =>
      on(input, context, (place) => readChoice(place, input.path, input.shown)),
    prepareProductRepository: (input: z.infer<typeof requestBranchContract.prepareProductRepository.input>, context: Context) =>
      on(input, context, async () => {
        try {
          return { ok: true as const, ...await prepareProductRepository(input) };
        } catch (error) {
          if (error instanceof ProductRepositoryError) return { ok: true as const, problem: error.problem };
          throw error;
        }
      }),
    putRequestFile: (input: z.infer<typeof requestBranchContract.putRequestFile.input>, context: Context) =>
      on(input, context, (place) => put(place, input, context.experimental_paths.tempDir ?? context.experimental_paths.dataDir)),
    checkRequestResult: (input: z.infer<typeof requestBranchContract.checkRequestResult.input>, context: Context) =>
      input.phase === "run" ? runResultCommand(input, context)
        : input.phase === "discard" ? discardResultCopy(input.copy, context)
        : answered(input, deps, context, (place) => prepareResultCopy(place, input.request, input.head, context, place.command, deps.launch ?? createGitLaunch(), input.baselineOf)),
    commitCardWork: (input: z.infer<typeof requestBranchContract.commitCardWork.input>, context: Context) =>
      on(input, context, (place) => commitWork(
        place, input.path, input.message, input.author ?? IDENTITY, context.experimental_paths.tempDir ?? context.experimental_paths.dataDir, input.keep, input.since,
      )),
    cardScope: (input: z.infer<typeof requestBranchContract.cardScope.input>, context: Context) =>
      on(input, context, async (place) => {
        const base = await head(place);
        if (!base) return refuse("branch_missing");
        return { ok: true as const, files: await cardDiff(place.git.repository, base, input.head, input.inherited) };
      }),
    copyChanges: (input: z.infer<typeof requestBranchContract.copyChanges.input>, context: Context) =>
      on(input, context, (place) => copyChanges(place, input.path, input.since, context, input.submittedHead)),
    readCopyChangedPaths: (input: z.infer<typeof requestBranchContract.readCopyChangedPaths.input>, context: Context) =>
      answered(input, deps, context, (place) => readCopyChangedPaths(place, input.path, input.since), configWithoutScratch),
    schemeGraphBasis: (input: z.infer<typeof requestBranchContract.schemeGraphBasis.input>, context: Context) =>
      answered(input, deps, context, (place) => schemeGraphBasis(place, input), configWithoutScratch),
    inspectCardCopy: (input: z.infer<typeof requestBranchContract.inspectCardCopy.input>, context: Context) =>
      on(input, context, (place) => inspectCardCopy(place, input.path, input.submission, input.result)),
    tidyRequestRef: (input: z.infer<typeof requestBranchContract.tidyRequestRef.input>, context: Context) =>
      on(input, context, (place) => tidyRequestRef(place, input, context.signal)),
    tidyAttemptHead: (input: z.infer<typeof requestBranchContract.tidyAttemptHead.input>, context: Context) =>
      on(input, context, (place) => tidyAttemptHead(place, input.branch)),
    requestBranchAuthor: (input: Target, context: Context) => on(input, context, async (place) => ({ ok: true as const, author: await ownerAuthor(place) })),
    requestBranchHead: (input: Target, context: Context) => on(input, context, async (place) => ({ ok: true as const, head: await head(place) })),
    specialistEvidence: (input: z.infer<typeof requestBranchContract.specialistEvidence.input>, context: Context) =>
      on(input, context, (place) => specialistEvidence(place, input.path, input.head)),
    requestBranchAhead: (input: Target & { readonly source: string; readonly base: string | null }, context: Context) =>
      on(input, context, (place) => ahead(place, input.source, input.base)),
  };
}

async function proofCommit(git: Git, sha: string) {
  const result = await git(["log", "-1", "--no-show-signature", "--no-notes", "--format=%H%x00%P%x00%s", sha, "--"]);
  const [id, parents, subject] = result.stdout.split("\0");
  if (result.code !== 0 || id !== sha || subject === undefined) return refuse("source_missing");
  const parent = parents?.split(" ")[0] || null;
  const args = ["-r", "--name-only", "--no-commit-id", "--no-ext-diff", "--no-textconv", "-z"];
  const paths = await listed(git, parent ? ["diff-tree", ...args, parent, sha] : ["diff-tree", "--root", ...args, sha]);
  return { ok: true as const, sha, parent, subject: subject.trim().slice(0,512),
    files: bounded(paths).map(path => path.slice(0,1024)), truncated: paths.length > MAX_FILES };
}

async function specialistEvidence(place: Place, path: string, submitted: string) {
  const git = place.git.repository;
  const runHead = await head(place) ?? refuse("branch_missing");
  if (await resolved(git, submitted) !== submitted) return refuse("source_missing");
  await assertSpecialistCopy(place, path, submitted);
  const merged = await git(["merge-base", runHead, submitted]);
  const base = merged.stdout.trim();
  if (merged.code !== 0 || !SHA.test(base)) return refuse("git_failed");
  const diff = await git(["diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "--unified=2", base, submitted, "--"]);
  if (diff.code !== 0 || await head(place) !== runHead) return refuse("branch_moved");
  return { ok: true as const, runHead, base, diff: diff.stdout.length > 6000 ? diff.stdout.slice(0, 5960) + "\n[Фрагмент сокращён]" : diff.stdout };
}
