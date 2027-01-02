import { commandCheckReport } from "../domain/check-digest.ts";
import { belongsToStartedWork } from "../storage/pipeline-started.ts";
import { isChangeWork } from "../domain/pipeline-change.ts";
import { changeLaunchHeld, damagedChange } from "../storage/applied-pipeline-change.ts";
// К6 (T1575, контракт «Стыки сервера» 3 и 12): границы политики `pipeline` — только карточки своей заявки и только пока
// заявка это позволяет. Проверяется по базе на сервере, а не исполнителем шага: область и состояние решают слои
// (`profile-layers`) в транзакции самой команды, тела команд и круг проверок — допуски ниже.
import { headBoundSteps } from "../domain/pipeline-checks.ts";
import { opponentStage, type ResearchStage } from "../domain/pipeline-research.ts";
import { qualityCheckOutcome } from "../storage/pipeline-quality.ts";
import { lastTaskReport } from "../storage/task-report.ts";
import { changeAfterResult, hasCurrentChangeProposal } from "../storage/pipeline-change-analysis.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { CommandScope } from "./envelope.ts";
import { operationError, OperationError } from "./errors.ts";
import type { PermissionAction } from "./permissions/vocab.ts";
import type { OperationAdmit } from "./registry.ts";

export const isPipeline = (actor: { readonly kind: string; readonly id: string }): boolean => actor.kind === "automation" && actor.id === "pipeline";

interface Card {
  readonly kind: string;
  readonly campaignId: string;
  readonly stageKey: string;
  readonly round: number;
  readonly planKey: string | null;
  readonly subject: string | null;
  readonly verdict: string | null;
  readonly asked: number | null;
  readonly branch: string | null;
  readonly head: string | null;
  readonly merge: string | null;
}

const cardOf = (reader: SqlReader, taskId: string | undefined): Card | undefined => (taskId === undefined ? undefined : reader.get<Card>(
  `SELECT kind, campaign_id AS campaignId, stage_key AS stageKey, plan_key AS planKey, round, subject_task_id AS subject, verdict, asked_round AS asked,
      head_branch AS branch, head_commit AS head, merge_json AS merge
     FROM pipeline_card WHERE task_id = ?`, [taskId],
));

/** Задача — карточка этой же заявки. */
const cardInRun = (reader: SqlReader, campaign: string, task: string): boolean => reader.get(
  "SELECT 1 AS x FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.task_id = ? AND c.campaign_id = ? AND t.campaign_id = c.campaign_id",
  [task, campaign],
) !== undefined;

/**
 * Состояние заявки, в чьей области команда; `undefined` — не заявка, обычная задача владельца, карточка чужой заявки либо
 * названный проект — не проект заявки.
 */
function runFor(reader: SqlReader, { campaign, task, project }: CommandScope) {
  if (campaign === undefined || (task !== undefined && !cardInRun(reader, campaign, task))) return undefined;
  return reader.get<{ state: string; finish_started: number }>(
    "SELECT r.state, r.finish_started FROM pipeline_run r JOIN campaign c ON c.id = r.campaign_id WHERE r.campaign_id = ? AND c.project_id = coalesce(?, c.project_id)",
    [campaign, project ?? null],
  );
}

const VIEWS: ReadonlySet<PermissionAction> = new Set(["task.view", "campaign.view"]);
/** Уже идущее доводится: приёмка и перевод на проверку перед ней (`admitCardTransition`). */
const CLOSING: ReadonlySet<string> = new Set(["paused", "waiting_owner"]);
const closes = (name: string, action: PermissionAction): boolean =>
  name === "task.transition" || name === "review.request" || action === "acceptance.record";

/**
 * Вправе ли шаг конвейера на это действие командой `name` в этой области. Читается в транзакции команды, поэтому заявка,
 * остановленная, пока пуск читал host, треда не получит.
 */
export function pipelineAllows(reader: SqlReader, scope: CommandScope, name: string, action: PermissionAction): boolean {
  const run = runFor(reader, scope);
  if (run === undefined) return false;
  const { state } = run;
  if (VIEWS.has(action)) return true;
  if (scope.campaign && damagedChange(reader, scope.campaign)) return false;
  if (scope.campaign && scope.task && (name === "task.assign" || name === "attempt.start")) {
    if (run.finish_started && !belongsToStartedWork(reader, scope.task)) return false;
    const card = cardOf(reader, scope.task);
    if (card && changeLaunchHeld(reader, scope.campaign, card.planKey, card.stageKey)) return false;
  }
  if (state === "running") return true;
  if (state === "waiting_owner" && changeAfterResult(reader, scope.campaign, scope.task)) {
    if (scope.task === undefined) return name === "task.create";
    if (name === "task.assign" || name === "attempt.start" || name === "review.reject") return true;
  }
  return CLOSING.has(state) && closes(name, action);
}

/** Список задач политике — только карточки заявки: задачи владельца в той же кампании ей не видны. */
export function listedFor<Row extends { readonly id: string }>(
  reader: SqlReader, actor: { readonly kind: string; readonly id: string }, { campaign }: CommandScope, visible: (row: Row) => boolean,
): (row: Row) => boolean {
  if (!isPipeline(actor)) return visible;
  return (row) => visible(row) && cardInRun(reader, campaign!, row.id);
}

const notGranted = () => new OperationError(operationError("permission_denied", { reason: "not_granted" }));

/** Вердикт политика поручает только проверяющей работе и только о её предмете. */
function grantsOwnSubject(card: Card | undefined, payload: unknown): boolean {
  const list = (payload as { authority?: { review_tasks?: unknown } } | undefined)?.authority?.review_tasks;
  if (list === undefined) return true;
  return card?.kind === "verify" && Array.isArray(list) && list.length === 1 && list[0] === card.subject;
}

export const admitCardAssign: OperationAdmit = ({ reader, envelope }) => {
  if (isPipeline(envelope.actor) && !grantsOwnSubject(cardOf(reader, envelope.scope.task), envelope.payload)) throw notGranted();
};

/** Новая задача под чужой держала бы её приёмку: родитель — только карточка той же заявки. */
export const admitCardCreate: OperationAdmit = ({ reader, envelope }) => {
  const stepping = isPipeline(envelope.actor);
  const run = stepping ? runFor(reader, envelope.scope) : undefined;
  if (run?.state === "waiting_owner" &&
    typeof (envelope.payload as { change_analysis_id?: unknown } | undefined)?.change_analysis_id !== "string") throw notGranted();
  const parent = (envelope.payload as { parent_id?: unknown } | undefined)?.parent_id;
  if (run?.finish_started && (typeof parent !== "string" || !belongsToStartedWork(reader, parent))) {
    throw new OperationError(operationError("permission_denied", { reason: "not_granted" }, { retryable: true }));
  }
  if (!stepping || typeof parent !== "string") return;
  if (cardOf(reader, parent)?.campaignId !== envelope.scope.campaign) throw notGranted();
};

/** Шаг сдаёт итог, вердикт проверяющего или текстовый отчёт оппонента текущей попытки. */
function readyForReview(reader: SqlReader, taskId: string | undefined): boolean {
  const card = cardOf(reader, taskId);
  if (card?.kind === "summary") return true;
  if (card?.kind === "verify") return card.verdict !== null;
  if (card?.kind !== "work" || taskId === undefined) return false;
  if (hasCurrentChangeProposal(reader, taskId)) return true;
  const stages = versionStages(reader, card);
  const stage = stages.find((one) => one.key === card.stageKey);
  return opponentStage({ stages }, stage) && lastTaskReport(reader, taskId)?.result === "pass";
}

/**
 * Перевод шагом: на проверку — только ради приёмки уже сделанного, вне `running` никаких иных. Прочих субъектов решает
 * `requireManual` в обработчике.
 */
export const admitCardTransition: OperationAdmit = ({ reader, envelope }) => {
  if (!isPipeline(envelope.actor)) return;
  const toReview = envelope.name === "review.request" || (envelope.payload as { to?: unknown } | undefined)?.to === "review";
  const { campaign, task } = envelope.scope;
  if (toReview ? !readyForReview(reader, task) : runFor(reader, envelope.scope)?.state !== "running"
    && !(task !== undefined && changeAfterResult(reader, campaign, task))) throw notGranted();
};

/**
 * Карточку заявки вручную не переводят, не назначают, не пускают и не возвращают — это делает только шаг конвейера
 * (контракт, стык 12). Исключение — сдача своей попыткой на проверку (`handover`): это инструмент исполнителя. Зовётся
 * обработчиком после доказательства цели, поэтому чужому о карточке ничего не говорит.
 */
export function requireManual(
  { tx, actor, attemptId }: { readonly tx: SqlReader; readonly actor: { readonly kind: string; readonly id: string }; readonly attemptId?: string | undefined },
  taskId: string, handover = false,
): void {
  if (isPipeline(actor) || cardOf(tx, taskId) === undefined) return;
  const own = handover && actor.kind === "agent" && attemptId !== undefined
    && tx.get("SELECT 1 AS x FROM execution_attempt WHERE id = ? AND task_id = ?", [attemptId, taskId]) !== undefined;
  if (!own) throw new OperationError(operationError("pipeline_managed"));
}

/**
 * Предмет, вердикт по которому эта проверяющая работа ещё должна: пока его можно вынести, сдавать её без него нельзя —
 * исполнитель кончит ход, и карточка встанет.
 */
export const verdictOwed = (reader: SqlReader, taskId: string): string | undefined => reader.get<{ subject: string }>(
  `SELECT v.subject_task_id AS subject FROM pipeline_card v
     JOIN pipeline_card s ON s.task_id = v.subject_task_id AND s.round = v.round
     JOIN pipeline_run r ON r.campaign_id = v.campaign_id
    WHERE v.task_id = ? AND v.kind = 'verify' AND v.verdict IS NULL AND r.state NOT IN ('done', 'stopped')`, [taskId],
)?.subject;

/**
 * Карточка незаконченной заявки: убранную в архив шаг не считает сделанной и принять уже не может, а из архива не
 * возвращают.
 */
export const heldByRun = (reader: SqlReader, taskId: string): boolean => reader.get(
  "SELECT 1 AS x FROM pipeline_card c JOIN pipeline_run r ON r.campaign_id = c.campaign_id WHERE c.task_id = ? AND r.state NOT IN ('done', 'stopped')",
  [taskId],
) !== undefined;

interface Step {
  readonly kind: string;
}

interface GateStage extends ResearchStage {
  readonly key: string;
  readonly verify?: readonly Step[];
}

function versionStages(reader: SqlReader, card: Card): readonly GateStage[] {
  const body = reader.get<{ body: string }>(
    `SELECT v.body_json AS body FROM pipeline_run r JOIN pipeline_version v ON v.pipeline_id = r.pipeline_id AND v.version = r.version
      WHERE r.campaign_id = ?`, [card.campaignId],
  )?.body;
  return body === undefined ? [] : (JSON.parse(body) as { stages: readonly GateStage[] }).stages;
}

/** Шаги проверки стадии той версии конвейера, на которой идёт заявка. */
const verifySteps = (reader: SqlReader, card: Card): readonly Step[] | undefined =>
  versionStages(reader, card).find((stage) => stage.key === card.stageKey)?.verify;

function commandsCompleted(reader: SqlReader, taskId: string, step: number, round: number, head?: string | null): boolean {
  const row = reader.get<{ outcome: "pass" | "fail" | null; report_json: string | null; commit_sha: string }>(
    "SELECT outcome, report_json, commit_sha FROM pipeline_check WHERE task_id = ? AND step = ? AND round = ?", [taskId, step, round],
  );
  if (!row || (head !== undefined && row.commit_sha !== head)) return false;
  return row.outcome === "pass" || (row.outcome === "fail" && commandCheckReport(row.report_json)?.preexisting === true);
}

function qualityCompleted(reader: SqlReader, taskId: string, step: number, round: number, head?: string | null): boolean {
  const check = reader.get<{ outcome: "pass" | "fail" | null; report_json: string | null; commit_sha: string }>(
    "SELECT outcome, report_json, commit_sha FROM pipeline_check WHERE task_id = ? AND step = ? AND round = ?", [taskId, step, round],
  );
  if (check === undefined || (head !== undefined && check.commit_sha !== head)) return false;
  const outcome = qualityCheckOutcome(check.outcome, check.report_json);
  return outcome === "pass" || outcome === "unmeasured";
}

/** Вердикт — этого круга, а не этой вершины: ревьюер мог смотреть её до тестов тестировщика (стык 8). */
const reviewPassed = (reader: SqlReader, taskId: string, step: number, round: number): boolean => reader.get(
  "SELECT 1 AS x FROM pipeline_card WHERE kind = 'verify' AND subject_task_id = ? AND step = ? AND round = ? AND verdict = 'pass'",
  [taskId, step, round],
) !== undefined;

/** Качество должно закончиться, а последние команды пройти на вливаемой вершине. */
function checksOnHead(reader: SqlReader, taskId: string, card: Card, steps: readonly Step[]): boolean {
  return headBoundSteps(steps).every(index => (steps[index]?.kind === "quality" ? qualityCompleted : commandsCompleted)(
    reader, taskId, index, card.round, card.head,
  ));
}

/** Конфликт слияния разобран: его карточка этого круга или позднее принята. */
const resolved = (reader: SqlReader, taskId: string, round: number): boolean => reader.get(
  `SELECT 1 AS x FROM pipeline_card c JOIN task t ON t.id = c.task_id
    WHERE c.kind = 'conflict' AND c.subject_task_id = ? AND c.round >= ? AND t.phase = 'accepted'`, [taskId, round],
) !== undefined;

/** Ветка карточки влита в ветку заявки на этом круге; у карточки без ветки вливать нечего. */
function merged(reader: SqlReader, taskId: string, card: Card): boolean {
  if (card.branch === null && card.head === null) return true;
  const merge = card.merge === null ? undefined : JSON.parse(card.merge) as { round: number; outcome: string };
  if (merge?.round !== card.round) return false;
  return merge.outcome === "merged" || (merge.outcome === "conflict" && resolved(reader, taskId, card.round));
}

/**
 * Почему шаг не принимает карточку; `undefined` — принимает. Причина уходит в `params.reason`: по ней исполнитель решает,
 * что доделать, а не повторяет отказ.
 */
function unmet(reader: SqlReader, taskId: string, card: Card | undefined): string | undefined {
  // Проверяющая работа принимается, когда вердикт вынесен; итог принимает владелец, не шаг.
  if (card?.kind === "verify") return card.verdict === null ? "round_not_passed" : undefined;
  if (card === undefined || card.kind === "summary") return "round_not_passed";
  // Разбор изменения стоит на стадии плана, но файлов не сдаёт и ревьюера не получает: разницу шаг проверил до приёмки.
  if (isChangeWork({ plan_key: card.planKey })) return undefined;
  const steps = verifySteps(reader, card);
  if (steps === undefined || !steps.every((step, index) =>
    (step.kind === "commands" ? commandsCompleted : step.kind === "quality" ? qualityCompleted : reviewPassed)(reader, taskId, index, card.round))) return "round_not_passed";
  if (card.asked === card.round) return "owner_asked";
  if (!checksOnHead(reader, taskId, card, steps)) return "commands_stale";
  return merged(reader, taskId, card) ? undefined : "not_merged";
}

const notPermitted = (reason: string) => new OperationError(operationError("acceptance_not_permitted", { reason }));

/** Отказ в приёмке карточки заявки: владельцу — `pipeline_managed`, агенту — всегда, шагу — пока условия не выполнены. */
function acceptanceRefusal(reader: SqlReader, actorKind: string, stepping: boolean, taskId: string): OperationError | undefined {
  if (stepping) {
    const reason = unmet(reader, taskId, cardOf(reader, taskId));
    return reason === undefined ? undefined : notPermitted(reason);
  }
  if (cardOf(reader, taskId) === undefined) return undefined;
  return actorKind === "agent" ? notPermitted("pipeline_only") : new OperationError(operationError("pipeline_managed"));
}

/** Приёмка карточки заявки; обычные задачи — как прежде. Зовётся обработчиком, то есть после проверки права. */
export function requireCardRound(reader: SqlReader, actor: { readonly kind: string; readonly id: string }, taskId: string): void {
  const refusal = acceptanceRefusal(reader, actor.kind, isPipeline(actor), taskId);
  if (refusal !== undefined) throw refusal;
}
