// History and blame of one file: the shapes, the checks of a path and of untrusted text, and the parsing of Git's output. No I/O.
import { z } from "zod";
import { visibleControls } from "../bidi.ts";

/** Most entries one page of a file's history holds, and how deep a page may start (each page walks the history up to it). */
export const fileHistoryLimit = 100;
export const fileHistoryDepth = 10_000;
/** A file past either limit is not blamed. */
export const blameLimits = {bytes: 2 * 1024 * 1024, lines: 20_000, /** Runs of lines an answer carries: a blame of 20,000 lines by as many commits would be 8 MB of JSON. */ runs: 4000, /** The most a blame answer weighs as JSON: runs are dropped from its end until it fits. */ answerBytes: 1_000_000};
/** Runs of lines in one answer to an agent. */
export const agentRuns = 150;

const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

/**
 * Why `path` cannot be read as a file of the repository, or null when it can: a plain, relative, `/`-separated path with no
 * empty, `.`, `..` or `.git` part, no backslash and no control, format or line-separator character (a newline, NUL, bidi mark).
 */
export function filePathProblem(path: string): "empty" | "long" | "absolute" | "backslash" | "control" | "part" | null {
  if (!path) return "empty";
  if (path.length > 4096) return "long";
  if (path.startsWith("/")) return "absolute";
  if (path.includes("\\")) return "backslash";
  if (HIDDEN.test(path)) return "control";
  return path.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git") ? "part" : null;
}

/** Untrusted text (a subject, a name, a path) as it is shown: made visible, without quote marks, at most `max` characters. */
export function cleanName(text: string, max: number): string {
  // Linear and bounded: only the head that can survive the cut is cleaned (a control becomes up to 7 characters).
  const cleaned = visibleControls(text.slice(0, max * 8));
  const points = Array.from(cleaned);
  return points.length > max ? points.slice(0, max - 1).join("") + "…" : cleaned;
}

export const fileStatus = z.enum(["added", "modified", "deleted", "renamed", "copied", "type-changed", "unknown"]);
const hash = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);
export const fileHistoryEntry = z.object({
  hash, short: z.string().max(12), parents: z.array(hash).max(16),
  authorName: z.string().max(200), authorEmail: z.string().max(254), date: z.string().max(40), subject: z.string().max(200),
  status: fileStatus,
  /** The file's name in this commit, as shown (cleaned). */
  path: z.string().max(4096),
  /** True when `path` is exactly the file's name and a plain path: only then may it be handed to a patch read. */
  exact: z.boolean(),
  /** The name before a rename or copy, as shown. */
  previousPath: z.string().max(4096).optional(),
});
export type FileHistoryEntry = z.infer<typeof fileHistoryEntry>;
export const fileHistoryPage = z.object({
  path: z.string().max(4096),
  /** The commit the history was read from; null when the repository has no commit yet. */
  revision: hash.nullable(),
  entries: z.array(fileHistoryEntry).max(fileHistoryLimit),
  offset: z.number().int().nonnegative(),
  more: z.boolean(),
  /** Git's output hit the size cap: the entries are the complete ones before it and `more` is true. */
  truncated: z.boolean(),
});
export type FileHistoryPage = z.infer<typeof fileHistoryPage>;

/** A commit of a blame as the answer shows it: no address; the path only where the file had another name then. */
export const blameCommit = z.object({
  short: z.string().max(12), authorName: z.string().max(100), date: z.string().max(40), subject: z.string().max(200), path: z.string().max(200).optional(),
});
export const blameRange = z.object({hash, line: z.number().int().positive(), lines: z.number().int().positive(), origLine: z.number().int().positive()});
export const fileBlame = z.object({
  path: z.string().max(4096), revision: hash,
  /** Runs of consecutive lines of one commit, in file order. Line text is never part of the answer. */
  ranges: z.array(blameRange).max(blameLimits.lines),
  commits: z.record(hash, blameCommit),
  /** All the lines of the file; `ranges` may cover fewer when `truncated`. */
  lines: z.number().int().nonnegative(),
  /** The file has more runs than an answer carries (`blameLimits.runs`): `ranges` are the first ones, `commits` only theirs. */
  truncated: z.boolean(),
});
export type FileBlame = z.infer<typeof fileBlame>;
/** A commit as `parseBlame` reads it, before the answer is shaped. */
export type ParsedCommit = {short: string; authorName: string; authorEmail: string; date: string; subject: string; path: string};
export type ParsedBlame = {path: string; revision: string; ranges: FileBlame["ranges"]; commits: Record<string, ParsedCommit>; lines: number};

/** One record per commit: six NUL-terminated fields, then `-z`'s own terminator, then the `--name-status` entry. */
export const fileLogFormat = ["%H", "%P", "%an", "%ae", "%aI", "%s"].join("%x00") + "%x00";
const codes: Record<string, z.infer<typeof fileStatus>> = {A: "added", M: "modified", D: "deleted", R: "renamed", C: "copied", T: "type-changed"};
const hashes = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * `log --follow -z --name-status -M --format=<fileLogFormat>` read by position (a subject cannot forge a record: the fields come in a
 * fixed order and a status token is the only one that starts with a newline). A cut output loses its last, unfinished record.
 */
export function parseFileLog(raw: string, options: {path: string; limit: number; truncated: boolean}): Pick<FileHistoryPage, "entries" | "more" | "truncated"> {
  const tokens = raw.split("\0");
  const entries: FileHistoryEntry[] = [];
  let current = options.path;
  for (let at = 0; at + 6 < tokens.length && hashes.test(tokens[at]); ) {
    const [commit, parents, name, email, date, subject] = tokens.slice(at, at + 6);
    at += 7;
    let status: FileHistoryEntry["status"] = "unknown", path = current, previous: string | undefined;
    if (tokens[at]?.startsWith("\n")) {
      const code = tokens[at].slice(1);
      status = codes[code[0]] ?? "unknown";
      if (/^[RC]/.test(code)) { previous = tokens[at + 1]; path = tokens[at + 2] ?? current; at += 3; }
      else { path = tokens[at + 1] ?? current; at += 2; }
      current = status === "renamed" ? previous ?? current : path;
    }
    entries.push({
      hash: commit, short: commit.slice(0, 7), parents: parents.split(" ").filter(part => hashes.test(part)),
      authorName: cleanName(name, 200), authorEmail: cleanName(email, 254), date: cleanName(date, 40), subject: cleanName(subject, 200),
      // A plain path is shown as it is (a quote mark is part of the name); any other is made visible and is not offered to a patch read.
      status, path: filePathProblem(path) === null ? path : cleanName(path, 4096), exact: filePathProblem(path) === null,
      ...(previous !== undefined ? {previousPath: cleanName(previous, 4096)} : {}),
    });
  }
  if (options.truncated) entries.pop();
  // A cut that left no whole record (one subject past the cap) has nothing to continue from: it is the end, marked cut.
  const more = entries.length > options.limit || (options.truncated && entries.length > 0);
  return {entries: entries.slice(0, options.limit), more, truncated: options.truncated};
}

const shownPath = (path: string) => filePathProblem(path) === null ? path : cleanName(path, 4096);
const group = /^((?:[0-9a-f]{40}|[0-9a-f]{64})) (\d+) (\d+)(?: \d+)?$/;
function isoDate(seconds: string | undefined, zone: string | undefined) {
  const time = Number(seconds), tz = /^([+-])(\d{2})(\d{2})$/.exec(zone ?? "");
  if (!Number.isFinite(time) || !tz) return "";
  const offset = (tz[1] === "-" ? -1 : 1) * (Number(tz[2]) * 60 + Number(tz[3]));
  return new Date((time + offset * 60) * 1000).toISOString().slice(0, 19) + tz[1] + tz[2] + ":" + tz[3];
}

const simple: Record<string, string> = {a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", '"': '"', "\\": "\\"};
/** A name as Git prints it in `--porcelain` headers: in double quotes with C escapes (`\"`, `\\`, `\t`, `\n`, octal bytes) when it holds a quote, a backslash or a control character. */
export function unquoteC(name: string): string {
  if (name.length < 2 || !name.startsWith('"') || !name.endsWith('"')) return name;
  const encoder = new TextEncoder();
  const bytes: number[] = [];
  const body = name.slice(1, -1);
  for (let at = 0; at < body.length; at++) {
    const char = body[at]!;
    const octal = char === "\\" ? /^[0-7]{3}/.exec(body.slice(at + 1)) : null;
    if (octal) { bytes.push(parseInt(octal[0], 8)); at += 3; }
    else if (char === "\\" && body[at + 1] !== undefined) { bytes.push(...encoder.encode(simple[body[at + 1]!] ?? body[at + 1]!)); at += 1; }
    else bytes.push(...encoder.encode(char));
  }
  return new TextDecoder("utf-8").decode(Uint8Array.from(bytes));
}

/** `blame --porcelain` as runs of lines per commit with each commit's data; the lines' own text is dropped. */
export function parseBlame(raw: string): Pick<ParsedBlame, "ranges" | "commits" | "lines"> {
  const ranges: FileBlame["ranges"] = [];
  const meta: Record<string, Record<string, string>> = {};
  let current: string | null = null, lines = 0;
  for (const line of raw.split("\n")) {
    if (line.startsWith("\t")) continue;
    const found = group.exec(line);
    if (found) {
      current = found[1];
      meta[current] ??= {};
      const at = Number(found[3]), orig = Number(found[2]), last = ranges[ranges.length - 1];
      if (last && last.hash === current && last.line + last.lines === at && last.origLine + last.lines === orig) last.lines += 1;
      else ranges.push({hash: current, line: at, lines: 1, origLine: orig});
      lines += 1;
    } else if (current && line) {
      const space = line.indexOf(" ");
      if (space > 0) meta[current][line.slice(0, space)] = line.slice(space + 1);
    }
  }
  const commits: ParsedBlame["commits"] = {};
  for (const [commit, values] of Object.entries(meta)) {
    commits[commit] = {
      short: commit.slice(0, 7), authorName: cleanName(values.author ?? "", 200), authorEmail: cleanName((values["author-mail"] ?? "").replace(/^<|>$/g, ""), 254),
      date: isoDate(values["author-time"], values["author-tz"]), subject: cleanName(values.summary ?? "", 200), path: shownPath(unquoteC(values.filename ?? "")),
    };
  }
  return {ranges, commits, lines};
}

/** A revision a read takes: `HEAD` or a full hash (a name is not taken: it can move or be an option-like text). */
export const fileRevision = z.string().regex(/^(?:HEAD|[0-9a-f]{40}|[0-9a-f]{64})$/);
export const filePathSchema = z.string().min(1).max(4096).refine(value => filePathProblem(value) === null);

/** A name as shown in a short field: a plain path as it is, any other made visible; at most `max` characters. */
const shortPath = (path: string, max: number) => filePathProblem(path) === null && path.length <= max ? path : cleanName(path, max);
const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/**
 * The answer of the interface: the first `blameLimits.runs` runs and only their commits, shaped (no address, name cut at 100 characters, a path of
 * at most 200 only where it differs from the file's), and cut further from the end until its JSON is at most `blameLimits.answerBytes`.
 * `truncated` says runs were left out.
 */
export function limitBlame(blame: ParsedBlame): FileBlame {
  const build = (count: number): FileBlame => {
    const ranges = blame.ranges.slice(0, count);
    const commits: FileBlame["commits"] = {};
    for (const {hash} of ranges) {
      const commit = blame.commits[hash];
      if (!commit || commits[hash]) continue;
      commits[hash] = {short: commit.short, authorName: cleanName(commit.authorName, 100), date: commit.date, subject: commit.subject,
        ...(commit.path !== blame.path ? {path: shortPath(commit.path, 200)} : {})};
    }
    return {path: blame.path, revision: blame.revision, ranges, commits, lines: blame.lines, truncated: count < blame.ranges.length};
  };
  let count = Math.min(blame.ranges.length, blameLimits.runs);
  let answer = build(count);
  let weight = bytesOf(answer);
  // Aim a little under the ceiling from the weight of the whole, then step down while it still does not fit.
  if (weight > blameLimits.answerBytes) count = Math.max(1, Math.floor(count * blameLimits.answerBytes / weight * 0.95));
  while (weight > blameLimits.answerBytes && count >= 1) {
    answer = build(count);
    weight = bytesOf(answer);
    if (weight > blameLimits.answerBytes) { if (count === 1) break; count = Math.max(1, Math.floor(count * 0.9)); }
  }
  return answer;
}

/**
 * One answer to an agent: `agentRuns` (150) runs from `offset`, the commits of those runs only (name cut at 100 characters, no address, a path of 100
 * characters at most and only when it differs from the file's), and where the next call starts. At most about 300 KB, whatever the file's history.
 */
export function agentBlamePage(blame: FileBlame, offset: number) {
  const ranges = blame.ranges.slice(offset, offset + agentRuns);
  const commits: Record<string, {short: string; authorName: string; date: string; subject: string; path?: string}> = {};
  for (const {hash} of ranges) {
    const commit = blame.commits[hash];
    if (!commit || commits[hash]) continue;
    commits[hash] = {short: commit.short, authorName: commit.authorName, date: commit.date, subject: commit.subject,
      ...(commit.path !== undefined ? {path: shortPath(commit.path, 100)} : {})};
  }
  return {path: blame.path, revision: blame.revision, lines: blame.lines, truncated: blame.truncated, ranges, commits,
    nextRangeOffset: offset + agentRuns < blame.ranges.length ? offset + agentRuns : null};
}

/** The revision a file read takes for a commit shown in a card: its full hash; none (HEAD) when there is no commit or it is not one. */
export function fileRevisionOf(hash: string | null | undefined): string | undefined {
  return hash && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(hash) ? hash : undefined;
}
