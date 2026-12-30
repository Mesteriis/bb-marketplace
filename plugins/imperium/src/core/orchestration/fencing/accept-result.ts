// Приём результата исполнителя по владению попыткой и fencing (P3D-04; ADR-0003 §5, data-schema.md §3).
// Решение — чистая `decideAcceptance`; здесь чтение фактов и применение. Состояние попытки меняет только шлюз `changeCurrentWork` (P3D-02b).
// Предусловие: конверт уже аутентифицирован (подпись узла и права, ADR-0003 §5 / протокол §3) — ни один ID сам по себе не разрешение.
// Не принятый результат — история: событие и (только при утрате владения) `late=1`; задача, пауза и кампания не меняются (A23, A62).
// Результат текущей попытки в `dispatching`/`awaiting_input` — история `state_forbids_completion`; принять его можно повторной доставкой
// после допустимого перехода.
import type { OwnerBinding, OwnerConfirmation, OwnerVerifier } from "../../ports/owner-verifier.ts";
import { appendEvent } from "../../storage/journal.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { changeCurrentWork, readCurrentWorkFacts, type CurrentWorkResponse } from "../dispatch/current-work.ts";
import { decideAcceptance, type AcceptanceFacts, type AcceptedOutcome, type LateReason } from "./decide-acceptance.ts";

/** Результат исполнителя: ссылки, числа fence и назначения, заявленный исход попытки. */
export interface ResultEnvelope extends CurrentWorkResponse {
  readonly outcome: AcceptedOutcome;
  readonly correlation_id: string;
}

export type AcceptDeps = {
  readonly clock: { now(): number };
  readonly nodeId: string;
  readonly newId: () => string;
} & (
  | { readonly mode?: "ordinary"; readonly ownerVerifier?: never; readonly ownerConfirmation?: never }
  | { readonly mode: "accept_result"; readonly ownerVerifier: OwnerVerifier; readonly ownerConfirmation: OwnerConfirmation }
);

export type { LateReason };
export type AcceptOutcome =
  | { readonly outcome: "accepted" }
  | { readonly outcome: "duplicate" }
  | { readonly outcome: "late"; readonly reason: LateReason };

const LATE_ACTION = "fencing.result_late";
const ACCEPTED_ACTION = "fencing.result_accepted";

interface EventPayload {
  readonly attempt_id?: string; readonly assignment_id?: string; readonly epoch?: number;
  readonly fence_epoch?: number; readonly fence_attempt?: number; readonly outcome?: string;
}

const payloadOf = (r: ResultEnvelope): EventPayload => ({ attempt_id: r.attempt_id, assignment_id: r.assignment_id, epoch: r.epoch, fence_epoch: r.fence_epoch, fence_attempt: r.fence_attempt, outcome: r.outcome });
const sameFence = (p: EventPayload, r: ResultEnvelope): boolean => p.attempt_id === r.attempt_id && p.assignment_id === r.assignment_id && p.fence_epoch === r.fence_epoch && p.fence_attempt === r.fence_attempt;

/** Полезные нагрузки событий действия; сужение — по ссылке на попытку (LIKE, грубо) либо по корреляции, точное сравнение — по нагрузке. */
function payloadsWhere(tx: Tx, action: string, narrow: { readonly attemptId: string } | { readonly correlationId: string }): EventPayload[] {
  const rows = "attemptId" in narrow
    ? tx.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = ? AND entity_refs_json LIKE ?", [action, `%${JSON.stringify(narrow.attemptId)}%`])
    : tx.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = ? AND correlation_id = ?", [action, narrow.correlationId]);
  return rows.map((e) => JSON.parse(e.payload_json) as EventPayload);
}

/** Запись о первом приёме этого результата (те же попытка, назначение, fence) либо `null`. */
function findAccepted(tx: Tx, r: ResultEnvelope): AcceptanceFacts["acceptedBefore"] {
  const hit = payloadsWhere(tx, ACCEPTED_ACTION, { attemptId: r.attempt_id }).find((p) => sameFence(p, r));
  return hit === undefined ? null : { outcome: hit.outcome ?? "", epoch: hit.epoch ?? -1 };
}

function readFacts(tx: Tx, r: ResultEnvelope): AcceptanceFacts {
  const base = readCurrentWorkFacts(tx, r, { kind: "result" });
  const own = base.attempt === null ? undefined : tx.get<{ id: string; state: string }>("SELECT id, state FROM assignment WHERE id = ?", [base.attempt.assignment_id]);
  return { ...base, ownAssignment: own ?? null, acceptedBefore: findAccepted(tx, r) };
}

/** Одна запись истории на одну доставку: ключ — действие, корреляция и ссылки/fence/исход результата (разные fence с одной корреляцией не склеиваются). */
function alreadyRecorded(tx: Tx, action: string, r: ResultEnvelope): boolean {
  return payloadsWhere(tx, action, { correlationId: r.correlation_id }).some((p) => sameFence(p, r) && p.epoch === r.epoch && p.outcome === r.outcome);
}

/** История не принятого результата; `markLate` — попытка утратила владение (`late=1`). */
function recordHistory(tx: Tx, deps: AcceptDeps, r: ResultEnvelope, reason: string, markLate: boolean): void {
  if (alreadyRecorded(tx, LATE_ACTION, r)) return;
  const now = deps.clock.now();
  const a = tx.get<{ rev: number; late: number }>("SELECT rev, late FROM execution_attempt WHERE id = ?", [r.attempt_id]);
  if (a !== undefined && markLate && a.late === 0) tx.updateByRev({ table: "execution_attempt", key: { column: "id", value: r.attempt_id }, rev: a.rev, set: { late: 1, updated_at: now } });
  appendEvent(tx, {
    id: deps.newId(), originNodeId: deps.nodeId, sourceTs: now, receivedTs: now, confidence: "reported",
    actor: { kind: "system", id: "orchestration" }, action: LATE_ACTION, correlationId: r.correlation_id,
    entityRefs: a === undefined ? [] : [{ type: "execution_attempt", id: r.attempt_id, rev: a.rev }], result: reason,
    payload: { reason, ...payloadOf(r) },
  });
}

/** Первый приём — одна воспроизводимая запись в той же единице работы (повтор — duplicate — записей не добавляет). */
function recordAccepted(tx: Tx, deps: AcceptDeps, r: ResultEnvelope): void {
  const now = deps.clock.now();
  const rev = tx.get<{ rev: number }>("SELECT rev FROM execution_attempt WHERE id = ?", [r.attempt_id])?.rev ?? 0;
  appendEvent(tx, {
    id: deps.newId(), originNodeId: deps.nodeId, sourceTs: now, receivedTs: now, confidence: "reported",
    actor: { kind: "system", id: "orchestration" }, action: ACCEPTED_ACTION, correlationId: r.correlation_id,
    entityRefs: [{ type: "execution_attempt", id: r.attempt_id, rev }], result: "accepted", payload: payloadOf(r),
  });
}

/** Принимает результат iff он принадлежит текущей попытке текущего назначения с той же эпохой и fence, а состояние допускает исход. Закрытая задача и пауза — правило шлюза (P3D-02c). Внутри единицы работы `tx`. */
export function acceptResult(tx: Tx, deps: AcceptDeps, result: ResultEnvelope): AcceptOutcome {
  const facts = readFacts(tx, result);
  if (deps.mode === "accept_result") {
    if (!facts.task || !facts.attempt || !deps.ownerConfirmation) throw new Error("owner_not_verified");
    const binding: OwnerBinding = { taskId: facts.task.id, attemptId: result.attempt_id, action: "accept_result" };
    if (!deps.ownerVerifier?.consume(deps.ownerConfirmation, binding)) throw new Error("owner_not_verified");
  }
  const decision = decideAcceptance(facts, result.outcome);
  if (decision.kind === "duplicate") return { outcome: "duplicate" };
  if (decision.kind === "late") {
    recordHistory(tx, deps, result, decision.reason, decision.ownershipLost);
    return { outcome: "late", reason: decision.reason };
  }
  // P3D-02c: в `change` добавится `write: { kind: "result" }`; отказ шлюза (`task_closed`/`task_paused`) станет `late` через `decideAcceptance`.
  const change = changeCurrentWork(tx, result, { attemptTo: result.outcome }, deps.clock.now());
  if (!change.allow || !change.attemptMoved) throw new Error("fencing: шлюз отказал после решения «принять» в той же единице работы");
  recordAccepted(tx, deps, result);
  return { outcome: "accepted" };
}
