// The check before a commit: what the commit would add that should not go in unnoticed. Pure functions over text and numbers; Git is read in the adapter. No I/O.
import { bidiIndex, visibleControls } from "./bidi.ts";
export { visibleControls };
import { protectedBranchNames } from "./merge/branches.ts";

/** A file added or changed by a commit that is larger than this many bytes (5 MiB) is reported; the size comes from Git's object, not from reading the file. */
export const LARGE_FILE_BYTES = 5 * 1024 * 1024;

/**
 * One thing found. `secret`: a file name or an added line that looks like a credential (`rule` says which, `line` is the new
 * line number); `large-file`: `size` bytes; `protected-branch`: the commit is made directly on `branch`. A finding never holds the value it matched.
 */
export type Finding =
  | {kind: "secret"; rule: string; path: string; line?: number}
  | {kind: "large-file"; rule: "large-file"; path: string; size: number}
  | {kind: "protected-branch"; rule: "protected-branch"; branch: string}
  /** A direction control (Trojan Source) in a path, or in an added line (`line` is the new line number); the text is never held. */
  | {kind: "hidden-bidi"; rule: "hidden-bidi"; path: string; line?: number}
  /**
   * Part of the change was not looked at for secrets: `count` files past the limit, a file whose diff was cut, a text file
   * that is not UTF-8, or a line over `MAX_SCANNED_LINE` characters (`line` says which).
   */
  | {kind: "unscanned"; rule: "too-many-files"; count: number}
  | {kind: "unscanned"; rule: "diff-truncated" | "not-utf8" | "line-too-long"; path: string; line?: number};
export type FindingKind = Finding["kind"];
export type SecretFinding = Extract<Finding, {kind: "secret"}>;
/** What reading an added line can find: a secret, or that the line was too long to be read. */
export type ScanFinding = SecretFinding | Extract<Finding, {kind: "unscanned"; path: string}> | Extract<Finding, {kind: "hidden-bidi"}>;

/** A line longer than this many characters is not scanned (the known-format patterns are not run on it) and is reported instead. */
export const MAX_SCANNED_LINE = 1_000_000;
/** The findings a result shows; the rest are counted. The confirmation hash covers all of them. */
export const MAX_SHOWN_FINDINGS = 200;

const findingKey = (finding: Finding): string => {
  switch (finding.kind) {
    case "secret": return "s\0" + finding.rule + "\0" + finding.path + "\0" + (finding.line ?? "");
    case "large-file": return "l\0" + finding.path + "\0" + finding.size;
    case "protected-branch": return "b\0" + finding.branch;
    case "hidden-bidi": return "h\0" + finding.path + "\0" + (finding.line ?? "");
    case "unscanned": return finding.rule === "too-many-files" ? "t\0" + finding.count : "u\0" + finding.rule + "\0" + finding.path + "\0" + (finding.line ?? "");
  }
};

/** The findings without repeats, in the order found: one pass, by key. */
export function uniqueFindings(findings: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter(finding => { const key = findingKey(finding); if (seen.has(key)) return false; seen.add(key); return true; });
}

/** The first `max` findings to show and how many were left out. */
export function shownFindings(findings: readonly Finding[], max = MAX_SHOWN_FINDINGS): {findings: Finding[]; omitted: number} {
  return {findings: findings.slice(0, max), omitted: Math.max(0, findings.length - max)};
}

const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The rule of a file whose name alone says it holds a secret, or null. `.env` templates and public keys are fine. */
export function secretFileRule(path: string): string | null {
  const name = baseName(path);
  if (/^\.env(?:\..+)?$/.test(name)) return /^\.env\.(?:example|sample|template)$/.test(name) ? null : "env-file";
  if (/^id_(?:rsa|ed25519|ecdsa)$/.test(name)) return "ssh-key-file";
  if (/\.(?:pem|key|p12|pfx|keystore|jks)$/i.test(name)) return "key-file";
  if (name === "credentials") return "credentials-file";
  if (name === ".netrc") return "netrc-file";
  if (name === "terraform.tfstate") return "terraform-state";
  return null;
}

export function protectedBranchFinding(branch: string | null | undefined): Finding | null {
  return branch && protectedBranchNames.has(branch) ? {kind: "protected-branch", rule: "protected-branch", branch} : null;
}

const tokens: {rule: string; pattern: RegExp}[] = [
  {rule: "private-key", pattern: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/},
  {rule: "aws-access-key", pattern: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/},
  {rule: "github-token", pattern: /\b(?:gh[pos]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/},
  {rule: "gitlab-token", pattern: /\bglpat-[A-Za-z0-9_-]{20,}/},
  {rule: "slack-token", pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/},
  {rule: "stripe-key", pattern: /\bsk_live_[A-Za-z0-9]{16,}/},
  {rule: "google-api-key", pattern: /\bAIza[A-Za-z0-9_-]{35}/},
  {rule: "telegram-bot-token", pattern: /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/},
];
/** Assignments are looked for in the first characters of a line only; known token formats are looked for in all of it. */
const ASSIGNMENT_SCAN = 4096;
const MAX_KEYWORDS = 20;
/** Names with these endings are prose: `password: value` there is a sentence, not a setting. */
const prose = /\.(?:md|markdown|txt|rst|adoc)$/i;
const keyword = /password|passwd|secret|token|api_?key/gi;
// What follows a key word: a name tail (bounded), an optional quote, `:` or `=`, then a quoted value of 9 or more characters or an unquoted one of 12 or more.
const afterKeyword = /([A-Za-z0-9_.-]{0,64})["']?\s*[:=]\s*(?:"([^"\r\n]{9,})"|'([^'\r\n]{9,})'|([A-Za-z0-9_+\/=.@!#%^*~-]{12,}))/y;
const npmToken = /_authToken\s*=\s*(\S+)/;
/** A placeholder is the value as a whole: `MyExamplePassword1` is not one. */
const placeholder = /^(?:changeme|change-me|x{3,}|your[-_ ].*|<.*>|\$\{.*\}|\$[A-Za-z_][A-Za-z0-9_]*|\{\{.*\}\}|process\.env.*|env\..*|examples?|placeholder)$/i;
/** An unquoted value that is only letters, dots and underscores is a name or a property path (`required`, `this.config.password`), not a secret. */
const identifier = /^[A-Za-z_][A-Za-z_.]*$/;
/** Unquoted values that are not secrets: only digits (12 or more, the length rule), a path starting with `/`, or a value starting with `-`. */
const plain = /^(?:\d+|\.{0,2}\/.*|-.*)$/;
/** A Git hash (40 or 64 hex, not mixed case): a key in the shape of one is still a key, unless the name says it holds a hash. */
const hexHash = /^(?:[0-9a-f]{40}|[0-9a-f]{64}|[0-9A-F]{40}|[0-9A-F]{64})$/;
const hashWord = /^(?:sha\d*|hash|digest|checksum|commit|rev)$/;
/** The key word sits in a command-line flag (`--db-password`, `--password-length`). */
const flagBefore = /(?:^|[^A-Za-z0-9_.-])--[A-Za-z0-9_.-]*$/;
/** A flag's value given after a space: `--db-password value` (8 or more characters, not a flag, not a variable). */
const spacedValue = /\s+(?:"([^"\r\n]{8,})"|'([^'\r\n]{8,})'|([A-Za-z0-9_+\/=.@!#%^*~][A-Za-z0-9_+\/=.@!#%^*~-]{7,}))/y;
/** The whole name of a setting around a key word, as segments: `commit_sha`, `rev-hash`, `contentDigest` → commit, sha; rev, hash; content, digest. */
const segments = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_.-]+/).filter(Boolean);
const namesHash = (name: string) => segments(name).some(part => hashWord.test(part));
const looksReal = (value: string) => !placeholder.test(value.trim().replace(/^["']|["']$/g, ""));

function assignmentRule(path: string, text: string): boolean {
  const head = text.length > ASSIGNMENT_SCAN ? text.slice(0, ASSIGNMENT_SCAN) : text;
  keyword.lastIndex = 0;
  for (let count = 0; count < MAX_KEYWORDS; count++) {
    const word = keyword.exec(head);
    if (!word) return false;
    afterKeyword.lastIndex = word.index + word[0].length;
    const value = afterKeyword.exec(head);
    if (!value) {
      // `--db-password value`: the flag ends at the key word and its value follows after a space.
      if (!prose.test(path) && flagBefore.test(head.slice(Math.max(0, word.index - 66), word.index))) {
        spacedValue.lastIndex = word.index + word[0].length;
        const spaced = spacedValue.exec(head);
        const given = spaced && (spaced[1] ?? spaced[2] ?? spaced[3]);
        if (given && looksReal(given) && !identifier.test(given) && !plain.test(given)) return true;
      }
      continue;
    }
    const quoted = value[2] ?? value[3];
    if (quoted !== undefined) { if (looksReal(quoted)) return true; continue; }
    const bare = value[4]!;
    if (prose.test(path) || plain.test(bare) || identifier.test(bare) || !looksReal(bare)) continue;
    const before = head.slice(Math.max(0, word.index - 66), word.index);
    // A flag whose name goes on after the key word (`--password-length`, `--token-file`) holds a setting, not a secret.
    if (flagBefore.test(before) && value[1] !== "") continue;
    if (hexHash.test(bare) && namesHash(/[A-Za-z0-9_.-]*$/.exec(before)![0] + word[0] + value[1])) continue;
    return true;
  }
  return false;
}

function scanLine(path: string, line: number, text: string): ScanFinding[] {
  // Direction controls are looked for in every line, however long: one linear pass, no pattern.
  const bidi: ScanFinding[] = bidiIndex(text) >= 0 ? [{kind: "hidden-bidi", rule: "hidden-bidi", path, line}] : [];
  return [...bidi, ...scanSecrets(path, line, text)];
}

function scanSecrets(path: string, line: number, text: string): ScanFinding[] {
  if (text.length > MAX_SCANNED_LINE) return [{kind: "unscanned", rule: "line-too-long", path, line}];
  const hit = tokens.find(token => token.pattern.test(text));
  if (hit) return [{kind: "secret", rule: hit.rule, path, line}];
  if (baseName(path) === ".npmrc") {
    const value = npmToken.exec(text.length > ASSIGNMENT_SCAN ? text.slice(0, ASSIGNMENT_SCAN) : text)?.[1];
    if (value !== undefined && looksReal(value)) return [{kind: "secret", rule: "npmrc-token", path, line}];
  }
  return assignmentRule(path, text) ? [{kind: "secret", rule: "assignment", path, line}] : [];
}

/** Git's C-style quoting inside double quotes: `\"`, `\\`, `\t`, `\n` and octal bytes (`\320\272`), which together are UTF-8. */
export function unquote(inner: string): string {
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  const simple: Record<string, number> = {t: 9, n: 10, r: 13, a: 7, b: 8, f: 12, v: 11, "\\": 92, "\"": 34};
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i]!;
    if (char !== "\\") { bytes.push(...encoder.encode(String.fromCodePoint(inner.codePointAt(i)!))); if (inner.codePointAt(i)! > 0xffff) i++; continue; }
    const octal = /^[0-3][0-7]{2}/.exec(inner.slice(i + 1, i + 4));
    if (octal) { bytes.push(parseInt(octal[0], 8)); i += 3; }
    else { const next = inner[i + 1] ?? ""; bytes.push(simple[next] ?? next.charCodeAt(0)); i += 1; }
  }
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

/** The path a `+++ ` line names (null for /dev/null). Git quotes an odd path in double quotes and ends a path with a space in it with a tab. */
export function newPath(rest: string): string | null {
  if (rest === "/dev/null") return null;
  const bare = rest.startsWith("\"") && rest.endsWith("\"") && rest.length > 1 ? unquote(rest.slice(1, -1)) : rest.replace(/\t$/, "");
  return bare.startsWith("b/") ? bare.slice(2) : bare;
}

/** The secrets and direction controls in the added lines of a unified diff (`git diff-tree -p`): context and removed lines are not looked at. */
export function scanDiff(diff: string): ScanFinding[] {
  const found: ScanFinding[] = [];
  let path: string | null = null;
  let line = 0;
  let inHunk = false;
  for (const text of diff.split("\n")) {
    if (text.startsWith("diff --git ")) { path = null; inHunk = false; continue; }
    if (!inHunk && text.startsWith("+++ ")) { path = newPath(text.slice(4)); continue; }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk) { line = Number(hunk[1]); inHunk = true; continue; }
    if (!inHunk || path === null) continue;
    if (text.startsWith("+")) { found.push(...scanLine(path, line, text.slice(1))); line += 1; }
    else if (text.startsWith(" ")) line += 1;
  }
  return found;
}

/** The kinds present, once each and in the order found: what the confirmation button names. */
export function checkSummary(findings: readonly Finding[]): FindingKind[] {
  return [...new Set(findings.map(finding => finding.kind))];
}

/** The findings as lines for an agent or a log: kind, path (its controls shown as code points), line, never a value. At most `limit` lines. */
export function describeFindings(findings: readonly Finding[], limit = 20, omitted = 0): string {
  const shown = visibleControls;
  const line = (finding: Finding) => finding.kind === "unscanned"
    ? "unscanned " + finding.rule + (finding.rule === "too-many-files" ? " (" + finding.count + " files not scanned)"
      : " " + shown(finding.path) + (finding.line ? ":" + finding.line : "") + (finding.rule === "diff-truncated" ? " (only the first part was scanned)" : " (not scanned)"))
    : finding.kind === "protected-branch"
    ? "protected-branch " + finding.branch + ": commit on a branch, not on " + finding.branch
    : finding.kind === "hidden-bidi" ? "hidden-bidi " + shown(finding.path) + (finding.line ? ":" + finding.line : " (in the path)")
    : finding.kind === "large-file" ? "large-file " + shown(finding.path) + " (" + finding.size + " bytes)"
    : "secret/" + finding.rule + " " + shown(finding.path) + (finding.line ? ":" + finding.line : "");
  const rows = findings.slice(0, limit).map(line);
  const more = Math.max(0, findings.length - limit) + omitted;
  return rows.join("\n") + (more > 0 ? "\n… and " + more + " more" : "");
}

/** The text the confirmation hash is made of: all the findings (not only the shown ones), the tree and the amend flag. The adapter hashes it. */
export const checkHashInput = (findings: readonly Finding[], tree: string, amend: boolean): string => JSON.stringify([findings, tree, amend]);

/** A path in a finding as an agent may read it: controls as code points, no quote marks. The finding is not changed. */
const cleanFinding = (finding: Finding): Finding => "path" in finding ? {...finding, path: visibleControls(finding.path)} : finding;

/** A check as an agent reads it: the paths of its findings cleaned, the hash and the count left out as they are (the hash is of the findings as found). */
export const agentCheck = <T extends {findings: readonly Finding[]}>(check: T): T => ({...check, findings: check.findings.map(cleanFinding)});
