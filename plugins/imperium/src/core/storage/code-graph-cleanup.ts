import type { GraphJob } from "./code-graph.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

export interface HostGraphCleanup {
  readonly projectId: string;
  readonly hostId: string;
  readonly eventNo: number;
}

export function queueHostGraphCleanups(tx: Tx, job: GraphJob, hosts: readonly string[]): void {
  for (const host of hosts) {
    tx.run(`INSERT INTO code_graph_cleanup (project_id,host_id,event_no) VALUES (?,?,?)
      ON CONFLICT(project_id,host_id) DO UPDATE SET event_no=excluded.event_no,next_at=0,retries=0
      WHERE code_graph_cleanup.event_no<excluded.event_no`, [job.projectId, host, job.eventNo]);
  }
}

export function dueHostGraphCleanups(reader: SqlReader, now: number): readonly HostGraphCleanup[] {
  return reader.all<HostGraphCleanup>(`SELECT project_id AS projectId,host_id AS hostId,event_no AS eventNo FROM (
      SELECT *,row_number() OVER (PARTITION BY host_id ORDER BY next_at,event_no,project_id) AS turn
      FROM code_graph_cleanup WHERE next_at<=?
    ) WHERE turn=1 ORDER BY host_id`, [now]);
}

export function hostGraphCleanupPending(reader: SqlReader, projectId: string, hostId: string): boolean {
  return reader.get("SELECT 1 FROM code_graph_cleanup WHERE project_id=? AND host_id=?", [projectId, hostId]) !== undefined;
}

export function settleHostGraphCleanup(tx: Tx, { projectId, hostId, eventNo }: HostGraphCleanup, removed: boolean, now: number): void {
  const match = [projectId, hostId, eventNo];
  if (!removed) {
    tx.run(`UPDATE code_graph_cleanup SET next_at=?+CASE retries WHEN 0 THEN 60000 WHEN 1 THEN 300000 ELSE 1800000 END,
      retries=MIN(retries+1,2) WHERE project_id=? AND host_id=? AND event_no=?`, [now, ...match]);
    return;
  }
  if (tx.run("DELETE FROM code_graph_cleanup WHERE project_id=? AND host_id=? AND event_no=?", match).changes === 1) {
    tx.run("UPDATE code_graph_job SET build_after=0 WHERE project_id=? AND pending=1 AND lease IS NULL", [projectId]);
  }
}
