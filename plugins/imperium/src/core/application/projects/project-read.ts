// P3B-09 (11): чтения проектов — чистые функции над `SqlReader`, без записи в журнал. RPC регистрирует P3C-06; сам перечень
// проектов BB своего узла даёт источник P3C-09.
import { IDEAS_NAME, IDEAS_PROJECT, ideasKey, readIdeasPending } from "./ideas.ts";
import { hasProjectImports } from "../../storage/export/imported.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export interface ListedBinding {
  readonly id: string;
  readonly rev: number;
  readonly state: "active" | "unbound";
  readonly refState: "ok" | "unavailable" | "replaced";
  readonly nodeId: string;
  readonly bbProjectId: string;
  /** Допуск узла; `null` — строки узла нет. */
  readonly admission: string | null;
  readonly sourceRef: string | null;
  readonly path?: string;
}

export interface ListedProject {
  readonly id: string;
  readonly name: string;
  readonly rev: number;
  readonly bindings: readonly ListedBinding[];
}

export interface BbProject {
  readonly id: string;
  readonly name: string;
  readonly paths?: readonly { readonly hostId: string; readonly path: string }[];
}

export interface BindableBbProject extends BbProject {
  /** Пара, снятая ранее: для повторной привязки нужны её проект и `rev`. */
  readonly previous?: { readonly bindingId: string; readonly projectId: string; readonly rev: number };
}

export function listProjects(reader: SqlReader): ListedProject[] {
  const rows = reader.all<ListedBinding & { projectId: string }>(
    `SELECT b.id AS id, b.project_id AS projectId, b.rev AS rev, b.state AS state, b.ref_state AS refState, b.node_id AS nodeId,
       b.bb_project_id AS bbProjectId, n.admission AS admission, b.source_ref AS sourceRef
     FROM project_binding b LEFT JOIN cluster_node n ON n.node_id = b.node_id ORDER BY b.created_at, b.rowid`,
  );
  const bindings = new Map<string, ListedBinding[]>();
  for (const { projectId, ...binding } of rows) {
    const list = bindings.get(projectId) ?? [];
    list.push(binding);
    bindings.set(projectId, list);
  }
  return reader.all<{ id: string; name: string; rev: number }>(`SELECT id, name, rev FROM project p WHERE NOT ${IDEAS_PROJECT} ORDER BY created_at, rowid`)
    .map((project) => ({ ...project, bindings: bindings.get(project.id) ?? [] }));
}

export const projectHasHistory = (reader: SqlReader, id: string): boolean =>
  reader.get("SELECT 1 FROM campaign WHERE project_id=? LIMIT 1", [id]) !== undefined ||
  reader.get("SELECT 1 FROM project_map WHERE project_id=?", [id]) !== undefined || hasProjectImports(reader, id);

/** Проекты BB для диалога привязки: занятая пара не предлагается, снятая — вместе с прежней привязкой. */
export function listBbProjects(reader: SqlReader, nodeId: string, projects: readonly BbProject[]): BindableBbProject[] {
  const rows = reader.all<{ bb_project_id: string; id: string; project_id: string; state: string; rev: number }>(
    "SELECT bb_project_id, id, project_id, state, rev FROM project_binding WHERE node_id = ?",
    [nodeId],
  );
  const pairs = new Map(rows.map((row) => [row.bb_project_id, row]));
  const pending = readIdeasPending(reader, nodeId);
  return projects.flatMap(({ id, name, paths }): BindableBbProject[] => {
    if (reader.get("SELECT 1 FROM meta WHERE key = ?", [ideasKey(nodeId, id)])) return [];
    const pair = pairs.get(id);
    if (pair === undefined && pending?.phase === "bb_project" && name === IDEAS_NAME && paths?.length === 1
      && paths[0]?.hostId === pending.hostId && paths[0].path === pending.path) return [];
    if (pair === undefined) return [{ id, name }];
    if (pair.state === "active") return [];
    return [{ id, name, previous: { bindingId: pair.id, projectId: pair.project_id, rev: pair.rev } }];
  });
}
