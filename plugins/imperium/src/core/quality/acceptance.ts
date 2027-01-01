import { commandFailureReviews, type FailedCommandReview } from "../storage/pipeline-command-check.ts";
// P7-06: что известно о задаче для приёмки — читается в транзакции команды. Полнота доказательств считается только по
// последнему запуску проверки текущей попытки (P7-14), второго расчёта нет; содержимое сверяется свежим наблюдением той же
// функцией кандидата; подтверждение проверки действует, пока названный им запуск остаётся последним.
import type { CheckObservation } from "../ports/file-check.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import { InvalidArgument, type Tx } from "../storage/unit-of-work.ts";
import { lastRunOfCurrentAttempt, lastRunsOfCurrentAttempts, mandatoryCriteria, taskEvidenceView } from "./check-store.ts";
import type { TaskEvidenceView } from "./criteria.ts";
import { candidateOf } from "./file-check.ts";
import { evidenceCompleteProjection } from "./index.ts";

/** Почему обязательный критерий не доказан. */
export type Unproven = "failed" | "unchecked" | "changed";

/** Постоянный отказ качества: код операции и плоские параметры без текстов критериев. */
export type AcceptanceRefusal =
  | { readonly code: "acceptance_requires_criteria" | "acceptance_candidate_changed" | "acceptance_requires_review" | "acceptance_open_subtask" }
  | {
    readonly code: "acceptance_requires_evidence";
    /** `criteria_json` — `[{id, reason}]` в порядке критериев; числа — по причинам. */
    readonly params: { readonly criteria_json: string; readonly failed: number; readonly unchecked: number; readonly changed: number };
  };

export interface AcceptanceFacts {
  readonly review_complete: boolean;
  readonly evidence_complete: boolean;
  /** «Владелец смотрит сам» (D1184): критериев нет, проверять нечего — оба признака выше ложны и не требуются. */
  readonly without_check?: true;
  readonly previous_failures_reviewed?: true;
  /** Первая причина по порядку D1000; нет поля — по качеству принять можно. */
  readonly refusal?: AcceptanceRefusal;
}

export interface AcceptanceInput {
  readonly taskId: string;
  /** Свежее наблюдение этой команды, уже сверенное со строками базы; `undefined` — его нет. */
  readonly observation: CheckObservation | undefined;
  /** Принимает владелец: без обязательного критерия он решает по отчёту. Прочим без критерия отказ. */
  readonly byOwner?: boolean;
  /** Принимает шаг конвейера (К6, T1575): наблюдения host у него нет, круг проверок сверяет `pipeline-gate`. */
  readonly byPipeline?: boolean;
}

type Linked = TaskEvidenceView["evidence"][number];

const live = ({ record }: Linked): boolean => record.level === "verified_by_run" && record.applicability === "current" && record.superseded_by === null;

/**
 * T1008: у одного критерия одновременно действуют `pass` и `fail`. Порядок, время и новый `pass` противоречие не снимают —
 * только явное замещение.
 */
export function contradicting(view: TaskEvidenceView): boolean {
  return view.criteria.some(({ id, version }) => {
    const results = new Set(view.evidence
      .filter((one) => live(one) && one.covers.some((cover) => cover.criterion_id === id && cover.criterion_version === version))
      .map(({ record }) => record.result));
    return results.has("pass") && results.has("fail");
  });
}

/**
 * Подзадача принята: фаза `accepted` либо архив после приёмки. Отменённая и непринятая архивная — не приняты. Кроме снятой
 * проверяющей работы конвейера: её круг заменён, а прохождение проверок нынешнего круга требуют ворота карточки.
 */
const openSubtask = (reader: SqlReader, taskId: string): boolean =>
  reader.get(
    `SELECT 1 AS x FROM task c WHERE c.parent_id = ? AND c.phase <> 'accepted'
       AND NOT (c.phase = 'archived' AND EXISTS (SELECT 1 FROM acceptance a WHERE a.task_id = c.id AND a.result = 'pass'))
       AND NOT (c.phase = 'cancelled' AND EXISTS (SELECT 1 FROM pipeline_card p WHERE p.task_id = c.id AND p.kind = 'verify')) LIMIT 1`, [taskId],
  ) !== undefined;

const completeRun = (reader: SqlReader, taskId: string) => {
  const run = lastRunOfCurrentAttempt(reader, taskId);
  return run?.complete === 1 ? run : undefined;
};

/** Последняя запись `review.verify` задачи — `pass` и названный ею запуск всё ещё последний у текущей попытки. */
export function reviewComplete(reader: SqlReader, taskId: string): boolean {
  const last = reader.get<{ command_id: string; result: string }>(
    `SELECT command_id, json_extract(payload_json, '$.result') AS result FROM event
      WHERE action = 'review.verify' AND result = 'ok' AND json_extract(payload_json, '$.task_id') = ? ORDER BY seq DESC LIMIT 1`, [taskId],
  );
  const run = completeRun(reader, taskId);
  if (last?.result !== "pass" || run === undefined) return false;
  const basis = reader.get<{ run_id: string }>("SELECT run_id FROM check_run_basis WHERE subject_kind = 'review' AND subject_id = ?", [last.command_id]);
  return basis?.run_id === run.run_id;
}

/**
 * Задачи из названных, где последняя запись `review.verify` — `pass` и названный ею запуск всё ещё последний у текущей
 * попытки. Два запроса на любое число задач. Только для доски: читает записи всех задач, поэтому порченая запись любой из
 * них делает чтение невозможным; приёмка и `view.task` спрашивают `reviewComplete` (D1108).
 */
export function reviewedTasks(reader: SqlReader, taskIds: readonly string[]): ReadonlySet<string> {
  const ids = JSON.stringify(taskIds);
  const runs = lastRunsOfCurrentAttempts(reader, ids);
  // По задаче — запись с наибольшим `seq`: при `max()` SQLite берёт остальные колонки из той же строки.
  const last = reader.all<{ task_id: string; verdict: string; run_id: string | null }>(
    `SELECT json_extract(e.payload_json, '$.task_id') AS task_id, json_extract(e.payload_json, '$.result') AS verdict, b.run_id, max(e.seq) AS seq
       FROM event e LEFT JOIN check_run_basis b ON b.subject_kind = 'review' AND b.subject_id = e.command_id
      WHERE e.action = 'review.verify' AND e.result = 'ok' AND json_extract(e.payload_json, '$.task_id') IN (SELECT value FROM json_each(?))
      GROUP BY task_id`, [ids],
  );
  return new Set(last.filter(({ task_id, verdict, run_id }) => {
    const run = runs.get(task_id);
    return verdict === "pass" && run?.complete === 1 && run.run_id === run_id;
  }).map(({ task_id }) => task_id));
}

/** Для показа: прочитать не удалось — `null`, «неизвестно». Признак доски, не приёмки. */
export function reviewedTasksIfReadable(reader: SqlReader, taskIds: readonly string[]): ReadonlySet<string> | null {
  try {
    return reviewedTasks(reader, taskIds);
  } catch {
    return null;
  }
}

/** Подпись недоказанного критерия по последнему полному запуску; сама полнота решается предикатом, не здесь. */
function unprovenBy(reader: SqlReader, runId: string | undefined, id: string, version: number): Unproven {
  const seen = reader.get<{ criterion_version: number; result: string }>(
    "SELECT criterion_version, result FROM check_result WHERE run_id = ? AND criterion_id = ?", [runId ?? "", id],
  );
  if (seen === undefined) return "unchecked";
  if (seen.criterion_version !== version) return "changed";
  return seen.result === "fail" ? "failed" : "unchecked";
}

function requiresEvidence(reader: SqlReader, taskId: string, missing: ReadonlySet<string>): AcceptanceRefusal {
  const run = completeRun(reader, taskId);
  const list = mandatoryCriteria(reader, taskId).filter(({ id }) => missing.has(id))
    .map(({ id, version }) => ({ id, reason: unprovenBy(reader, run?.run_id, id, version) }));
  const count = (reason: Unproven) => list.filter((one) => one.reason === reason).length;
  return {
    code: "acceptance_requires_evidence",
    params: { criteria_json: JSON.stringify(list), failed: count("failed"), unchecked: count("unchecked"), changed: count("changed") },
  };
}

type Content = { readonly fresh?: string };

/** Свежий кандидат, когда есть с чем сравнивать; содержимое неизвестно либо доказательства противоречат — `undefined`. */
function contentOf(view: TaskEvidenceView | undefined, observation: CheckObservation): Content | undefined {
  if (view === undefined) return {};
  // Наблюдение двойника хоста содержимого не доказывает — как и запуск с тем же признаком.
  const fresh = observation.simulated ? null : candidateOf(observation);
  return fresh === null || contradicting(view) ? undefined : { fresh };
}

interface Proof {
  readonly required: boolean;
  readonly proven: boolean;
  readonly missing: readonly string[];
}

function proofOf(reader: SqlReader, taskId: string, view: TaskEvidenceView | undefined): Proof | undefined {
  const mandatory = mandatoryCriteria(reader, taskId).map(({ id }) => id);
  // Без вида (нет полного запуска) не доказан ни один; иначе и признак, и перечень даёт один предикат.
  const proof = view === undefined ? { evidence_complete: false, missing: mandatory } : evidenceCompleteProjection(view);
  // Разрешает только признак, перечень отказ лишь объясняет. «Не доказано» без перечня — порченый вид: снимка нет (D1015).
  if (mandatory.length > 0 && !proof.evidence_complete && proof.missing.length === 0) return undefined;
  return { required: mandatory.length > 0, proven: proof.evidence_complete, missing: proof.missing };
}

interface State extends Proof {
  readonly stale: boolean;
  readonly reviewed: boolean;
  readonly open: boolean;
}

/** Порядок причин постоянный (D1000): называется первая. */
function refusalOf(reader: SqlReader, taskId: string, state: State): AcceptanceRefusal | undefined {
  if (!state.required) return { code: "acceptance_requires_criteria" };
  if (!state.proven) return requiresEvidence(reader, taskId, new Set(state.missing));
  if (state.stale) return { code: "acceptance_candidate_changed" };
  if (!state.reviewed) return { code: "acceptance_requires_review" };
  return state.open ? { code: "acceptance_open_subtask" } : undefined;
}

const hasMandatory = (reader: SqlReader, taskId: string): boolean => mandatoryCriteria(reader, taskId).length > 0;

/** Без критерия доказывать нечего и читать у хоста нечего: остаётся только незакрытая подзадача. */
const ownerLooks = (reader: SqlReader, taskId: string): AcceptanceFacts => ({
  review_complete: false, evidence_complete: false, without_check: true,
  ...(openSubtask(reader, taskId) ? { refusal: { code: "acceptance_open_subtask" } as const } : {}),
});

/** Приёмка по проверке: доказательства последнего запуска против свежего наблюдения. */
function checkedFacts(reader: SqlReader, taskId: string, observation: CheckObservation): AcceptanceFacts | undefined {
  const view = taskEvidenceView(reader, taskId);
  const content = contentOf(view, observation);
  if (content === undefined) return undefined;
  const proof = proofOf(reader, taskId, view);
  if (proof === undefined) return undefined;
  const state: State = {
    ...proof, stale: view !== undefined && content.fresh !== view.candidate_sha,
    reviewed: reviewComplete(reader, taskId), open: openSubtask(reader, taskId),
  };
  const refusal = refusalOf(reader, taskId, state);
  return {
    review_complete: state.reviewed, evidence_complete: state.required && state.proven && !state.stale && !state.open,
    ...(refusal === undefined ? {} : { refusal }),
  };
}

/** Доказательства обязательных критериев полны по последнему запуску и открытых подзадач нет. */
function steppedFacts(reader: SqlReader, taskId: string): AcceptanceFacts | undefined {
  if (!hasMandatory(reader, taskId)) return ownerLooks(reader, taskId);
  const proof = proofOf(reader, taskId, taskEvidenceView(reader, taskId));
  if (proof === undefined) return undefined;
  const reviewed = proof.proven ? [] : acceptedFailures(reader, taskId);
  const missing = new Set(proof.missing.filter(id => !reviewed.some(one => one.criterionId === id)));
  const refusal = missing.size ? requiresEvidence(reader, taskId, missing)
    : openSubtask(reader, taskId) ? ({ code: "acceptance_open_subtask" } as const) : undefined;
  const basis = reviewed.length && refusal === undefined ? { previous_failures_reviewed: true as const } : { without_check: true as const };
  return { review_complete: false, evidence_complete: proof.proven, ...basis, ...(refusal === undefined ? {} : { refusal }) };
}

function acceptedFailures(reader: SqlReader, taskId: string): readonly FailedCommandReview[] {
  const { approved } = commandFailureReviews(reader, taskId);
  if (!approved.length) return approved;
  return approved.filter(basis => mandatoryCriteria(reader, taskId).some(({ id, version, expect }) =>
    id === basis.criterionId && version === basis.criterionVersion && expect?.kind === "command" && expect.value === basis.command));
}

/** Признаки для приёмки; `undefined` — снимка нет: наблюдения нет, содержимое неизвестно либо доказательства противоречат. */
export function acceptanceFacts(reader: SqlReader, { taskId, observation, byOwner, byPipeline }: AcceptanceInput): AcceptanceFacts | undefined {
  if (byPipeline === true) return steppedFacts(reader, taskId);
  if (byOwner === true && !hasMandatory(reader, taskId)) return ownerLooks(reader, taskId);
  return observation === undefined ? undefined : checkedFacts(reader, taskId, observation);
}

export interface BasisInput {
  readonly taskId: string;
  readonly now: number;
  readonly by: string;
}

/** Запуск, на который опирается запись; у записи без запуска — пусто. */
export interface RunBasis {
  readonly run_id?: string;
  readonly run_no?: number;
}

function writeBasis(tx: Tx, kind: "review" | "acceptance", subjectId: string, { taskId, now, by }: BasisInput): RunBasis {
  const run = completeRun(tx, taskId);
  if (run === undefined) return {};
  tx.run(
    "INSERT INTO check_run_basis (subject_kind, subject_id, run_id, run_no, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [kind, subjectId, run.run_id, run.run_no, now, now, by],
  );
  return { run_id: run.run_id, run_no: run.run_no };
}

/** Подтверждение называет полный запуск, последний на момент команды; такого нет — не называет ничего. */
export const recordReview = (tx: Tx, input: BasisInput & { readonly commandId: string }): RunBasis => writeBasis(tx, "review", input.commandId, input);

/**
 * Строка приёмки и запуск, по которому принято. Без запуска записывается только приёмка задачи без обязательного критерия
 * (D1184) — это и есть «без автоматической проверки»; у задачи с критерием без полного запуска приёмки не бывает.
 */
export function recordAcceptance(tx: Tx, input: BasisInput & { readonly id: string; readonly byPipeline?: boolean }): RunBasis & { readonly without_check?: true; readonly previous_failures_reviewed?: readonly FailedCommandReview[] } {
  tx.run(
    "INSERT INTO acceptance (id, task_id, by_identity, result, created_at, updated_at, created_by) VALUES (?, ?, ?, 'pass', ?, ?, ?)",
    [input.id, input.taskId, input.by, input.now, input.now, input.by],
  );
  if (!hasMandatory(tx, input.taskId)) return { without_check: true };
  const basis = writeBasis(tx, "acceptance", input.id, input);
  if (basis.run_id === undefined) throw new InvalidArgument("Приёмка без запуска проверки не записывается.", "acceptance_without_run");
  const previous = input.byPipeline ? acceptedFailures(tx, input.taskId) : [];
  return previous.length ? { ...basis, previous_failures_reviewed: previous } : basis;
}
