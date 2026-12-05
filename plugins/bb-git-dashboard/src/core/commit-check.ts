// The check before a commit: what the commit would add that should not go in unnoticed. Pure functions over text and numbers; Git is read in the adapter. No I/O.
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
  /** Part of the change was not looked at for secrets: `count` files past the limit, or the one file whose diff was cut. */
  | {kind: "unscanned"; rule: "too-many-files"; count: number}
  | {kind: "unscanned"; rule: "diff-truncated"; path: string};
export type FindingKind = Finding["kind"];
export type SecretFinding = Extract<Finding, {kind: "secret"}>;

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
const afterKeyword = /[A-Za-z0-9_.-]{0,64}["']?\s*[:=]\s*(?:"([^"\r\n]{9,})"|'([^'\r\n]{9,})'|([A-Za-z0-9_+\/=.@!#%^*~-]{12,}))/y;
const npmToken = /_authToken\s*=\s*(\S+)/;
/** A placeholder is the value as a whole: `MyExamplePassword1` is not one. */
const placeholder = /^(?:changeme|change-me|x{3,}|your[-_ ].*|<.*>|\$\{.*\}|\$[A-Za-z_][A-Za-z0-9_]*|\{\{.*\}\}|process\.env.*|env\..*|examples?|placeholder)$/i;
/** An unquoted value that is only letters, dots and underscores is a name or a property path (`required`, `this.config.password`), not a secret. */
const identifier = /^[A-Za-z_][A-Za-z_.]*$/;
const looksReal = (value: string) => !placeholder.test(value.trim().replace(/^["']|["']$/g, ""));

function assignmentRule(path: string, text: string): boolean {
  const head = text.length > ASSIGNMENT_SCAN ? text.slice(0, ASSIGNMENT_SCAN) : text;
  keyword.lastIndex = 0;
  for (let count = 0; count < MAX_KEYWORDS; count++) {
    const word = keyword.exec(head);
    if (!word) return false;
    afterKeyword.lastIndex = word.index + word[0].length;
    const value = afterKeyword.exec(head);
    if (!value) continue;
    const quoted = value[1] ?? value[2];
    if (quoted !== undefined) { if (looksReal(quoted)) return true; continue; }
    const bare = value[3]!;
    if (!prose.test(path) && !identifier.test(bare) && looksReal(bare)) return true;
  }
  return false;
}

function scanLine(path: string, line: number, text: string): SecretFinding[] {
  const hit = tokens.find(token => token.pattern.test(text));
  if (hit) return [{kind: "secret", rule: hit.rule, path, line}];
  if (baseName(path) === ".npmrc") {
    const value = npmToken.exec(text.length > ASSIGNMENT_SCAN ? text.slice(0, ASSIGNMENT_SCAN) : text)?.[1];
    if (value !== undefined && looksReal(value)) return [{kind: "secret", rule: "npmrc-token", path, line}];
  }
  return assignmentRule(path, text) ? [{kind: "secret", rule: "assignment", path, line}] : [];
}

/** Git's C-style quoting inside double quotes: `\"`, `\\`, `\t`, `\n` and octal bytes (`\320\272`), which together are UTF-8. */
function unquote(inner: string): string {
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
function newPath(rest: string): string | null {
  if (rest === "/dev/null") return null;
  const bare = rest.startsWith("\"") && rest.endsWith("\"") && rest.length > 1 ? unquote(rest.slice(1, -1)) : rest.replace(/\t$/, "");
  return bare.startsWith("b/") ? bare.slice(2) : bare;
}

/** The secrets in the added lines of a unified diff (`git diff-tree -p`): context and removed lines are not looked at. */
export function scanDiff(diff: string): SecretFinding[] {
  const found: SecretFinding[] = [];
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

/** The findings as lines for an agent or a log: kind, path, line, never a value. At most `limit` lines. */
export function describeFindings(findings: readonly Finding[], limit = 20): string {
  const line = (finding: Finding) => finding.kind === "unscanned"
    ? "unscanned " + finding.rule + (finding.rule === "too-many-files" ? " (" + finding.count + " files not scanned)" : " " + finding.path + " (only the first part was scanned)")
    : finding.kind === "protected-branch"
    ? "protected-branch " + finding.branch + ": commit on a branch, not on " + finding.branch
    : finding.kind === "large-file" ? "large-file " + finding.path + " (" + finding.size + " bytes)"
    : "secret/" + finding.rule + " " + finding.path + (finding.line ? ":" + finding.line : "");
  const rows = findings.slice(0, limit).map(line);
  return rows.join("\n") + (findings.length > limit ? "\n… and " + (findings.length - limit) + " more" : "");
}
