import { z } from "zod";
import { IMPERIUM_QUALITY_PATH, scopePath } from "../../core/domain/card-scope.ts";
import type { LayerFinding } from "../../core/domain/quality-layers.ts";
import type { QualityChangedPath, QualityMeasureReason, QualityUnmeasured } from "../../core/ports/quality-measure.ts";
import { sha256Hex } from "../../core/storage/hash-chain.ts";
import type { QualityBlob } from "./quality-host.ts";
import { MAX_LAYER_QUERIES, relative, targetQuery, within, withinDirectory } from "./quality-layer-paths.ts";
import { policyReason, qualityProfile, type QualityPolicyFile } from "./quality-policy-file.ts";

const name = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/u);
const directory = z.string().max(512).refine(scopePath).transform((path) => path.replace(/\/$/u, ""));
const packageName = z.string().max(160).regex(/^(?:node:[a-z0-9_/-]*|@?[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*)$/u);
const layer = z.strictObject({
  directories: z.array(directory).max(16).default([]),
  packages: z.array(packageName).max(16).default([]),
}).refine(({ directories, packages }) => directories.length + packages.length > 0);
const pair = z.strictObject({ from: name, to: name });
const profile = z.strictObject({
  layers: z.record(name, layer).refine((value) => Object.keys(value).length <= 32),
  forbidden: z.array(pair).min(1).max(128),
}).refine(({ layers, forbidden }) => forbidden.every(({ from, to }) => Object.hasOwn(layers, from) && layers[from]!.directories.length > 0 && Object.hasOwn(layers, to)));

const edge = z.strictObject({ specifier: z.string(), line: z.int().positive(), typeOnly: z.boolean() });
const extracted = z.union([
  z.strictObject({ edges: z.array(edge).max(1024), nonliteral: z.array(z.int().positive()).max(1024) }),
  z.strictObject({ reason: z.enum(["parse_error", "too_large", "too_many", "unsupported_language"]) }),
]);

type Policy = z.infer<typeof profile>;
type Edge = z.infer<typeof edge>;
type Resolve = (source: string, specifier: string) => string | undefined;
type Query = NonNullable<ReturnType<typeof targetQuery>>;
type Lookup = { resolve?: Resolve; fault?: QualityMeasureReason };
type Reader = {
  read(commit: string, path: string): Promise<QualityBlob>;
  tree(commit: string, queries: Query[]): Promise<{ resolve: Resolve; limited: boolean }>;
  prepare(commit: string, paths: readonly string[]): Promise<void>;
};
type Extract = (op: "quality_imports_file", payload: unknown) => unknown;

const CODE = /\.[cm]?[jt]sx?$/iu;
const LIMIT_FILES = 200;
const LIMIT_FINDINGS = 4_000;
const allowedSource = (path: string, policy: Policy): boolean => CODE.test(path) &&
  policy.forbidden.some(({ from }) => policy.layers[from]!.directories.some((dir) => withinDirectory(path, dir)));

function rulesFor(policy: Policy, importer: string, target: string, local: boolean) {
  return policy.forbidden.filter(({ from, to }) => {
    const { directories, packages } = policy.layers[to]!;
    if (!policy.layers[from]!.directories.some((dir) => withinDirectory(importer, dir))) return false;
    return local ? directories.some((dir) => withinDirectory(target, dir))
      : packages.some((pkg) => pkg === "node:" ? target.startsWith(pkg) : within(target, pkg));
  });
}

const gap = (path: string, reason: QualityMeasureReason): QualityUnmeasured => ({ path, reason, metric: "layers", language: "other" });

async function importsOf(read: Reader, extract: Extract, commit: string, path: string) {
  try {
    const blob = await read.read(commit, path);
    if (blob.kind !== "text") return { reason: blob.kind === "missing" ? "tool_error" as const : blob.kind };
    return extracted.parse(extract("quality_imports_file", { path, text: blob.text }));
  } catch {
    return { reason: "tool_error" as const };
  }
}

type Parsed = Awaited<ReturnType<typeof importsOf>>;

function queriesOf(files: ReadonlyMap<string, Parsed>) {
  const queries = new Map<string, Query>();
  let bytes = 0;
  for (const [path, imports] of files) {
    if ("reason" in imports) continue;
    for (const { specifier } of imports.edges) {
      const query = targetQuery(path, specifier);
      if (query === undefined) continue;
      const key = JSON.stringify(query);
      if (queries.has(key)) continue;
      bytes += Buffer.byteLength(key);
      if (queries.size === MAX_LAYER_QUERIES || bytes > 2 * 1024 * 1024) return { queries: [...queries.values()], limited: true };
      queries.set(key, query);
    }
  }
  return { queries: [...queries.values()], limited: false };
}

async function lookupTargets(read: Reader, commit: string, files: ReadonlyMap<string, Parsed>): Promise<Lookup> {
  const { queries, limited } = queriesOf(files);
  if (!queries.length) return limited ? { fault: "import_targets_limit" } : {};
  try {
    const result = await read.tree(commit, queries);
    return { resolve: result.resolve, ...((result.limited || limited) ? { fault: "import_targets_limit" } : {}) };
  } catch { return { fault: "tool_error" }; }
}

async function snapshot(read: Reader, extract: Extract, commit: string, paths: readonly string[]) {
  const files = new Map<string, Parsed>();
  for (const path of new Set(paths)) files.set(path, await importsOf(read, extract, commit, path));
  return { files, lookup: await lookupTargets(read, commit, files) };
}

function edgeFindings(policy: Policy, path: string, edges: Edge[], resolve?: Resolve) {
  const rows = new Map<string, LayerFinding>();
  let unresolved = false;
  for (const { specifier, line, typeOnly } of edges) {
    if (specifier.length > 1024) { unresolved = true; continue; }
    const local = relative(specifier);
    const target = local ? resolve?.(path, specifier) : specifier;
    if (target === undefined) { unresolved = true; continue; }
    for (const { from, to } of rulesFor(policy, path, target, local)) {
      const id = sha256Hex(JSON.stringify(["layers", path, target, from, to, typeOnly])).slice(0, 32);
      if (rows.has(id)) continue;
      if (rows.size === LIMIT_FINDINGS) return { findings: [...rows.values()], unresolved, limited: true };
      rows.set(id, { id, path, line, target, typeOnly, from, to });
    }
  }
  return { findings: [...rows.values()], unresolved, limited: false };
}

type Snapshot = Awaited<ReturnType<typeof snapshot>>;

function side({ files, lookup }: Snapshot, policy: Policy, path: string) {
  const imports = files.get(path)!;
  if ("reason" in imports) return { findings: [], gaps: [gap(path, imports.reason)], incomplete: true };
  const { findings, unresolved, limited } = edgeFindings(policy, path, imports.edges, lookup.resolve);
  const gaps: QualityUnmeasured[] = imports.nonliteral.length ? [gap(path, "import_not_literal")] : [];
  const fault = unresolved ? lookup.fault : undefined;
  if (limited) gaps.push(gap(path, "too_many"));
  if (fault) gaps.push(gap(path, fault));
  else if (unresolved) gaps.push(gap(path, "import_unresolved"));
  return { findings, gaps, incomplete: limited || fault !== undefined };
}

const key = (item: LayerFinding, target = item.target): string => JSON.stringify([item.from, item.to, target, item.typeOnly]);
const previousPath = ({ path, previous, status }: QualityChangedPath) => status === "A" ? [] : [previous ?? path];

function compared(policy: Policy, base: Snapshot, head: Snapshot, change: QualityChangedPath, moved: ReadonlyMap<string, string>) {
  const current = side(head, policy, change.path);
  const previous = change.previous ?? change.path;
  const before = change.status !== "A" && allowedSource(previous, policy)
    ? side(base, policy, previous) : undefined;
  const keys = new Set(before?.findings.map((item) => key(item, moved.get(item.target) ?? item.target)));
  const debts = current.findings.filter((item) => keys.has(key(item)));
  const findings = current.findings.map((item) => before?.incomplete && !keys.has(key(item)) ? { ...item, unknownBase: true as const } : item);
  return { findings, debts, measured: !current.incomplete && !before?.incomplete, gaps: [...current.gaps, ...(before?.gaps ?? [])] };
}

export async function measureLayers(read: Reader, extract: Extract, file: QualityPolicyFile, base: string, head: string, changes: readonly QualityChangedPath[]) {
  const section = qualityProfile(file, "layers");
  // Ошибка общего конверта уже показана проверкой политики переводов.
  if (!("section" in section) || section.section === undefined) return undefined;
  const policy = profile.safeParse(section.section);
  if (!policy.success) return { gaps: [gap(IMPERIUM_QUALITY_PATH, policyReason(policy.error))] };
  const relevant = changes.filter(({ path, status }) => status !== "D" && allowedSource(path, policy.data));
  if (!relevant.length) return undefined;
  const selected = relevant.slice(0, LIMIT_FILES);
  const headPaths = selected.map(({ path }) => path);
  const basePaths = selected.flatMap(previousPath).filter((path) => allowedSource(path, policy.data));
  await read.prepare(head, headPaths);
  await read.prepare(base, basePaths);
  const current = await snapshot(read, extract, head, headPaths);
  const before = await snapshot(read, extract, base, basePaths);
  const moved = new Map(changes.flatMap(({ previous, path, status }) => status === "R" && previous !== null ? [[previous, path]] : []));
  const gaps = [gap(IMPERIUM_QUALITY_PATH, "architecture_transitive_not_checked"), gap(IMPERIUM_QUALITY_PATH, "architecture_aliases_not_checked"),
    gap(IMPERIUM_QUALITY_PATH, "architecture_require_binding_not_checked")];
  const findings: LayerFinding[] = [];
  const debts: LayerFinding[] = [];
  let files = 0;
  for (const change of selected) {
    const result = compared(policy.data, before, current, change, moved);
    if (result.measured) files += 1;
    const room = LIMIT_FINDINGS - findings.length;
    const kept = result.findings.slice(0, room);
    const ids = new Set(kept.map(({ id }) => id));
    findings.push(...kept);
    debts.push(...result.debts.filter(({ id }) => ids.has(id)));
    gaps.push(...result.gaps);
    if (kept.length < result.findings.length) {
      gaps.push(gap(change.path, "too_many"));
      break;
    }
  }
  for (const { path } of relevant.slice(LIMIT_FILES)) gaps.push(gap(path, "too_many"));
  return { layers: { base: debts, head: findings, files }, gaps };
}
