import { blameLimits, fileHistoryDepth, fileHistoryLimit, fileLogFormat, filePathProblem, fileRevision, limitBlame, parseBlame, parseFileLog,
  type FileBlame, type FileHistoryPage } from "../../core/history/file.ts";
import type { GitRun } from "./git-process.ts";

/** What the reads of one file need: the worktree's Git and root, and the check that no ancestor of a path leaves it through a link. */
export type FileContext = {git: GitRun; root: string; filePath(path: string): Promise<string>};
/** Git's output caps in bytes; mutable so a test can lower them. A blame's output holds a header per line and per commit as well as the lines. */
export const fileReadLimits = {history: 4 * 1024 * 1024, blame: 16 * 1024 * 1024};

const fail = (code: string): never => { throw new Error(code); };
const diffFlags = ["--no-ext-diff", "--no-textconv", "--no-color"];

/** A plain path, also checked against links in its directories; the path itself is only ever passed after `--`. */
async function checked(context: FileContext, path: string) {
  if (filePathProblem(path) !== null) fail("INVALID_PATH");
  return context.filePath(path);
}

/** `HEAD` or a full hash, resolved to a commit; a branch, tag or any other expression is not taken. Null for `HEAD` of a repository without a commit. */
async function commitOf(git: GitRun, revision: string | undefined) {
  const name = revision ?? "HEAD";
  if (!fileRevision.safeParse(name).success) fail("INVALID_INPUT");
  const found = await git(["rev-parse", "--verify", "--quiet", name + "^{commit}"], {codes: [0, 1]});
  if (found.code === 0) return found.text.trim();
  return name === "HEAD" ? null : fail("NOT_FOUND");
}

/**
 * The commits that changed one file, newest first, following renames (`git log --follow`: it takes exactly one path, so a directory or
 * several paths are not read, and it follows the file back through a rename only, not through a merge's other side).
 */
export async function fileHistory(context: FileContext, input: {path: string; revision?: string | undefined; offset: number; limit: number}): Promise<FileHistoryPage> {
  const {offset, limit} = input;
  if (!Number.isInteger(limit) || limit < 1 || limit > fileHistoryLimit || !Number.isInteger(offset) || offset < 0 || offset > fileHistoryDepth) fail("INVALID_INPUT");
  const path = await checked(context, input.path);
  const commit = await commitOf(context.git, input.revision);
  if (commit === null) return {path, revision: null, entries: [], offset, more: false, truncated: false};
  const log = await context.git(["log", "--follow", "-z", "--name-status", "-M", ...diffFlags, "--no-show-signature", "--no-mailmap",
    "--format=" + fileLogFormat, "--skip=" + offset, "--max-count=" + (limit + 1), commit, "--", path], {limit: fileReadLimits.history, truncate: true});
  return {path, revision: commit, offset, ...parseFileLog(log.text, {path, limit, truncated: log.truncated === true})};
}

/**
 * Who last changed each line of a file as of a commit: `git blame --porcelain` of that commit (never the working copy), without `-C`/`-M`
 * (they search other files and cost much more), for a regular text file of at most 2 MiB and 20,000 lines.
 */
export async function fileBlame(context: FileContext, input: {path: string; revision?: string | undefined}): Promise<FileBlame> {
  const path = await checked(context, input.path);
  const commit = await commitOf(context.git, input.revision);
  if (commit === null) return fail("NOT_FOUND");
  const {git} = context;
  const entry = (await git(["ls-tree", "-z", commit, "--", path])).text.split("\0")[0];
  const found = /^(\d+) (\w+) ([0-9a-f]{40}(?:[0-9a-f]{24})?)\t/.exec(entry);
  if (!found) return fail("NOT_FOUND");
  if (found[2] !== "blob" || !["100644", "100755"].includes(found[1])) return fail("NOT_A_FILE");
  const size = Number((await git(["cat-file", "-s", found[3]])).text.trim());
  if (!(size <= blameLimits.bytes)) return fail("BLAME_TOO_LARGE");
  // Git's own binary test looks at the first 8000 bytes for a NUL; a file that is not UTF-8 cannot be handed on either.
  const blob = await git(["cat-file", "blob", found[3]], {limit: blameLimits.bytes + 1}).catch(error =>
    error instanceof Error && error.message === "GIT_UNSUPPORTED_ENCODING" ? fail("BLAME_BINARY") : Promise.reject(error));
  if (blob.text.slice(0, 8000).includes("\0")) fail("BLAME_BINARY");
  const count = blob.text.split("\n").length - (blob.text.endsWith("\n") || blob.text === "" ? 1 : 0);
  if (count > blameLimits.lines) fail("BLAME_TOO_LARGE");
  const blame = await git(["-c", "blame.ignoreRevsFile=", "-c", "core.quotePath=false", "blame", "--porcelain", "--no-textconv", commit, "--", path],
    {limit: fileReadLimits.blame, timeout: 60_000}).catch(error =>
    error instanceof Error && error.message === "GIT_OUTPUT_LIMIT" ? fail("BLAME_TOO_LARGE") : Promise.reject(error));
  return limitBlame({path, revision: commit, ...parseBlame(blame.text)});
}
