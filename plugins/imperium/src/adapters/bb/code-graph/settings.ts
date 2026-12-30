import { putMeta } from "../../../core/storage/meta.ts";
import type { SqlReader } from "../../../core/storage/sql-port.ts";
import type { Tx } from "../../../core/storage/unit-of-work.ts";

import { graphBuilderEnabled, graphBuilderKey } from "../../../core/storage/code-graph-settings.ts";
import { nextGraphNumber, queueGraph } from "../../../core/storage/code-graph.ts";
export { graphBuilderEnabled } from "../../../core/storage/code-graph-settings.ts";

export function setGraphBuilderEnabled(tx: Tx, hostId: string, builder: string, enabled: boolean, createdBy: string, now: number,
  projectId?: string): void {
  if (graphBuilderEnabled(tx, hostId, builder) === enabled) return;
  const state = enabled ? "on" : "off";
  putMeta(tx, graphBuilderKey(hostId, builder), state + ":" + nextGraphNumber(tx), { createdBy, now });
  if (!enabled) return;
  const jobs = tx.all<{ project_id: string; target_commit: string | null }>(
    "SELECT project_id,target_commit FROM code_graph_job WHERE host_id=? OR project_id=?", [hostId, projectId ?? null]);
  for (const job of jobs) {
    tx.run("DELETE FROM code_graph WHERE project_id=? AND builder=?", [job.project_id, builder]);
    queueGraph(tx, job.project_id, job.target_commit, now, { refresh: true });
  }
  if (projectId !== undefined && !jobs.some(job => job.project_id === projectId)) queueGraph(tx, projectId, null, now);
}

interface Binding { id: string; rev: number; project: string }

/** null — привязки нет, undefined — неоднозначный выбор привязки. */
export function graphProjectBinding(reader: SqlReader, nodeId: string, projectId: string): Binding | null | undefined {
  const values = [projectId, nodeId];
  const pinned = reader.get<{ binding_id: string | null }>("SELECT binding_id FROM project_map WHERE project_id=?", [projectId])?.binding_id;
  const query = `SELECT id,rev,bb_project_id AS project FROM project_binding
    WHERE project_id=? AND node_id=? AND state='active' AND ref_state='ok'`;
  if (pinned != null) return reader.get<Binding>(query + " AND id=?", [...values, pinned]) ?? null;
  const choices = reader.all<Binding>(query + " LIMIT 2", values);
  return choices.length === 2 ? undefined : choices[0] ?? null;
}
