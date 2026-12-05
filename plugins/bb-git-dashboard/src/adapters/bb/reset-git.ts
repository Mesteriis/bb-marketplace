import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import { lstat, readlink } from "node:fs/promises";
import { join } from "node:path";
import { visibleControls } from "../../core/bidi.ts";
import type { GitAction, GitResult } from "../../core/git.ts";
import { protectedBranchNames } from "../../core/merge/branches.ts";
import { CodedError } from "../../core/workspace.ts";
import type { GitRun } from "./git-process.ts";
import { sequenceActive } from "./merge-git.ts";

export type ResetAction = Extract<GitAction, {kind: "resetPreview" | "reset"}>;
export type ResetMode = "soft" | "mixed" | "hard" | "keep";
/** What a reset needs of the worktree: its Git, its root and a status read. */
export type ResetContext = {git: GitRun; root: string; status(): Promise<GitResult>};
type Preview = NonNullable<GitResult["resetPreview"]>;

const fail = (code: string): never => { throw new Error(code); };
const BIG = 32 * 1024 * 1024;
const LISTED = 50;
const PATHS = 100;
const cut = (text: string, max: number) => { const chars = [...text]; return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : text; };
const sha = (value: string) => createHash("sha256").update(value).digest("hex");

/** The commit a name stands for, or UNKNOWN_REVISION. The name never reaches Git as an option. */
export async function commitOf(git: GitRun, name: string) {
  const found = (await git(["rev-parse", "--verify", "--quiet", "--end-of-options", name + "^{commit}"], {codes: [0, 1]})).text.trim();
  return found || fail("UNKNOWN_REVISION");
}

async function names(git: GitRun, args: string[]) {
  const {text} = await git(["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", ...args, "--"], {limit: 8 * 1024 * 1024});
  return text.split("\0").filter(Boolean).sort();
}
const listed = (paths: string[]) => ({paths: paths.slice(0, PATHS), omitted: Math.max(0, paths.length - PATHS)});

async function digest(root: string, path: string): Promise<string> {
  const full = join(root, path);
  const entry = await lstat(full).catch(() => null);
  if (!entry) return "-";
  if (entry.isSymbolicLink()) return "l:" + await readlink(full);
  if (!entry.isFile()) return "d";
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(full)) hash.update(chunk);
  return hash.digest("hex");
}

/**
 * The working copy as a hard or keep reset would meet it: the head, the status, every index entry and the bytes of each
 * tracked file that differs from HEAD. A soft or mixed reset touches no file, so for them the head and the status do.
 */
async function stateOf(git: GitRun, root: string, head: string, mode: ResetMode) {
  const status = (await git(["status", "--porcelain=v2", "-z", "--untracked-files=all", "--ignore-submodules=all"], {limit: 8 * 1024 * 1024})).text;
  if (mode === "soft" || mode === "mixed") return sha(JSON.stringify([head, status]));
  const entries = (await git(["ls-files", "-s", "-z"], {limit: BIG})).text;
  const changed = await names(git, ["HEAD"]);
  const bytes = await Promise.all(changed.map(path => digest(root, path)));
  return sha(JSON.stringify([head, status, entries, changed, bytes]));
}

/** Untracked or ignored files at paths the reset would write: `reset --hard` overwrites them without a word. */
export async function inTheWayOf(git: GitRun, target: string) {
  const changed = await names(git, ["HEAD", target]);
  const found = new Set<string>();
  for (let at = 0; at < changed.length; at += 500) {
    const {text} = await git(["ls-files", "--others", "-z", "--", ...changed.slice(at, at + 500)], {limit: 8 * 1024 * 1024});
    for (const path of text.split("\0").filter(Boolean)) found.add(path);
  }
  return [...found].sort();
}

/** The refusals that apply to every reset: nothing in progress, a commit to move from. */
async function ready(context: ResetContext) {
  if (await sequenceActive(context.git)) fail("GIT_SEQUENCE_ACTIVE");
  const state = await context.status();
  if (!state.head) fail("NOTHING_TO_RESET");
  return state;
}

async function inspect(context: ResetContext, state: GitResult, target: string, mode: ResetMode): Promise<Preview> {
  const {git, root} = context;
  const head = state.head!;
  const [subject, count, gained, rows] = await Promise.all([
    git(["log", "-n", "1", "--format=%s", "--no-show-signature", target]).then(result => result.text.replace(/\n$/, "")),
    git(["rev-list", "--count", target + "..HEAD"]).then(result => Number(result.text.trim())),
    git(["rev-list", "--count", "HEAD.." + target]).then(result => Number(result.text.trim())),
    git(["log", "-n", String(LISTED), "--format=%H%x1f%s", "--no-show-signature", target + "..HEAD"]).then(result => result.text.split("\n").filter(Boolean)),
  ]);
  // The commits that leave and the upstream already has; read only when there is an upstream that still exists.
  let published = 0;
  if (state.upstream && count > 0) {
    const unpublished = await git(["rev-list", "--count", target + "..HEAD", "^@{upstream}"], {codes: [0, 128]});
    if (unpublished.code === 0) published = count - Number(unpublished.text.trim());
  }
  // Keep refuses over a file that has a local change and differs between HEAD and the target.
  const blocked = async () => { const local = new Set(await names(git, ["HEAD"])); return (await names(git, ["HEAD", target])).filter(path => local.has(path)); };
  const affected = mode === "hard" ? {kind: "lost" as const, all: await names(git, ["HEAD"])}
    : mode === "keep" ? {kind: "blocked" as const, all: await blocked()}
    : {kind: "unstaged" as const, all: mode === "mixed" ? await names(git, ["--cached"]) : []};
  const inWay = mode === "hard" || mode === "keep" ? await inTheWayOf(git, target) : [];
  return {
    mode, head, target, targetSubject: cut(visibleControls(subject), 200), upstream: state.upstream ?? null, branch: state.branch ?? null,
    protectedBranch: !!state.branch && protectedBranchNames.has(state.branch), unchanged: target === head,
    dropped: {count, commits: rows.map(row => {
      const [hash, ...message] = row.split("\u001f");
      return {hash: hash!, subject: cut(visibleControls(message.join("\u001f")), 200)};
    })},
    published, gained, affected: {kind: affected.kind, ...listed(affected.all)}, inTheWay: listed(inWay),
    state: await stateOf(git, root, head, mode),
  };
}

/** `git reset --<mode>` to a commit; keep is refused by Git over a local edit it would have to touch. */
export async function runReset(git: GitRun, target: string, mode: ResetMode) {
  try { await git(["reset", "--" + mode, "-q", target, "--"], {timeout: 120_000}); }
  catch (error) {
    if (mode === "keep" && error instanceof Error && error.message === "GIT_REJECTED") return fail("RESET_BLOCKED");
    throw error;
  }
}

/** Refuses while an untracked or ignored file sits where the reset would write. */
export async function assertNothingInTheWay(git: GitRun, target: string) {
  const files = await inTheWayOf(git, target);
  if (files.length) throw new CodedError("UNTRACKED_IN_THE_WAY", "Files in the way: " + files.slice(0, 20).map(file => visibleControls(file)).join(", ") + (files.length > 20 ? " and " + (files.length - 20) + " more" : ""));
}

export async function resetGit(context: ResetContext, action: ResetAction): Promise<GitResult> {
  const {git} = context;
  const state = await ready(context);
  if (action.kind === "resetPreview") {
    const target = await commitOf(git, action.target);
    return {root: context.root, resetPreview: await inspect(context, state, target, action.mode)};
  }
  if (state.head !== action.expected) fail("STALE_HEAD");
  // The target is a commit hash and nothing else: a tag object or an abbreviation is not accepted for a write.
  const target = await commitOf(git, action.target);
  if (target !== action.target) fail("UNKNOWN_REVISION");
  const seen = await inspect(context, state, target, action.mode);
  if (action.state !== undefined && seen.state !== action.state) fail("STALE_WORKTREE");
  if ((action.mode === "hard" || action.mode === "keep") && action.state === undefined) fail("STALE_WORKTREE");
  if (seen.inTheWay.paths.length) await assertNothingInTheWay(git, target);
  await runReset(git, target, action.mode);
  return {...await context.status(), moved: {previous: action.expected, target, how: action.mode}};
}
