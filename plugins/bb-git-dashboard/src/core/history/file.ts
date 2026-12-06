// History and blame of one file: the shapes, the checks of a path and of untrusted text, and the parsing of Git's output. No I/O.
import { z } from "zod";
import { visibleControls } from "../bidi.ts";

/** Most entries one page of a file's history holds, and how deep a page may start (each page walks the history up to it). */
export const fileHistoryLimit = 100;
export const fileHistoryDepth = 10_000;
/** A file past either limit is not blamed. */
export const blameLimits = {bytes: 2 * 1024 * 1024, lines: 20_000};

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

export const blameCommit = z.object({
  short: z.string().max(12), authorName: z.string().max(200), authorEmail: z.string().max(254), date: z.string().max(40), subject: z.string().max(200),
  path: z.string().max(4096),
});
export const blameRange = z.object({hash, line: z.number().int().positive(), lines: z.number().int().positive(), origLine: z.number().int().positive()});
export const fileBlame = z.object({
  path: z.string().max(4096), revision: hash,
  /** Runs of consecutive lines of one commit, in file order. Line text is never part of the answer. */
  ranges: z.array(blameRange).max(blameLimits.lines),
  commits: z.record(hash, blameCommit),
  lines: z.number().int().nonnegative(),
});
export type FileBlame = z.infer<typeof fileBlame>;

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
      status, path: cleanName(path, 4096), exact: filePathProblem(path) === null && cleanName(path, 4096) === path,
      ...(previous !== undefined ? {previousPath: cleanName(previous, 4096)} : {}),
    });
  }
  if (options.truncated) entries.pop();
  return {entries: entries.slice(0, options.limit), more: options.truncated || entries.length > options.limit, truncated: options.truncated};
}

const group = /^((?:[0-9a-f]{40}|[0-9a-f]{64})) (\d+) (\d+)(?: \d+)?$/;
function isoDate(seconds: string | undefined, zone: string | undefined) {
  const time = Number(seconds), tz = /^([+-])(\d{2})(\d{2})$/.exec(zone ?? "");
  if (!Number.isFinite(time) || !tz) return "";
  const offset = (tz[1] === "-" ? -1 : 1) * (Number(tz[2]) * 60 + Number(tz[3]));
  return new Date((time + offset * 60) * 1000).toISOString().slice(0, 19) + tz[1] + tz[2] + ":" + tz[3];
}

/** `blame --porcelain` as runs of lines per commit with each commit's data; the lines' own text is dropped. */
export function parseBlame(raw: string): Pick<FileBlame, "ranges" | "commits" | "lines"> {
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
  const commits: FileBlame["commits"] = {};
  for (const [commit, values] of Object.entries(meta)) {
    commits[commit] = {
      short: commit.slice(0, 7), authorName: cleanName(values.author ?? "", 200), authorEmail: cleanName((values["author-mail"] ?? "").replace(/^<|>$/g, ""), 254),
      date: isoDate(values["author-time"], values["author-tz"]), subject: cleanName(values.summary ?? "", 200), path: cleanName(values.filename ?? "", 4096),
    };
  }
  return {ranges, commits, lines};
}

/** A revision a read takes: `HEAD` or a full hash (a name is not taken: it can move or be an option-like text). */
export const fileRevision = z.string().regex(/^(?:HEAD|[0-9a-f]{40}|[0-9a-f]{64})$/);
export const filePathSchema = z.string().min(1).max(4096).refine(value => filePathProblem(value) === null);
