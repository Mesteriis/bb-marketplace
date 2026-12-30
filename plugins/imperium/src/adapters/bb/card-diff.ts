import type { ScopeFile } from "../../core/domain/card-scope.ts";
import { codeTest, pathSkip } from "../../core/quality/code-files.ts";
import { chunked, listed, refuse, written, type Git } from "./request-branch-git.ts";

const CARD_DIFF_OPTIONS = ["-z", "-M90%", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none"] as const;
const LOCK = /^(?:package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|go\.sum|uv\.lock|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|Podfile\.lock|Package\.resolved)$/i;
type Part = { readonly args: readonly string[]; readonly base: string; readonly head: string };

type DiffName = { readonly path: string; readonly previous: string | null; readonly link: boolean };

function names(fields: string[]): DiffName[] {
  const result: DiffName[] = [];
  for (let at = 0; at < fields.length;) {
    const header = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([ADMRCT]\d*)$/.exec(fields[at++]!);
    if (!header) refuse("git_failed");
    const moved = /^[RC]/.test(header[3]!);
    const previous = moved ? fields[at++] : null;
    const path = fields[at++];
    if (path === undefined || previous === undefined) refuse("git_failed");
    result.push({ path, previous, link: header[1] === "120000" || header[2] === "120000" });
  }
  return result;
}

function stats(fields: string[]): Map<string, number | null> {
  const result = new Map<string, number | null>();
  for (let at = 0; at < fields.length;) {
    const entry = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(fields[at++]!);
    if (!entry) refuse("git_failed");
    const path = entry[3] || fields[++at];
    if (!entry[3]) at++;
    if (path === undefined) refuse("git_failed");
    result.set(path, entry[1] === "-" || entry[2] === "-" ? null : Number(entry[1]) + Number(entry[2]));
  }
  return result;
}

function fileKind(name: DiffName, lines: number | null): ScopeFile["kind"] {
  if (name.link) return "link";
  if (LOCK.test(name.path.split("/").at(-1)!)) return "lock";
  if (lines === null) return "binary";
  if (pathSkip(name.path) === "generated") return "generated";
  return codeTest(name.path) ? "test" : "source";
}

async function generatedHeaders(git: Git, head: string, paths: readonly string[]): Promise<Set<string>> {
  const matches = await chunked(paths, async (chunk) => {
    const response = await git(["--literal-pathspecs", "grep", "-I", "-n", "-z", "-m", "1",
      "-e", "Code generated", "-e", "@generated", head, "--", ...chunk]);
    if (response.code !== 0) return [];
    const markers = /([^\0]+)\0(\d+)\0[^\n]*\n/g;
    return [...response.stdout.matchAll(markers)].flatMap(([, path, line]) =>
      path?.startsWith(head + ":") && Number(line) <= 5 ? [path.slice(head.length + 1)] : []);
  });
  return new Set(matches);
}

async function filesOf(git: Git, part: Part): Promise<ScopeFile[]> {
  const [command, ...range] = part.args;
  const [raw, counts] = await Promise.all([
    listed(git, [command!, "--raw", ...CARD_DIFF_OPTIONS, ...range, "--"]),
    listed(git, [command!, "--numstat", ...CARD_DIFF_OPTIONS, ...range, "--"]),
  ]);
  const byPath = stats(counts);
  const files = names(raw).map((name) => {
    if (!byPath.has(name.path)) refuse("git_failed");
    const lines = byPath.get(name.path)!;
    const kind = fileKind(name, lines);
    return { path: name.path, previous: name.previous, kind, lines: kind === "source" || kind === "test" ? lines : null };
  });
  const text = files.filter(({ kind }) => kind === "source" || kind === "test");
  const [before, after] = await Promise.all([
    generatedHeaders(git, part.base, text.map(({ path, previous }) => previous ?? path)),
    generatedHeaders(git, part.head, text.map(({ path }) => path)),
  ]);
  return files.map((file) => before.has(file.previous ?? file.path) || after.has(file.path)
    ? { ...file, kind: "generated", lines: null } : file);
}

const range = (base: string, head: string): Part => ({ args: ["diff", base, head], base, head });

/** У слияния ветки заявки считаем только ручное разрешение, у обычных коммитов — свою разницу. */
async function conflictParts(git: Git, request: string, inherited: string, head: string): Promise<Part[]> {
  const result = await git(["log", "--first-parent", "--merges", "--format=%H %P", `${inherited}..${head}`]);
  if (result.code !== 0) refuse("git_failed");
  const parts: Part[] = [];
  let previous = inherited;
  for (const entry of result.stdout.trim().split("\n").filter(Boolean).reverse()) {
    const pair = /^(\w+) (\w+) (\w+)$/.exec(entry);
    if (!pair) continue;
    const [, merge, parent, joined] = pair as RegExpExecArray & [string, string, string, string];
    const foreign = await git(["merge-base", "--is-ancestor", joined, request]);
    if (foreign.code !== 0 && foreign.code !== 1) refuse("git_failed");
    if (foreign.code === 1) continue;
    if (previous !== parent) parts.push(range(previous, parent));
    parts.push({ args: ["show", "--format=", "--remerge-diff", merge], base: parent, head: merge });
    previous = merge;
  }
  if (previous !== head) parts.push(range(previous, head));
  return parts;
}

function combine(files: readonly ScopeFile[]): ScopeFile[] {
  const found = new Map<string, ScopeFile>();
  for (const file of files) {
    const key = JSON.stringify([file.path, file.previous]);
    const previous = found.get(key);
    found.set(key, previous ? {
      ...file, previous: previous.previous ?? file.previous,
      lines: file.lines === null || previous.lines === null ? null : file.lines + previous.lines,
    } : file);
  }
  return [...found.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

export async function cardDiff(git: Git, request: string, head: string, inherited?: string): Promise<ScopeFile[]> {
  const parts = inherited === undefined ? [range(await written(git(["merge-base", request, head])), head)]
    : await conflictParts(git, request, inherited, head);
  const files: ScopeFile[] = [];
  for (const part of parts) files.push(...await filesOf(git, part));
  return combine(files);
}
