import { z } from "zod";
import { reviewerName } from "./reviewer-name.ts";
import { reviewerProblem } from "./pulls/capabilities.ts";
import type { Forge } from "./pulls/model.ts";

/** What a new pull request starts from, and why: read locally from the branch and its commits, never from the forge. */
export const pullDefaults = z.object({
  title: z.string(),
  body: z.string(),
  /** The template file the description came from; null when the repository has none. */
  template: z.string().nullable(),
  /** Other template files that were found and not used. */
  otherTemplates: z.array(z.string()),
  /** Issue numbers the branch name or the commit messages point at. */
  closes: z.array(z.object({number: z.number().int().positive(), source: z.enum(["branch", "commit"])})),
  /** `none` where the forge has no closing lines for these numbers (Azure), with the reason. */
  closing: z.enum(["closes", "none"]),
  closingReason: z.string().nullable(),
  basis: z.object({
    title: z.enum(["commit", "branch"]),
    body: z.enum(["template", "commits", "empty"]),
    /** The ref the commits were counted above; null when the base is not known here. */
    base: z.string().nullable(),
    commits: z.number().int().nonnegative(),
    /** Issue numbers found past the twenty that are listed and written as closing lines. */
    moreCloses: z.number().int().nonnegative(),
  }),
});
export type PullDefaults = z.infer<typeof pullDefaults>;

export const TEMPLATE_LIMIT = 64 * 1024;
const TITLE_LIMIT = 220;
const BODY_LIMIT = 8000;
const LISTED_COMMITS = 30;
const CLOSING_LINES = 20;
const COMMIT_BODY_LIMIT = 600;
const typePrefix = /^(?:feature|fix|bugfix|hotfix|chore)\//;
const keyword = "(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)";

const compare = (left: string, right: string) => left < right ? -1 : left > right ? 1 : 0;
const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A branch name as a title: no type prefix, thread or hash suffix, issue number or separators; capital first letter. */
export function branchTitle(branch: string): string {
  const stripped = branch.replace(typePrefix, "")
    .replace(/-thr_[a-z0-9]+(?:-\d+)?$/i, "")
    .replace(/-(?=[0-9a-f]{7,40}$)(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]+$/i, "");
  if (!stripped) return branch.slice(0, TITLE_LIMIT);
  const named = stripped;
  const lead = leadingNumber(named);
  const withoutNumber = lead ? named.slice(lead.length).replace(/^[-_]+/, "") : named;
  const words = (withoutNumber || named).replace(/[-_]+/g, " ").trim();
  return (words ? capitalized(words) : branch).slice(0, TITLE_LIMIT);
}

const unique = (numbers: number[]) => [...new Set(numbers)];

/** The issue number a name starts with (`123-…`, `issue-123`, `gh-123`) and how many characters it takes; a year such as `2024-q4-…` or `2025-01-…` is not one. */
function leadingNumber(name: string): {number: number; length: number} | null {
  const match = /^((?:issue|gh)[-_])?(\d{1,7})(?:[-_]|$)/i.exec(name);
  if (!match) return null;
  const digits = match[2]!;
  const year = !match[1] && digits.length === 4 && Number(digits) >= 1990 && Number(digits) <= 2100 && /^-(?:q\d|\d{2})/i.test(name.slice(digits.length));
  return year ? null : {number: Number(digits), length: (match[1]?.length ?? 0) + digits.length};
}

/** Issue numbers a branch name carries: `123-…`, `issue-123`, `gh-123`, also behind a type prefix. */
export function branchIssues(branch: string): number[] {
  const rest = branch.replace(typePrefix, "");
  const found: number[] = [];
  const leading = leadingNumber(rest);
  if (leading) found.push(leading.number);
  for (const match of rest.matchAll(/(?:^|[-_/])(?:issue|gh)[-_](\d{1,7})(?!\d)/gi)) found.push(Number(match[1]));
  return unique(found);
}

/** Issue numbers commit messages close with `closes`, `fixes` or `resolves` and `#n`. */
export function commitIssues(messages: string[]): number[] {
  const found: number[] = [];
  for (const message of messages) {
    for (const match of message.matchAll(new RegExp("\\b" + keyword + "\\b\\s*:?\\s+#(\\d{1,7})(?!\\d)", "gi"))) found.push(Number(match[1]));
  }
  return unique(found);
}

const closingAt = (number: number) => new RegExp("\\b" + keyword + "\\b\\s*:?\\s+#" + number + "(?!\\d)", "i");
export const hasClosing = (body: string, number: number) => closingAt(number).test(body);
/** Whether the closing statement for `number` is absent, is a line the check box can take out (`on`), or stands inside other text (`inline`) where it cannot. */
export function closingState(body: string, number: number): "off" | "on" | "inline" {
  if (!hasClosing(body, number)) return "off";
  return hasClosing(toggleClosing(body, number, false), number) ? "inline" : "on";
}
const closingLine = (number: number) => new RegExp("^\\s*" + keyword + "\\s*:?\\s+#" + number + "\\s*$", "i");
const anyClosingLine = new RegExp("^\\s*" + keyword + "\\s*:?\\s+#\\d+\\s*$", "i");

/** Adds the `Closes #n` line at the end of the text, or takes the lines that say only that out of it. */
export function toggleClosing(body: string, number: number, on: boolean): string {
  if (!on) return body.split("\n").filter(line => !closingLine(number).test(line)).join("\n").trimEnd();
  if (hasClosing(body, number)) return body;
  const text = body.trimEnd();
  if (!text) return "Closes #" + number;
  const last = text.split("\n").pop() ?? "";
  return text + (anyClosingLine.test(last) ? "\n" : "\n\n") + "Closes #" + number;
}

type Locations = {files: string[]; dir: string | null; preferred?: string};
const githubFiles = [".github/pull_request_template.md", "pull_request_template.md", "docs/pull_request_template.md"];
const locations: Record<Forge, Locations> = {
  github: {files: githubFiles, dir: ".github/PULL_REQUEST_TEMPLATE"},
  gitlab: {files: [], dir: ".gitlab/merge_request_templates", preferred: "Default.md"},
  gitea: {files: [".gitea/pull_request_template.md", ...githubFiles], dir: ".github/PULL_REQUEST_TEMPLATE"},
  azure: {files: [".azuredevops/pull_request_template.md", ".vsts/pull_request_template.md", "docs/pull_request_template.md", "pull_request_template.md"], dir: null},
};

/** The only places a forge's template is looked for: its files by name and one directory of templates. */
export const templateLocations = (forge: Forge): Locations => locations[forge];

/** The template to use among the paths that exist: the first file in the forge's order, else the directory's first (GitLab: Default.md, then by name). */
export function templateChoice(forge: Forge, listed: string[]): {path: string | null; others: string[]} {
  const {files, dir, preferred} = locations[forge];
  const present = new Set(listed);
  const named = files.filter(path => present.has(path));
  const inDir = dir === null ? [] : listed.filter(path => path.startsWith(dir + "/") && /^[^/]+\.md$/.test(path.slice(dir.length + 1))).sort(compare);
  if (preferred && dir !== null) {
    const index = inDir.indexOf(dir + "/" + preferred);
    if (index > 0) inDir.unshift(...inDir.splice(index, 1));
  }
  const found = [...named, ...inDir];
  return {path: found[0] ?? null, others: found.slice(1)};
}

type Commit = {subject: string; body: string};

function listCommits(commits: Commit[], total: number): string {
  const lines: string[] = [];
  for (const commit of commits.slice(0, LISTED_COMMITS)) {
    lines.push("- " + commit.subject.trim());
    const body = commit.body.replace(/\r\n/g, "\n").trim();
    if (!body) continue;
    const cut = body.length > COMMIT_BODY_LIMIT ? body.slice(0, COMMIT_BODY_LIMIT - 1) + "…" : body;
    for (const line of cut.split("\n")) lines.push(line.trim() ? "  " + line.trimEnd() : "");
  }
  const shown = Math.min(commits.length, LISTED_COMMITS);
  if (total > shown) lines.push("…and " + (total - shown) + " more");
  return lines.join("\n");
}

const azureReason = "Azure DevOps links work items with AB#n, a different thing from an issue number; no closing lines are added.";

/** The title, description and closing lines of a new pull request from what the branch holds. `total` counts all commits above the base; `commits` may hold fewer. */
export function buildPullDefaults(input: {forge: Forge; branch: string; total: number; commits: Commit[]; template: {path: string; text: string} | null;
  others: string[]; base: string | null;
  /** Messages of further commits that are looked at for issue numbers only (the newest ones of a long branch). */
  scanned?: Commit[]}): PullDefaults {
  const {forge, branch, total, commits, template, others, base, scanned = []} = input;
  const single = total === 1 ? commits[0]?.subject.trim() : "";
  const title = single ? single.slice(0, TITLE_LIMIT) : branchTitle(branch);
  const templateText = template?.text.replace(/\r\n/g, "\n").trimEnd() ?? "";
  const usable = template !== null && templateText.trim() !== "";
  const listed = usable ? "" : listCommits(commits, total);
  const text = usable ? templateText : listed;
  const found: PullDefaults["closes"] = [
    ...branchIssues(branch).map(number => ({number, source: "branch" as const})),
    ...commitIssues([...commits, ...scanned].map(commit => commit.subject + "\n" + commit.body)).map(number => ({number, source: "commit" as const})),
  ].filter((row, index, all) => all.findIndex(other => other.number === row.number) === index);
  const closing = forge === "azure" ? "none" as const : "closes" as const;
  // Twenty numbers at most are offered and written; the rest are counted in the basis, not put in the text.
  const moreCloses = Math.max(0, found.length - CLOSING_LINES);
  found.length = Math.min(found.length, CLOSING_LINES);
  const lines = closing === "none" ? [] : found.filter(row => !hasClosing(text, row.number)).map(row => "Closes #" + row.number);
  const tail = lines.join("\n");
  const room = BODY_LIMIT - (tail ? tail.length + 2 : 0);
  const note = "\n\n…(truncated)";
  const head = text.length > room ? text.slice(0, Math.max(0, room - note.length)) + note : text;
  return {
    title, body: head && tail ? head + "\n\n" + tail : head || tail,
    template: usable && template ? template.path : null, otherTemplates: others,
    closes: found, closing, closingReason: closing === "none" ? azureReason : null,
    basis: {title: single ? "commit" : "branch", body: usable ? "template" : listed ? "commits" : "empty", base, commits: total, moreCloses},
  };
}

/** The reviewers typed in the form: names once each (case aside), those the name rule refuses, and whether the forge cannot take them. */
export function parseReviewers(forge: Forge, text: string): {names: string[]; invalid: string[]; tooMany: boolean; problem: "azure-id" | null} {
  const typed = text.split(",").map(name => name.trim()).filter(Boolean)
    .filter((name, index, all) => all.findIndex(other => other.toLowerCase() === name.toLowerCase()) === index);
  const invalid = typed.filter(name => !reviewerName.safeParse(name).success);
  const names = typed.filter(name => !invalid.includes(name));
  return {names, invalid, tooMany: names.length > 10, problem: reviewerProblem(forge, names)};
}
