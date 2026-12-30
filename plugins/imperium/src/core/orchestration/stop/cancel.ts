import { canonicalJson } from "../../storage/hash-chain.ts";
import { parent, current, prefix, requirement, returnedSql, type Target } from "./address.ts";
import { refuseFrozenSpawns } from "./freeze.ts";
import { refuseStaleSends } from "./send-target.ts";
import { originOf, retire } from "./delivery.ts";
import { cancelInTx } from "../../storage/outbox.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import { requestStop, type StopDeps } from "./request-stop.ts";

/** Разворачивает сохранённое P3B-04 намерение. Можно повторить при старте до первого tick. */
/** Остановка, которую ставит восстановление: команды за ней нет. */
const RECOVERY = { kind: "internal", step: "recovery" } as const;

export function dispatchCancellation(tx: Tx, deps: StopDeps, taskId: string) {
  const row = parent(tx,taskId);
  if (!row) return { outcome: "unconfirmed" } as const;
  // Уже развёрнутая отмена при смене привязки требует проверки нового адреса.
  // Для прежнего адреса восстановление не считается новой командой после отказа.
  const requestId = row.state === "cancelled" ? undefined : row.id;
  const stop = row.attempt ? requestStop(tx, deps, row.attempt, { kind: "internal", step: "cancel_task" }, requestId) : { outcome: "unconfirmed" } as const;
  // Непривязанная попытка ещё может получить тред. До появления эффекта сохраняем обязательство.
  // Старый failed/unknown_kind остаётся историей, повторную отправку исключает ключ привязки.
  if ((row.state === "pending" || row.state === "unknown") && (!row.attempt || "outboxId" in stop || stop.outcome === "confirmed")) {
    cancelInTx(tx, row.id, { now: deps.clock.now(), reconciliation:"absent_confirmed", error: row.attempt ? "expanded_request_stop" : "no_attempt" });
  }
  return stop;
}

/** execute вызывает штатную task.cancel с guard, проверкой области, ревизии и перехода. */
export function cancelTask<T extends { readonly status: string }>(uow: UnitOfWork, deps: StopDeps, taskId: string, execute: (taskId: string) => T) {
  const command = execute(taskId);
  if (command.status !== "accepted_pending") return { command, outcome: "unconfirmed" } as const;
  const stop = uow.run(tx => dispatchCancellation(tx, deps, taskId));
  if (!stop.ok) return { command, outcome: "unconfirmed", error: stop.error } as const;
  return { command, ...stop.value };
}

/**
 * Закрытые попытки: не текущие у задачи, конечные либо остановленные с доказательством для нынешней привязки. Смена
 * привязки после доказательства (`dispatch.bound` позже него) открывает требование снова (D210).
 */
const CLOSED = `WITH proof AS (
    SELECT json_extract(payload_json,'$.attempt_id') AS attempt, json_extract(payload_json,'$.thread_id') AS thread,
           json_extract(payload_json,'$.fence_epoch') AS fe, json_extract(payload_json,'$.fence_attempt') AS fa, MAX(seq) AS seq
    FROM event WHERE action='thread_status' AND result='confirmed' AND confidence IN ('observed','reported','reconciled') GROUP BY 1,2,3,4),
  bound AS (
    SELECT d.attempt_id AS attempt, MAX(e.seq) AS seq FROM event e, json_each(e.entity_refs_json) r
    JOIN remote_dispatch d ON d.dispatch_id = json_extract(r.value,'$.id')
    WHERE e.action='dispatch.bound' AND json_extract(r.value,'$.type')='remote_dispatch' GROUP BY 1),
  closed AS (
    SELECT a.id FROM execution_attempt a JOIN task t ON t.id=a.task_id
    LEFT JOIN proof p ON p.attempt=a.id AND p.thread=a.thread_id AND p.fe=a.fence_epoch AND p.fa=a.fence_attempt
    LEFT JOIN bound b ON b.attempt=a.id
    WHERE (t.current_attempt_id IS NOT a.id AND NOT (a.execution_state IN ('stop_requested','lost','unknown') AND ${returnedSql("a.id")}))
      OR t.phase IN ('accepted','archived')
      OR a.execution_state IN ('finished','failed_infra','failed_agent','superseded')
      OR (a.execution_state='stopped' AND p.seq IS NOT NULL AND (b.seq IS NULL OR b.seq < p.seq)))`;

interface Requirement {
  readonly body: string;
  readonly closed: number;
}

/** После recoverOnStart и до claim. Разбираются незакрытые требования и закрытые, у которых осталась неснятая выдача. */
export function sweepStops(tx:Tx,deps:StopDeps) {
  const requests = tx.all<Requirement>(
    `${CLOSED} SELECT payload_json AS body, COALESCE(json_extract(payload_json,'$.attempt_id') IN (SELECT id FROM closed), 0) AS closed
     FROM event WHERE action='stop.requested' AND origin_node_id=?`, [deps.nodeId]);
  restoreLegacy(tx,deps,new Set(requests.map((r) => r.body)));
  const waiting = tx.all<{key:string}>("SELECT dedupe_key AS key FROM outbox WHERE state='pending' AND typeof(dedupe_key)='text' AND instr(dedupe_key,'attempt.stop:')=1")
    .map(({key}) => key);
  sweepRequirements(tx,deps,requests,waiting);
  sweepParents(tx,deps,waiting);
}

function sweepRequirements(tx:Tx,deps:StopDeps,requests:readonly Requirement[],waiting:readonly string[]) {
  for (const {body,closed} of requests) {
    const saved = JSON.parse(body) as Target;
    if (closed && !waiting.some((key) => key.startsWith(prefix(saved)))) continue;
    const a = current(tx,saved.attempt_id);
    if (!a || prefix(a) !== prefix(saved) || ["finished","failed_infra","failed_agent","superseded"].includes(a.execution_state)) {
      retire(tx,prefix(saved),deps.clock.now());
    } else if (a.phase !== "cancelled") requestStop(tx,deps,a.attempt_id,RECOVERY);
  }
}

/** Родитель отмены: ждущий разбирается всегда, развёрнутый — пока попытка задачи не закрыта или её выдача не снята. */
function sweepParents(tx:Tx,deps:StopDeps,waiting:readonly string[]) {
  const parents = tx.all<{task:string; settled:number}>(
    `${CLOSED} SELECT json_extract(o.payload_json,'$.task_id') AS task, o.state NOT IN ('pending','unknown') AND NOT EXISTS (SELECT 1 FROM task t
       WHERE t.id=json_extract(o.payload_json,'$.task_id') AND t.current_attempt_id IS NOT NULL AND t.current_attempt_id NOT IN (SELECT id FROM closed)) AS settled
     FROM outbox o WHERE o.kind='request_stop' AND typeof(o.payload_json)='text' AND json_valid(o.payload_json)`);
  for (const {task,settled} of parents) {
    if (!settled || waiting.some((key) => key.includes(`"task_id":${JSON.stringify(task)}`))) dispatchCancellation(tx,deps,task);
  }
}

/** Разбор обязательств перед выдачей и при старте: замороженные запуски не уходят, остановки развёрнуты. */
export function recoverStops(tx: Tx, deps: StopDeps): void {
  refuseFrozenSpawns(tx, deps);
  sweepStops(tx, deps);
  // После разбора остановок: их требования уже записаны и держат отправки (D881).
  refuseStaleSends(tx, deps);
}

// До D210 самостоятельное требование с адресом хранилось только в outbox.
// Принимаем его лишь при совпадении полного ключа исполнения с адресной строкой. Уже записанное требование ведёт проход выше.
function restoreLegacy(tx:Tx,deps:StopDeps,recorded:ReadonlySet<string>) {
  const rows = tx.all<{body:string; key:string}>(`SELECT DISTINCT CASE kind
    WHEN 'thread.stop' THEN json_extract(payload_json,'$.ref')
    WHEN 'node.send' THEN json_extract(payload_json,'$.envelope.payload') END AS body,dedupe_key AS key
    FROM outbox WHERE typeof(dedupe_key)='text' AND instr(dedupe_key,'attempt.stop:')=1 AND causation_id IS NULL AND created_by='orchestration'
      AND typeof(payload_json)='text' AND json_valid(payload_json)`);
  for (const {body,key} of rows) {
    let saved:Target;
    try { saved = JSON.parse(body); } catch { continue; }
    if (!saved?.attempt_id || !key.startsWith(prefix(saved)) || recorded.has(canonicalJson(requirement(saved)))) continue;
    const a = current(tx,saved.attempt_id);
    if (!a || prefix(a) !== prefix(saved)) retire(tx,prefix(saved),deps.clock.now());
    else if (a.phase !== "cancelled" && !originOf(tx,a)) requestStop(tx,deps,a.attempt_id,RECOVERY);
  }
}
