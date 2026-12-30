// К5 (T1575, контракт «Стыки сервера» 9 и 11): вердикт по карточке заявки принимается только из попытки её проверяющей
// работы о её предмете и записывается в карточку этой работы. Решается по базе, а не по тексту поручения; независимость
// по модели проверяется поверх общими слоями. Задач вне заявок это не касается.
import type { ReadTesterSubject } from "../ports/test-requirements.ts";
import { normalizedProofs, prepareRequirementVerdict, readRequirementVerdict, saveRequirementVerdict } from "./requirement-verdict.ts";
import { REVIEW_VERIFY_PAYLOAD, type RequirementProof, type ReviewVerifyPayload } from "./review-verify-payload.ts";
import { recordProviderSubmission } from "../storage/provider-limits.ts";
import { cancelReminders } from "../storage/reminders.ts";
import { cleanerOf } from "../storage/sanitizer.ts";
import { validResourceIndices } from "../storage/role-observation.ts";
import { resourceReports } from "../domain/role-observation.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { operationError, OperationError } from "./errors.ts";
import type { OperationAdmit, OperationContext } from "./registry.ts";
import type { ErrorParams } from "./result.ts";

/** Проверяющая работа о предмете и закреплённая при её пуске пара. */
const verifyWork = (reader: SqlReader, attemptId: string | undefined, subjectId: string) => (attemptId === undefined ? undefined
  : reader.get<{ task_id: string; provider: string | null; model: string | null }>(
    `SELECT c.task_id, a.provider_id AS provider, a.model FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id
      WHERE a.id = ? AND c.kind = 'verify' AND c.subject_task_id = ?`, [attemptId, subjectId],
  ));

const notPermitted = (reason: string, params: ErrorParams = {}) => new OperationError(operationError("acceptance_not_permitted", { reason, ...params }));

type Envelope = Parameters<OperationAdmit>[0]["envelope"];
/** Сколько записанного замечания называет отказ. */
const SHOWN = 500;

/** Заявка не закончена (пауза и ожидание владельца начатому дойти не мешают), проверяющая работа не отменена, и круг её — нынешний круг предмета. */
const stillOpen = (reader: SqlReader, work: string, subjectId: string): boolean => reader.get(
  `SELECT 1 AS x FROM pipeline_card w JOIN task t ON t.id = w.task_id JOIN pipeline_run r ON r.campaign_id = w.campaign_id
     JOIN pipeline_card s ON s.task_id = w.subject_task_id
    WHERE w.task_id = ? AND s.task_id = ? AND r.state IN ('running', 'paused', 'waiting_owner') AND t.phase NOT IN ('cancelled', 'archived') AND w.round = s.round`,
  [work, subjectId],
) !== undefined;

/** Проверяющая работа о предмете, которую вёл этот тред, и то, чем она кончилась. */
interface Reviewed {
  readonly work: string;
  /** `0` — тред снят: у работы другая попытка либо его треду поставлена остановка. */
  readonly own: number;
  readonly round: number;
  readonly subjectRound: number;
  readonly verdict: string | null;
  readonly text: string | null;
  readonly rev: number;
}

const REVIEWED = "SELECT (a.id = t.current_attempt_id AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.dedupe_key = 'watch.stop:' || a.id)) AS own, c.task_id AS work, c.round AS round, s.round AS subjectRound, c.verdict AS verdict, " +
  "c.verdict_text AS text, st.rev AS rev FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id JOIN task t ON t.id = a.task_id " +
  "JOIN pipeline_card s ON s.task_id = c.subject_task_id JOIN task st ON st.id = s.task_id " +
  "WHERE a.thread_node_id = ? AND a.thread_id = ? AND c.kind = 'verify' AND c.subject_task_id = ? ORDER BY c.round DESC, a.attempt_no DESC LIMIT 1";

const reviewedBy = (reader: SqlReader, { actor }: Envelope, subjectId: string): Reviewed | undefined =>
  (actor.thread_ref === undefined ? undefined : reader.get<Reviewed>(REVIEWED, [actor.thread_ref.nodeId, actor.thread_ref.localId, subjectId]));

/** Замечание таким, каким оно записано бы. */
const stored = (reader: SqlReader, comment: string | undefined): string | null =>
  (comment === undefined ? null : (cleanerOf(reader as Tx)?.text(comment) ?? comment));

function sameProofs(reader: SqlReader, work: string, proofs: readonly RequirementProof[] | undefined): boolean {
  const prior = readRequirementVerdict(reader, work)?.proofs;
  return JSON.stringify(prior) === JSON.stringify(proofs === undefined ? undefined : normalizedProofs(reader, proofs));
}

/**
 * Записанное этим проверяющим ещё раз: `ok` только на полное совпадение исхода и замечания в том же круге (повтор после
 * запоздавшего напоминания) — что бы с тех пор ни стало с его работой и ревизией предмета. Иное — отказ с записанным.
 */
function repeated(reader: SqlReader, { payload }: Envelope, subjectId: string, done: Reviewed) {
  const { result, comment } = (payload ?? {}) as { result?: unknown; comment?: string };
  const parsed = (payload as { proofs?: unknown } | null)?.proofs === undefined ? undefined : REVIEW_VERIFY_PAYLOAD.safeParse(payload);
  if (parsed?.success === false) throw new OperationError(operationError("invalid_payload", { field: "proofs" }));
  const same = done.verdict === result && done.text === stored(reader, comment) && done.round === done.subjectRound
    && sameProofs(reader, done.work, parsed?.data.proofs);
  if (same) return { repeated: [{ type: "task", id: subjectId, rev: done.rev }] };
  throw notPermitted("verdict_recorded", { verdict: done.verdict!, ...(done.text === null ? {} : { comment: done.text.slice(0, SHOWN) }) });
}

/** Сравниваем настройки BB с парой попытки, даже если на её пуске совпадение уже наблюдали. */
function requireAssignedModel(work: NonNullable<ReturnType<typeof verifyWork>>, observed: Parameters<OperationAdmit>[0]["toolModel"]): void {
  if (observed && work.provider !== null && work.provider !== observed.provider) throw notPermitted("model_mismatch");
  if (observed?.model === undefined || work.model === null || work.provider === null) {
    throw new OperationError(operationError("acceptance_not_permitted", { reason: "snapshot_unavailable" }, { retryable: true }));
  }
  if (work.model !== observed.model) throw notPermitted("model_mismatch");
}

/**
 * До проверки права и ревизии: автору карточки отказ называет это правило, а не общий отказ разделения обязанностей, и
 * ни один отказ не называет нынешнюю ревизию предмета — вердикт о прежнем содержимом не повторить с подсказанным числом.
 * Снятому проверяющему `ok` не отвечают никогда: проверку ведёт другой.
 */
export const admitCardVerdict: OperationAdmit = ({ reader, envelope, attemptId, toolModel }) => {
  const subject = envelope.scope.task;
  if (subject === undefined || reader.get("SELECT 1 AS x FROM pipeline_card WHERE task_id = ?", [subject]) === undefined) return;
  const done = reviewedBy(reader, envelope, subject);
  if (done !== undefined) {
    if (done.own === 0) throw notPermitted("verify_replaced");
    if (done.verdict !== null) {
      const raw = (envelope.payload as { resources?: unknown } | null)?.resources;
      if (raw !== undefined) {
        const report = resourceReports.safeParse(raw);
        if (!report.success || !validResourceIndices(reader, attemptId, report.data)) {
          throw new OperationError(operationError("invalid_payload", { field: "resources" }));
        }
      }
      return repeated(reader, envelope, subject, done);
    }
  }
  const work = verifyWork(reader, attemptId, subject);
  if (work === undefined) throw notPermitted("verify_work_required");
  if (!stillOpen(reader, work.task_id, subject)) throw notPermitted("verify_work_closed");
  requireAssignedModel(work, toolModel);
  const rev = reader.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [subject])?.rev;
  if (envelope.expected_rev !== undefined && envelope.expected_rev !== rev) throw notPermitted("subject_changed");
};

/**
 * Вердикт и замечание — в карточку проверяющей работы: по ним шаг видит исход, окно — замечание и время. Пишется один раз:
 * тот же повтор ничего не меняет, другой отклоняется.
 */
export function recordCardVerdict(
  { tx, attemptId, now }: OperationContext, subjectId: string, { result: verdict, comment, proofs }: ReviewVerifyPayload,
  read: ReadTesterSubject<SqlReader> | undefined,
): void {
  const work = verifyWork(tx, attemptId, subjectId)?.task_id;
  if (work === undefined || attemptId === undefined) {
    if (proofs !== undefined) throw notPermitted("verify_work_required");
    return;
  }
  const text = stored(tx, comment);
  const written = tx.get<{ verdict: string | null; text: string | null }>("SELECT verdict, verdict_text AS text FROM pipeline_card WHERE task_id = ?", [work])!;
  if (written.verdict !== null) {
    if (written.verdict !== verdict || written.text !== text || !sameProofs(tx, work, proofs)) throw notPermitted("verdict_recorded");
    return;
  }
  if (proofs !== undefined) {
    const saved = prepareRequirementVerdict(tx, { verifyTaskId: work, attemptId, subjectTaskId: subjectId }, verdict, proofs, read);
    saveRequirementVerdict(tx, saved, now);
  }
  tx.run("UPDATE pipeline_card SET verdict = ?, verdict_text = ?, verdict_at = ?, rev = rev + 1, updated_at = ? WHERE task_id = ?", [verdict, text, now, now, work]);
  cancelReminders(tx, work, now);
  recordProviderSubmission(tx, work, now);
}
