import { z } from "zod";
import { focusedFileEdges, MAX_OVERLAY_PATHS, touchesFile, type FileFocus, type Users } from "../../core/domain/code-graph.ts";
import type { MapPart } from "../../core/domain/introduction-map.ts";
import { isTestFile } from "../../core/domain/test-files.ts";
import type { FileEdge } from "../../core/ports/code-graph.ts";
import type { SqlReader } from "../../core/storage/sql-port.ts";

export const PARAMETERS = z.strictObject({
  ask: z.enum(["depends_on", "used_by", "callers", "calls", "impact", "path"]),
  target: z.string().min(1).max(1024),
  to: z.string().min(1).max(1024).optional(),
  depth: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
});

type Input = z.output<typeof PARAMETERS>;
export type Depth = 1 | 2 | 3;
type Location = { readonly hostId: string; readonly path: string };
type Workspace = Location & { readonly id: string; readonly projectId: string; readonly heldBy: string | null;
  readonly status: string; readonly managed: boolean; readonly isWorktree: boolean; readonly workspaceProvisionType: string | null };
export type GraphScope = { readonly projectId: string; readonly bbProjectId: string; readonly campaign?: string; readonly hostId?: string | null };
export type GraphRoute = { readonly id: string; readonly rev: number; readonly bbProjectId: string };
type Attached = { readonly builder: string; readonly commit?: string; readonly stale?: boolean; readonly failure?: string };
type SavedEdge = FileEdge & { readonly commit?: string; readonly stale?: boolean };
type SavedFiles = Attached & { readonly edges?: readonly SavedEdge[] };
export type GraphSnapshot = {
  readonly bindingId?: string | null;
  readonly sourceKey?: string | null;
  files?: SavedFiles;
  copyFiles?: string | null;
  symbols?: Attached;
};

export type SymbolHit = { readonly symbol: string; readonly file: string; readonly line?: number };
type MachineAsk = { kind: "files"; changedPaths?: readonly string[] } | { kind: "callers" | "calls"; symbol: string }
  | { kind: "affected"; symbol: string; depth: Depth } | { kind: "path"; from: string; to: string };
export type CodeGraphQuery = { readonly builder: string; readonly ask: MachineAsk }
  & ({ readonly projectId: string } | { readonly cardPath: string } | { readonly repository: string; readonly commit: string });
export type CodeGraphAnswer = { ok: false; code: string }
  | { ok: true; files: readonly FileEdge[]; hidden?: number; commit?: string }
  | { ok: true; symbols: readonly SymbolHit[]; hidden: number; commit?: string };

export interface CodeGraphToolPorts {
  readonly read: (reader: SqlReader, projectId: string, route: GraphRoute) => GraphSnapshot;
  readonly refresh?: (route: GraphRoute, signal: AbortSignal) => Promise<void>;
  readonly query: (hostId: string, request: CodeGraphQuery, signal: AbortSignal) => Promise<CodeGraphAnswer>;
  readonly fileUsers: (edges: readonly FileEdge[], path: string, depth: Depth) => Users;
  readonly source: (projectId: string, signal: AbortSignal) => Promise<Location | undefined>;
  readonly workspace: (threadId: string, environmentId: string, signal: AbortSignal) => Promise<Workspace | undefined>;
  readonly changed: (scope: GraphScope, source: Location, copy: Location, commit: string, signal: AbortSignal) => Promise<readonly string[] | undefined>;
  readonly schemeBasis?: (scope: GraphScope, source: Location, copy: Location, signal: AbortSignal) =>
    Promise<{ readonly base: string; readonly paths: readonly string[]; readonly added: readonly string[]; readonly inherited?: string } | undefined>;
}

const REASONS: Readonly<Record<string, string>> = {
  not_installed: "Построитель графа не установлен.",
  unsupported: "На этой машине граф не поддерживается.",
  not_built: "Граф ещё не построен.",
  timed_out: "Построитель не ответил вовремя.",
  source_changed: "Источник графа изменился. Обновите граф.",
  bad_output: "Граф вернул данные неизвестного формата.",
  failed: "Построитель графа не смог ответить.",
};
export const graphReason = (code: string) => REASONS[code] ?? REASONS.failed!;

const fileName = (value: string): boolean => !/[\p{Cc}\\:]/u.test(value)
  && value.split("/").every(part => part !== "" && part !== "." && part !== ".." && part.toLowerCase() !== ".git");
const visibleEdge = ({ from, to }: FileEdge) => fileName(from) && fileName(to);
const symbolName = (value: string): boolean => !/^[-~/]/u.test(value)
  && /^[\p{L}\p{N}_.*/()[\]<> ,&]+$/u.test(value) && !value.split("/").includes("..");
const looksLikeFile = (name: string): boolean => name.includes("/") || /\.(?:go|ts|tsx|js|jsx|mjs|cjs|py|rs|java|kt|c|h|cpp|cs|rb|php|swift|json|yaml|yml|md)$/i.test(name)
  || /^(?:Makefile|Dockerfile|go\.mod|go\.sum)$/.test(name);

export function parseQuestion(value: unknown): Input | undefined {
  const parsed = PARAMETERS.safeParse(value);
  if (!parsed.success) return undefined;
  const { ask, target, to } = parsed.data;
  if (ask === "path" ? to === undefined : to !== undefined) return undefined;
  const names = to === undefined ? [target] : [target, to];
  return names.every(name => (fileQuestion(parsed.data) ? !/^[-~]/u.test(name) && fileName(name) : symbolName(name))) ? parsed.data : undefined;
}

function fileQuestion({ ask, target, to }: Input): boolean {
  if (ask === "used_by" || ask === "depends_on") return true;
  if (ask === "impact") return looksLikeFile(target);
  return ask === "path" && looksLikeFile(target) && to !== undefined && looksLikeFile(to);
}

type PackageStep = { readonly file: string; readonly scope: "package" };
type Item = string | SymbolHit | PackageStep | { readonly kind: "part" | "file" | "test"; readonly value: string };
type Answer = { readonly scope?: "file" | "package"; readonly note?: string; readonly results: readonly Item[]; readonly hidden: number };
type Result = { readonly ok: true; readonly value: Answer } | { readonly ok: false; readonly code: string };
type QuestionContext = { ports: CodeGraphToolPorts; scope: GraphScope; graph: GraphSnapshot; parts: readonly MapPart[]; partsNote?: string;
  source: Location; copy?: Location; signal: AbortSignal };
type CopyContext = QuestionContext & { copy: Location };

const packageNote = "Связи Go показаны по пакету.";
const filesOnly = "Граф функций недоступен. Последствия показаны по файлам.";
const notes = (...parts: readonly (string | undefined)[]): { note?: string } => {
  const note = parts.filter(Boolean).join(" ");
  return note ? { note } : {};
};
const validCommit = (commit: string | undefined): commit is string => !!commit && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u.test(commit);
const staleNote = (label: string, commit?: string): string =>
  validCommit(commit) ? `${label} устарел, коммит ${commit}.` : `${label} устарел.`;
const differentSnapshot = (label: string, saved?: string, actual?: string): string | undefined =>
  validCommit(actual) && actual !== saved
    ? `${label}, коммит ${actual}. Снимок в базе другой, свежесть ответа не подтверждена.` : undefined;
function partItems(files: readonly string[], parts: readonly MapPart[]) {
  const paths = new Set(files);
  const related = parts.filter(part => part.paths.some(path => paths.has(path)));
  const tests = new Set([...related.flatMap(part => part.tests), ...files.filter(isTestFile)]);
  const visibleTests = [...tests].filter(path => fileName(path.replace(/\/$/, "")));
  const results: Item[] = [
    ...related.map(({ key }) => ({ kind: "part" as const, value: key })),
    ...files.map(value => ({ kind: "file" as const, value })),
    ...visibleTests.map(value => ({ kind: "test" as const, value })),
  ];
  return { results, hidden: tests.size - visibleTests.length };
}

function outgoingOf(edges: readonly FileEdge[], key: (file: string) => string) {
  const outgoing = new Map<string, FileEdge[]>();
  for (const edge of edges) {
    const from = key(edge.from);
    const next = outgoing.get(from);
    if (next === undefined) outgoing.set(from, [edge]);
    else next.push(edge);
  }
  return outgoing;
}

const exactFile = (file: string): string => file;
const pathKey = (file: string): string => file.endsWith(".go") && !file.endsWith("_test.go")
  ? `package:${file.slice(0, file.lastIndexOf("/") + 1)}` : `file:${file}`;

function reachable(edges: readonly FileEdge[], from: string, depth: Depth, key: (file: string) => string) {
  const outgoing = outgoingOf(edges, key);
  const queue = [{ at: key(from), steps: 0 }];
  const parent = new Map<string, FileEdge | undefined>([[key(from), undefined]]);
  for (const { at, steps } of queue) {
    if (steps === depth) continue;
    for (const edge of outgoing.get(at) ?? []) {
      const next = key(edge.to);
      if (parent.has(next)) continue;
      parent.set(next, edge);
      queue.push({ at: next, steps: steps + 1 });
    }
  }
  return parent;
}

function filePath(edges: readonly FileEdge[], from: string, to: string, depth: Depth): Item[] {
  const parent = reachable(edges, from, depth, pathKey);
  if (!parent.has(pathKey(to))) return [];
  const links: FileEdge[] = [];
  for (let edge = parent.get(pathKey(to)); edge !== undefined; edge = parent.get(pathKey(edge.from))) links.push(edge);
  const path: Item[] = [from];
  let at = from;
  for (const edge of links.reverse()) {
    if (at !== edge.from) path.push({ file: edge.from, scope: "package" });
    path.push(edge.to);
    at = edge.to;
  }
  if (at !== to) path.push({ file: to, scope: "package" });
  return path;
}

function fileFocus({ target, to, ask, depth }: Input): FileFocus {
  return { focus: to === undefined ? [target] : [target, to],
    direction: ask === "path" ? "both" : ask === "depends_on" ? "from" : "to", depth: depth ?? (ask === "path" ? 3 : 1) };
}

function edgeGroups(builder: SavedFiles) {
  const groups = new Map<string | undefined, SavedEdge[]>();
  for (const edge of builder.edges ?? []) {
    const sha = edge.commit ?? builder.commit;
    const edges = groups.get(sha);
    if (edges) edges.push(edge);
    else groups.set(sha, [edge]);
  }
  if (groups.size === 0 && builder.commit) groups.set(builder.commit, []);
  return groups;
}

function savedFilesNote(builder: SavedFiles, edges: readonly SavedEdge[]): string | undefined {
  const stale = edges.filter(edge => edge.stale ?? builder.stale);
  if (stale.length === 0) return undefined;
  const commits = new Set(stale.map(edge => edge.commit ?? builder.commit));
  return stale.length === edges.length && commits.size === 1
    ? staleNote("Граф файлов", commits.values().next().value) : "В графе файлов есть связи из прежних снимков.";
}

const edgeKey = ({ from, to }: FileEdge) => JSON.stringify([from, to]);

function mergeCopyEdges(base: readonly SavedEdge[], live: readonly FileEdge[], changed?: ReadonlySet<string>) {
  const merged = new Map(base.map(edge => [edgeKey(edge), edge]));
  const fromCopy = changed ? live.filter(edge => touchesFile(edge, changed)) : live;
  for (const edge of fromCopy) {
    const key = edgeKey(edge);
    if (!merged.has(key)) merged.set(key, edge);
  }
  return [...merged.values()];
}

async function copyBase({ ports, scope, source, copy, signal }: CopyContext, builder: SavedFiles) {
  const base: SavedEdge[] = [];
  const changedPaths = new Set<string>();
  const groups = edgeGroups(builder);
  let compared = true;
  for (const [commit, edges] of groups) {
    const changed = commit === undefined ? undefined : await ports.changed(scope, source, copy, commit, signal);
    if (changed === undefined) { compared = false; continue; }
    const paths = new Set(changed);
    for (const path of paths) changedPaths.add(path);
    for (const edge of edges) if (!touchesFile(edge, paths)) base.push(edge);
  }
  return { base, changed: compared && groups.size > 0 ? changedPaths : undefined,
    ...notes(savedFilesNote(builder, base), compared ? undefined : "Изменения копии сверить не удалось.") };
}

async function copyEdges(ctx: CopyContext, builder: SavedFiles) {
  const { ports, graph, copy, signal } = ctx;
  if (graph.copyFiles === null) return { ok: false, code: "not_installed" } as const;
  const projection = await copyBase(ctx, builder);
  const changedPaths = projection.changed && projection.changed.size <= MAX_OVERLAY_PATHS ? [...projection.changed] : undefined;
  const ask = { kind: "files" as const, ...(changedPaths ? { changedPaths } : {}) };
  const reply = await ports.query(copy.hostId, { builder: graph.copyFiles ?? builder.builder, cardPath: copy.path, ask }, signal);
  if (!reply.ok) return reply;
  if (!("files" in reply) || reply.hidden) return { ok: false, code: "bad_output" } as const;
  const files = mergeCopyEdges(projection.base, reply.files, projection.changed);
  return { ok: true, files, complete: projection.changed !== undefined,
    ...notes(differentSnapshot("Граф файлов", builder.commit, reply.commit), projection.note) } as const;
}

async function edgesOf(ctx: QuestionContext) {
  const { graph: { files: builder }, copy } = ctx;
  if (!builder) return { ok: false, code: "not_installed" } as const;
  if (copy) return copyEdges({ ...ctx, copy }, builder);
  return builder.edges === undefined
    ? { ok: false, code: builder.failure ?? "not_built" } as const
    : { ok: true, files: builder.edges, note: builder.edges.length === 0 && builder.stale
      ? staleNote("Граф файлов", builder.commit) : savedFilesNote(builder, builder.edges) } as const;
}

function fileImpact(ctx: QuestionContext, target: string, related: string[], scope: Answer["scope"], stale?: string, fallback = false): Answer {
  const items = partItems([...new Set([target, ...related])], ctx.parts);
  return { ...items, scope, ...notes(scope === "package" ? packageNote : undefined, stale, ctx.partsNote,
    fallback || !ctx.graph.symbols?.commit ? filesOnly : undefined) };
}

async function files(ctx: QuestionContext, input: Input, fallback = false): Promise<Result> {
  const { ask, target, to, depth = 1 } = input;
  const reply = await edgesOf(ctx);
  if (!reply.ok) return reply;
  const edges = reply.files.filter(visibleEdge);
  const hidden = reply.files.length === edges.length ? 0
    : focusedFileEdges(reply.files, fileFocus(input)).filter(edge => !visibleEdge(edge)).length;
  const stale = reply.note;
  if (ask === "path") {
    const results = filePath(edges, target, to!, input.depth ?? 3);
    const byPackage = results.some(item => typeof item === "object" && "scope" in item);
    return { ok: true, value: { ...(byPackage ? { scope: "package" } : {}), ...notes(byPackage ? packageNote : undefined, stale), results, hidden } };
  }
  if (ask === "depends_on") {
    const results = [...reachable(edges, target, depth, exactFile).keys()].slice(1);
    return { ok: true, value: { scope: "file", ...notes(stale), results, hidden } };
  }
  const found = ctx.ports.fileUsers(edges, target, depth);
  const related = found.files.map(({ path }) => path).filter(fileName);
  const value = ask === "impact" ? fileImpact(ctx, target, related, found.scope, stale, fallback)
    : { scope: found.scope, ...notes(found.scope === "package" ? packageNote : undefined, stale), results: related, hidden: 0 };
  return { ok: true, value: { ...value, hidden: value.hidden + hidden + found.files.length - related.length } };
}

function symbolAsk({ ask, target, depth = 1, to }: Input): MachineAsk {
  if (ask === "path") return { kind: "path", from: target, to: to! };
  if (ask === "impact") return { kind: "affected", symbol: target, depth };
  return { kind: ask === "calls" ? "calls" : "callers", symbol: target };
}

async function symbolNote(ctx: QuestionContext, builder: Attached, paths: readonly string[], actualCommit: string | undefined) {
  const commit = validCommit(actualCommit) ? actualCommit : builder.commit;
  const label = "Граф вызовов основной ветки";
  const note = differentSnapshot(label, builder.commit, actualCommit)
    ?? (builder.stale ? staleNote(label, commit) : `${label}.`);
  if (!ctx.copy) return note;
  const changed = commit === undefined ? undefined
    : await ctx.ports.changed(ctx.scope, ctx.source, ctx.copy, commit, ctx.signal);
  if (changed === undefined) return note + " Изменения копии сверить не удалось.";
  if (paths.some(path => changed.includes(path))) return note + " Затронутые файлы изменены в копии карточки.";
  return note + " Незакоммиченные правки не входят в этот граф.";
}

async function symbols(ctx: QuestionContext, input: Input): Promise<Result> {
  const builder = ctx.graph.symbols;
  if (!builder) return { ok: false, code: "not_installed" };
  if (!builder.commit) return { ok: false, code: builder.failure ?? "not_built" };
  const reply = await ctx.ports.query(ctx.source.hostId,
    { builder: builder.builder, projectId: ctx.scope.projectId, ask: symbolAsk(input) }, ctx.signal);
  if (!reply.ok) return reply;
  if (!("symbols" in reply)) return { ok: false, code: "bad_output" };
  const locations = reply.symbols.filter(hit => fileName(hit.file) && !/\p{Cc}/u.test(hit.symbol));
  const paths = [...new Set(locations.map(hit => hit.file))];
  const impact = input.ask === "impact" ? partItems(paths, ctx.parts) : undefined;
  const results = impact?.results ?? locations.map(({ symbol, file, line }) =>
    ({ symbol, file, ...(Number.isSafeInteger(line) && line! > 0 ? { line } : {}) }));
  return { ok: true, value: { ...notes(await symbolNote(ctx, builder, paths, reply.commit), impact ? ctx.partsNote : undefined), results,
    hidden: (impact?.hidden ?? 0) + reply.hidden + reply.symbols.length - locations.length } };
}

function fileFallback(ctx: QuestionContext, input: Input): Promise<Result> | Result {
  const leaf = input.target.split(/[./]/u).at(-1);
  const edges = ctx.graph.files?.edges ?? [];
  const candidates = new Set(edges.flatMap(({ from, to }) => [from, to]).filter(path =>
    fileName(path) && path.split("/").at(-1)?.replace(/\.[^.]+$/u, "") === leaf));
  if (candidates.size === 1) return files(ctx, { ...input, target: candidates.values().next().value! }, true);
  return { ok: true, value: { ...notes(filesOnly, ctx.partsNote, "Укажи путь к файлу."), results: [], hidden: 0 } };
}

export async function answerGraph(ctx: QuestionContext, input: Input): Promise<Result> {
  if (fileQuestion(input)) return files(ctx, input);
  const result = await symbols(ctx, input);
  if (!result.ok && input.ask === "impact" && ctx.graph.files && (ctx.copy || ctx.graph.files.edges)) return fileFallback(ctx, input);
  return result;
}

export function limited<T extends { readonly results: readonly unknown[]; readonly hidden: number }>({ results, hidden, ...header }: T): string {
  const visible: unknown[] = [];
  const encode = new TextEncoder();
  const base = encode.encode(JSON.stringify({ ...header, results: [], hidden: hidden + results.length })).length;
  let bytes = base;
  for (const item of results) {
    bytes += encode.encode(JSON.stringify(item)).length + Number(visible.length > 0);
    if (bytes > 8192) break;
    visible.push(item);
  }
  return JSON.stringify({ ...header, results: visible, hidden: hidden + results.length - visible.length });
}

export { edgesOf as projectedFileEdges };
