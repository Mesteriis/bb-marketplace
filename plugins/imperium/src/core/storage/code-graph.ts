import { graphBuilderEnabled } from "./code-graph-settings.ts";
import { mergeFileEdges, type GraphEdge } from "../domain/code-graph.ts";
import type { BuildAnswer, FileEdge } from "../ports/code-graph.ts";
import { cleanerOf } from "./sanitizer.ts";
import type { SqlReader } from "./sql-port.ts";
import type { Tx } from "./unit-of-work.ts";

type Failure = Extract<BuildAnswer, { ok: false }>;
type Success = Extract<BuildAnswer, { ok: true }>;
type Payload = Pick<Success, "files" | "counts" | "bytes" | "ms">;

export interface BuilderGraph {
  readonly builder: string;
  readonly commit: string | null;
  readonly stale: boolean;
  readonly updatedAt: number;
  readonly builtAt?: number;
  readonly failure: { readonly code: Failure["code"]; readonly detail: string } | null;
  readonly files?: readonly FileEdge[];
  readonly counts?: Payload["counts"];
  readonly bytes?: number;
  readonly ms?: number;
}

export interface ProjectGraphEdge extends GraphEdge {
  readonly commit: string;
  readonly stale: boolean;
}

export interface ProjectGraph {
  readonly commit: string | null;
  readonly bindingId: string | null;
  readonly sourceKey: string | null;
  readonly stale: boolean;
  readonly builders: readonly BuilderGraph[];
  readonly files: readonly ProjectGraphEdge[];
}

interface GraphRow {
  readonly builder: string;
  readonly commit_sha: string | null;
  readonly success_at: number | null;
  readonly updated_at: number;
  readonly revision: number;
  readonly error_code: Failure["code"] | null;
  readonly error_detail: string | null;
}

export function nextGraphNumber(tx: Tx): number {
  return tx.get<{ number: number }>("UPDATE code_graph_clock SET number=number+1 WHERE id=1 RETURNING number")!.number;
}

function relativePath(path: string): boolean {
  return !path.includes("\0") && !path.includes("\\") && !/^[A-Za-z]:/.test(path) &&
    path.split("/").every(part => part !== "" && part !== "." && part !== "..");
}

export function saveGraph(tx: Tx, projectId: string, builder: string, answer: BuildAnswer, now: number): void {
  if (answer.ok && answer.files?.some(edge => !relativePath(edge.from) || !relativePath(edge.to) ||
    (edge.line !== null && (!Number.isSafeInteger(edge.line) || edge.line < 1)))) {
    answer = { ok: false, code: "bad_output", detail: "Некорректный путь или номер строки" };
  }
  const clean = cleanerOf(tx);
  if (answer.ok && answer.files?.some(edge => clean?.dirty(edge))) answer = { ok: false, code: "bad_output", detail: "Связи не прошли проверку данных" };
  const revision = nextGraphNumber(tx);
  if (!answer.ok) {
    const detail = clean === undefined ? answer.detail : clean.tryText(answer.detail) ?? "Ошибка построителя";
    tx.run(`INSERT INTO code_graph (project_id,builder,updated_at,error_code,error_detail,revision)
      VALUES (?,?,?,?,?,?) ON CONFLICT(project_id,builder) DO UPDATE SET updated_at=excluded.updated_at,revision=excluded.revision,
      error_code=excluded.error_code,error_detail=excluded.error_detail`, [projectId, builder, now, answer.code, detail, revision]);
    return;
  }
  const payload = { files: answer.files, counts: answer.counts, bytes: answer.bytes, ms: answer.ms };
  tx.run(`INSERT INTO code_graph (project_id,builder,commit_sha,success_at,updated_at,payload_json,revision)
    VALUES (?,?,?,?,?,?,?) ON CONFLICT(project_id,builder) DO UPDATE SET commit_sha=excluded.commit_sha,
    success_at=excluded.success_at,updated_at=excluded.updated_at,payload_json=excluded.payload_json,revision=excluded.revision,
    error_code=NULL,error_detail=NULL`, [projectId, builder, answer.commit, now, now, JSON.stringify(payload), revision]);
}

interface GraphState {
  readonly target_commit: string | null;
  readonly pending: number;
  readonly binding_id: string | null;
  readonly source_key: string | null;
  readonly needs_forget: number;
  readonly host_id: string | null;
}

export function readGraphSnapshot(reader: SqlReader, projectId: string) {
  const job = reader.get<GraphState>(
    "SELECT target_commit,pending,binding_id,source_key,needs_forget,host_id FROM code_graph_job WHERE project_id=?", [projectId]);
  if (job?.needs_forget === 1) return undefined;
  const rows = reader.all<GraphRow>(`SELECT builder,commit_sha,success_at,updated_at,revision,error_code,error_detail
    FROM code_graph WHERE project_id=? ORDER BY builder`, [projectId])
    .filter(row => job?.host_id == null || graphBuilderEnabled(reader, job.host_id, row.builder));
  if (rows.length === 0) return undefined;
  return { job, rows, revision: JSON.stringify(rows.map(row => [row.builder, row.revision])) };
}

type GraphSnapshot = NonNullable<ReturnType<typeof readGraphSnapshot>>;

export function readGraphPayloads(reader: SqlReader, projectId: string, snapshot: GraphSnapshot): ReadonlyMap<string, Payload> | undefined {
  const rows = reader.all<Pick<GraphRow, "builder" | "revision"> & { payload_json: string | null }>(
    `SELECT builder,revision,payload_json FROM code_graph WHERE project_id=?
      AND builder IN (SELECT value FROM json_each(?)) ORDER BY builder`, [projectId, JSON.stringify(snapshot.rows.map(row => row.builder))]);
  if (rows.some((row, i) => row.builder !== snapshot.rows[i]?.builder || row.revision !== snapshot.rows[i]?.revision)
    || rows.length !== snapshot.rows.length) return undefined;
  const payloads = new Map<string, Payload>();
  for (const row of rows) {
    if (row.payload_json !== null) payloads.set(row.builder, JSON.parse(row.payload_json) as Payload);
  }
  return payloads;
}

export function projectGraph({ job, rows }: GraphSnapshot, payloads: ReadonlyMap<string, Payload>): ProjectGraph {
  const latest = rows.reduce<GraphRow | undefined>((best, row) =>
    row.success_at !== null && (best?.success_at == null || row.success_at > best.success_at) ? row : best, undefined);
  const commit = job?.target_commit ?? latest?.commit_sha ?? null;
  const builders = rows.map((row): BuilderGraph => {
    const failure = row.error_code === null ? null : { code: row.error_code, detail: row.error_detail ?? "" };
    return { builder: row.builder, commit: row.commit_sha, updatedAt: row.updated_at, failure,
      ...(row.success_at === null ? {} : { builtAt: row.success_at }),
      stale: failure !== null || row.commit_sha !== commit || (job?.pending === 1 && job.target_commit === null), ...payloads.get(row.builder) };
  });
  const byCommit = new Map<string, { latestSuccess: number; sources: { builder: string; files: readonly FileEdge[] }[] }>();
  const fresh = new Set(builders.filter(row => !row.stale).map(row => row.builder));
  for (const [i, row] of builders.entries()) {
    if (row.commit === null || row.files === undefined) continue;
    const group = byCommit.get(row.commit) ?? { latestSuccess: 0, sources: [] };
    group.latestSuccess = Math.max(group.latestSuccess, rows[i]!.success_at ?? 0);
    group.sources.push({ builder: row.builder, files: row.files });
    byCommit.set(row.commit, group);
  }
  const groups = [...byCommit].sort(([a, first], [b, second]) =>
    Number(b === commit) - Number(a === commit) || second.latestSuccess - first.latestSuccess);
  const pairs = new Set<string>();
  const files: ProjectGraphEdge[] = [];
  for (const [sha, { sources }] of groups) {
    for (const edge of mergeFileEdges(sources)) {
      const key = JSON.stringify([edge.from, edge.to]);
      if (pairs.has(key)) continue;
      pairs.add(key);
      files.push({ ...edge, commit: sha, stale: !edge.builders.some(builder => fresh.has(builder)) });
    }
  }
  return { commit, bindingId: job?.binding_id ?? null, sourceKey: job?.source_key ?? null, stale: builders.some(row => row.stale),
    builders, files };
}

export function readGraph(reader: SqlReader, projectId: string): ProjectGraph | undefined {
  const snapshot = readGraphSnapshot(reader, projectId);
  if (snapshot === undefined) return undefined;
  const payloads = readGraphPayloads(reader, projectId, snapshot);
  return payloads === undefined ? undefined : projectGraph(snapshot, payloads);
}

export interface GraphJob {
  readonly projectId: string;
  readonly commit: string | null;
  readonly queuedAt: number;
  readonly eventNo: number;
}

export interface GraphLease {
  readonly projectId: string;
  readonly token: string;
  readonly eventNo: number;
  readonly bindingId: string;
  readonly bindingRev: number;
  readonly sourceKey: string;
  readonly commit: string;
}

export function queueGraph(tx: Tx, projectId: string, commit: string | null, now: number,
  options: { readonly force?: boolean; readonly refresh?: boolean } = {}): void {
  if (tx.get(`SELECT 1 FROM project WHERE id=? AND NOT EXISTS (
    SELECT 1 FROM code_graph_job WHERE project_id=? AND source_gone=1)`, [projectId, projectId]) === undefined) return;
  const eventNo = nextGraphNumber(tx);
  tx.run(`INSERT INTO code_graph_job (project_id,target_commit,queued_at,force,event_no) VALUES (?,?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET target_commit=excluded.target_commit,queued_at=excluded.queued_at,event_no=excluded.event_no,
      build_after=0,build_retries=0,cleanup_after=0,cleanup_retries=0,force=MAX(code_graph_job.force,excluded.force),
      pending=CASE WHEN code_graph_job.pending=1 OR code_graph_job.lease IS NOT NULL OR code_graph_job.needs_forget=1
        OR code_graph_job.target_commit IS NOT excluded.target_commit OR excluded.target_commit IS NULL OR excluded.force=1
        OR code_graph_job.build_retries>0 OR ?=1
        OR NOT EXISTS (SELECT 1 FROM code_graph WHERE project_id=excluded.project_id)
        OR EXISTS (SELECT 1 FROM code_graph WHERE project_id=excluded.project_id AND error_code IS NOT NULL)
        THEN 1 ELSE 0 END`, [projectId, commit, now, Number(options.force ?? false), eventNo, Number(options.refresh ?? false)]);
  tx.run("UPDATE code_graph_cleanup SET event_no=?,next_at=0,retries=0 WHERE project_id=?", [eventNo, projectId]);
}

export function graphMapsWithoutJob(reader: SqlReader, nodeId: string, projectId: string | null = null): readonly string[] {
  return reader.all<{ project_id: string }>(`SELECT m.project_id FROM project_map m
    WHERE (? IS NULL OR m.project_id=?) AND NOT EXISTS (SELECT 1 FROM code_graph_job j WHERE j.project_id=m.project_id)
      AND EXISTS (SELECT 1 FROM project_binding b WHERE b.project_id=m.project_id AND b.node_id=?
        AND b.state='active' AND b.ref_state='ok' AND (m.binding_id IS NULL OR b.id=m.binding_id))
    ORDER BY m.created_at,m.project_id`, [projectId, projectId, nodeId]).map(row => row.project_id);
}

export function queueGraphForMaps(tx: Tx, nodeId: string, now: number, projectId?: string): void {
  for (const id of graphMapsWithoutJob(tx, nodeId, projectId)) {
    queueGraph(tx, id, null, now);
    tx.run(`UPDATE code_graph_job SET binding_id=(SELECT binding_id FROM project_map WHERE project_id=?),
      source_key=(SELECT source_key FROM project_map WHERE project_id=?) WHERE project_id=?`, [id, id, id]);
  }
}

export function graphBuildersToRun(reader: SqlReader, job: GraphJob, location: { readonly commit: string; readonly bindingId: string; readonly sourceKey: string }, candidates: readonly string[]): readonly string[] {
  const pending = pendingGraph(reader, job);
  if (pending === undefined || pending.binding_id !== location.bindingId || pending.source_key !== location.sourceKey || pending.force === 1 || pending.build_retries > 0) return candidates;
  const ready = new Set(reader.all<{ builder: string }>(`SELECT builder FROM code_graph
    WHERE project_id=? AND commit_sha=? AND success_at IS NOT NULL AND error_code IS NULL`, [job.projectId, location.commit]).map(row => row.builder));
  return candidates.filter(builder => !ready.has(builder));
}

const NO_LEASE = "NOT EXISTS (SELECT 1 FROM code_graph_job WHERE lease IS NOT NULL)";
const JOB_COLUMNS = 'project_id AS projectId,target_commit AS "commit",queued_at AS queuedAt,event_no AS eventNo';

export function nextGraphJob(reader: SqlReader, now = Number.MAX_SAFE_INTEGER): GraphJob | undefined {
  return reader.get<GraphJob>(`SELECT ${JOB_COLUMNS} FROM code_graph_job
    WHERE pending=1 AND needs_forget=0 AND build_after<=? AND ${NO_LEASE}
    ORDER BY MAX(build_after,queued_at),queued_at,project_id LIMIT 1`, [now]);
}

export function nextGraphWork(reader: SqlReader, now: number): (GraphJob & { cleanup: number }) | undefined {
  const readyAt = "CASE WHEN needs_forget=1 THEN cleanup_after ELSE build_after END";
  return reader.get<GraphJob & { cleanup: number }>(`SELECT ${JOB_COLUMNS},needs_forget AS cleanup FROM code_graph_job
    WHERE (needs_forget=1 OR pending=1) AND ${readyAt}<=? AND ${NO_LEASE}
    ORDER BY MAX(${readyAt},queued_at),queued_at,project_id LIMIT 1`, [now]);
}

interface PendingGraph {
  readonly binding_id: string | null;
  readonly source_key: string | null;
  readonly build_retries: number;
  readonly force: number;
  readonly host_id: string | null;
}
const pendingGraph = (reader: SqlReader, job: GraphJob) => reader.get<PendingGraph>(
  `SELECT binding_id,source_key,build_retries,force,host_id FROM code_graph_job WHERE project_id=? AND event_no=?
    AND pending=1 AND needs_forget=0 AND lease IS NULL`, [job.projectId, job.eventNo]);

function backoff(phase: "build" | "cleanup"): string {
  const retries = `${phase}_retries`;
  return `${phase}_after=?+CASE ${retries} WHEN 0 THEN 60000 WHEN 1 THEN 300000 ELSE 1800000 END,
    ${retries}=MIN(${retries}+1, 2)`;
}

export function deferPendingGraph(tx: Tx, job: GraphJob, now: number): void {
  if (pendingGraph(tx, job) === undefined) return;
  tx.run(`UPDATE code_graph_job SET ${backoff("build")} WHERE project_id=?`, [now, job.projectId]);
}

function rememberGraphSourceGone(tx: Tx, projectId: string, eventNo: number, now: number): boolean {
  const result = tx.run(`UPDATE code_graph_job SET source_gone=1,needs_forget=1,pending=0,force=0,target_commit=NULL,
    cleanup_after=0,cleanup_retries=0,source_check_after=?,event_no=? WHERE project_id=? AND event_no=? AND source_gone=0`,
  [now + GONE_SOURCE_CHECK_MS, nextGraphNumber(tx), projectId, eventNo]);
  if (result.changes === 1) tx.run("DELETE FROM code_graph WHERE project_id=?", [projectId]);
  return result.changes === 1;
}

export interface GraphSourceCheck {
  readonly projectId: string;
  readonly eventNo: number;
  readonly bbProjectId: string;
  readonly bindingId: string;
  readonly bindingRev: number;
  readonly sourceGone: number;
}

export const GRAPH_SOURCE_CHECK_MS = 60_000;
const GONE_SOURCE_CHECK_MS = 30 * GRAPH_SOURCE_CHECK_MS;

export function dueGraphSourceChecks(reader: SqlReader, nodeId: string, now: number): readonly GraphSourceCheck[] {
  return reader.all<GraphSourceCheck>(`SELECT j.project_id AS projectId,j.event_no AS eventNo,b.bb_project_id AS bbProjectId,
      b.id AS bindingId,b.rev AS bindingRev,j.source_gone AS sourceGone
    FROM code_graph_job j JOIN project_binding b ON b.id=j.binding_id AND b.project_id=j.project_id
    WHERE b.node_id=? AND b.state='active' AND b.ref_state='ok' AND j.pending=0 AND j.lease IS NULL AND j.host_id IS NOT NULL
      AND j.needs_forget=0 AND j.source_check_after<=?
    ORDER BY j.source_check_after,j.project_id LIMIT 4`, [nodeId, now]);
}

export function reserveGraphSourceCheck(tx: Tx, check: GraphSourceCheck, now: number): boolean {
  return tx.run(`UPDATE code_graph_job SET source_check_after=?
    WHERE project_id=? AND event_no=? AND source_check_after<=?`,
  [now + (check.sourceGone === 1 ? GONE_SOURCE_CHECK_MS : GRAPH_SOURCE_CHECK_MS), check.projectId, check.eventNo, now]).changes === 1;
}

export function graphSourceReady(tx: Tx, projectId: string, bindingId: string, sourceKey: string): boolean {
  const gone = tx.get<{ binding_id: string | null; source_key: string | null }>(`SELECT j.binding_id,COALESCE(j.source_key,
      (SELECT m.source_key FROM project_map m WHERE m.project_id=j.project_id AND m.binding_id=j.binding_id)) AS source_key
    FROM code_graph_job j WHERE j.project_id=? AND j.source_gone=1`, [projectId]);
  if (gone === undefined) return true;
  if (gone.binding_id !== bindingId || gone.source_key !== sourceKey) return false;
  tx.run("UPDATE code_graph_job SET source_gone=0,source_key=? WHERE project_id=?", [sourceKey, projectId]);
  return true;
}

export function settleGraphSourceCheck(tx: Tx, check: GraphSourceCheck, sourceKey: string | null, now: number): void {
  if (tx.get(`SELECT 1 FROM code_graph_job j JOIN project_binding b ON b.id=j.binding_id
    WHERE j.project_id=? AND j.event_no=? AND b.id=? AND b.rev=? AND b.state='active' AND b.ref_state='ok'`,
  [check.projectId, check.eventNo, check.bindingId, check.bindingRev]) === undefined) return;
  if (sourceKey === null) {
    if (check.sourceGone === 0) rememberGraphSourceGone(tx, check.projectId, check.eventNo, now);
  } else if (check.sourceGone === 1 && graphSourceReady(tx, check.projectId, check.bindingId, sourceKey)) {
    queueGraph(tx, check.projectId, null, now);
  }
}

export function discardPendingGraph(tx: Tx, job: GraphJob, now: number): void {
  const pending = pendingGraph(tx, job);
  if (pending === undefined) return;
  if (pending.host_id !== null && pending.binding_id !== null) {
    rememberGraphSourceGone(tx, job.projectId, job.eventNo, now);
    return;
  }
  const waitingForFirstSource = tx.get(`SELECT 1 FROM code_graph_job j JOIN project_map m ON m.project_id=j.project_id
    WHERE j.project_id=? AND j.host_id IS NULL AND NOT EXISTS (SELECT 1 FROM code_graph g WHERE g.project_id=j.project_id)`, [job.projectId]);
  if (waitingForFirstSource !== undefined) {
    deferPendingGraph(tx, job, now);
    return;
  }
  tx.run("UPDATE code_graph_job SET pending=0,needs_forget=1,binding_id=NULL,source_key=NULL,cleanup_after=0,cleanup_retries=0,event_no=? WHERE project_id=?", [nextGraphNumber(tx), job.projectId]);
  tx.run("DELETE FROM code_graph WHERE project_id=?", [job.projectId]);
}

export function beginGraphJob(tx: Tx, job: GraphJob,
  input: Omit<GraphLease, "projectId" | "bindingRev" | "eventNo"> & { readonly hostId?: string; readonly sourceCheckAfter?: number }, expectedBuilders?: readonly string[]): GraphLease | undefined {
  const bound = tx.get<{ rev: number }>(`SELECT rev FROM project_binding WHERE id=? AND project_id=? AND state='active' AND ref_state='ok'`,
    [input.bindingId, job.projectId]);
  if (bound === undefined) return undefined;
  const pending = pendingGraph(tx, job);
  if (pending === undefined) return undefined;
  if (pending.binding_id !== null && (pending.binding_id !== input.bindingId || (pending.source_key !== null && pending.source_key !== input.sourceKey))) {
    tx.run("UPDATE code_graph_job SET needs_forget=1,binding_id=NULL,source_key=NULL,cleanup_after=0,cleanup_retries=0,event_no=? WHERE project_id=?", [nextGraphNumber(tx), job.projectId]);
    tx.run("DELETE FROM code_graph WHERE project_id=?", [job.projectId]);
    return undefined;
  }
  if (pending.binding_id !== null && pending.force === 0 && pending.build_retries === 0) {
    const rows = tx.all<{ builder: string; current: number }>(
      "SELECT builder,(commit_sha IS ? AND success_at IS NOT NULL AND error_code IS NULL) AS current FROM code_graph WHERE project_id=?",
      [input.commit, job.projectId]);
    const covered = (expectedBuilders ?? rows.map(row => row.builder)).every(builder =>
      rows.some(row => row.builder === builder && row.current === 1));
    if (rows.length > 0 && covered) {
      tx.run("UPDATE code_graph_job SET pending=0,target_commit=? WHERE project_id=?", [input.commit, job.projectId]);
      return undefined;
    }
  }
  const result = tx.run(`UPDATE code_graph_job SET pending=0,force=0,lease=?,target_commit=?,binding_id=?,source_key=?,host_id=?,source_check_after=?
    WHERE project_id=? AND pending=1 AND needs_forget=0 AND event_no=?
    AND NOT EXISTS (SELECT 1 FROM code_graph_job WHERE lease IS NOT NULL)`,
  [input.token, input.commit, input.bindingId, input.sourceKey, input.hostId ?? null, input.sourceCheckAfter ?? 0, job.projectId, job.eventNo]);
  return result.changes === 1 ? { ...input, projectId: job.projectId, bindingRev: bound.rev, eventNo: job.eventNo } : undefined;
}

export function graphLeaseCurrent(reader: SqlReader, lease: GraphLease): boolean {
  return reader.get(`SELECT 1 FROM code_graph_job j JOIN project_binding b ON b.id=j.binding_id AND b.project_id=j.project_id
    WHERE j.project_id=? AND j.lease=? AND j.needs_forget=0 AND b.id=? AND b.rev=? AND b.state='active' AND b.ref_state='ok'`,
  [lease.projectId, lease.token, lease.bindingId, lease.bindingRev]) !== undefined;
}

export function settleGraphBuilder(tx: Tx, lease: GraphLease, builder: string, answer: BuildAnswer, now: number): boolean {
  if (!graphLeaseCurrent(tx, lease)) return false;
  const checked = answer.ok && answer.commit !== lease.commit
    ? { ok: false as const, code: "bad_output" as const, detail: "Построитель вернул другой коммит" } : answer;
  saveGraph(tx, lease.projectId, builder, checked, now);
  return true;
}

/** Результат закреплённого коммита можно принять, но более свежий HEAD получает следующий такт. */
export function observeGraphHead(tx: Tx, lease: GraphLease, commit: string, now: number): void {
  if (commit !== lease.commit && graphLeaseCurrent(tx, lease)) {
    tx.run("UPDATE code_graph_job SET pending=1,target_commit=?,queued_at=?,build_after=0,build_retries=0,event_no=? WHERE project_id=? AND pending=0 AND event_no=?",
      [commit, now, nextGraphNumber(tx), lease.projectId, lease.eventNo]);
  }
}

export function retryGraphJob(tx: Tx, lease: GraphLease, now: number): void {
  if (graphLeaseCurrent(tx, lease)) tx.run(`UPDATE code_graph_job SET pending=1,${backoff("build")}
    WHERE project_id=? AND event_no=? AND pending=0`, [now, lease.projectId, lease.eventNo]);
}

export function forgetGraphSource(tx: Tx, lease: GraphLease, again: boolean, now: number): boolean {
  if (!graphLeaseCurrent(tx, lease)) return false;
  if (!again) return rememberGraphSourceGone(tx, lease.projectId, lease.eventNo, now);
  const marked = tx.run(`UPDATE code_graph_job SET needs_forget=1,target_commit=CASE WHEN pending=1 THEN target_commit ELSE NULL END,
    pending=MAX(pending,?),binding_id=NULL,source_key=NULL,cleanup_after=0,cleanup_retries=0,event_no=? WHERE project_id=? AND event_no=?`,
  [Number(again), nextGraphNumber(tx), lease.projectId, lease.eventNo]);
  if (marked.changes === 0) return false;
  tx.run("DELETE FROM code_graph WHERE project_id=?", [lease.projectId]);
  return true;
}

export function finishGraphJob(tx: Tx, lease: GraphLease, completed = true): void {
  if (completed) tx.run("UPDATE code_graph_job SET build_after=0,build_retries=0 WHERE project_id=? AND lease=? AND pending=0",
    [lease.projectId, lease.token]);
  tx.run("UPDATE code_graph_job SET lease=NULL WHERE project_id=? AND lease=?", [lease.projectId, lease.token]);
}

/** Вызывается один раз при старте владельца фонового такта. */
export function recoverGraphJobs(tx: Tx): void {
  tx.run("UPDATE code_graph_job SET lease=NULL,force=CASE WHEN needs_forget=0 AND pending=0 THEN 1 ELSE force END,pending=CASE WHEN needs_forget=0 THEN 1 ELSE pending END WHERE lease IS NOT NULL");
}

export function readGraphCleanup(reader: SqlReader): string | undefined {
  return reader.get<{ project_id: string }>(`SELECT project_id FROM code_graph_job
    WHERE needs_forget=1 AND NOT EXISTS (SELECT 1 FROM code_graph_job WHERE lease IS NOT NULL) ORDER BY project_id LIMIT 1`)?.project_id;
}

export function beginGraphCleanup(tx: Tx, job: GraphJob, token: string): boolean {
  return tx.run(`UPDATE code_graph_job SET lease=? WHERE project_id=? AND event_no=? AND needs_forget=1
    AND ${NO_LEASE}`, [token, job.projectId, job.eventNo]).changes === 1;
}

export function settleGraphCleanup(tx: Tx, job: GraphJob, token: string, removed: boolean, now: number): void {
  const { projectId } = job;
  const event = nextGraphNumber(tx);
  if (!removed) {
    tx.run(`UPDATE code_graph_job SET ${backoff("cleanup")},event_no=? WHERE project_id=? AND lease=? AND event_no=?`,
      [now, event, projectId, token, job.eventNo]);
    tx.run("UPDATE code_graph_job SET lease=NULL WHERE project_id=? AND lease=?", [projectId, token]);
    return;
  }
  tx.run("DELETE FROM code_graph_job WHERE project_id=? AND lease=? AND pending=0 AND source_gone=0", [projectId, token]);
  tx.run(`UPDATE code_graph_job SET lease=NULL,needs_forget=0,cleanup_after=0,cleanup_retries=0,event_no=?
    WHERE project_id=? AND lease=?`, [event, projectId, token]);
}
