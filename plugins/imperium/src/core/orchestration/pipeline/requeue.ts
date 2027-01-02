import { rememberRetrySource } from "../../storage/uncertain-card-launch.ts";
import { currentSpecialist, moveSpecialistAttempt } from "../../storage/pipeline-specialist.ts";
// К8 (T1575, contract.md, стык 1): упавшая работа карточки снова ждёт пуска — прежняя попытка закрыта, заведена новая, ещё не
// отправленная. Пускает её шаг по общим пределам; сам надзор никого не пускает.
import { closeCardWaits } from "./wait-events.ts";
import { ATTEMPT_TRANSITIONS, transitionAttempt } from "../../domain/attempt-machine.ts";
import type { ExecutionState } from "../../domain/vocab.ts";
import { enqueue } from "../../storage/outbox.ts";
import { cancelReminders } from "../../storage/reminders.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { executorBlocked, type ExecutorPin } from "../assignment/executor-identity.ts";
import { changeCurrentWork, releaseAnsweredStop } from "../dispatch/current-work.ts";
import { supersedeGoneQuestion, supersedeUnknownQuestions } from "../dispatch/registry.ts";

export interface RequeueDeps {
  readonly pin: ExecutorPin;
  now(): number;
  newId(): string;
}

interface Work {
  readonly attempt: string;
  readonly assignment: string;
  readonly node: string;
  readonly host: string | null;
  readonly state: ExecutionState;
  readonly fenceEpoch: number;
  readonly fenceAttempt: number;
  readonly epoch: number;
  readonly thread: string | null;
}

const WORK = "SELECT a.id AS attempt, a.assignment_id AS assignment, a.node_id AS node, a.host_id AS host, a.execution_state AS state, " +
  "a.fence_epoch AS fenceEpoch, a.fence_attempt AS fenceAttempt, s.epoch AS epoch, a.thread_id AS thread FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id " +
  "JOIN assignment s ON s.id = a.assignment_id WHERE t.id = ?";

/** Закрывает попытку как сорвавшуюся; конечную — сорвавшуюся, остановленную — не трогает. `false` — закрыть нельзя. */
function closeFailed(tx: Tx, work: Work, now: number): boolean {
  if (ATTEMPT_TRANSITIONS[work.state].length === 0) return true;
  if (!transitionAttempt(work.state, "failed_infra").ok) return false;
  const changed = changeCurrentWork(tx, {
    attempt_id: work.attempt, assignment_id: work.assignment, epoch: work.epoch, fence_epoch: work.fenceEpoch, fence_attempt: work.fenceAttempt,
  }, {
    kind: "escalation", attemptTo: "failed_infra",
    // Задача ждала выяснения исхода этой попытки: она сорвалась, и выяснять больше нечего.
    release: { from: { availability: "unknown", block_reason: "unknown_attempt_state" }, to: { availability: "runnable", block_reason: null } },
  }, now);
  return changed.allow && changed.attemptMoved;
}

/** Вопрос ядра о треде или исходе пуска решён — перепуском либо сдачей работы: задача его ответа больше не ждёт. */
export function resolveGone(tx: Tx, deps: Pick<RequeueDeps, "now" | "newId">, work: Pick<Work, "attempt" | "node">, taskId: string): void {
  const marks = { clock: { now: deps.now }, nodeId: work.node, newId: deps.newId, createdBy: "pipeline" };
  const gone = supersedeGoneQuestion(tx, marks, work.attempt);
  if (supersedeUnknownQuestions(tx, marks, work.attempt) || gone) releaseAnsweredStop(tx, work.attempt, taskId, deps.now());
}

/** Заменённые попытки карточек заявки и попытки снятых проверок, у которых есть тред без намерения остановки. */
const STRAYS = "SELECT a.id AS attempt, a.node_id AS node, a.thread_id AS thread FROM pipeline_card c JOIN task t ON t.id = c.task_id " +
  "JOIN execution_attempt a ON a.task_id = t.id AND (a.id <> t.current_attempt_id OR (c.kind = 'verify' AND t.phase = 'cancelled')) " +
  "WHERE c.campaign_id = ? AND a.execution_state = 'failed_infra' AND a.thread_id IS NOT NULL " +
  "AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.dedupe_key = 'watch.stop:' || a.id)";

/** Тред, привязавшийся к уже заменённой попытке (ответ на создание пришёл поздно), по карточке лишний. */
export function stopStrays(tx: Tx, campaignId: string, now: number): void {
  for (const stray of tx.all<Pick<Work, "attempt" | "node" | "thread">>(STRAYS, [campaignId])) queueStop(tx, stray, now);
}

/** Прежний тред гасится раньше нового пуска: хост мог бы сам повторить его ход, и по карточке работали бы двое. */
export function queueStop(tx: Tx, work: Pick<Work, "attempt" | "node" | "thread">, now: number, again = ""): void {
  if (work.thread === null) return;
  enqueue(tx, {
    id: `stop-${work.attempt}${again}`, kind: "thread.stop", effectClass: "idempotent", payload: { threadId: work.thread },
    dedupeKey: `watch.stop:${work.attempt}${again}`, targetNodeId: work.node, correlationId: work.attempt, createdAt: now, createdBy: "pipeline",
    origin: { kind: "internal", step: "watch", nodeId: work.node },
  });
}

/**
 * Проверяющая работа, ставшая ненужной: попытка закрыта, тред гасится тем же путём, что при замене, задача отменена.
 * `false` — попытку закрыть нельзя, ничего не записано.
 */
export function withdrawWork(tx: Tx, deps: Pick<RequeueDeps, "now" | "newId">, taskId: string): boolean {
  const work = tx.get<Work>(WORK, [taskId]);
  const now = deps.now();
  if (work !== undefined) {
    if (!closeFailed(tx, work, now)) return false;
    resolveGone(tx, deps, work, taskId);
    queueStop(tx, work, now);
  }
  cancelReminders(tx, taskId, now);
  const { rev } = tx.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [taskId])!;
  tx.updateByRev({ table: "task", key: { column: "id", value: taskId }, rev, set: { phase: "cancelled", updated_at: now } });
  closeCardWaits(tx, taskId, now);
  return true;
}

/** Прежние попытки задачи с тредом: им остановку ставят снова, когда повторы выдачи кончились. */
const REPLACED = "SELECT a.id AS attempt, a.node_id AS node, a.thread_id AS thread FROM execution_attempt a JOIN task t ON t.id = a.task_id " +
  "WHERE a.task_id = ? AND a.thread_id IS NOT NULL AND (a.id <> t.current_attempt_id OR t.phase = 'cancelled')";

export function restopWork(tx: Tx, deps: Pick<RequeueDeps, "now" | "newId">, taskId: string): void {
  for (const work of tx.all<Pick<Work, "attempt" | "node" | "thread">>(REPLACED, [taskId])) queueStop(tx, work, deps.now(), `:${deps.newId()}`);
}

/**
 * Проверяющая сдала работу без вердикта и ушла в `review`: пуск из этой фазы ядро не принимает, поэтому замене задача
 * возвращается в `work` той же транзакцией. Прочие задачи не трогаются.
 */
export function reopenReview(tx: Tx, taskId: string, now: number): boolean {
  const open = tx.get<{ rev: number }>(
    "SELECT t.rev AS rev FROM task t JOIN pipeline_card c ON c.task_id = t.id WHERE t.id = ? AND t.phase = 'review' AND c.kind = 'verify' AND c.verdict IS NULL", [taskId],
  );
  if (open === undefined) return false;
  tx.updateByRev({ table: "task", key: { column: "id", value: taskId }, rev: open.rev, set: { phase: "work", updated_at: now } });
  return true;
}

/** `false` — пустить заново нельзя (нет попытки, исполнитель не закрепляется); ничего не записано. */
export function requeueWork(tx: Tx, deps: RequeueDeps, taskId: string, replacement?: string, unsent = false): boolean {
  const { pin } = deps;
  const work = tx.get<Work>(WORK, [taskId]);
  const now = deps.now();
  if (work === undefined) return false;
  const specialist = currentSpecialist(tx, taskId);
  if (specialist !== undefined && (!unsent || work.thread !== null)) return false;
  const assignmentId = replacement ?? work.assignment;
  if (executorBlocked(tx, { taskId, assignmentId }) !== undefined) return false;
  if (replacement !== undefined && work.state === "queued") {
    // Здесь только попытка без выдачи в хост. Старая запись остаётся в истории на своей модели.
    tx.run("UPDATE execution_attempt SET execution_state = 'superseded', rev = rev + 1, updated_at = ? WHERE id = ?", [now, work.attempt]);
  } else if (!closeFailed(tx, work, now)) return false;
  resolveGone(tx, deps, work, taskId);
  cancelReminders(tx, taskId, now);
  queueStop(tx, work, now);
  const id = deps.newId();
  const no = tx.get<{ n: number }>("SELECT MAX(attempt_no) AS n FROM execution_attempt WHERE task_id = ?", [taskId])!.n + 1;
  tx.run(
    "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, 'pipeline')",
    [id, taskId, assignmentId, no, work.node, work.host, work.fenceEpoch, work.fenceAttempt + 1, now, now],
  );
  rememberRetrySource(tx, work.attempt, id, now);
  const refused = pin(tx, { now, actor: { kind: "system", id: "pipeline" }, correlationId: id, newId: deps.newId }, { taskId, assignmentId, attemptId: id });
  // Закрепление уже проверено выше: отказ здесь — ошибка, единица откатывается целиком.
  if (refused !== undefined) throw new Error("pipeline: исполнитель не закрепился за новой попыткой");
  reopenReview(tx, taskId, now);
  // Ревизия — нынешняя: снятие блока, закрытие вопроса и возврат фазы выше её уже подняли.
  const { rev } = tx.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [taskId])!;
  tx.updateByRev({ table: "task", key: { column: "id", value: taskId }, rev, set: { current_attempt_id: id, updated_at: now } });
  if (specialist !== undefined) moveSpecialistAttempt(tx, specialist, id, now);
  return true;
}

/** Остановка хода без создания следующей попытки карточки. */
export function stopWorkWithoutRetry(tx: Tx, deps: RequeueDeps, taskId: string): void {
  const work = tx.get<Work>(WORK, [taskId]);
  if (work?.thread == null || !closeFailed(tx, work, deps.now())) return;
  cancelReminders(tx, taskId, deps.now());
  queueStop(tx, work, deps.now());
}
