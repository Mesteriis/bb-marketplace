// К5 (T1575, контракт «Стыки сервера» 9 и 11): вердикт по карточке заявки принимается только из попытки её проверяющей
// работы о её предмете и записывается в карточку этой работы. Решается по базе, а не по тексту поручения; независимость
// по модели проверяется поверх общими слоями. Задач вне заявок это не касается.
import { planReviewFlags } from "../domain/pipeline-plan.ts";
import { readPlanReview } from "../storage/pipeline-requirement-plan.ts";
import { reviewAnswerExample } from "../domain/review-finding.ts";
import { canonicalJson, sha256Hex } from "../storage/hash-chain.ts";
import { saveReviewFindings, validateReviewAnswers } from "../storage/review-findings.ts";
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
  : reader.get<{ task_id: string; provider: string | null; model: string | null; round: number; step: number | null; head: string | null }>(
    `SELECT c.task_id, a.provider_id AS provider, a.model, c.round, c.step, s.head_commit AS head
      FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id JOIN pipeline_card s ON s.task_id = c.subject_task_id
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
  readonly hash: string | null;
  readonly rev: number;
}

const REVIEWED = "SELECT (a.id = t.current_attempt_id AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.dedupe_key = 'watch.stop:' || a.id)) AS own, c.task_id AS work, c.round AS round, s.round AS subjectRound, c.verdict AS verdict, " +
  "c.verdict_text AS text, c.review_response_hash AS hash, st.rev AS rev FROM execution_attempt a JOIN pipeline_card c ON c.task_id = a.task_id JOIN task t ON t.id = a.task_id " +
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

function responseHash(reader: SqlReader, { findings, answers, outside, planAnswers }: ReviewVerifyPayload): string | null {
  const flags = [...(planAnswers ?? [])].sort((a, b) => a.flag < b.flag ? -1 : a.flag === b.flag ? 0 : 1);
  const resolved = (answers ?? []).map(({ no, state, note }) => ({ no, state, note })).sort((a, b) => a.no - b.no);
  const values = { findings: findings ?? [], answers: resolved, outside: outside ?? [],
    ...(flags.length ? { planAnswers: flags } : {}) };
  if (!values.findings.length && !values.answers.length && !values.outside.length && !flags.length) return null;
  return sha256Hex(canonicalJson(cleanerOf(reader as Tx)?.text(values) ?? values));
}

/**
 * Записанное этим проверяющим ещё раз: `ok` только на полное совпадение исхода и замечания в том же круге (повтор после
 * запоздавшего напоминания) — что бы с тех пор ни стало с его работой и ревизией предмета. Иное — отказ с записанным.
 */
function repeated(reader: SqlReader, { payload }: Envelope, subjectId: string, done: Reviewed) {
  const parsed = REVIEW_VERIFY_PAYLOAD.safeParse(payload);
  if (!parsed.success) throw new OperationError(operationError("invalid_payload", { field: String(parsed.error.issues[0]?.path[0] ?? "payload") }));
  const { result, comment, proofs } = parsed.data;
  const same = done.verdict === result && done.text === stored(reader, comment) && done.round === done.subjectRound
    && done.hash === responseHash(reader, parsed.data) && sameProofs(reader, done.work, proofs);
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
  { tx, attemptId, now }: OperationContext, subjectId: string, payload: ReviewVerifyPayload,
  read: ReadTesterSubject<SqlReader> | undefined,
): string | undefined {
  const checked = verifyWork(tx, attemptId, subjectId);
  const { result: verdict, comment, proofs } = payload;
  if (checked === undefined || attemptId === undefined) {
    if (proofs !== undefined || payload.findings?.length || payload.answers?.length || payload.planAnswers?.length) throw notPermitted("verify_work_required");
    return;
  }
  const work = checked.task_id;
  const text = stored(tx, comment);
  const hash = responseHash(tx, payload);
  const written = tx.get<{ verdict: string | null; text: string | null; hash: string | null }>(
    "SELECT verdict, verdict_text AS text, review_response_hash AS hash FROM pipeline_card WHERE task_id = ?", [work])!;
  if (written.verdict !== null) {
    if (written.verdict !== verdict || written.text !== text || written.hash !== hash || !sameProofs(tx, work, proofs)) throw notPermitted("verdict_recorded");
    return;
  }
  requirePlanAnswers(tx, work, payload);
  recordFindingResponse(tx, work, subjectId, checked, payload);
  if (proofs !== undefined) {
    const saved = prepareRequirementVerdict(tx, { verifyTaskId: work, attemptId, subjectTaskId: subjectId }, verdict, proofs, read);
    saveRequirementVerdict(tx, saved, now);
  }
  tx.run(`UPDATE pipeline_card SET verdict=?,verdict_text=?,verdict_at=?,review_response_hash=?,reviewed_head=?,rev=rev+1,updated_at=?
    WHERE task_id=?`, [verdict, text, now, hash, checked.head, now, work]);
  cancelReminders(tx, work, now);
  recordProviderSubmission(tx, work, now);
  return work;
}

function requirePlanAnswers(reader: SqlReader, review: string, { result, planAnswers = [] }: ReviewVerifyPayload): void {
  const plan = readPlanReview(reader, review);
  const flags = plan ? planReviewFlags(plan.cards).flags : [];
  const allowed = new Set(flags);
  const seen = new Set<string>();
  const repeated = new Set<string>();
  const foreign = new Set<string>();
  for (const { flag } of planAnswers) {
    if (!allowed.has(flag)) foreign.add(flag);
    if (seen.has(flag)) repeated.add(flag);
    seen.add(flag);
  }
  const missing = result === "pass" ? flags.filter(flag => !seen.has(flag)) : [];
  if (!missing.length && !foreign.size && !repeated.size) return;
  throw notPermitted("plan_answers", {
    ...(missing.length ? { missing: missing.join(", ") } : {}),
    ...(foreign.size ? { foreign: [...foreign].join(", ") } : {}),
    ...(repeated.size ? { repeated: [...repeated].join(", ") } : {}),
  });
}

function recordFindingResponse(
  tx: Tx, work: string, taskId: string, checked: { round: number; step: number | null },
  { result, comment, findings, answers = [] }: ReviewVerifyPayload,
): void {
  if (checked.step === null || checked.step < 0) return;
  const where = { work, taskId, round: checked.round, step: checked.step };
  const { open, ...issues } = validateReviewAnswers(tx, where, answers, result === "pass");
  const errors = Object.fromEntries(Object.entries(issues).filter(([, numbers]) => numbers.length).map(([key, numbers]) => [key, numbers.join(", ")]));
  const no = issues.missing[0] ?? open[0];
  if (Object.keys(errors).length) throw notPermitted("review_answers", {
    ...errors, example: no === undefined ? '{"answers":[]}' : reviewAnswerExample(no),
  });
  saveReviewFindings(tx, where, newFindings(result, findings, comment), answers);
}

function newFindings(result: ReviewVerifyPayload["result"], findings: ReviewVerifyPayload["findings"], comment: string | undefined) {
  if (result === "pass") {
    if (findings?.length) throw notPermitted("review_new_findings", {
      example: '{"result":"fail","findings":[{"place":"src/main.ts:12","problem":"Нет проверки","need":"Добавь проверку"}]}',
    });
    return [];
  }
  if (findings?.length) return findings;
  const need = comment?.trim().slice(0, 1500) || "Уточни замечание по вердикту";
  return [{ place: "Карточка", problem: "Замечание проверяющего", need }];
}
