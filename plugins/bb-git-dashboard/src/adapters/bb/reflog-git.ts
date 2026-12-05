import { open } from "node:fs/promises";
import type { GitAction, GitResult } from "../../core/git.ts";
import { reflogRows, undoPlan, undoReasonText, type RawEntry, parseLogLine } from "../../core/reflog.ts";
import { CodedError } from "../../core/workspace.ts";
import type { GitRun } from "./git-process.ts";
import { sequenceActive } from "./merge-git.ts";
import { assertNothingInTheWay, commitOf, runReset } from "./reset-git.ts";

export type ReflogAction = Extract<GitAction, {kind: "reflog" | "reflogUndo"}>;
type Worktree = {path: string; branch?: string | undefined};
/** What the reflog work needs of the worktree: its Git, a status read, the worktrees and the check of a branch name. */
type Context = {git: GitRun; root: string; status(): Promise<GitResult>; branches(): Promise<Worktree[]>; check(name: string): Promise<void>};

const fail = (code: string): never => { throw new Error(code); };
const PAGE = 100;
/** The newest entries kept in memory: an undo of a rebase looks back for its start. */
const KEPT = 5000;
const TAIL = 8 * 1024 * 1024;

async function fromFile(path: string): Promise<RawEntry[] | null> {
  const handle = await open(path, "r").catch((error: NodeJS.ErrnoException) => error.code === "ENOENT" ? null : Promise.reject(error));
  if (!handle) return null;
  try {
    const {size} = await handle.stat();
    const length = Math.min(size, TAIL);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, size - length);
    const text = buffer.toString("utf8");
    // A cut tail starts in the middle of a line: that line is dropped.
    const lines = (size > TAIL ? text.slice(text.indexOf("\n") + 1) : text).split("\n");
    return lines.map(parseLogLine).filter((entry): entry is RawEntry => entry !== null).reverse().slice(0, KEPT);
  } finally { await handle.close(); }
}

/** The log of the current HEAD, newest first, with the head before each entry (the one before it in the log when Git keeps no log file). */
async function readLog(git: GitRun): Promise<RawEntry[]> {
  const path = (await git(["rev-parse", "--path-format=absolute", "--git-path", "logs/HEAD"])).text.replace(/\n$/, "");
  const raw = await fromFile(path);
  if (raw) return raw;
  // No log file (the reftable format, or logging off): Git's own listing, where each entry's previous head is the next one.
  const {text} = await git(["reflog", "show", "--no-abbrev", "--format=%H%x1f%ct%x1f%gs", "HEAD"], {codes: [0, 128], limit: 4 * 1024 * 1024, truncate: true});
  const rows = text.split("\n").filter(Boolean).slice(0, KEPT).map(line => {
    const [hash, time, ...message] = line.split("\u001f");
    return {hash: hash!, time: Number(time), message: message.join("\u001f")};
  });
  return rows.map((row, index) => ({old: rows[index + 1]?.hash ?? null, ...row}));
}

async function copyContext(context: Context) {
  const state = await context.status();
  return {state, view: {head: state.head ?? null, branch: state.branch ?? null, sequence: await sequenceActive(context.git), dirty: (state.files?.length ?? 0) > 0}};
}

/** Goes back to the branch (or the commit) a switch left. */
async function switchBack(context: Context, from: string, previous: string): Promise<GitResult> {
  const {git, root} = context;
  if (/^[a-f0-9]{7,64}$/.test(from)) {
    const hash = await commitOf(git, from);
    await git(["switch", "--detach", hash]);
  } else {
    await context.check(from);
    const exists = (await git(["rev-parse", "--verify", "--quiet", "--end-of-options", "refs/heads/" + from], {codes: [0, 1]})).text.trim();
    if (!exists) throw new CodedError("UNDO_REFUSED", "The branch " + from + " is gone.");
    const held = (await context.branches()).find(tree => tree.branch === from && tree.path !== root);
    if (held) return {root, worktrees: [held], text: "BRANCH_OCCUPIED"};
    await git(["switch", "--no-guess", "--", from]);
  }
  const state = await context.status();
  return {...state, moved: {previous, target: state.head ?? null, how: "switch"}};
}

/** Reads the reflog of HEAD, and undoes the latest change it records. */
export async function reflogGit(context: Context, action: ReflogAction): Promise<GitResult> {
  const {git, root} = context;
  if (action.kind === "reflog") {
    const {view} = await copyContext(context);
    const page = reflogRows(await readLog(git), view, action.offset ?? 0, PAGE);
    return {root, reflog: {entries: page.rows, more: page.more}};
  }
  const {state, view} = await copyContext(context);
  if (!state.head || state.head !== action.expected) return fail("STALE_HEAD");
  const found = undoPlan(await readLog(git), action.entry, view) ?? fail("STALE_ENTRY");
  const {plan} = found;
  if (!plan.undoable) throw new CodedError("UNDO_REFUSED", undoReasonText[plan.reason]);
  if (plan.how === "switch") return switchBack(context, plan.switchTo!, state.head);
  const target = await commitOf(git, plan.target!);
  if (plan.how === "keep") await assertNothingInTheWay(git, target);
  await runReset(git, target, plan.how);
  return {...await context.status(), moved: {previous: state.head, target, how: plan.how}};
}
