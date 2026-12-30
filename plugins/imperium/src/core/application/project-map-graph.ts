import { projectGraph, readGraphPayloads, readGraphSnapshot, type ProjectGraph } from "../storage/code-graph.ts";
import { mapBriefSource } from "../storage/project-map-brief.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import { isMapBriefRole, type MapBriefTarget } from "./project-map-brief.ts";

type Snapshot = NonNullable<ReturnType<typeof readGraphSnapshot>>;
type Payloads = NonNullable<ReturnType<typeof readGraphPayloads>>;

export interface PreparedMapGraph {
  readonly projectId: string;
  readonly stamp: string;
  readonly payloadKey: object;
  readonly graph: ProjectGraph;
}

const stamp = ({ job, revision }: Snapshot): string => JSON.stringify([job, revision]);

/** Готовит граф до транзакции пуска. В транзакции сверяет только состояние и ревизии построителей. */
export function createMapGraphCache() {
  const projects = new Map<string, { revision: string; payloads: Payloads; prepared: PreparedMapGraph }>();
  function prune(reader: SqlReader): void {
    if (projects.size === 0) return;
    const kept = reader.all<{ project_id: string }>(`SELECT m.project_id FROM project_map m
      WHERE m.project_id IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM code_graph g WHERE g.project_id=m.project_id)
        AND NOT EXISTS (SELECT 1 FROM code_graph_job j WHERE j.project_id=m.project_id AND j.needs_forget=1)`,
    [JSON.stringify([...projects.keys()])]);
    const present = new Set(kept.map(row => row.project_id));
    for (const id of projects.keys()) if (!present.has(id)) projects.delete(id);
  }

  function readSnapshot(reader: SqlReader, projectId: string, snapshot: Snapshot | undefined): PreparedMapGraph | undefined {
    if (snapshot === undefined) {
      projects.delete(projectId);
      return undefined;
    }
    const version = stamp(snapshot);
    const cached = projects.get(projectId);
    if (cached?.prepared.stamp === version) {
      projects.delete(projectId);
      projects.set(projectId, cached);
      return cached.prepared;
    }
    const payloads = cached?.revision === snapshot.revision ? cached.payloads : readGraphPayloads(reader, projectId, snapshot);
    if (payloads === undefined) return undefined;
    const prepared = { projectId, stamp: version, payloadKey: payloads, graph: projectGraph(snapshot, payloads) };
    projects.delete(projectId);
    projects.set(projectId, { revision: snapshot.revision, payloads, prepared });
    if (projects.size > 2) projects.delete(projects.keys().next().value!);
    return prepared;
  }
  return {
    prune,
    read(reader: SqlReader, projectId: string): PreparedMapGraph | undefined {
      return readSnapshot(reader, projectId, readGraphSnapshot(reader, projectId));
    },
    prepare(reader: SqlReader, target: MapBriefTarget | undefined): PreparedMapGraph | undefined {
      prune(reader);
      if (target === undefined || !isMapBriefRole(target.role) || target.bindingId === undefined) return undefined;
      const { projectId } = target;
      const map = mapBriefSource(reader, projectId, target.taskId, target.round);
      if (!map.hasMap) projects.delete(projectId);
      if (!map.hasMap || map.pinned !== undefined) return undefined;
      const snapshot = readGraphSnapshot(reader, projectId);
      if (snapshot === undefined) {
        projects.delete(projectId);
        return undefined;
      }
      if (snapshot.job?.binding_id !== target.bindingId || snapshot.job.source_key === null) return undefined;
      return readSnapshot(reader, projectId, snapshot);
    },
    current(reader: SqlReader, target: MapBriefTarget, prepared: PreparedMapGraph | undefined): ProjectGraph | undefined {
      if (prepared?.projectId !== target.projectId || prepared.graph.bindingId !== target.bindingId) return undefined;
      const cached = projects.get(target.projectId);
      if (cached?.prepared !== prepared) return undefined;
      const snapshot = readGraphSnapshot(reader, target.projectId);
      if (snapshot === undefined) {
        projects.delete(target.projectId);
        return undefined;
      }
      return stamp(snapshot) === prepared.stamp ? prepared.graph : undefined;
    },
  };
}

const caches = new WeakMap<object, ReturnType<typeof createMapGraphCache>>();

/** Один кэш для чтения окна и подготовки справки в одной единице работы. */
export function sharedMapGraphCache(scope: object) {
  let cache = caches.get(scope);
  if (cache === undefined) {
    cache = createMapGraphCache();
    caches.set(scope, cache);
  }
  return cache;
}
