// P3D-05b (T1420-r1): снятие запуска, треда которого ещё нет. Одно правило на заморозку и остановку: определённый отказ
// (`rejected`, попытка закрыта) пишется, только если хост по этому запуску не вызывался ни разу. Признак — строка очереди
// (`attempts = 0`) и запись реестра вместе; при сомнении считается, что вызывался: запись уходит в `unknown`, дальше сверка.
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import type { ExecutionState } from "../../domain/vocab.ts";
import { cancelInTx } from "../../storage/outbox.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { changeCurrentWork } from "../dispatch/current-work.ts";
import { readDispatch, responseOf, type DispatchRow } from "../dispatch/registry.ts";
import { onlyCall, settleWithoutThread } from "../dispatch/spawn-flow.ts";
import type { Target } from "./address.ts";
import type { StopDeps } from "./request-stop.ts";

export interface Launch {
  readonly cur: DispatchRow;
  readonly intent: { readonly id: string; readonly state: string; readonly attempts: number } | undefined;
}

export function launchOf(tx: SqlReader, dispatchId: string): Launch | undefined {
  const cur = readDispatch(tx, dispatchId);
  if (cur === undefined) return;
  return { cur, intent: tx.get("SELECT id, state, attempts FROM outbox WHERE dedupe_key = ?", [`dispatch:spawn:${dispatchId}`]) };
}

const launchesOf = (tx: Tx, attemptId: string): Launch[] =>
  tx.all<{ dispatch_id: string }>("SELECT dispatch_id FROM remote_dispatch WHERE attempt_id = ?", [attemptId]).map((row) => launchOf(tx, row.dispatch_id)!);

export function unsent({ cur, intent }: Launch): boolean {
  if (intent?.attempts !== 0 || cur.thread_id !== null) return false;
  return cur.state === "spawning" || cur.state === "rejected";
}

// Шлюз закрытой задаче ничего не пишет: свою попытку отменённой задачи закрываем здесь, как остановка в `request-stop.ts`.
function closeAttempt(tx: Tx, cur: DispatchRow, now: number): void {
  const own = tx.get<{ phase: string; state: ExecutionState; rev: number }>(
    "SELECT t.phase, a.execution_state AS state, a.rev FROM execution_attempt a JOIN task t ON t.id=a.task_id AND t.current_attempt_id=a.id WHERE a.id=?",
    [cur.attempt_id],
  );
  if (own?.phase !== "cancelled") return void changeCurrentWork(tx, responseOf(cur), { kind: "escalation", attemptTo: "failed_infra" }, now);
  if (transitionAttempt(own.state, "failed_infra").ok) {
    tx.updateByRev({ table: "execution_attempt", key: { column: "id", value: cur.attempt_id }, rev: own.rev, set: { execution_state: "failed_infra", updated_at: now } });
  }
}

/** Ждущая выдача запуска после команды остановки не уходит (D852): то же правило, что у заморозки; попытку не закрывает. */
export function blockQueued(tx: Tx, deps: StopDeps, a: Target): void {
  for (const launch of launchesOf(tx, a.attempt_id)) {
    if (launch.intent?.state !== "pending") continue;
    cancelInTx(tx, launch.intent.id, { now: deps.clock.now(), error: "stop_requested" });
    // Тред у попытки уже есть — при сомнении вызов был.
    settleWithoutThread(tx, deps, launch.cur.dispatch_id, a.thread_id === null && unsent(launch) ? "rejected" : "unknown", "stop_requested");
  }
}

function settle(tx: Tx, deps: StopDeps, launch: Launch, reason: string): void {
  if (unsent(launch)) return withdraw(tx, deps, launch, reason);
  settleWithoutThread(tx, deps, launch.cur.dispatch_id, "rejected", "spawn_intent_failed");
  closeAttempt(tx, launch.cur, deps.clock.now());
}

/** Ждущее намерение снимается всегда. Хост не вызывался — отказ определённый; иначе исход неизвестен. */
export function withdraw(tx: Tx, deps: StopDeps, launch: Launch, reason: string): void {
  const { cur, intent } = launch;
  const never = unsent(launch);
  const now = deps.clock.now();
  if (intent?.state === "pending") cancelInTx(tx, intent.id, { now, error: reason });
  settleWithoutThread(tx, deps, cur.dispatch_id, never ? "rejected" : "unknown", reason);
  if (never) closeAttempt(tx, cur, now);
}

/** Хост определённо отказал в единственном вызове создания: треда нет и не будет. После повтора это уже не известно. */
const refused = ({ cur, intent }: Launch): boolean => cur.thread_id === null && intent !== undefined &&
  onlyCall(intent.attempts) && (cur.state === "rejected" || (cur.state === "spawning" && intent.state === "failed"));

/** Попытка создана возвратом на доработку: до пуска у неё нет записи запуска. */
const madeByReturn = (tx: Tx, attemptId: string): boolean => tx.get(
  "SELECT 1 FROM event WHERE action IN ('review.reject','task.transition') AND json_extract(payload_json,'$.new_attempt_id') = ?", [attemptId],
) !== undefined;

/**
 * Запуск попытки возврата не создавался вовсе (T1552-r1): треда нет и не будет, подтверждать остановку некому — она
 * закрывается сразу. Сюда же приходят строки, уже застрявшие в `stop_requested`. Прочие попытки без записи запуска не
 * трогаются: их тред может ещё привязаться.
 */
function closeUnlaunched(tx: Tx, a: Target, now: number): boolean {
  if ((a.execution_state !== "queued" && a.execution_state !== "stop_requested") || !madeByReturn(tx, a.attempt_id)) return false;
  if (a.phase !== "cancelled") return changeCurrentWork(tx, a, { attemptTo: "superseded" }, now).allow;
  tx.updateByRev({ table: "execution_attempt", key: { column: "id", value: a.attempt_id }, rev: a.rev,
    set: { execution_state: "superseded", updated_at: now } });
  return true;
}

/** Остановка попытки без треда, чей запуск не отправлялся либо отклонён хостом. `true` — останавливать нечего. */
export function withdrawUnsent(tx: Tx, deps: StopDeps, a: Target, reason: string): boolean {
  if (a.thread_id !== null) return false;
  const launches = launchesOf(tx, a.attempt_id);
  if (launches.length === 0) return closeUnlaunched(tx, a, deps.clock.now());
  if (!launches.every((launch) => unsent(launch) || refused(launch))) return false;
  for (const launch of launches) settle(tx, deps, launch, reason);
  return true;
}
