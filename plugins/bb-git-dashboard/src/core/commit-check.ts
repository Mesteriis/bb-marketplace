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
  | {kind: "protected-branch"; rule: "protected-branch"; branch: string};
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
const assignment = /[A-Za-z0-9_.-]*(?:password|passwd|secret|token|api_?key)[A-Za-z0-9_.-]*["']?\s*[:=]\s*["']([^"'\r\n]{9,})["']/i;
const npmToken = /_authToken\s*=\s*(\S+)/;
const placeholder = /^(?:changeme|change-me|x{3,}|your[-_ ]|<.*>|\$\{.*\}|\$[A-Za-z_]|\{\{.*\}\}|process\.env|env\.)|example|placeholder/i;
const looksReal = (value: string) => !placeholder.test(value.trim());

function scanLine(path: string, line: number, text: string): SecretFinding[] {
  const hit = tokens.find(token => token.pattern.test(text));
  if (hit) return [{kind: "secret", rule: hit.rule, path, line}];
  if (baseName(path) === ".npmrc") {
    const value = npmToken.exec(text)?.[1];
    if (value !== undefined && looksReal(value)) return [{kind: "secret", rule: "npmrc-token", path, line}];
  }
  const value = assignment.exec(text)?.[1];
  return value !== undefined && looksReal(value) ? [{kind: "secret", rule: "assignment", path, line}] : [];
}

/** The path a `+++ ` line names (null for /dev/null); Git quotes a path with odd characters in double quotes. */
function newPath(rest: string): string | null {
  if (rest === "/dev/null") return null;
  const bare = rest.startsWith("\"") && rest.endsWith("\"") ? rest.slice(1, -1).replace(/\\(.)/g, "$1") : rest;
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
  const line = (finding: Finding) => finding.kind === "protected-branch"
    ? "protected-branch " + finding.branch + ": commit on a branch, not on " + finding.branch
    : finding.kind === "large-file" ? "large-file " + finding.path + " (" + finding.size + " bytes)"
    : "secret/" + finding.rule + " " + finding.path + (finding.line ? ":" + finding.line : "");
  const rows = findings.slice(0, limit).map(line);
  return rows.join("\n") + (findings.length > limit ? "\n… and " + (findings.length - limit) + " more" : "");
}
