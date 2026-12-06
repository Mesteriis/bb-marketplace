import { open } from "node:fs/promises";
import type { GitAction, GitResult } from "../../core/git.ts";
import { reflogRows, undoPlan, undoReasonText, type RawEntry, parseLogLine } from "../../core/reflog.ts";
import { visibleControls } from "../../core/bidi.ts";
import { CodedError } from "../../core/workspace.ts";
import type { GitRun } from "./git-process.ts";
import { sequenceActive } from "./merge-git.ts";
import { assertKeepSafe, commitOf, runReset } from "./reset-git.ts";

export type ReflogAction = Extract<GitAction, {kind: "reflog" | "reflogUndo"}>;
type Worktree = {path: string; branch?: string | undefined};
/** What the reflog work needs of the worktree: its Git, a status read, the worktrees and the check of a branch name. */
type Context = {git: GitRun; root: string; status(): Promise<GitResult>; branches(): Promise<Worktree[]>; check(name: string): Promise<void>};

const fail = (code: string): never => { throw new Error(code); };
const PAGE = 100;
/**
 * How much of the log is read: the newest entries kept in memory (an undo of a rebase looks back for its start), the bytes of
 * the log file's tail, and the bytes of Git's own listing when there is no file. A mutable object so a test can lower them.
 */
export const readLimits = {kept: 5000, tail: 8 * 1024 * 1024, fallback: 4 * 1024 * 1024};
type Log = {entries: RawEntry[]; truncated: boolean};

async function fromFile(path: string): Promise<Log | null> {
  const handle = await open(path, "r").catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? null : Promise.reject(error));
  if (!handle) return null;
  try {
    const {size} = await handle.stat();
    const length = Math.min(size, readLimits.tail);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const text = buffer.toString("utf8");
    // A cut tail starts in the middle of a line: that line is dropped.
    const cutFile = size > readLimits.tail;
    const lines = (cutFile ? text.slice(text.indexOf("\n") + 1) : text).split("\n");
    const all = lines.map(parseLogLine).filter((entry): entry is RawEntry => entry !== null).reverse();
    return {entries: all.slice(0, readLimits.kept), truncated: cutFile || all.length > readLimits.kept};
  } finally { await handle.close(); }
}

/** The log of the current HEAD, newest first, with the head before each entry (the one before it in the log when Git keeps no log file). */
async function readLog(git: GitRun): Promise<Log> {
  const path = (await git(["rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD"])).text.replace(/\n$/, "");
  const raw = await fromFile(path);
  if (raw) return raw;
  // No log file (the reftable format, or logging off): Git's own listing, where each entry's previous head is the next one.
  const listing = await git(["reflog", "show", "--no-abbrev", "--format=%H%x1f%ct%x1f%gs", "HEAD"], {codes: [0, 128], limit: readLimits.fallback, truncate: true});
  const lines = listing.text.split("\n").filter(Boolean);
  const rows = lines.slice(0, readLimits.kept).map(line => {
    const [hash, time, ...message] = line.split("\u001f");
    return {hash: hash!, time: Number(time), message: message.join("\u001f")};
  });
  // The oldest listed entry of a cut listing has an older one that was not read: its previous head is not known.
  const truncated = listing.truncated === true || lines.length > readLimits.kept;
  return {entries: rows.map((row, index) => ({old: rows[index + 1]?.hash ?? null, ...row})), truncated};
}

async function copyContext(context: Context) {
  const state = await context.status();
  return {state, view: {head: state.head ?? null, branch: state.branch ?? null, sequence: await sequenceActive(context.git), dirty: (state.files?.length ?? 0) > 0}};
}

/**
 * `git switch`, whose own refusal (a local change it would overwrite that the status does not show: an edit of a file marked
 * assume-unchanged or skip-worktree) is answered as RESET_BLOCKED, like a reset's, with what to do.
 */
async function switchOrRefuse(git: GitRun, args: string[]) {
  try { await git(args); }
  catch (error) {
    if (error instanceof Error && error.message === "GIT_REJECTED") {
      throw new CodedError("RESET_BLOCKED", "Git refused to switch: a local change is in the way, most likely an edit of a file marked assume-unchanged or skip-worktree that the other side changes. Restore or commit it first.");
    }
    throw error;
  }
}

/** Goes back to the branch (or the commit) a switch left. A branch of that name wins over a hash of the same letters. */
async function switchBack(context: Context, from: string, previous: string): Promise<GitResult> {
  const {git, root} = context;
  // A branch of that name wins over a hash of the same letters. Git itself says whether the name is a branch name and the ref exists.
  const branch = !from.startsWith("-") && (await git(["check-ref-format", "--branch", from], {codes: [0, 1, 128]})).code === 0
    && !!(await git(["rev-parse", "--verify", "--quiet", "--end-of-options", "refs/heads/" + from], {codes: [0, 1]})).text.trim();
  if (branch) {
    const held = (await context.branches()).find(tree => tree.branch === from && tree.path !== root);
    if (held) return {root, worktrees: [held], text: "BRANCH_OCCUPIED"};
    // `git switch` overwrites an ignored file or removes a submodule's directory where the branch has something else: refused first,
    // as for a reset to that commit.
    await assertKeepSafe(git, root, await commitOf(git, "refs/heads/" + from));
    await switchOrRefuse(git, ["switch", "--no-guess", "--", from]);
  } else if (/^[a-f0-9]{7,64}$/.test(from)) {
    const hash = await commitOf(git, from);
    await assertKeepSafe(git, root, hash);
    await switchOrRefuse(git, ["switch", "--detach", hash]);
  } else {
    // Not a branch (a tag, or another name that is a commit): it cannot be returned to as one. Otherwise the branch was deleted.
    throw new CodedError("UNDO_REFUSED", await isRef(git, from)
      ? "It cannot go back: " + visibleControls(from) + " was not a branch (it is a tag or another name)."
      : "The branch " + visibleControls(from) + " is gone.");
  }
  const state = await context.status();
  return {...state, moved: {previous, target: state.head ?? null, how: "switch"}};
}

/** Whether a name is a ref of any kind. */
async function isRef(git: GitRun, name: string) {
  return !!(await git(["rev-parse", "--verify", "--quiet", "--end-of-options", name + "^{commit}"], {codes: [0, 1, 128]})).text.trim();
}

/** Reads the reflog of HEAD, and undoes the latest change it records. */
export async function reflogGit(context: Context, action: ReflogAction): Promise<GitResult> {
  const {git, root} = context;
  if (action.kind === "reflog") {
    const {view} = await copyContext(context);
    const log = await readLog(git);
    const page = reflogRows(log.entries, view, action.offset ?? 0, PAGE);
    return {root, reflog: {entries: page.rows, more: page.more, truncated: log.truncated}};
  }
  const {state, view} = await copyContext(context);
  if (!state.head || state.head !== action.expected) return fail("STALE_HEAD");
  const found = undoPlan((await readLog(git)).entries, action.entry, view) ?? fail("STALE_ENTRY");
  const {plan} = found;
  if (!plan.undoable) throw new CodedError("UNDO_REFUSED", undoReasonText[plan.reason]);
  if (plan.how === "switch") return switchBack(context, plan.switchTo!, state.head);
  const target = await commitOf(git, plan.target!);
  if (plan.how === "keep") await assertKeepSafe(git, root, target);
  await runReset(git, target, plan.how);
  return {...await context.status(), moved: {previous: state.head, target, how: plan.how}};
}
