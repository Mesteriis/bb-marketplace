import type { SqlReader } from "../../storage/sql-port.ts";

export interface ForecastRouting {
  readonly confirmedStage: string | null;
  readonly deadlineAt: number | null;
  readonly roles: ReadonlyMap<string, string>;
  readonly work: ReadonlyMap<string, {
    readonly subject: string | null;
    readonly provider: string | null;
    readonly state: string | null;
  }>;
}

type Wanted = { readonly runId: string; readonly plans: readonly { readonly fanoutKey: string | null; readonly cards: readonly { readonly key: string; readonly role?: string | null }[] }[] };

/** Маршрут расчёта читается только для заявок уже разрешённого среза. Текст плана и поручений в него не входит. */
export function readForecastRouting(reader: SqlReader, wanted: readonly Wanted[]): ReadonlyMap<string, ForecastRouting> {
  const ids = JSON.stringify(wanted.map(run => run.runId));
  const runs = reader.all<{ campaign_id: string; confirmed_stage_key: string | null; deadline_at: number | null }>(
    "SELECT r.campaign_id, r.confirmed_stage_key, r.deadline_at FROM pipeline_run r JOIN json_each(?) j ON j.value = r.campaign_id", [ids],
  );
  const routes = new Map(runs.map(run => [run.campaign_id, { confirmedStage: run.confirmed_stage_key,
    deadlineAt: run.deadline_at,
    roles: new Map<string, string>(), work: new Map<string, { subject: string | null; provider: string | null; state: string | null }>() }]));
  const work = reader.all<{ runId: string; taskId: string; subject: string | null; provider: string | null; state: string | null }>(
    `SELECT c.campaign_id AS runId,c.task_id AS taskId,c.subject_task_id AS subject,
      a.provider_id AS provider,a.execution_state AS state
      FROM pipeline_card c JOIN json_each(?) j ON j.value=c.campaign_id JOIN task t ON t.id=c.task_id
      LEFT JOIN execution_attempt a ON a.id=t.current_attempt_id`, [ids],
  );
  for (const { runId, taskId, ...row } of work) routes.get(runId)?.work.set(taskId, row);
  for (const run of wanted) {
    const roles = routes.get(run.runId)?.roles;
    if (!roles) continue;
    for (const plan of run.plans) {
      if (plan.fanoutKey === null) continue;
      for (const { key, role } of plan.cards) {
        if (typeof role === "string") roles.set(JSON.stringify([plan.fanoutKey, key]), role);
      }
    }
  }
  return routes;
}
