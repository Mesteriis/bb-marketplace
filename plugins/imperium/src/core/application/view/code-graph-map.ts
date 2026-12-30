import { partLinks, type PartLink } from "../../domain/code-graph.ts";
import type { Part } from "../../domain/introduction.ts";
import { size } from "../../domain/utf8-size.ts";
import type { BuilderGraph, ProjectGraphEdge } from "../../storage/code-graph.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { sharedMapGraphCache } from "../project-map-graph.ts";

export type GraphBuilderState = "not_installed" | "queued" | "building" | "ready" | "stale" | "failed" | "empty" | "unsupported";

export interface GraphBuilderStatus {
  readonly id: string;
  readonly name: string;
  readonly state: GraphBuilderState;
  readonly commit?: string;
  readonly reason?: string;
}

export interface GraphPartLink extends PartLink {
  readonly confirmed: boolean;
  readonly builders: readonly string[];
  readonly hidden?: number;
}

export interface CodeGraphViewData {
  readonly builders: readonly GraphBuilderStatus[];
  readonly activity?: "queued" | "building";
  readonly freshness?: "unchecked";
  readonly hasFileGraph: boolean;
  readonly links: readonly GraphPartLink[];
  readonly hidden?: number;
  readonly hiddenLinks?: number;
}

interface BuildLocation {
  readonly binding_id: string | null;
  readonly source_key: string | null;
  readonly target_commit: string | null;
  readonly pending: number;
  readonly lease: string | null;
  readonly event_no: number;
}

export function codeGraphLocation(reader: SqlReader, projectId: string): BuildLocation | undefined {
  return reader.get<BuildLocation>(`SELECT binding_id,source_key,target_commit,pending,lease,event_no
    FROM code_graph_job WHERE project_id=? AND needs_forget=0`, [projectId]);
}

export function graphActivity(job: BuildLocation | undefined): CodeGraphViewData["activity"] {
  if (job === undefined) return undefined;
  if (job.lease !== null) return "building";
  return job.pending === 1 ? "queued" : undefined;
}

export function graphBuilderStatus(row: BuilderGraph, sourceChanged = false): GraphBuilderStatus {
  const state = row.commit !== null && (row.stale || sourceChanged) ? "stale"
    : row.failure?.code === "not_installed" ? "not_installed" : row.failure === null ? "ready" : "failed";
  return {
    id: row.builder, name: row.builder, state,
    ...(row.commit === null ? {} : { commit: row.commit }),
    ...(row.failure?.detail ? { reason: row.failure.detail.slice(0, 1000) } : {}),
  };
}

function withProvenance(parts: readonly Part[], files: readonly ProjectGraphEdge[]): GraphPartLink[] {
  const byPath = new Map(parts.flatMap(part => part.paths.map(path => [path, part.key] as const)));
  const goParts = new Map<string, Set<string>>();
  const directory = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
  const productionGo = (path: string) => path.endsWith(".go") && !path.endsWith("_test.go");
  for (const [path, part] of byPath) {
    if (!productionGo(path)) continue;
    const dir = directory(path);
    const members = goParts.get(dir) ?? new Set<string>();
    members.add(part);
    goParts.set(dir, members);
  }
  const evidence = new Map<string, { names: Set<string>; confirmed: boolean }>();
  for (const edge of files) {
    const from = byPath.get(edge.from);
    if (from === undefined) continue;
    const packaged = edge.from.endsWith(".go") && edge.to.endsWith(".go");
    const dir = directory(edge.to);
    if (packaged && (!productionGo(edge.to) || (productionGo(edge.from) && directory(edge.from) === dir))) continue;
    const targets = packaged ? goParts.get(dir) : [byPath.get(edge.to)];
    for (const to of targets ?? []) {
      if (to === undefined || from === to) continue;
      const key = JSON.stringify([from, to, packaged]);
      const entry = evidence.get(key) ?? { names: new Set<string>(), confirmed: false };
      edge.builders.forEach(name => entry.names.add(name));
      entry.confirmed ||= edge.confidence === "confirmed";
      evidence.set(key, entry);
    }
  }
  return partLinks(parts, files).map(link => {
    const entry = evidence.get(JSON.stringify([link.from, link.to, link.scope === "package"]));
    return { ...link, builders: [...(entry?.names ?? [])].sort(), confirmed: entry?.confirmed ?? false };
  });
}

const MAX_BYTES = 256 * 1024;
const jsonSize = (value: unknown) => size(JSON.stringify(value));
type Links = Pick<CodeGraphViewData, "links" | "hidden" | "hiddenLinks">;

function limitLinks(links: readonly GraphPartLink[], bytes: number): Links {
  const visible: GraphPartLink[] = [];
  let hidden = 0;
  let hiddenLinks = 0;
  for (const link of links) {
    const cost = jsonSize({ ...link, sample: [], hidden: link.count }) + 1;
    if (bytes < cost) {
      hidden += link.count;
      hiddenLinks++;
      continue;
    }
    bytes -= cost;
    visible.push(link);
  }
  // Связи на схеме важнее примеров. Сначала резервируем заголовки всех видимых связей.
  const kept = visible.map(link => {
    const sample = [];
    for (const example of link.sample) {
      const cost = jsonSize(example) + 1;
      if (bytes < cost) break;
      bytes -= cost;
      sample.push(example);
    }
    const missing = link.count - sample.length;
    hidden += missing;
    return { ...link, sample, ...(missing === 0 ? {} : { hidden: missing }) };
  });
  return { links: kept, ...(hidden === 0 ? {} : { hidden }), ...(hiddenLinks === 0 ? {} : { hiddenLinks }) };
}

interface Projection {
  readonly key: string | readonly Part[];
  readonly commit: string | null;
  readonly links: readonly GraphPartLink[];
  bounded?: { budget: number; value: Links };
}

const projections = new WeakMap<object, Projection>();

export function codeGraphMapView(reader: SqlReader, projectId: string, parts: readonly Part[], bindingId: string | undefined,
  sourceKey: string | null | undefined, sourceChanged: boolean, unchecked = false, mapStamp?: string, scope: object = reader): CodeGraphViewData | undefined {
  const job = codeGraphLocation(reader, projectId);
  const prepared = sharedMapGraphCache(scope).read(reader, projectId);
  const graph = prepared?.graph;
  if (graph?.builders.length === 2 && graph.builders.every(row => row.failure?.code === "not_installed")) return undefined;
  const same = !sourceChanged && bindingId !== undefined && job !== undefined && bindingId === job.binding_id &&
    sourceKey != null && sourceKey === job.source_key;
  const activity = same || (bindingId !== undefined && job?.binding_id === null) ? graphActivity(job) : undefined;
  if (graph === undefined && activity === undefined) return undefined;
  const builders: GraphBuilderStatus[] = [];
  // Оставляем место для служебных полей, разделителей и счётчиков скрытого.
  let budget = MAX_BYTES - 256;
  for (const row of graph?.builders ?? []) {
    const status = graphBuilderStatus(row, !same);
    const cost = jsonSize(status) + 1;
    if (cost > budget) break;
    budget -= cost;
    builders.push(status);
  }
  const hasFileGraph = same && graph?.builders.some(row => row.files !== undefined) === true;
  const base = { builders, hasFileGraph, ...(activity === undefined ? {} : { activity }),
    ...(unchecked && hasFileGraph ? { freshness: "unchecked" as const } : {}) };
  if (!same || prepared === undefined || graph === undefined) return { ...base, links: [] };

  const key = mapStamp ?? parts;
  let projection = projections.get(prepared.payloadKey);
  if (projection?.key !== key || projection.commit !== graph.commit) {
    projection = { key, commit: graph.commit, links: withProvenance(parts, graph.files) };
    projections.set(prepared.payloadKey, projection);
  }
  if (projection.bounded?.budget !== budget) projection.bounded = { budget, value: limitLinks(projection.links, budget) };
  return { ...base, ...projection.bounded.value };
}
