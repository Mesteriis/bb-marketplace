import type { MapRefreshPlan } from "../domain/project-map-refresh.ts";
import type { RunStamp } from "../ports/pipeline-runs.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

interface Pending {
  readonly source: string;
  readonly retries: number;
  readonly after: number;
}
interface Active extends Pending { readonly runId: string }
interface State {
  readonly pending?: Pending;
  readonly active?: Active;
}
export interface RefreshJob extends Pending { readonly projectId: string }
export interface RefreshWork extends MapRefreshPlan {
  readonly base: string;
  readonly createdAt: number;
}

const keyOf = (project: string) => `project-map-refresh:${project}`;
const autoKey = (project: string) => `project-map-auto:${project}`;
const workKey = (run: string) => `pipeline:map-refresh-plan:${run}`;

function document<T>(reader: SqlReader, key: string): T | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key=?", [key]);
  return row === undefined ? undefined : JSON.parse(row.value) as T;
}

function put(tx: Tx, key: string, value: string, by: RunStamp): void {
  tx.run(`INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?,?,?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at`, [key, value, by.now, by.now, by.actor]);
}

export const mapAutoRefresh = (reader: SqlReader, projectId: string): boolean => document(reader, autoKey(projectId)) !== false;
export const readRefreshWork = (reader: SqlReader, runId: string): RefreshWork | undefined => document(reader, workKey(runId));
export const saveRefreshWork = (tx: Tx, runId: string, work: RefreshWork, by: RunStamp): void =>
  put(tx, workKey(runId), JSON.stringify(work), by);

export function cancelProjectMapRefresh(tx: Tx, projectId: string): void {
  tx.run("DELETE FROM meta WHERE key=?", [keyOf(projectId)]);
}

export function setMapAutoRefresh(tx: Tx, projectId: string, enabled: boolean, by: RunStamp): void {
  put(tx, autoKey(projectId), JSON.stringify(enabled), by);
  if (!enabled) cancelProjectMapRefresh(tx, projectId);
}

function states(reader: SqlReader): readonly { projectId: string; state: State }[] {
  return reader.all<{ key: string; value: string }>("SELECT key,value FROM meta WHERE key GLOB 'project-map-refresh:*' ORDER BY updated_at,key")
    .map(row => ({ projectId: row.key.slice("project-map-refresh:".length), state: JSON.parse(row.value) as State }));
}

function keep(tx: Tx, project: string, state: State, by: RunStamp): void {
  if (state.pending === undefined && state.active === undefined) cancelProjectMapRefresh(tx, project);
  else put(tx, keyOf(project), JSON.stringify(state), by);
}

export function staleRefreshMap(tx: Tx, projectId: string): void {
  tx.run(`UPDATE project_map SET stale_json=(SELECT json_group_array(json_extract(value,'$.key'))
    FROM json_each(project_map.map_json,'$.parts')) WHERE project_id=?`, [projectId]);
}

/** Вливание и запись ожидающего обновления — одна транзакция. Во время чтения хранится только последнее вливание. */
export function queueMapRefresh(tx: Tx, source: string, by: RunStamp): void {
  const project = tx.get<{ id: string }>(
    "SELECT c.project_id AS id FROM campaign c JOIN project_map m ON m.project_id=c.project_id WHERE c.id=? AND m.binding_id IS NOT NULL AND m.source_key IS NOT NULL", [source],
  );
  if (project === undefined || !mapAutoRefresh(tx, project.id)) return;
  const state = document<State>(tx, keyOf(project.id));
  if (state?.active?.source === source || state?.pending?.source === source) return;
  keep(tx, project.id, { ...state, pending: { source, retries: 0, after: by.now } }, by);
}

export function nextMapRefresh(reader: SqlReader, now: number): RefreshJob | undefined {
  const all = states(reader);
  const candidate = all.find(({ state: { active, pending } }) =>
    active === undefined && pending !== undefined && pending.after <= now);
  if (candidate?.state.pending === undefined || runningMapRefresh(reader)) return undefined;
  return { projectId: candidate.projectId, ...candidate.state.pending };
}

export const activeMapRefreshes = (reader: SqlReader) =>
  states(reader).flatMap(({ projectId, state }) => state.active === undefined ? [] : [{ projectId, ...state.active }]);

/** Пауза и ожидание сохраняют свою заявку, но освобождают место фонового обновления. */
export function runningMapRefresh(reader: SqlReader, except = ""): boolean {
  return reader.get(`SELECT 1 FROM meta m JOIN pipeline_run r ON r.campaign_id=json_extract(m.value,'$.active.runId')
    WHERE m.key GLOB 'project-map-refresh:*' AND r.state='running' AND r.campaign_id<>? LIMIT 1`, [except]) !== undefined;
}

export function mapRefreshCurrent(reader: SqlReader, job: RefreshJob): boolean {
  const pending = document<State>(reader, keyOf(job.projectId))?.pending;
  return pending?.source === job.source && pending.retries === job.retries && pending.after === job.after && mapAutoRefresh(reader, job.projectId);
}

export function beginMapRefresh(tx: Tx, job: RefreshJob, runId: string, by: RunStamp): void {
  if (!mapRefreshCurrent(tx, job) || document<State>(tx, keyOf(job.projectId))?.active !== undefined || runningMapRefresh(tx, runId)) throw new Error("map_refresh_superseded");
  keep(tx, job.projectId, { active: { source: job.source, retries: job.retries, after: job.after, runId } }, by);
}

const RETRIES = [15_000, 30_000, 60_000];
function retry(job: Pending, now: number): Pending | undefined {
  const delay = RETRIES[job.retries];
  return delay === undefined ? undefined : { source: job.source, retries: job.retries + 1, after: now + delay };
}

export function settlePendingMapRefresh(tx: Tx, job: RefreshJob, failed: boolean, by: RunStamp): void {
  if (!mapRefreshCurrent(tx, job)) return;
  if (failed) staleRefreshMap(tx, job.projectId);
  const pending = failed ? retry(job, by.now) : undefined;
  keep(tx, job.projectId, pending === undefined ? {} : { pending }, by);
}

export function ownsMapRefresh(reader: SqlReader, project: string, runId: string): boolean {
  return document<State>(reader, keyOf(project))?.active?.runId === runId && mapAutoRefresh(reader, project);
}

export function mapRefreshMayRun(reader: SqlReader, runId: string): boolean {
  const project = reader.get<{ id: string | null }>("SELECT project_id AS id FROM campaign WHERE id=?", [runId])?.id;
  return project != null && ownsMapRefresh(reader, project, runId);
}

export function settleMapRefresh(tx: Tx, project: string, runId: string, failed: boolean, by: RunStamp): void {
  const state = document<State>(tx, keyOf(project));
  if (state?.active?.runId !== runId) return;
  const pending = state.pending ?? (failed ? retry(state.active, by.now) : undefined);
  if (failed) staleRefreshMap(tx, project);
  keep(tx, project, pending === undefined ? {} : { pending }, by);
}

export function forgetMapRefreshRequest(tx: Tx, runId: string, by: RunStamp): void {
  for (const { projectId, state } of states(tx)) {
    const pending = state.pending?.source === runId ? undefined : state.pending;
    const active = state.active?.source === runId || state.active?.runId === runId ? undefined : state.active;
    if (pending === state.pending && active === state.active) continue;
    keep(tx, projectId, { ...(pending === undefined ? {} : { pending }), ...(active === undefined ? {} : { active }) }, by);
  }
}
