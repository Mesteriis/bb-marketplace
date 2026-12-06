import { createHash } from "node:crypto";
import { bidiIndex } from "../../core/bidi.ts";
import { LARGE_FILE_BYTES, checkHashInput, protectedBranchFinding, scanDiff, secretFileRule, shownFindings, uniqueFindings, type Finding } from "../../core/commit-check.ts";
import type { GitRun } from "./git-process.ts";

/** Most files whose diff is read one by one when the whole diff does not fit or is not text; the rest are reported as unscanned (checked by name and size only). */
const PER_FILE_LIMIT = 2000;
const DIFF_LIMIT = 8 * 1024 * 1024;
const FILE_DIFF_LIMIT = 1024 * 1024;
const diffFlags = ["-c", "core.quotepath=false", "diff-tree", "-p", "-U0", "-r", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--src-prefix=a/", "--dst-prefix=b/"];

type Entry = {path: string; oid: string};

/** The files a tree adds or changes against another (submodules and deletions left out), from `diff-tree --raw -z`. */
async function changedFiles(git: GitRun, base: string, tree: string): Promise<Entry[]> {
  const {text} = await git(["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-ext-diff", base, tree], {limit: 16 * 1024 * 1024});
  const fields = text.split("\0");
  const files: Entry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const meta = /^:(\d+) (\d+) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])/.exec(fields[i] ?? "");
    const path = fields[i + 1];
    if (meta && path && meta[5] !== "D" && meta[2] !== "160000") files.push({path, oid: meta[4]!});
  }
  return files;
}

/** Object sizes by `cat-file --batch-check`: Git's own count, the file is never read here. */
async function sizes(git: GitRun, oids: string[]): Promise<Map<string, number>> {
  const unique = [...new Set(oids)];
  const map = new Map<string, number>();
  if (!unique.length) return map;
  const {text} = await git(["cat-file", "--batch-check=%(objectname) %(objectsize)"], {input: unique.join("\n") + "\n", limit: 16 * 1024 * 1024});
  for (const line of text.split("\n")) {
    const [oid, size] = line.split(" ");
    if (oid && size && /^\d+$/.test(size)) map.set(oid, Number(size));
  }
  return map;
}

/**
 * The added lines of the change, as a diff: whole when it fits, file by file when it does not (a text file that is not UTF-8 is reported as unscanned). What the per-file read could not look at is returned as findings:
 * files past the limit, and each file whose diff was cut.
 */
async function addedText(git: GitRun, base: string, tree: string, files: Entry[], limit: number): Promise<{texts: string[]; unscanned: Finding[]}> {
  const whole = await git([...diffFlags, base, tree], {limit: DIFF_LIMIT, truncate: true}).catch((error: unknown) =>
    error instanceof Error && error.message === "GIT_UNSUPPORTED_ENCODING" ? null : Promise.reject(error));
  if (whole && !whole.truncated) return {texts: [whole.text], unscanned: []};
  const texts: string[] = [];
  const unscanned: Finding[] = [];
  for (const file of files.slice(0, limit)) {
    const one = await git([...diffFlags, base, tree, "--", file.path], {limit: FILE_DIFF_LIMIT, truncate: true}).catch((error: unknown) =>
      error instanceof Error && error.message === "GIT_UNSUPPORTED_ENCODING" ? null : Promise.reject(error));
    // Git showed a text diff that is not UTF-8 (a real binary file shows "Binary files differ" and is left alone).
    if (!one) { unscanned.push({kind: "unscanned", rule: "not-utf8", path: file.path}); continue; }
    texts.push(one.text);
    if (one.truncated) unscanned.push({kind: "unscanned", rule: "diff-truncated", path: file.path});
  }
  if (files.length > limit) unscanned.push({kind: "unscanned", rule: "too-many-files", count: files.length - limit});
  return {texts, unscanned};
}

/**
 * The commit check: what going from `base` to `tree` adds that should not go in unnoticed, and the hash that confirms
 * exactly these findings for exactly this tree. `amend` is part of the hash: the same tree is a different commit.
 */
export async function commitCheck(git: GitRun, args: {base: string; tree: string; branch: string | null; amend: boolean;
  /** Files whose diff is read one by one when the whole diff cannot be; the rest are reported as unscanned. Tests lower it. */
  perFileLimit?: number}) {
  const files = await changedFiles(git, args.base, args.tree);
  const findings: Finding[] = [];
  const branch = protectedBranchFinding(args.branch);
  if (branch) findings.push(branch);
  const byOid = await sizes(git, files.map(file => file.oid));
  const big = new Set<string>();
  for (const file of files) {
    const rule = secretFileRule(file.path);
    if (rule) findings.push({kind: "secret", rule, path: file.path});
    if (bidiIndex(file.path) >= 0) findings.push({kind: "hidden-bidi", rule: "hidden-bidi", path: file.path});
    const size = byOid.get(file.oid);
    if (size !== undefined && size > LARGE_FILE_BYTES) { findings.push({kind: "large-file", rule: "large-file", path: file.path, size}); big.add(file.path); }
  }
  const scanned = files.filter(file => !big.has(file.path));
  // A file too large to commit unnoticed is reported by its size; its text is not read.
  const {texts, unscanned} = await addedText(git, args.base, args.tree, scanned, args.perFileLimit ?? PER_FILE_LIMIT);
  for (const text of texts) {
    for (const found of scanDiff(text)) if (!big.has(found.path)) findings.push(found);
  }
  findings.push(...unscanned);
  // The hash covers every finding; only the shown ones are cut, so the confirmation cannot be had by hiding some.
  const unique = uniqueFindings(findings);
  const hash = createHash("sha256").update(checkHashInput(unique, args.tree, args.amend)).digest("hex");
  const shown = shownFindings(unique);
  return {findings: shown.findings, hash, ...(shown.omitted ? {omitted: shown.omitted} : {})};
}

/** The tree an empty commit starts from: Git computes it, so a SHA-256 repository gets its own. */
export async function emptyTree(git: GitRun) {
  return (await git(["mktree"], {input: ""})).text.trim();
}
