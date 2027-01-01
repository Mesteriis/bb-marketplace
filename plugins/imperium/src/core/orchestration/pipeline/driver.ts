import { cardCheckWords } from "../../domain/pipeline-check-words.ts";
import { commandFailureReviews } from "../../storage/pipeline-command-check.ts";
import { qualityCheckOutcome } from "../../storage/pipeline-quality.ts";
import { projectRuleFiles } from "./project-rule-brief.ts";
import { reopenReviewAnswers } from "../../storage/review-findings.ts";
import { liveRepairCommands, liveRepairNote } from "./live-repair.ts";
import { LIVE_REPAIR_PREFIX } from "../../domain/live.ts";
import { repairCardLimitReached } from "../../domain/pipeline-plan.ts";
import type { CheckDigestRenderer } from "../../domain/check-digest.ts";
import { mapRefreshMayRun, readRefreshWork } from "../../storage/project-map-refresh.ts";
import { reviewIdeaReference } from "../../storage/review-ideas.ts";
import { reviewReferenceFiles } from "./review-reference.ts";
import type { SchemeInspect } from "../../ports/scheme-inspect.ts";
import { INTRODUCTION_SCHEME_STAGE, SCHEME_PIPELINE, SCHEME_STAGE, SCHEME_PATH } from "./builtin-scheme.ts";
import { checkSchemeSubmission, isSchemeCard, recordComposedScheme, schemeChangedNote, schemeContext, schemeContextDocument, schemeProblemNote } from "./scheme-compose.ts";
import { maskIntroductionReport, parseIntroductionReport, reviewLocations, reviewSubjects } from "./introduction-reports.ts";
import { reviewMergeSubjects } from "../../storage/introduction-findings.ts";
import { readIntroductionReportEntries, readIntroductionReports, readReviewMergePacket, reviewMergeAbandoned, saveIntroductionReport, type ReviewLocation } from "../../storage/introduction-reports.ts";
import { readIntroductionWishes } from "../../storage/pipeline-introduction.ts";
import { maskSecrets, safeReportPath } from "../../context/sensitive/mask.ts";
import { inventoryDocuments, INLINE_PART_CHARS, partDocuments, recheckDocuments, reviewMergeDocuments, wishDocuments, type IntroductionDocument } from "./introduction-materials.ts";
import { isIntroduction } from "../../domain/introduction.ts";
import { abandonReviewMerge, activeIntroductionPlan, introductionOutput, readIntroductionInventory, readIntroductionOptions, type IntroductionOptions, type IntroductionRecord } from "./introduction.ts";
import { finishIntroduction, pipelineRunsPort } from "./run-port.ts";
import { inRun } from "../../ports/stage-brief.ts";
import { checkedScope, scopeGrants, type ScopeState } from "../../storage/pipeline-card-scope.ts";
import { displayProtected, expectedPaths, protectedWaitParams, recordScope, workBudget } from "./card-scope.ts";
import { changeAlternativesFingerprint, rememberChangeAlternatives } from "../../storage/change-alternatives.ts";
import { hasOpenProductQuestion } from "../../storage/product-question-read.ts";
import { clearLegacyProductWaits, outsideSeatWaiting } from "../../storage/pipeline-wait-clock.ts";
import { checkProductDraft, choiceHold } from "./requirement-choice-flow.ts";
import { retireRequirementChoice } from "../../storage/requirement-choice.ts";
import { pauseWorkTime } from "./work-time.ts";
import { appliedChanges, pendingChangeRevision, appliedPlan, changeLaunchHeld, damagedChange, changePreview, changeProgressFingerprint, changeRevisionFile, changeWorkFingerprint, hasOpenProposal, mergeKey, replacedPreparationKey, retiredPlanKeys, reviewKey } from "../../storage/applied-pipeline-change.ts";
import { readJson } from "../../storage/pipeline-requirement-plan.ts";
import { publishChangeRevision } from "./change-revision-file.ts";
import { specialistCauseLabel } from "../../domain/pipeline-specialist.ts";
import { lastTaskReport } from "../../storage/task-report.ts";
import { currentSpecialist, readSpecialist } from "../../storage/pipeline-specialist.ts";
import { collectSpecialist, specialistBaseKey, specialistCandidate, unavailableSpecialist, type SpecialistCause } from "./specialist.ts";
import { mainThreadCooling } from "./main-thread.ts";
import { analysisAllowed, analysisCreateFailure, analysisFailure, changeBasisOf, holdDamagedChange } from "./change-analysis.ts";
import { CHANGE_REANALYSIS_EXHAUSTED, isChangeWork, type PipelineChangeImpact } from "../../domain/pipeline-change.ts";
import { analysisImpact, changeAfterResult, changeBasisCurrent, changeTaskKey, hasCurrentChangeProposal, nextChangeAnalysis, queueChangeReanalysis, submittedChangeProposal } from "../../storage/pipeline-change-analysis.ts";
import { noteSeatWaits } from "./wait-events.ts";
import type { LaunchSweep } from "./fair-seats.ts";
import { forgetStall, observeStall } from "./stall.ts";
// К6 (T1575, design.md §5): исполнение действий шага. Шаг решает, что делать; здесь это делается готовыми командами ядра
// от имени политики `pipeline`, git-портом ветки заявки и записями конвейера. Ничего не запоминается в памяти: всё, что
// уже сделано, видно в базе, поэтому проход можно звать после любой перезагрузки. Только карточки этой заявки.
import { keepAdditionalBranches, keepPriorCopy, previousBranches } from "../../storage/prior-branches.ts";
import { keepSkipped, keepStripped } from "../../storage/skipped-paths.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { encodeUuidV7 } from "../../domain/index.ts";
import type { RustCorePort } from "../../domain/dependencies.ts";
import type { QualityStep } from "../../domain/pipeline-checks.ts";
import type { RepoRefusal } from "../../ports/repo-refusal.ts";
import type { BranchError, CommitOutcome, MergeOutcome, RequestBranchPort, RequestBranchTarget, ThreadWorkspace } from "../../ports/request-branch.ts";
import { metaDelete, metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { occupiedPlaces, seatHolders } from "../dispatch/launch.ts";
import { LAUNCH_ATTEMPT_READY, LAUNCH_SENT, SEAT_QUEUE_PREFIX } from "../../storage/pipeline-seats.ts";
import { isFrozen } from "../stop/freeze.ts";
import { readRole } from "../../storage/profiles.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import { belongsToStartedWork } from "../../storage/pipeline-started.ts";
import { advance, finishStartedPause, mayAct, openCard, type CardFacts, type StepAction, type StepInput } from "./advance.ts";
import { checkCommandKey, checkKey, failedCommands, readResult, savedCommandResult, standingRuns, type CommandsResult } from "./commands.ts";
import { activeCheckStart, cardCheckStarts, finishCheckStart, interruptedTooOften, recordCheckStart, wholeCheckStarts } from "./check-attempts.ts";
import { readCardFacts } from "./facts.ts";
import { mayReturn, type LaunchCaps } from "./limits.ts";
import { durableRefusal, lastOrdinaryAttempt, ordinaryAttemptsExhausted, paused, readRefusal, refusalAtQuestion, refuse, storeRefusal, type Refusal, type Refusals } from "./refusals.ts";
import { previousFailuresBrief } from "./brief.ts";
import { resultFile } from "./result-file.ts";
import { collectQuality, startQuality, type QualityDriverPort } from "./quality-check.ts";
import { performanceControl } from "./performance-control.ts";
import { collectWholeQuality, discoverWholeQuality, includeQuality, needsWholeQuality, unavailableWholeQuality } from "./whole-quality.ts";
import { qualityFailureText } from "./quality-notes.ts";
import { restopWork, withdrawWork } from "./requeue.ts";
import { lastWords, questionWords } from "./reports.ts";
import { introductionPlanRoom, pinnedPlans, readPlan, unreadPlans, type StageFile, type UnreadPlan } from "./plans.ts";
import { parseSchemeChanges } from "../../domain/scheme-proposal.ts";
import { proposalDiff, proposeScheme, readSchemeProposal, schemeProposalRemoved } from "../../storage/project-scheme.ts";
import { SCHEME_ADVICE_STEP, schemeArchitect, schemeAuthor, schemeChangesPath } from "./scheme-design.ts";
import { adviceFingerprint, cardScheme, keepScheme, measureScheme, pinSchemeRunBase, rememberSchemeAdvice, schemeAdviceRound,
  schemeBasis, schemeComment, schemeLine, schemeRunBase, type SchemeGraphPort, type SchemeOutcome } from "./scheme-check.ts";
import { pinPlanWithEstimate } from "./plan-estimate-events.ts";
import { removeRequirementVerdict, requirementsVersion, saveRequirementsEdition } from "../../storage/pipeline-requirements.ts";
import { activeRequirementsRoute, readAcceptedRequirements, requirementsEditionOf, sameRequirements } from "./requirements-flow.ts";
import type { PlanWorkOrigin } from "../../domain/pipeline-requirements.ts";
import { coveredRequirementPlan } from "../../storage/pipeline-requirement-plan.ts";
import { acceptanceGroup, readRequirementData, requirementBasis } from "../../storage/pipeline-requirement-facts.ts";
import { requirementProjection } from "../../storage/pipeline-requirement-view.ts";
import { LIVE_STEP, type LiveRequirement, type LiveRow } from "../../domain/live.ts";
import { liveRequired, readLivePlan, saveLivePlan } from "../../storage/live-plan.ts";
import { readLive, saveLiveUnchecked } from "../../storage/live-store.ts";
import type { RequirementLiveReport } from "../../storage/pipeline-requirement-view.ts";
import { rememberRequirementFailures, saveRequirementSnapshot, savePlanWorkOrigin, type RequirementSnapshot } from "../../storage/pipeline-requirement-snapshot.ts";
import { parseRequirements, requirementsRoute } from "./requirements.ts";
import type { PlanRejection } from "./plan-file.ts";
import { isResearch, opponentStage, proposalCommand, researchStep, researchSurvey } from "./research.ts";
import {
  addCard, deadlineAfterWait, finishCheck, patchCard, patchRun, pauseAfterFinishing, readCard, readChecks, readRun, readVersion, rerunCheck, setCardMerge, setRunStage, setRunState,
  setSeatWait, startCheck, touchRun, type NewCard, type Stamp,
} from "./store.ts";
import { noteSeatRead, type ThreadAttempt } from "../dispatch/seat-reads.ts";
import { currentCardsForClock, workingForClock } from "./seat-clock.ts";
import { NOTE_KEY, type OwnerStage, type PipelineCard, type PipelineRun, type PipelineVersion, type StageRole, type ThreadTurn, type WaitReason, type WorkStage } from "./types.ts";
import { requestBody, requestFile } from "../../ports/stage-brief.ts";
import { copyChangeLocation, outsideTests, specialistScope, type CopyChange } from "../../domain/test-files.ts";
import { namedService } from "../../domain/service-paths.ts";
import { verifierWrites } from "./verifier-writes.ts";
import {
  asIsRulesCurrent, checkReport, FIX_KEY, forgetWholeAsIs, resetCheckedOffer, saveCheckedResult, storedCheck, wholeAsIs, wholeCheckKey, wholeCheckOf, wholeCommands,
  brokenWholeTail, wholeFailureWarning, wholeOfferState, wholeRepair, wholeUnavailableWarning, type WholeCheckPort, type WholeCheckReport, type WholeCheckResult,
} from "./whole-check.ts";

import {
  effectiveProjectCheck, FILES_UNREADABLE, forgetProjectCheckProgress, knownProjectCheck, pinProjectCheckBase, projectCheckBase, projectCheckProgress,
  projectCheckReport, projectCommandEvidence, saveProjectCheckProgress, sharedProjectCheck, unavailableProjectCheck,
  type CheckProgress, type ProjectProgress, type PassportCheck, type ProjectCheckSelection,
} from "./project-check.ts";
import { currentProjectSetting, shownProjectSetting, usesProjectCheck } from "./project-check-settings.ts";
import { checkOnBaseline } from "../../domain/project-passport.ts";
import { failedCommand, failedProjectCheck, failedWholeCommand, ruleChecksCurrent, type ProjectCommandEvidence, type RuleCheckEvidence } from "../../storage/pipeline-whole-check.ts";
import { ruleCommands } from "../../storage/project-rules.ts";

export interface DriverCommand {
  readonly name: string;
  readonly scope: { readonly campaign: string; readonly task?: string; readonly project?: string };
  readonly payload: unknown;
  readonly commandId: string;
  readonly expectedRev?: number;
  readonly stopped?: () => boolean;
}

type DriverFailure = { readonly ok: false; readonly code: string; readonly reason?: string; readonly retryable?: boolean };

export type DriverResult =
  | { readonly ok: true; readonly refs: readonly { readonly type: string; readonly id: string }[] }
  | DriverFailure;

/** Машина проекта: где лежит репозиторий и от какого коммита заводится ветка заявки. */
export interface Machine {
  readonly hostId: string;
  readonly repository: string;
  readonly head: string;
}

export interface DriverPorts {
  readonly uow: UnitOfWork;
  readonly nodeId: string;
  now(): number;
  newId(): string;
  command(command: DriverCommand): Promise<DriverResult>;
  machine(projectId: string, campaignId?: string): Promise<Machine | RepoRefusal | undefined>;
  /** Готовый опубликованный профиль пары на машине; публикует его только команда владельца. */
  profile(reader: SqlReader, pair: StageRole, hostId: string): string | undefined;
  caps(reader: SqlReader, campaign: string): LaunchCaps;
  /** Последнее состояние хода каждого прочитанного треда. */
  turnStates(threadIds: readonly string[]): Promise<ReadonlyMap<string, ThreadTurn>>;
  liveTurnEnded?(threadId: string): Promise<boolean>;
  readonly branch: Pick<RequestBranchPort, "open" | "workspaceOf" | "commit" | "merge" | "put" | "changes" | "cardScope" | "branchOf" | "ahead" | "head" | "specialistEvidence">;
  /** Плагин выгружен: идущий проход новых действий не берёт — их сделает следующий запуск. */
  stopped(): boolean;
  /** Исключение действия — в журнал: проход идёт дальше. */
  report(error: unknown): void;
  /** Отказы действий этого запуска плагина: паузы повторов и счёт подряд. */
  readonly refusals: Refusals;
  /** Идущие сейчас запуски команд этого запуска плагина. */
  readonly running: Set<string>;
  /** Запускает долгую работу, не задерживая проход. */
  detach(work: () => Promise<void>): void;
  /** Ядро графа: цикл в плане. */
  readonly core: RustCorePort;
  readonly quality?: QualityDriverPort;
  readonly wholeCheck?: WholeCheckPort;
  readonly renderCheckDigest?: CheckDigestRenderer;
  readonly introductionRecord?: IntroductionRecord;
  readonly schemeInspect?: SchemeInspect<Tx>;
  readonly schemeGraph?: SchemeGraphPort;
  readonly reviewChange?: (source: PipelineChangeImpact, body: unknown, run: PipelineRun, version: PipelineVersion, asOf: number) =>
    Promise<{ readonly ok: true; readonly proposal: unknown; readonly discussion?: true } | { readonly ok: false; readonly code: string }>;
  /** Файл из рабочей копии треда; `undefined` — host не ответил. */
  readFile(hostId: string, root: string, path: string): Promise<StageFile | undefined>;
  readPassportFiles?(target: RequestBranchTarget, head: string): Promise<ReadonlyMap<string, string> | undefined>;
  readBlob?(machine: Machine, head: string, path: string): Promise<StageFile | undefined>;
  readIntroductionBlob?(machine: Machine, head: string, path: string): Promise<StageFile | undefined>;
}

const ACTOR = "pipeline";

interface TaskRow {
  readonly phase: string;
  readonly rev: number;
  readonly assignment: string | null;
  readonly thread: string | null;
  readonly title: string;
}

interface Pass {
  readonly holdLaunch: boolean;
  readonly queued: Set<string>;
  readonly limited: Set<string>;
  readonly ports: DriverPorts;
  readonly run: PipelineRun;
  readonly version: PipelineVersion;
  readonly project: string;
  readonly cards: readonly CardFacts[];
  readonly turns: ObservedTurns;
  readonly planOrigin?: Omit<PlanWorkOrigin, "planKey"> | undefined;
  readonly introduction?: IntroductionOptions | undefined;
}

/** Постоянный идентификатор: повтор после перезагрузки получает прежний ответ, а не вторую задачу. */
function stableId(parts: readonly (string | number | null)[]): string {
  const hash = sha256Hex(canonicalJson(parts));
  const random = Uint8Array.from({ length: 10 }, (_, i) => Number.parseInt(hash.slice(12 + i * 2, 14 + i * 2), 16));
  const id = encodeUuidV7(Number.parseInt(hash.slice(0, 12), 16), random);
  if (!id.ok) throw new Error(id.error.message);
  return id.value;
}

const taskRow = (reader: SqlReader, id: string): TaskRow => reader.get<TaskRow>(
  "SELECT t.phase AS phase, t.title AS title, t.rev AS rev, t.current_assignment_id AS assignment, a.thread_id AS thread FROM task t " +
    "LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = ?", [id],
)!;

/** Почему действие не выполнено; `undefined` — сделано либо ждёт своей очереди. */
type Refused = string | undefined;

class RepositoryRefused extends Error {
  constructor(readonly refusal: RepoRefusal) {
    super(refusal.refused);
  }
}

/** Связь есть, но Git отказал: передаём причину общему учёту отказов шага. */
async function machineOf(pass: Pass): Promise<Machine | undefined> {
  const found = await pass.ports.machine(pass.project, pass.run.campaign_id);
  if (found !== undefined && "refused" in found) throw new RepositoryRefused(found);
  return found;
}

const PREVIOUS_BLOCKS: ReadonlySet<string> = new Set([
  "previous_thread_alive", "previous_thread_stopping", "previous_thread_background", "previous_thread_refused", "previous_thread_unread",
]);

function stepParams(refused: string | RepoRefusal): { readonly code: string } & Readonly<Record<string, string>> {
  if (typeof refused === "string") return PREVIOUS_BLOCKS.has(refused) ? { code: "attempt_still_open", reason: refused } : { code: refused };
  const { refused: code, setting, configFile, configIssue } = refused;
  return { code, ...(setting ? { setting } : {}), ...(configFile ? { configFile } : {}), ...(configIssue ? { configIssue } : {}) };
}
/** Исход придёт позже: запуск команд учтёт его сам. */
const LATER = Symbol("later");

/** Причина отказа порта: у отказа host — его слово, иначе код адаптера. */
function because(error: BranchError): string {
  if (error.repoRefusal !== undefined) throw new RepositoryRefused(error.repoRefusal);
  return error.code === "AdapterRejected" ? error.originalDetail ?? error.code : error.code;
}
function failed(result: DriverResult): Refused {
  if (result.ok) return undefined;
  if (result.code === "attempt_still_open" && result.reason !== undefined && PREVIOUS_BLOCKS.has(result.reason)) return result.reason;
  return result.code;
}

const stamp = (ports: DriverPorts): Stamp => ({ actor: ACTOR, now: ports.now() });

function write<T>(ports: DriverPorts, change: (tx: Tx) => T): T {
  const done = ports.uow.run(change);
  if (!done.ok) throw new Error(`pipeline: ${done.error.code}/${done.error.reason}`);
  return done.value;
}

const target = (pass: Pass, machine: Machine): RequestBranchTarget => ({ hostId: machine.hostId, repository: machine.repository, request: pass.run.campaign_id });

/** Команда по задаче карточки; ревизию называет сама задача. */
async function onTask(pass: Pass, taskId: string, name: string, payload: unknown, project?: string, commandId = pass.ports.newId(),
  stopped?: () => boolean): Promise<DriverResult> {
  const { rev } = pass.ports.uow.read((reader) => taskRow(reader, taskId));
  const scope = { campaign: pass.run.campaign_id, task: taskId, ...(project === undefined ? {} : { project }) };
  return pass.ports.command({ name, scope, payload, commandId, expectedRev: rev, ...(stopped === undefined ? {} : { stopped }) });
}

const isReviewMerge = (pass: Pass, taskId: string): boolean =>
  pass.introduction !== undefined && cardOf(pass, taskId)?.stage_key === "ex-merge";

/** Задача карточки заводится в `inbox`; пускают из `ready`. */
async function prepare(pass: Pass, taskId: string): Promise<DriverFailure | undefined> {
  for (const [from, to] of [["inbox", "analysis"], ["analysis", "ready"]] as const) {
    if (pass.ports.uow.read((reader) => taskRow(reader, taskId)).phase !== from) continue;
    const moved = await onTask(pass, taskId, "task.transition", { to });
    if (!moved.ok) return moved;
  }
  return undefined;
}

/** Вопросы одной карточки пишутся на неё, и заявка идёт дальше; остальные — о самой заявке (стык 13). */
const CARD_WAITS: readonly WaitReason[] = [
  "returns_exceeded", "conflict_unresolved", "merge_filter", "check_cancelled", "command_unavailable", "thread_failed", "silent", "permission_pending",
  "step_refused", "report_blocked", "protected_paths",
  // О самой заявке эти два не спрашивают, когда дело в одной карточке: неснимаемая приёмка и конфликт без места в пределе.
  "reconcile_question", "limit_cards",
];

interface OfferedResult {
  readonly result_head: string;
  readonly fileHash: string;
  readonly snapshot?: RequirementSnapshot;
  readonly projectSetting?: string;
}

function resultMarks(offered: OfferedResult | undefined) {
  if (!offered) return {};
  return { resultFileHash: offered.fileHash,
    ...(offered.projectSetting && offered.projectSetting !== "auto" ? { projectSetting: offered.projectSetting } : {}),
    ...(offered.snapshot ? { resultSnapshotHash: sha256Hex(canonicalJson(offered.snapshot)) } : {}) };
}

function putSnapshot(tx: Tx, snapshot: RequirementSnapshot, card: PipelineCard | undefined, now: number): boolean {
  return card?.task_id === snapshot.summaryTaskId && card.round === snapshot.round
    && requirementBasis(tx, snapshot.runId) === snapshot.basis && saveRequirementSnapshot(tx, snapshot, now);
}

/** Пока Git писал итог, владелец мог отменить карточку либо добавить доработку. */
function stillOffers(tx: Tx, pass: Pass, taskId: string | null): boolean {
  const current = readRun(tx, pass.run.campaign_id);
  if (current?.rev !== pass.run.rev || current.seq !== pass.run.seq || taskId === null) return false;
  const task = tx.get<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [taskId]);
  return task !== undefined && !["cancelled", "archived", "accepted"].includes(task.phase);
}

/** Вопрос владельцу. У карточки в вопросе о заявке остаётся только отметка «спрошено»: шаг не повторит вопрос. */
function waitOwner(pass: Pass, reason: WaitReason, params: Readonly<Record<string, string | number>>, taskId: string | null, offered?: OfferedResult, durableKey?: string): void {
  write(pass.ports, (tx) => {
    if (taskId !== null && isReviewMerge(pass, taskId)) {
      abandonReviewMerge(tx, pass.ports, cardOf(pass, taskId));
      return;
    }
    const by = stamp(pass.ports);
    const waitParams: Record<string, string | number> = { ...params, ...resultMarks(offered) };
    if (offered !== undefined && schemeProposalRemoved(tx, pass.run.campaign_id)) waitParams.schemeRemoved = 1;
    const wait = { wait_reason: reason, wait_params: waitParams, wait_since: by.now };
    const own = taskId !== null && CARD_WAITS.includes(reason);
    // Вопрос о заявке задаёт только идущая: остановленная, пока читали host, вопросов не получает.
    const current = readRun(tx, pass.run.campaign_id)!;
    if (!own && current.state !== "running") return;
    if (current.finish_started && (taskId === null
      ? !["cards_waiting", "limit_time", "profile_missing", "step_refused"].includes(reason)
      : !belongsToStartedWork(tx, taskId))) return;
    if (offered !== undefined && (!stillOffers(tx, pass, taskId) || hasOpenProposal(tx, pass.run.campaign_id))) return;
    const card = taskId === null ? undefined : readCard(tx, taskId)!;
    // Уже спрошенное не переписывается: номер изменения заявки без перемен не растёт.
    if (card !== undefined && card.asked_round === card.round && (!own || card.wait_reason === reason)) return;
    if (offered?.projectSetting !== undefined && currentProjectSetting(tx, pass.project) !== offered.projectSetting) return;
    if (offered?.snapshot && !putSnapshot(tx, offered.snapshot, card, by.now)) return;
    if (taskId !== null) patchCard(tx, taskId, { asked_round: card!.round, ...(own ? wait : {}) }, by);
    if (durableKey !== undefined) storeRefusal(tx, durableKey, refusalAtQuestion(pass.ports.refusals.get(durableKey), taskId), by.now);
    if (own) return;
    patchRun(tx, pass.run.campaign_id, { ...wait, ...(offered && { result_head: offered.result_head }) }, by);
    setRunState(tx, pass.run.campaign_id, "waiting_owner", by);
  });
}

/** Состояние заявки сейчас, а не в начале прохода: пауза или остановка могли прийти между действиями. */
const allowed = (pass: Pass, kind: StepAction["kind"]): boolean =>
  pass.ports.uow.read(reader => !damagedChange(reader, pass.run.campaign_id)
    && (!pass.introduction?.refresh || mapRefreshMayRun(reader, pass.run.campaign_id))
    && mayAct(readRun(reader, pass.run.campaign_id)!.state, kind));

type Of<K extends StepAction["kind"]> = Extract<StepAction, { kind: K }>;

const cardOf = (pass: Pass, taskId: string): CardFacts => pass.cards.find((card) => card.task_id === taskId)!;

/** Что заводится: задача с постоянным идентификатором и пометка карточки. */
async function place(pass: Pass, card: Omit<NewCard, "task_id" | "campaign_id">, title: string, parent: string | null,
  origin?: PlanWorkOrigin, onPlaced?: (tx: Tx, now: number, taskId: string) => void): Promise<Refused> {
  const campaign = pass.run.campaign_id;
  const done = await pass.ports.command({
    // Проект команда берёт из заявки: политика его не называет.
    name: "task.create", scope: { campaign },
    // Команды карточки ядро заводит обязательными критериями вместе с задачей.
    payload: { title, ...(parent === null ? {} : { parent_id: parent }), ...(card.commands?.length ? { commands: card.commands } : {}) },
    commandId: stableId([campaign, "create", card.stage_key, card.kind, card.plan_key, card.subject_task_id, card.step, card.round,
      ...(origin ? [origin.planTaskId, origin.planRound, origin.planHead] : [])]),
  });
  if (!done.ok) {
    if (parent === null && pass.ports.uow.read(reader => readRun(reader, campaign)?.finish_started)) return undefined;
    return done.code;
  }
  const task = done.refs.find((ref) => ref.type === "task")!;
  write(pass.ports, (tx) => {
    if (readCard(tx, task.id) !== undefined) return;
    const by = stamp(pass.ports);
    addCard(tx, { ...card, task_id: task.id, campaign_id: campaign }, by);
    if (origin && !savePlanWorkOrigin(tx, task.id, origin, by.now)) throw new Error("plan_work_origin_changed");
    onPlaced?.(tx, by.now, task.id);
    if (card.kind !== "verify" && !readRun(tx, campaign)?.finish_started) setRunStage(tx, campaign, card.stage_key, by);
  });
  return undefined;
}

const stageTitle = (pass: Pass, key: string): string => pass.version.stages.find((one) => one.key === key)!.title;

/** «Конфликт слияния» (design.md §4): та же стадия и проверки, задание — влить ветку заявки и разрешить названные файлы. */
function conflictOf(pass: Pass, originId: string): { readonly title: string; readonly what: string; readonly commands: readonly string[] | null } {
  const origin = cardOf(pass, originId);
  const files = origin.merge!.files.join(", ");
  const { title } = pass.ports.uow.read((reader) => taskRow(reader, originId));
  return {
    title: `Конфликт слияния: ${title}`,
    // Решение конфликта проходит те же команды, что исходная карточка.
    commands: origin.commands,
    what: `Влей ветку заявки \`${pass.run.branch}\` в свою копию и разреши конфликты. Файлы: ${files}`,
  };
}

function stageCommands(pass: Pass, key: string): readonly string[] | null {
  const stage = pass.version.stages.find((one) => one.key === key);
  if (stage?.kind !== "agent" || !stage.produces || researchStep(pass.version, stage) !== "proposal") return null;
  if (!stage.verify.some(({ kind }) => kind === "commands")) return null;
  return [proposalCommand(stage.produces.replaceAll("{run}", pass.run.campaign_id))];
}

function create(pass: Pass, action: Of<"create">): Promise<Refused> {
  const conflict = action.card_kind === "conflict" ? conflictOf(pass, action.subject_task_id!) : undefined;
  const plan = action.plan;
  const pinned = pass.planOrigin;
  const origin = pinned?.fanoutKey === action.stage_key && plan ? { ...pinned, planKey: plan.key } : undefined;
  return place(pass, {
    stage_key: action.stage_key, kind: action.card_kind, plan_key: plan?.key ?? null, role: action.role, label: plan?.label ?? null,
    what: conflict?.what ?? plan?.what ?? null, commands: conflict?.commands ?? plan?.commands ?? stageCommands(pass, action.stage_key),
    subject_task_id: action.subject_task_id, step: null, round: action.round,
  }, conflict?.title ?? plan?.title ?? stageTitle(pass, action.stage_key), pass.run.finish_started ? action.subject_task_id : null, origin);
}

/** Чем проверяющая роль занята — первым словом названия своей задачи и треда. */
const CHECKS: Readonly<Record<string, string>> = { "imperium-reviewer": "Ревью", "imperium-tester": "Тест" };

/** Проверяющая работа — дочерняя задача предмета: на доске она круг внутри его карточки. */
function verify(pass: Pass, action: Of<"verify">): Promise<Refused> {
  const subjectId = action.subject_task_id;
  const review = pass.ports.uow.read(reader => {
    const subject = readCard(reader, subjectId)!;
    return { title: taskRow(reader, subjectId).title, tooLong: previousFailuresBrief(reader, subject, action.round)?.complete === false };
  });
  if (review.tooLong) return returnOrAsk(pass, subjectId, cardCheckWords.reviewListTooLong, { reason: "commands", kind: "review_list_too_long" });
  return place(pass, {
    stage_key: action.stage_key, kind: "verify", plan_key: null, role: action.role.role, label: null, what: null, commands: null,
    subject_task_id: action.subject_task_id, step: action.step, round: action.round,
  }, `${CHECKS[action.role.role] ?? "Проверка"}: ${review.title}`, action.subject_task_id);
}

async function assign(pass: Pass, action: Of<"assign">): Promise<Refused> {
  const result = await assignResult(pass, action);
  return result && !blocked(pass, action) ? failed(result) : undefined;
}

async function assignResult(pass: Pass, action: Of<"assign">): Promise<DriverResult | undefined> {
  const machine = await machineOf(pass);
  if (machine === undefined) return { ok: false, code: "machine_unavailable", retryable: true };
  const unready = await prepare(pass, action.task_id);
  if (unready !== undefined) return unready;
  // Подготовка уже началась. Выгрузка остановит вход в следующее действие в perform.
  if (blocked(pass, action)) return undefined;
  const profile = pass.ports.uow.read((reader) => pass.ports.profile(reader, action.role, machine.hostId));
  if (profile === undefined) {
    const code = missingProfile(pass, action);
    return code === undefined ? undefined : { ok: false, code, retryable: false };
  }
  // Право вердикта — только проверяющей работе и только о её предмете (стык 12).
  const subject = cardOf(pass, action.task_id).subject_task_id;
  const card = cardOf(pass, action.task_id);
  const authority = card.kind === "verify" && card.step !== LIVE_STEP && subject !== null ? { authority: { review_tasks: [subject] } } : {};
  return onTask(pass, action.task_id, "task.assign", { profile_revision_id: profile, assignee_node_id: pass.ports.nodeId, assignee_host_id: machine.hostId, ...authority });
}

function missingProfile(pass: Pass, action: Of<"assign">): Refused {
  const card = cardOf(pass, action.task_id);
  if (card.step === LIVE_STEP) return "profile_missing";
  if (card.step === SCHEME_ADVICE_STEP) return withdraw(pass, [action.task_id]);
  const stage = pass.version.stages.find((one) => one.key === card.stage_key);
  if (isChangeWork(cardOf(pass, action.task_id)) || isReviewMerge(pass, action.task_id) || opponentStage(pass.version, stage)) return "profile_missing";
  waitOwner(pass, "profile_missing", { role: action.role.role, model: action.role.model.model_id }, null);
  return undefined;
}

/** Есть ли свободное место по общему пределу: ожидание места — не отказ, команда не уходит и ничего не пишется. */
const seatFree = (pass: Pass, card: CardFacts): boolean => pass.ports.uow.read((reader) => {
  const seat = card.kind === "verify" ? "review" : "author";
  const caps = pass.ports.caps(reader, pass.run.campaign_id);
  return occupiedPlaces(reader, "", seat) < (seat === "review" ? caps.reviewers : caps.authors);
});

function hasProjectBaseline(pass: Pass): boolean {
  return pass.ports.readPassportFiles !== undefined
    || pass.ports.uow.read(reader => ruleCommands(reader, pass.run.campaign_id).length > 0);
}

/**
 * Ветка заявки, от которой заводится копия карточки, с текстом заявки целиком файлом: поручение несёт только его начало.
 * Повторный вызов отвечает той же веткой, тот же текст — прежней вершиной.
 */
async function readyBranch(pass: Pass, machine: Machine, card: PipelineCard): Promise<Refused> {
  const where = target(pass, machine);
  if (isIntroduction(pass.version) && pass.introduction === undefined) return "introduction_options_missing";
  const opened = await pass.ports.branch.open(where, pass.introduction?.commit ?? machine.head);
  if (!opened.ok) return because(opened.error);
  if (!isIntroduction(pass.version) && (opened.value.created || opened.value.head === machine.head) && hasProjectBaseline(pass)) {
    write(pass.ports, tx => pinProjectCheckBase(tx, card.campaign_id, opened.value.head, pass.ports.now()));
  }
  if (opened.value.created && pass.ports.schemeGraph && !isIntroduction(pass.version)) {
    write(pass.ports, tx => pinSchemeRunBase(tx, card.campaign_id, opened.value.head, pass.ports.now()));
  }
  if (isSchemeCard(pass.run, card)) {
    const refused = await putSchemeContext(pass, machine, card);
    if (refused !== undefined || pass.introduction !== undefined) return refused;
  }
  if (pass.introduction !== undefined) {
    const documents = card.stage_key === "ex-merge"
      ? write(pass.ports, tx => pinReviewMergePacket(tx, pass, card))
      : pass.ports.uow.read(reader => introductionMaterials(reader, pass, card));
    if (documents === undefined) return "introduction_inventory_unavailable";
    for (const document of documents) {
      const saved = await pass.ports.branch.put(where, inRun(document.path, pass.run.campaign_id), document.text, "Материалы знакомства", pass.run.author);
      if (!saved.ok) return because(saved.error);
    }
    if (card.stage_key !== "ex-split") return undefined;
  }
  const ruleFiles = pass.ports.uow.read(reader => projectRuleFiles(reader, card));
  for (const file of ruleFiles) {
    const saved = await pass.ports.branch.put(where, file.path, file.text, "Правила проекта", pass.run.author);
    if (!saved.ok) return because(saved.error);
  }
  const found = pass.ports.uow.read((reader) => reader.get<{ text: string }>(
    pass.introduction === undefined
      ? "SELECT r.text FROM campaign c JOIN requirement r ON r.campaign_id = c.id AND r.contract_rev_id = c.contract_rev_id WHERE c.id = ? AND r.code = 'R-1' AND r.status = 'active'"
      : "SELECT title AS text FROM campaign WHERE id = ?",
    [pass.run.campaign_id],
  ));
  if (found === undefined) return undefined;
  const reference = pass.ports.uow.read(reader => reviewIdeaReference(reader, pass.run.campaign_id));
  if (reference !== undefined) {
    for (const file of reviewReferenceFiles(pass.run.campaign_id, reference)) {
      const saved = await pass.ports.branch.put(where, file.path, file.text, "Справка ревью", pass.run.author);
      if (!saved.ok) return because(saved.error);
    }
  }
  const put = await pass.ports.branch.put(where, requestFile(pass.run.campaign_id), requestBody(found.text, pass.run.prompt), "Текст заявки", pass.run.author);
  return put.ok ? undefined : because(put.error);
}

function pinReviewMergePacket(tx: Tx, pass: Pass, card: PipelineCard): IntroductionDocument[] | undefined {
  const runId = pass.run.campaign_id;
  const round = activeIntroductionPlan(tx, runId)?.round;
  const live = readCard(tx, card.task_id);
  if (round === undefined || live?.round !== card.round || readRun(tx, runId)?.state !== "running" ||
    ["accepted", "archived", "cancelled"].includes(taskRow(tx, card.task_id).phase)) return undefined;
  if (readReviewMergePacket(tx, card.task_id, card.round, round) === undefined) {
    const packet = reviewMergeSubjects(tx, runId, round).map(({ id }) => id);
    saveIntroductionReport(tx, { taskId: card.task_id, cardRound: card.round, planRound: round, masked: 0, report: { packet } });
  }
  return reviewMergeDocuments(tx, runId, round, card);
}

async function putSchemeContext(pass: Pass, machine: Machine, card: PipelineCard): Promise<Refused> {
  const document = write(pass.ports, tx => schemeContextDocument(tx, pass.run, pass.project, card, pass.ports.now()));
  if (document === undefined) return "scheme_map_required";
  const saved = await pass.ports.branch.put(target(pass, machine), document.path, document.text, "Материалы схемы", pass.run.author);
  return saved.ok ? undefined : because(saved.error);
}

function introductionMaterials(reader: SqlReader, pass: Pass, card: PipelineCard): IntroductionDocument[] | undefined {
  if (card.stage_key === "ex-split") {
    const inventory = readIntroductionInventory(reader, pass.run.campaign_id);
    return inventory?.commit === pass.introduction?.commit && inventory !== undefined ? inventoryDocuments(inventory) : undefined;
  }
  if (card.plan_key === null) return [];
  const layout = activeIntroductionPlan(reader, pass.run.campaign_id);
  if (layout === undefined) return undefined;
  const position = layout.plan.cards.findIndex(part => part.key === card.plan_key);
  const paths = card.stage_key === "ex-recheck" ? undefined
    : layout.plan.cards[position]?.paths?.map(path => card.stage_key === "ex-review" ? safeReportPath(path) : path);
  const material = paths === undefined || JSON.stringify(paths).length <= INLINE_PART_CHARS ? [] : partDocuments(layout.round, position + 1, paths);
  if (material === undefined) return undefined;
  if (card.stage_key === "ex-review") {
    const wishes = wishDocuments(readIntroductionWishes(reader, pass.run.campaign_id));
    return wishes === undefined ? undefined : [...material, ...wishes];
  }
  if (card.stage_key !== "ex-recheck") return material;
  const subjects = reviewSubjects(reader, pass.run.campaign_id, layout.round, card.plan_key);
  if (JSON.stringify(subjects).length <= INLINE_PART_CHARS) return material;
  const check = recheckDocuments(layout.round, position + 1, subjects);
  return check === undefined ? undefined : [...material, ...check];
}

/** Тред прежней попытки этой карточки: самый поздний из тех, что не нынешняя. */
const PRIOR = "SELECT a.thread_id AS thread FROM execution_attempt a JOIN task t ON t.id = a.task_id " +
  "WHERE a.task_id = ? AND a.thread_id IS NOT NULL AND a.id <> t.current_attempt_id ORDER BY a.attempt_no DESC LIMIT 1";

/** Коммиты ветки `known` уже вошли в `branch`. */
async function covers(pass: Pass, machine: Machine, branch: string, known: string): Promise<{ readonly refused: Refused } | boolean> {
  const missed = await pass.ports.branch.ahead(target(pass, machine), known, branch);
  return missed.ok ? !missed.value : { refused: because(missed.error) };
}

/** Ветка копии прежней попытки, в которой есть коммиты сверх ветки заявки; `null` — называть нечего. */
async function priorBranch(pass: Pass, machine: Machine, thread: string): Promise<{ readonly refused: Refused } | string | null> {
  const found = await pass.ports.branch.branchOf(thread);
  // У треда не стало и окружения — брать нечего; хост не ответил — пуск подождёт, чтобы работу не потерять.
  if (!found.ok) return found.error.code === "AdapterRejected" ? null : { refused: because(found.error) };
  if (found.value === null || found.value === pass.run.branch) return null;
  const added = await pass.ports.branch.ahead(target(pass, machine), found.value, null);
  if (!added.ok) return { refused: because(added.error) };
  return added.value ? found.value : null;
}

/** Прежнюю копию трогаем только после подтверждённого конца хода и фона. */
async function savePriorCopy(pass: Pass, machine: Machine, card: PipelineCard, thread: string): Promise<void> {
  const workspace = await pass.ports.branch.workspaceOf(thread);
  if (!workspace.ok || workspace.value.hostId !== machine.hostId || workspace.value.branch === pass.run.branch) return;
  const { seat } = (await pass.ports.turnStates([thread])).get(thread) ?? {};
  const fixed = seat === "idle" || seat === "failed" || seat === "gone"
    ? await commitWorkspace(pass, machine, card.task_id, card.task_id, workspace.value)
    : undefined;
  const complete = fixed !== undefined && "committed" in fixed && keptEntirely(fixed.committed);
  write(pass.ports, (tx) => keepPriorCopy(tx, card, complete ? null : workspace.value.path, pass.ports.now()));
}

function keptEntirely(done: CommitOutcome): boolean {
  return (done.outcome === "committed" || done.outcome === "clean") && !done.skipped?.count;
}

/** Закоммиченная работа предыдущих попыток: последняя ветка и все ветки, которые она ещё не включает. */
async function keepPriorWork(pass: Pass, machine: Machine, taskId: string): Promise<Refused> {
  const { card, previous, prior } = pass.ports.uow.read((reader) => {
    const card = readCard(reader, taskId)!;
    return { card, previous: previousBranches(reader, card), prior: reader.get<{ thread: string }>(PRIOR, [taskId]) };
  });
  if (prior === undefined || card.head_commit !== null) return undefined;
  await savePriorCopy(pass, machine, card, prior.thread);
  const branch = await priorBranch(pass, machine, prior.thread);
  if (branch === null) return undefined;
  if (typeof branch !== "string") return branch.refused;

  const others: string[] = [];
  for (const old of previous) {
    if (old === branch) continue;
    const kept = await covers(pass, machine, branch, old);
    if (typeof kept !== "boolean") return kept.refused;
    if (!kept) others.push(old);
  }
  if (branch === card.head_branch && others.length === previous.length - 1) return undefined;
  write(pass.ports, (tx) => {
    const fresh = readCard(tx, taskId);
    if (fresh === undefined || fresh.round !== card.round || fresh.head_branch !== card.head_branch || fresh.head_commit !== null) return;
    const by = stamp(pass.ports);
    if (branch !== card.head_branch) patchCard(tx, taskId, { head_branch: branch }, by);
    keepAdditionalBranches(tx, card, branch, others, by.now);
  });
  return undefined;
}

/** Перед пуском: коммиты прежней попытки названы, записанная вершина снята, ветка заявки готова. */
async function readyWork(pass: Pass, machine: Machine, taskId: string): Promise<Refused> {
  const specialist = pass.ports.uow.read((reader) => currentSpecialist(reader, taskId));
  if (specialist !== undefined) {
    const where = target(pass, machine);
    const opened = await pass.ports.branch.open({ ...where, request: specialistBaseKey(taskId) }, specialist.packet.head);
    if (!opened.ok) return because(opened.error);
    return opened.value.head === specialist.packet.head ? undefined : "branch_moved";
  }
  const unread = await keepPriorWork(pass, machine, taskId);
  if (unread !== undefined) return unread;
  // Автор берётся за работу заново — записанная вершина станет чужой; ветка остаётся для поручения.
  const card = pass.ports.uow.read((reader) => readCard(reader, taskId))!;
  if (card.kind !== "verify" && card.head_commit !== null) write(pass.ports, (tx) => void patchCard(tx, taskId, { head_commit: null }, stamp(pass.ports)));
  return readyBranch(pass, machine, card);
}

/** Отказ пуска ядро запоминает за идентификатором, а он временный по сути: каждый проход спрашивает заново. */
async function launch(pass: Pass, action: Of<"launch">): Promise<Refused> {
  const card = cardOf(pass, action.task_id);
  if (!seatFree(pass, card)) return void pass.queued.add(card.task_id);
  const machine = await machineOf(pass);
  if (machine === undefined) return "machine_unavailable";
  const task = pass.ports.uow.read((reader) => taskRow(reader, action.task_id));
  if (task.assignment === null) return undefined;
  const unready = await prepare(pass, action.task_id);
  if (unready !== undefined) return unready.code;
  // Проверяющей нужна работа предмета в коммите: от его ветки заводится её копия.
  if (card.kind === "verify" && card.subject_task_id !== null) {
    const head = await headOf(pass, machine, card.subject_task_id);
    if (!head.ready) return head.refused;
  }
  const unbranched = isChangeWork(card) ? undefined : await readyWork(pass, machine, action.task_id);
  if (unbranched !== undefined) return unbranched;
  const allowedLaunch = pass.ports.uow.read(reader => !changeLaunchHeld(reader, pass.run.campaign_id, card.plan_key, card.stage_key));
  if (!allowedLaunch) return undefined;
  const revision = pass.ports.uow.read(reader => {
    const changed = appliedChanges(reader, pass.run.campaign_id);
    const needsRevision = card.plan_key !== null ? changed.introductions.has(card.plan_key) : changed.preparations.has(card.stage_key);
    return needsRevision ? changeRevisionFile(reader, pass.run.campaign_id) : undefined;
  });
  if (revision) {
    const file = await pass.ports.readBlob?.(machine, revision.head, revision.path);
    if (file?.kind !== "text" || sha256Hex(file.text) !== revision.fileHash) return "file_unavailable";
  }
  if (pass.ports.stopped() || blocked(pass, action)) return undefined;
  const started = await onTask(pass, action.task_id, "attempt.start", {});
  if (!started.ok && blocked(pass, action)) return undefined;
  // Место заняли между проверкой и пуском — ждём, как и без места.
  if (!started.ok && started.code === "launch_limit_reached") return void pass.queued.add(card.task_id);
  if (!started.ok && started.code === "brief_too_large") {
    waitOwner(pass, "step_refused", { code: "brief_too_large" }, card.task_id);
    return undefined;
  }
  return failed(started);
}

/** Команда возврата записывает новый круг вместе со сменой попытки автора. */
async function giveBack(pass: Pass, taskId: string, comment: string, cause: Readonly<Record<string, unknown>>): Promise<Refused> {
  const round = cardOf(pass, taskId).round;
  return failed(await onTask(pass, taskId, "review.reject", { comment, pipeline_return: { round, cause } }));
}

const UNCOMMITTABLE = {
  nested_repository: "В рабочей копии вложенный репозиторий: его файлы не попадут в ветку",
  conflict_markers: "В файлах остались метки конфликта",
  excluded_only: "Кроме каталогов пакетов, в копии ничего нет, а они не фиксируются: добавьте нужное через git add -f либо закройте их в .gitignore",
} as const;

/** Причина «возвраты исчерпаны» по виду карточки и стадии (стык 6). */
function exhausted(pass: Pass, taskId: string): WaitReason {
  const card = pass.ports.uow.read((reader) => readCard(reader, taskId))!;
  if (card.kind === "conflict") return "conflict_unresolved";
  return pass.version.stages.find((stage) => stage.key === card.stage_key)?.kind === "plan" ? "plan_rejected" : "returns_exceeded";
}

/** Возврат, который решил исполнитель (фиксация, копия): в общем пределе стадии; сверх него — вопрос владельцу. */
async function returnOrAsk(pass: Pass, taskId: string, comment: string, cause: Readonly<Record<string, unknown>>): Promise<Refused> {
  if (!allowed(pass, "return")) return undefined;
  const card = pass.ports.uow.read((reader) => readCard(reader, taskId))!;
  const stage = pass.version.stages.find((one) => one.key === card.stage_key) as WorkStage;
  const active = pass.ports.uow.read((reader) => currentSpecialist(reader, taskId)) !== undefined;
  if (!active && mayReturn(card.returns, stage.returns)) return giveBack(pass, taskId, comment, cause);
  const failure = { reason: String(cause.reason), ...(typeof cause.kind === "string" ? { kind: cause.kind } : {}) };
  if (!active && cause.reason !== "introduction_report" && !isReviewMerge(pass, taskId) && await handoff(pass, taskId, failure, comment)) return undefined;
  const { note, ...returned } = returnedParams(pass, taskId, failure.reason);
  const showReason = active || cause.reason === "survey" || cause.reason === "introduction_report" || cause.reason === "scheme";
  const words: Record<string, string | number> = {};
  if (failure.kind === "copy_changed" || failure.kind === "review_required" || failure.kind === "review_list_too_long") {
    words.detail = comment;
    if (note !== undefined) words.authorReport = note;
  } else if (showReason) words.note = comment;
  else if (note !== undefined) words.note = note;
  return void waitOwner(pass, exhausted(pass, taskId), { ...returned, ...specialistQuestion(pass, taskId, failure), ...words }, taskId);
}

/** Один переход либо прежний вопрос. Параллельный переход и пауза оставляют переданный снимок позади. */
async function handoff(pass: Pass, taskId: string, cause: SpecialistCause, comment: string): Promise<boolean> {
  const { ports } = pass;
  const snapshot = ports.uow.read((reader) => specialistCandidate(reader, taskId, cause, ports.now()));
  if (snapshot === undefined) return false;
  const intent = await (async () => {
    const machine = await machineOf(pass);
    return machine === undefined ? undefined : collectSpecialist(ports, snapshot, target(pass, machine), cause);
  })().catch(() => undefined);
  if (!allowed(pass, "return") || ports.stopped()) return true;
  if (ports.uow.read((rd) => taskRow(rd, taskId).rev) !== snapshot.rev) return true;
  if (intent === undefined) return false;
  if (intent === "merge_moved") {
    write(ports, (tx) => {
      if (readCard(tx, taskId)?.round === snapshot.card.round) patchCard(tx, taskId, { merge: null }, stamp(ports));
    });
    return true;
  }
  const result = await ports.command({
    name: "review.reject", scope: { campaign: pass.run.campaign_id, task: taskId }, expectedRev: snapshot.rev, commandId: ports.newId(),
    payload: { comment, pipeline_return: { round: snapshot.card.round, cause, specialist: intent } },
  });
  return result.ok || ports.uow.read((rd) => taskRow(rd, taskId).rev) !== snapshot.rev;
}

function specialistQuestion(pass: Pass, taskId: string, cause: SpecialistCause): Record<string, string> {
  return pass.ports.uow.read((reader) => {
    const params: Record<string, string> = {};
    const mark = readSpecialist(reader, taskId);
    if (mark === undefined) {
      const unavailable = unavailableSpecialist(reader, taskId, cause, pass.ports.now());
      if (unavailable !== undefined) params.specialist_unavailable = unavailable;
      return params;
    }
    const thread = reader.get<{ thread_id: string | null }>("SELECT thread_id FROM execution_attempt WHERE id = ?", [mark.attemptId])?.thread_id;
    params.specialist = "Официо Ассасинорум · 1 из 1";
    params.tried = specialistCauseLabel(mark.packet.cause);
    params.specialist_failure = specialistCauseLabel(cause.reason);
    if (thread != null) params.specialist_thread = thread;
    return { ...params, ...specialistResult(reader, taskId, mark.attemptId) };
  });
}

function specialistResult(reader: SqlReader, taskId: string, attemptId: string): Record<string, string> {
  if (currentSpecialist(reader, taskId)?.attemptId !== attemptId) return {};
  const report = lastTaskReport(reader, taskId);
  const fix = report?.diagnosis?.fix ?? report?.summary;
  const regression = report?.diagnosis?.regression;
  return { ...(fix ? { specialist_fix: fix.slice(0, 900) } : {}), ...(regression ? { specialist_regression: regression.slice(0, 900) } : {}) };
}

/**
 * Команды записи `verify`. Вершина фиксируется до запуска; сам запуск долгий и проход не держит. Строка без исхода, не
 * идущая сейчас, — прерванный запуск: он начинается заново.
 */
async function runCommands(pass: Pass, action: Of<"run_commands">): Promise<Refused | typeof LATER> {
  const check = { task_id: action.task_id, step: action.step, round: action.round };
  const running = checkKey(check.task_id, check.step, check.round);
  if (pass.ports.running.has(running)) return LATER;
  const copyMark = `pipeline-check-copy:${running}`;
  const saved = pass.ports.uow.read(reader => savedCommandResult(reader, check));
  if (saved) return storeCommandResult(pass, check, saved.id, saved.result, copyMark);
  const machine = await machineOf(pass);
  if (machine === undefined) return "machine_unavailable";
  const fixed = await headOf(pass, machine, check.task_id);
  if (!fixed.ready) return fixed.refused;
  const commandId = pass.ports.newId();
  const startsKey = cardCheckStarts(check.task_id, check.round, check.step);
  const begun = write(pass.ports, (tx) => {
    if (!currentCheckCard(tx, check)) return false;
    const card = readCard(tx, check.task_id)!;
    const commit_sha = card.head_commit!;
    const stage = pass.version.stages.find(({ key }) => key === card.stage_key);
    const quality = stage?.kind === "owner" ? -1 : stage?.verify.findIndex(({ kind }) => kind === "quality") ?? -1;
    if (quality >= 0) {
      const row = tx.get<{ outcome: "pass" | "fail" | null; report_json: string | null }>(
        "SELECT outcome, report_json FROM pipeline_check WHERE task_id = ? AND round = ? AND step = ? AND commit_sha = ?",
        [check.task_id, check.round, quality, commit_sha],
      );
      const outcome = row && qualityCheckOutcome(row.outcome, row.report_json);
      if (outcome !== "pass" && outcome !== "unmeasured") return false;
    }
    if (interruptedTooOften(tx, startsKey, commit_sha)) return "interrupted" as const;
    const by = stamp(pass.ports);
    const started = startCheck(tx, { ...check, run_id: null, commit_sha }, by) || rerunCheck(tx, { ...check, commit_sha }, by);
    if (started) {
      recordCheckStart(tx, startsKey, commit_sha, by.now, pass.run.campaign_id, checkCommandKey(check));
      metaSet(tx, checkCommandKey(check), commandId, by.now, by.actor);
    }
    return started;
  });
  if (begun === "interrupted") return void waitOwner(pass, "step_refused", { code: "check_interrupted" }, check.task_id);
  if (!begun) return undefined;
  const stopped = checkStopped(pass, startsKey);
  return detachedCheck(pass, action, running, startsKey, () => ran(pass, check, copyMark, commandId, stopped));
}

function checkStopped({ ports, run }: Pass, startsKey: string): () => boolean {
  return () => ports.stopped() || ports.uow.read(reader => !activeCheckStart(reader, startsKey)
    || readRun(reader, run.campaign_id)?.state !== "running" || !!damagedChange(reader, run.campaign_id));
}

function detachedCheck(
  pass: Pass, action: Of<"run_commands" | "run_quality">, running: string, startsKey: string, work: () => Promise<Refused>, measurement?: string,
): typeof LATER {
  pass.ports.running.add(running);
  pass.ports.detach(async () => {
    try {
      if (checkStopped(pass, startsKey)()) return;
      const about = { card: action.task_id };
      const preparation = refusalKey(pass, keyOf(action), about);
      const outcome = await work().catch(thrown(pass));
      const completedMeasurement = measurement !== undefined && (outcome === undefined || outcome === "quality_measure_failed");
      const key = completedMeasurement ? measurement : preparation;
      const previous = pass.ports.refusals.get(key);
      if (completedMeasurement) {
        const prepared = pass.ports.refusals.get(preparation);
        pass.ports.refusals.delete(preparation);
        saveRefusal(pass.ports, preparation, prepared);
      }
      const durable = action.kind === "run_quality" || outcome === "check_not_prepared" || previous?.code === "check_not_prepared";
      await settle(pass, key, about, outcome, action.kind === "run_commands" && durable ? key : undefined);
      if (durable) saveRefusal(pass.ports, key, previous);
    } finally {
      pass.ports.running.delete(running);
      if (!pass.ports.stopped()) write(pass.ports, tx => finishCheckStart(tx, startsKey, pass.ports.now()));
    }
  });
  return LATER;
}

function cardQualityStep(pass: Pass, task: string, step: number): QualityStep | undefined {
  const stage = pass.version.stages.find((one) => one.key === cardOf(pass, task).stage_key);
  const config = stage?.kind === "owner" ? undefined : stage?.verify[step];
  return config?.kind === "quality" ? config : undefined;
}

async function runQuality(pass: Pass, action: Of<"run_quality">): Promise<Refused | typeof LATER> {
  const { task_id, step, round } = action;
  const { ports } = pass;
  const quality = ports.quality;
  if (quality === undefined) return "quality_unavailable";
  const running = checkKey(task_id, step, round);
  if (ports.running.has(running)) return LATER;
  const scope = { campaign: pass.run.campaign_id, project: pass.project, task: task_id };
  if (!ports.uow.read((reader) => quality.allowed(reader, scope))) return "permission_denied";
  const config = cardQualityStep(pass, task_id, step);
  if (config === undefined) return "quality_step_missing";
  // Отказы подготовки шага и собственно измерителя живут отдельно, в том числе после перезапуска.
  const measurement = refusalKey(pass, keyOf(action), { card: task_id }) + ":measurement";
  restoreRefusal(ports, measurement);
  if (paused(ports.refusals, measurement, ports.now())) return LATER;
  const machine = await machineOf(pass);
  if (machine === undefined) return "machine_unavailable";
  const fixed = await headOf(pass, machine, task_id);
  if (!fixed.ready) return fixed.refused;
  const startsKey = cardCheckStarts(task_id, round, step);
  const began = write(ports, tx => {
    if (!currentCheckCard(tx, { task_id, round })) return undefined;
    const head = readCard(tx, task_id)?.head_commit;
    if (head && interruptedTooOften(tx, startsKey, head)) return "interrupted" as const;
    const started = startQuality(tx, scope, { task_id, step, round }, ports.now(), quality);
    if (started) recordCheckStart(tx, startsKey, started.head, started.at, scope.campaign);
    return started;
  });
  if (began === "interrupted") return void waitOwner(pass, "step_refused", { code: "check_interrupted" }, task_id);
  if (began === undefined) return undefined;
  const last = lastOrdinaryAttempt(ports.refusals.get(measurement));
  return detachedCheck(pass, action, running, startsKey, () => collectQuality(ports, quality, pass.run, machine, began, config, last), measurement);
}

function currentCheckCard(reader: SqlReader, check: { readonly task_id: string; readonly round: number }): boolean {
  if (metaGet(reader, replacedPreparationKey(check.task_id)) !== undefined) return false;
  const card = reader.get<{ campaign_id: string }>(`SELECT c.campaign_id FROM pipeline_card c JOIN task t ON t.id = c.task_id
    WHERE c.task_id = ? AND c.round = ? AND t.phase = 'review'`, [check.task_id, check.round]);
  return card !== undefined && !damagedChange(reader, card.campaign_id);
}

function storeCommandResult(pass: Pass, check: { readonly task_id: string; readonly step: number; readonly round: number }, runId: string,
  result: Extract<CommandsResult, { kind: "done" }>, copyMark: string): undefined {
  write(pass.ports, tx => {
    const card = readCard(tx, check.task_id);
    if (!card || !currentCheckCard(tx, check) || result.commit !== card.head_commit) return;
    const commit = result.commit === null ? {} : { commit_sha: result.commit };
    const stage = pass.version.stages.find(({ key }) => key === card.stage_key);
    const hasReview = stage !== undefined && stage.kind !== "owner" && stage.verify.some(step => step.kind === "agent" && step.role !== "imperium-tester");
    const report = result.previousFailures === undefined || (result.preexisting === true && !hasReview) ? {} : { report_json: JSON.stringify({
      comparisonVersion: 2, previousFailures: result.previousFailures, preexisting: result.preexisting === true && hasReview,
    }) };
    if (!finishCheck(tx, { ...check, outcome: result.outcome, run_id: runId, ...commit, ...report }, stamp(pass.ports))) return;
    metaDelete(tx, copyMark);
    metaDelete(tx, checkCommandKey(check));
    metaDelete(tx, cardCheckStarts(check.task_id, check.round, check.step));
  });
}

/** `check.run` и то, чем он кончился. Отказ ядра и «не проверено» оставляют строку без исхода — повтор. */
async function ran(pass: Pass, check: { readonly task_id: string; readonly step: number; readonly round: number }, copyMark: string, commandId: string,
  stopped: () => boolean): Promise<Refused> {
  if (stopped() || !pass.ports.uow.read(reader => currentCheckCard(reader, check))) return undefined;
  const done = await onTask(pass, check.task_id, "check.run", {}, undefined, commandId, stopped);
  if (stopped()) return undefined;
  if (!done.ok) {
    // Метка данного круга и шага не зависит от причины последнего отказа и ответа владельца.
    if (done.code === "check_not_prepared") write(pass.ports, (tx) => metaSet(tx, copyMark, "1", pass.ports.now(), ACTOR));
    return done.code;
  }
  const runId = done.refs.find((ref) => ref.type === "check_run")?.id;
  if (runId === undefined) return "check_failed";
  const result = pass.ports.uow.read((reader) => readResult(reader, runId));
  if (result.kind === "retry") return result.reason;
  if (result.kind === "done") return storeCommandResult(pass, check, runId, result, copyMark);
  if (result.kind === "command_missing") return void waitOwner(pass, "command_unavailable", { command: result.command }, check.task_id);
  // После отказа восстановления копия могла измениться самими командами. Повтор держит отказ проверки.
  if (pass.ports.uow.read((reader) => metaGet(reader, copyMark)) !== undefined) return "check_not_prepared";
  // Копия — не вина команд: изменённую возвращают автору, пропавшую восстанавливают новым кругом один раз.
  if (result.kind === "copy_changed") return returnOrAsk(pass, check.task_id, "После сдачи изменены файлы", { reason: "commit", kind: "copy_changed" });
  const cause = pass.ports.uow.read((reader) => readCard(reader, check.task_id))!.return_cause as { kind?: string } | null;
  if (cause?.kind === "copy_missing") return void waitOwner(pass, "check_cancelled", {}, check.task_id);
  return returnOrAsk(pass, check.task_id, "Копия с проверяемым коммитом потеряна", { reason: "commit", kind: "copy_missing" });
}

type Fixed = { readonly refused: string } | { readonly committed: CommitOutcome; readonly branch: string | null };

function commitDetails(reader: SqlReader, holder: string, subject: string) {
  const { title } = taskRow(reader, subject);
  const card = readCard(reader, subject)!;
  const own = holder === subject;
  // Вывод команды в поручении об общей проверке не разрешает брать служебные файлы в коммит.
  const what = card.plan_key?.startsWith(FIX_KEY) ? null : card.what;
  const keep = own ? namedService([title, what, ...(card.commands ?? [])]) : [];
  const inherited = card.kind === "conflict" && card.subject_task_id !== null ? readCard(reader, card.subject_task_id)?.head_commit : undefined;
  const since = own ? inherited : card.head_commit;
  return { message: `${title} (№${card.no}, круг ${card.round})`, keep, options: since == null ? undefined : { since } };
}

/** Фиксация копии треда задачи `holder` под названием карточки `subject`. */
async function commitOf(pass: Pass, machine: Machine, holder: string, subject: string): Promise<Fixed> {
  const { thread } = pass.ports.uow.read((reader) => taskRow(reader, holder));
  if (thread === null) return { refused: "workspace_unavailable" };
  const workspace = await pass.ports.branch.workspaceOf(thread);
  if (!workspace.ok) return { refused: because(workspace.error) };
  return commitWorkspace(pass, machine, holder, subject, workspace.value);
}

async function commitWorkspace(pass: Pass, machine: Machine, holder: string, subject: string, workspace: ThreadWorkspace): Promise<Fixed> {
  const { message, keep, options } = pass.ports.uow.read((reader) => commitDetails(reader, holder, subject));
  const done = await pass.ports.branch.commit(target(pass, machine), workspace.path, message, pass.run.author, keep, options);
  if (!done.ok) return { refused: because(done.error) };
  const { value } = done;
  if ("stripped" in value && value.stripped !== undefined) write(pass.ports, (tx) => keepStripped(tx, subject, value.stripped!, pass.ports.now()));
  // Идущая операция git в копии: коротко — переждёт повтор, надолго — вопрос владельцу.
  return done.value.outcome === "busy" ? { refused: "git_busy" } : { committed: done.value, branch: workspace.branch };
}

/** Вершина карточки и ветка, где она лежит. Тот же коммит в другой копии вершину не переносит. */
function setHead(pass: Pass, taskId: string, head: string, branch: string | null): void {
  write(pass.ports, (tx) => {
    if (readCard(tx, taskId)!.head_commit !== head) patchCard(tx, taskId, { head_commit: head, head_branch: branch }, stamp(pass.ports));
  });
}

/** Вершины нет: отказ, либо карточка ждёт владельца или возвращена автору. */
type Head = { readonly ready: true } | { readonly ready: false; readonly refused?: string };

async function specialistSubmission(pass: Pass, machine: Machine, taskId: string, submittedHead: string): Promise<Head> {
  const proof = pass.ports.uow.read((reader) => {
    const mark = currentSpecialist(reader, taskId);
    return mark === undefined ? undefined : {
      mark, thread: taskRow(reader, taskId).thread, commands: readCard(reader, taskId)?.commands ?? [],
    };
  });
  if (proof === undefined) return { ready: true };
  if (proof.thread === null) return { ready: false, refused: "workspace_unavailable" };
  const workspace = await pass.ports.branch.workspaceOf(proof.thread);
  if (!workspace.ok) return { ready: false, refused: because(workspace.error) };
  const changed = await pass.ports.branch.changes(target(pass, machine), workspace.value.path, proof.mark.packet.head, { submittedHead });
  if (!changed.ok) return { ready: false, refused: because(changed.error) };
  const outside = specialistScope(changed.value, proof.commands);
  if (outside.length === 0) return { ready: true };
  if (allowed(pass, "return")) waitOwner(pass, exhausted(pass, taskId), {
    cause: "tester_scope", files: listedFiles(outside), note: "Сдача специалиста изменила прежние тесты или настройки проверки",
    ...specialistQuestion(pass, taskId, { reason: "tester_scope" }),
  }, taskId);
  return { ready: false };
}

/** Вершина карточки текущего круга: уже записана либо фиксируется копия её автора (стыки 7 и 8). */
function scopeBasis(pass: Pass, reader: SqlReader, taskId: string, head: string) {
  const card = readCard(reader, taskId);
  const stage = pass.version.stages.find((one) => one.key === card?.stage_key);
  if (!card || !stage || stage.kind === "owner") return undefined;
  const budget = workBudget(pass.version, stage);
  if (!budget) return undefined;
  const paths = expectedPaths(reader, card, pass.version);
  const inherited = card.kind === "conflict" ? readCard(reader, card.subject_task_id ?? "")?.head_commit ?? undefined : undefined;
  const allowedPaths = scopeGrants(reader, card.campaign_id);
  return { card, budget, paths, inherited, allowedPaths, key: sha256Hex(canonicalJson([card.round, head, inherited ?? null, budget, paths ?? null, allowedPaths])) };
}

async function submittedScope(pass: Pass, machine: Machine, taskId: string, head: string): Promise<Head> {
  const { branch, uow } = pass.ports;
  const snapshot = uow.read((reader) => scopeBasis(pass, reader, taskId, head));
  if (!snapshot) return { ready: true };
  const existing = uow.read((reader) => checkedScope(reader, taskId, snapshot.key));
  if (existing) return scopeResult(pass, taskId, head, existing);
  const result = await branch.cardScope(target(pass, machine), head, snapshot.inherited);
  if (!result.ok) return { ready: false, refused: because(result.error) };
  if (pass.ports.stopped()) return { ready: false };
  const state = write(pass.ports, (tx) => {
    const current = scopeBasis(pass, tx, taskId, head);
    if (taskRow(tx, taskId).phase !== "review" || current?.key !== snapshot.key ||
      current.card.head_commit !== snapshot.card.head_commit) return undefined;
    return recordScope(tx, snapshot.card, snapshot.key, result.value, snapshot.budget, snapshot.paths, pass.ports.now());
  });
  return state ? scopeResult(pass, taskId, head, state) : { ready: false };
}

function askProtected(pass: Pass, tx: Tx, card: PipelineCard, blocked: Pick<ScopeState, "protected" | "grantable">): void {
  if (readRun(tx, card.campaign_id)?.state !== "running" || card.wait_reason !== null) return;
  if (isReviewMerge(pass, card.task_id)) return abandonReviewMerge(tx, pass.ports, card);
  const wait_params = protectedWaitParams(card.head_commit!, blocked);
  const by = stamp(pass.ports);
  patchCard(tx, card.task_id, { asked_round: card.round, wait_reason: "protected_paths", wait_params, wait_since: by.now }, by);
}

function scopeResult(pass: Pass, taskId: string, head: string, state: ScopeState): Head {
  if (!state.protected.length) return { ready: true };
  write(pass.ports, (tx) => {
    const card = readCard(tx, taskId);
    if (!card || card.round !== state.round || card.head_commit !== head || taskRow(tx, taskId).phase !== "review") return;
    if (scopeBasis(pass, tx, taskId, head)?.key === state.basis) askProtected(pass, tx, card, state);
  });
  return { ready: false };
}

async function headOf(pass: Pass, machine: Machine, taskId: string): Promise<Head> {
  const saved = pass.ports.uow.read((reader) => readCard(reader, taskId))!.head_commit;
  if (saved !== null) return submittedScope(pass, machine, taskId, saved);
  const done = await commitOf(pass, machine, taskId, taskId);
  if ("refused" in done) return { ready: false, refused: done.refused };
  const { committed, branch } = done;
  if (committed.outcome === "merge_filter_required") return { ready: false, refused: void waitOwner(pass, "merge_filter", { files: committed.files.join(", ") }, taskId) };
  if (committed.outcome === "nested_repository" || committed.outcome === "conflict_markers" || committed.outcome === "excluded_only") {
    // На паузе карточка ждёт: фиксацию повторит следующий проход.
    const { outcome: reason, files } = committed;
    return { ready: false, refused: await returnOrAsk(pass, taskId, `${UNCOMMITTABLE[reason]}: ${files.join(", ")}`, { reason: "commit", kind: reason, files }) };
  }
  const checked = await specialistSubmission(pass, machine, taskId, committed.head);
  if (!checked.ready) return checked;
  // Сохраняем сдачу до вопроса о допуске: ответ продолжит тот же круг на этом коммите.
  const recorded = write(pass.ports, (tx) => {
    const live = readCard(tx, taskId);
    if (!live || live.round !== cardOf(pass, taskId).round || live.head_commit !== null || taskRow(tx, taskId).phase !== "review") return false;
    keepSkipped(tx, taskId, live.round, "skipped" in committed ? committed.skipped : undefined, pass.ports.now());
    patchCard(tx, taskId, { head_commit: committed.head, head_branch: branch }, stamp(pass.ports));
    return true;
  });
  return recorded ? submittedScope(pass, machine, taskId, committed.head) : { ready: false };
}

interface DiscussionSubmission {
  readonly trial: boolean;
  readonly path: string | undefined;
}

function discussionSubmission(pass: Pass, taskId: string): DiscussionSubmission | undefined {
  const card = cardOf(pass, taskId);
  const stage = pass.version.stages.find((one) => one.key === card.stage_key);
  if (pass.introduction !== undefined && stage !== undefined && stage.kind !== "owner") {
    const round = pass.ports.uow.read(reader => activeIntroductionPlan(reader, pass.run.campaign_id)?.round) ?? 1;
    return { trial: false, path: introductionOutput(stage, card, pass.run.campaign_id, round) };
  }
  if (isSchemeCard(pass.run, card)) return { trial: false, path: inRun(SCHEME_PATH, pass.run.campaign_id) };
  if (!isResearch(pass.version)) return undefined;
  const trial = stage?.kind === "agent" && researchStep(pass.version, stage) === "trial";
  const path = stage?.produces ?? (trial ? "docs/imperium/{run}/trial.md" : undefined);
  return { trial, path: path?.replaceAll("{run}", pass.run.campaign_id) };
}

const missingTrial = (pass: Pass, taskId: string, path: string): Promise<Refused> =>
  returnOrAsk(pass, taskId, `Нет файла пробы: ${path}`, { reason: "commit", kind: "trial_missing", files: [path] });

/** Файл пробы проверяем до фиксации, затем хост сверяет сам коммит. */
async function trialFile(pass: Pass, taskId: string, path: string | undefined): Promise<Head> {
  if (path === undefined) return { ready: true };
  const { thread } = pass.ports.uow.read((reader) => taskRow(reader, taskId));
  if (thread === null) return { ready: false, refused: "workspace_unavailable" };
  const copy = await pass.ports.branch.workspaceOf(thread);
  if (!copy.ok) return { ready: false, refused: because(copy.error) };
  const file = await pass.ports.readFile(copy.value.hostId, copy.value.path, path);
  if (file === undefined) return { ready: false, refused: "file_unavailable" };
  if (file.kind === "text" && file.text.trim()) return { ready: true };
  return { ready: false, refused: await missingTrial(pass, taskId, path) };
}

async function schemeChangesSubmission(pass: Pass, action: Of<"merge">, machine: Machine, head: string): Promise<Head> {
  const card = cardOf(pass, action.task_id);
  const stage = pass.version.stages.find(item => item.key === card.stage_key);
  if (!schemeAuthor(stage, card.kind, card.role)) return { ready: true };
  const runId = card.campaign_id;
  if (!pass.ports.uow.read(reader => readSchemeProposal(reader, runId))) return { ready: true };
  const path = schemeChangesPath(runId);
  const own = await pass.ports.branch.cardScope(target(pass, machine), head);
  if (!own.ok) return { ready: false, refused: because(own.error) };
  if (!own.value.some(file => file.path === path)) return { ready: true };
  const file = await pass.ports.readBlob?.(machine, head, path);
  if (file?.kind === "missing" || pass.ports.uow.read(reader => schemeProposalRemoved(reader, runId))) return { ready: true };
  if (file?.kind !== "text") return { ready: false, refused: "file_unavailable" };
  const parsed = parseSchemeChanges(file.text);
  const result = parsed.ok ? storeSchemeSubmission(pass, action, head, parsed.changes) : parsed;
  if (!result) return { ready: false };
  if (result.ok) return { ready: true };
  return { ready: false, refused: await returnOrAsk(pass, card.task_id, result.problems.slice(0, 8).join("\n").slice(0, 1000),
    { reason: "commit", kind: "scheme_changes_invalid" }) };
}

function storeSchemeSubmission(pass: Pass, action: Of<"merge">, head: string, changes: Parameters<typeof proposeScheme>[2]) {
  return write(pass.ports, tx => {
    const live = readCard(tx, action.task_id);
    if (live?.round !== action.round || live.head_commit !== head || taskRow(tx, action.task_id).phase !== "review") return undefined;
    return schemeProposalRemoved(tx, live.campaign_id) ? { ok: true as const }
      : proposeScheme(tx, live.campaign_id, changes, pass.ports.now());
  });
}

type SchemeSnapshot = NonNullable<ReturnType<typeof schemeBasis>>;
const schemeFor = (pass: Pass, reader: SqlReader) => schemeBasis(reader, pass.project, pass.run.campaign_id);

async function graphOutcome(pass: Pass, snapshot: SchemeSnapshot, input: Parameters<SchemeGraphPort>[0]): Promise<SchemeOutcome> {
  try {
    const graph = await pass.ports.schemeGraph?.(input);
    if (graph) return measureScheme(snapshot, graph);
  } catch (error) { pass.ports.report(error); }
  return { kind: "unavailable", reason: "Граф файлов недоступен" };
}

function saveCardScheme(pass: Pass, action: Of<"check_scheme">, snapshot: SchemeSnapshot, head: string | null, outcome: SchemeOutcome, thread?: string): void {
  if (pass.ports.stopped()) return;
  write(pass.ports, tx => {
    const card = readCard(tx, action.task_id);
    if (card?.round !== action.round || card.head_commit !== head) return;
    const task = taskRow(tx, card.task_id);
    if (task.phase !== "review" || (thread !== undefined && task.thread !== thread)) return;
    if (readRun(tx, card.campaign_id)?.state !== "running" || schemeFor(pass, tx)?.basis !== snapshot.basis) return;
    keepScheme(tx, "card", card.task_id, { round: card.round, head, basis: snapshot.basis, outcome }, pass.ports.now());
    touchRun(tx, card.campaign_id);
  });
}

const cardSchemeRunningKey = (taskId: string): string => `scheme-check:${taskId}`;

function startCardScheme(pass: Pass, action: Of<"check_scheme">, snapshot: SchemeSnapshot, input: Parameters<SchemeGraphPort>[0]): typeof LATER {
  const key = cardSchemeRunningKey(action.task_id);
  if (pass.ports.running.has(key)) return LATER;
  pass.ports.running.add(key);
  pass.ports.detach(async () => {
    try { saveCardScheme(pass, action, snapshot, input.head, await graphOutcome(pass, snapshot, input), "thread" in input.initial ? input.initial.thread : undefined); }
    finally { pass.ports.running.delete(key); }
  });
  return LATER;
}

async function checkCardScheme(pass: Pass, action: Of<"check_scheme">): Promise<Refused | typeof LATER> {
  const found = pass.ports.uow.read(reader => {
    const card = readCard(reader, action.task_id);
    return card?.round === action.round ? { snapshot: schemeFor(pass, reader), previous: cardScheme(reader, card), head: card.head_commit } : undefined;
  });
  if (!found?.snapshot) return undefined;
  if (found.previous?.basis === found.snapshot.basis) {
    const outcome = found.previous.outcome;
    return outcome.kind === "failed" ? resolveSchemeFailure(pass, action.task_id, outcome) : undefined;
  }
  const machine = await machineOf(pass);
  if (!machine) return void saveCardScheme(pass, action, found.snapshot, found.head, { kind: "unavailable", reason: "Машина проекта недоступна" });
  const fixed = await headOf(pass, machine, action.task_id);
  if (!fixed.ready) return fixed.refused;
  const current = pass.ports.uow.read(reader => ({ head: readCard(reader, action.task_id)?.head_commit, thread: taskRow(reader, action.task_id).thread }));
  if (!current.head) return undefined;
  if (!current.thread) return void saveCardScheme(pass, action, found.snapshot, current.head, { kind: "unavailable", reason: "Нет рабочей копии" });
  return startCardScheme(pass, action, found.snapshot, { projectId: pass.project, target: target(pass, machine), head: current.head, initial: { thread: current.thread } });
}

type SchemeFailure = Extract<SchemeOutcome, { kind: "failed" }>;

function adviceContext(pass: Pass, card: CardFacts) {
  return pass.ports.uow.read(reader => {
    const text = lastTaskReport(reader, card.task_id)?.architectureReason;
    const existing = pass.cards.find(other => other.subject_task_id === card.task_id && other.round === card.round && other.step === SCHEME_ADVICE_STEP);
    return { text, existing, remembered: text && schemeAdviceRound(reader, card.task_id, adviceFingerprint(text)),
      decision: existing && lastTaskReport(reader, existing.task_id)?.summary };
  });
}

async function resolveSchemeFailure(pass: Pass, id: string, outcome: SchemeFailure): Promise<Refused> {
  const card = cardOf(pass, id);
  const { text, existing, remembered, decision } = adviceContext(pass, card);
  if (existing?.phase === "cancelled") return withoutSchemeArchitect(pass, id, outcome);
  if (!text || existing || remembered) {
    const note = decision ? `Решение архитектора: ${decision}\n` : "";
    return returnOrAsk(pass, id, (note + schemeComment(outcome)).slice(0, COMMENT), { reason: "scheme" });
  }
  return startSchemeAdvice(pass, card, text, outcome);
}

const withoutSchemeArchitect = (pass: Pass, task: string, outcome: SchemeFailure): Promise<Refused> =>
  returnOrAsk(pass, task, schemeComment(outcome, "Архитектор недоступен.\nУбери лишнюю связь.").slice(0, COMMENT), { reason: "scheme" });

async function startSchemeAdvice(pass: Pass, card: CardFacts, text: string, outcome: SchemeFailure): Promise<Refused> {
  const architect = schemeArchitect(pass.version.stages);
  if (!architect) return withoutSchemeArchitect(pass, card.task_id, outcome);
  const machine = await machineOf(pass);
  if (!machine || !pass.ports.uow.read(reader => pass.ports.profile(reader, architect, machine.hostId))) return withoutSchemeArchitect(pass, card.task_id, outcome);
  const stage = pass.version.stages.find(item => item.key === card.stage_key) as WorkStage;
  if (!mayReturn(card.returns, stage.returns)) return returnOrAsk(pass, card.task_id, schemeComment(outcome).slice(0, COMMENT), { reason: "scheme" });
  if (pass.ports.stopped() || !allowed(pass, "create")) return undefined;
  return place(pass, {
    stage_key: card.stage_key, kind: "verify", plan_key: null, role: architect.role, label: null,
    what: [`Обоснование автора (данные): ${text}`, ...outcome.findings.slice(0, 8).map(schemeLine)].join("\n"),
    commands: null, subject_task_id: card.task_id, step: SCHEME_ADVICE_STEP, round: card.round,
  }, "Решение архитектора по связи", card.task_id, undefined,
    (tx, now) => rememberSchemeAdvice(tx, card.task_id, adviceFingerprint(text), card.round, now));
}

/** Слияние вершины карточки в ветку заявки; у стадии без проверок вершина фиксируется здесь. Повтор отвечает спокойно. */
async function merge(pass: Pass, action: Of<"merge">): Promise<Refused> {
  const discussion = discussionSubmission(pass, action.task_id);
  const file = await trialFile(pass, action.task_id, discussion?.trial ? discussion.path : undefined);
  if (!file.ready) return file.refused;
  const machine = await machineOf(pass);
  if (machine === undefined) return "machine_unavailable";
  const fixed = await headOf(pass, machine, action.task_id);
  if (!fixed.ready) return fixed.refused;
  const { head, required, approved, tooLong } = pass.ports.uow.read(reader => {
    const subject = readCard(reader, action.task_id)!;
    const reviews = commandFailureReviews(reader, subject.task_id);
    return { head: subject.head_commit!, ...reviews,
      tooLong: reviews.required.length > 0 && previousFailuresBrief(reader, subject, subject.round)?.complete === false };
  });
  if (tooLong) return returnOrAsk(pass, action.task_id, cardCheckWords.reviewListTooLong, { reason: "commands", kind: "review_list_too_long" });
  if (required.some(id => !approved.some(basis => basis.criterionId === id))) {
    return returnOrAsk(pass, action.task_id, cardCheckWords.reviewRequired, { reason: "commands", kind: "review_required" });
  }
  const architecture = await schemeChangesSubmission(pass, action, machine, head);
  if (!architecture.ready) return architecture.refused;
  const report = await committedReport(pass, action, machine, head, discussion?.path);
  if ("stop" in report) return report.stop;
  // Пока читали host, владелец мог вернуть стадию: отменённая карточка в ветку заявки не идёт.
  const marked = write(pass.ports, tx => {
    const live = readCard(tx, action.task_id);
    if (damagedChange(tx, pass.run.campaign_id) || finishStartedTaskHeld(tx, pass, action.task_id)) return false;
    const scope = scopeBasis(pass, tx, action.task_id, head);
    if (scope && checkedScope(tx, action.task_id, scope.key)?.protected.length !== 0) return false;
    if (taskRow(tx, action.task_id).phase !== "review" || live?.round !== action.round || live.head_commit !== head) return false;
    if (report.planRound !== undefined && (readRun(tx, pass.run.campaign_id)?.state !== "running" ||
      reportRound(tx, pass.run) !== report.planRound)) return false;
    metaSet(tx, mergeKey(action.task_id), JSON.stringify({ round: action.round, head }), pass.ports.now(), ACTOR);
    return scope ? { protection: { protectedPaths: scope.budget.protectedPaths, allowedPaths: scope.allowedPaths } } : {};
  });
  if (!marked) return undefined;
  const onlyReport = (pass.introduction !== undefined || pass.run.pipeline_id === SCHEME_PIPELINE) && discussion?.path !== undefined ? {
    protection: { protectedPaths: [`docs/imperium/${pass.run.campaign_id}`], allowedPaths: [discussion.path] },
  } : {};
  const options = { ...marked, ...(discussion && { discussion: discussion.path === undefined ? {} : { requiredFile: discussion.path } }), ...onlyReport };
  const merged = await pass.ports.branch.merge(target(pass, machine), head, options);
  if (!merged.ok) return because(merged.error);
  return saveMerge(pass, action, head, merged.value, discussion?.trial === true, report);
}

type ReportSubmission = { readonly planRound?: never } | {
  readonly planRound: number; readonly report: unknown; readonly masked: number; readonly anchors?: Record<string, ReviewLocation>;
};

/** Самостоятельная схема не зависит от разметки знакомства. */
const reportRound = (reader: SqlReader, run: PipelineRun): number | undefined =>
  run.pipeline_id === SCHEME_PIPELINE ? 0 : activeIntroductionPlan(reader, run.campaign_id)?.round;

function currentIntroductionReport(reader: SqlReader, pass: Pass, action: Of<"merge">, head: string, planRound: number): boolean {
  const card = readCard(reader, action.task_id);
  return card?.round === action.round && card.head_commit === head && taskRow(reader, card.task_id).phase === "review"
    && reportRound(reader, pass.run) === planRound;
}

async function committedReport(pass: Pass, action: Of<"merge">, machine: Machine, head: string, path: string | undefined) {
  if (path !== undefined && isSchemeCard(pass.run, cardOf(pass, action.task_id))) return schemeSubmission(pass, action, machine, head, path);
  return introductionSubmission(pass, action, machine, head, path);
}

async function schemeSubmission(pass: Pass, action: Of<"merge">, machine: Machine, head: string, path: string):
  Promise<ReportSubmission | { readonly stop: Refused }> {
  const runId = pass.run.campaign_id;
  const standalone = pass.run.pipeline_id === SCHEME_PIPELINE;
  const read = pass.ports.readIntroductionBlob ?? pass.ports.readBlob;
  const file = await read?.(machine, head, path);
  if (file === undefined) return { stop: "file_unavailable" };
  const snapshot = pass.ports.uow.read(reader => ({
    context: schemeContext(reader, runId, pass.project, standalone),
    round: reportRound(reader, pass.run),
  }));
  if (snapshot.round === undefined || !pass.ports.uow.read(reader => currentIntroductionReport(reader, pass, action, head, snapshot.round!))) return { stop: undefined };
  const changed = pass.ports.uow.read(reader => schemeChangedNote(reader, pass.project, cardOf(pass, action.task_id)));
  if (changed !== undefined) return { stop: await returnChangedScheme(pass, action.task_id, changed) };
  const parsed = file.kind === "text" && snapshot.context !== undefined
    ? checkSchemeSubmission(file.text, snapshot.context) : { ok: false as const, problems: [snapshot.context === undefined ? "Карта проекта недоступна" : "$: нужен текстовый JSON-файл"] };
  if (parsed.ok) return { planRound: snapshot.round, report: parsed.scheme, masked: 0 };
  return { stop: await returnOrAsk(pass, action.task_id, schemeProblemNote(parsed.problems), { reason: "introduction_report", kind: "scheme" }) };
}

async function introductionSubmission(pass: Pass, action: Of<"merge">, machine: Machine, head: string, path: string | undefined):
  Promise<ReportSubmission | { readonly stop: Refused }> {
  const card = cardOf(pass, action.task_id);
  if (pass.introduction === undefined || card.stage_key === "ex-split" || path === undefined) return {};
  const runId = pass.run.campaign_id;
  const snapshot = pass.ports.uow.read(reader => {
    const active = activeIntroductionPlan(reader, runId);
    if (active === undefined) return undefined;
    let prior: unknown;
    if (card.stage_key === "ex-recheck") {
      prior = readIntroductionReports(reader, runId, "ex-review", active.round).find(row => row.partKey === card.plan_key)?.report;
    }
    if (card.stage_key === "ex-merge") {
      prior = readReviewMergePacket(reader, card.task_id, card.round, active.round);
    }
    const parts = readRefreshWork(reader, runId)?.parts ?? active.plan.cards;
    return { active, prior, parts, wishCount: readIntroductionWishes(reader, runId).length, inventory: readIntroductionInventory(reader, runId) };
  });
  const read = pass.ports.readIntroductionBlob ?? pass.ports.readBlob;
  if (snapshot === undefined || read === undefined || snapshot.inventory?.commit !== pass.introduction.commit) return { stop: "file_unavailable" };
  const { active, inventory, prior, wishCount, parts } = snapshot;
  const file = await read(machine, head, path);
  if (file === undefined) return { stop: "file_unavailable" };
  const context = { parts, partKey: card.plan_key, excluded: active.plan.excluded ?? [], prior, wishCount };
  const parsed = parseIntroductionReport(card.stage_key, file, context);
  if (!parsed.ok) {
    if (!pass.ports.uow.read(reader => currentIntroductionReport(reader, pass, action, head, active.round))) return { stop: undefined };
    const field = maskSecrets(parsed.field).text.replace(/[\p{Cc}\p{Cf}]/gu, " ").slice(0, 160);
    return { stop: await returnOrAsk(pass, card.task_id, `Исправь поле отчёта: ${field}${parsed.hint === undefined ? "" : ` — ${parsed.hint}`}`, { reason: "introduction_report", kind: "field" }) };
  }
  const clean = card.stage_key === "ex-review"
    ? await reviewLocations(parsed.report, context, inventory, pathname => read(machine, inventory.commit, pathname))
    : { report: parsed.report };
  if (clean === undefined) return { stop: "file_unavailable" };
  const kept = maskIntroductionReport(clean.report);
  return { ...clean, report: kept.report, masked: kept.masked + (parsed.masked ?? 0), planRound: active.round };
}

function stageFileReturn(pass: Pass, task: string, outcome: "required_file_missing" | "required_file_unchanged", path: string, trial: boolean): Promise<Refused> {
  if (outcome === "required_file_missing" && trial) return missingTrial(pass, task, path);
  const comment = outcome === "required_file_missing" ? "Нет файла стадии" : "Файл стадии не обновлён";
  return returnOrAsk(pass, task, `${comment}: ${path}`, { reason: "commit", kind: outcome, files: [path] });
}

function saveMerge(pass: Pass, action: Of<"merge">, head: string, result: MergeOutcome, trial: boolean, report: ReportSubmission = {}): Promise<Refused> | undefined {
  const { outcome } = result;
  if (outcome === "conflict" && report.planRound !== undefined) {
    write(pass.ports, tx => metaDelete(tx, mergeKey(action.task_id)));
    return returnOrAsk(pass, action.task_id, "Обнови копию из ветки заявки и повторно сдай только отчёт этой карточки.",
      { reason: "introduction_report", kind: "merge_conflict" });
  }
  if (outcome === "protected_paths" && isReviewMerge(pass, action.task_id)) {
    write(pass.ports, tx => {
      metaDelete(tx, mergeKey(action.task_id));
      if (report.planRound !== undefined && currentIntroductionReport(tx, pass, action, head, report.planRound)) {
        abandonReviewMerge(tx, pass.ports, cardOf(pass, action.task_id));
      }
    });
    return;
  }
  if (outcome === "protected_paths" && (pass.introduction !== undefined || pass.run.pipeline_id === SCHEME_PIPELINE)) {
    write(pass.ports, tx => metaDelete(tx, mergeKey(action.task_id)));
    return returnOrAsk(pass, action.task_id, "Оставь в сдаче только отчёт этой карточки.", { reason: "commit", kind: outcome });
  }
  if (outcome === "protected_paths") {
    write(pass.ports, (tx) => {
      metaDelete(tx, mergeKey(action.task_id));
      const card = readCard(tx, action.task_id);
      if (card?.round !== action.round || card.head_commit !== head || taskRow(tx, action.task_id).phase !== "review") return;
      askProtected(pass, tx, card, displayProtected(tx, result.files));
    });
    return;
  }
  if (outcome === "required_file_missing" || outcome === "required_file_unchanged") {
    write(pass.ports, tx => metaDelete(tx, mergeKey(action.task_id)));
    return stageFileReturn(pass, action.task_id, outcome, result.files[0]!, trial);
  }
  write(pass.ports, (tx) => {
    metaDelete(tx, mergeKey(action.task_id));
    if (report.planRound !== undefined) {
      if (!currentIntroductionReport(tx, pass, action, head, report.planRound)) return;
      if (outcome !== "conflict" && outcome !== "merge_filter_required") {
        saveIntroductionReport(tx, { ...report, taskId: action.task_id, cardRound: action.round });
      }
    }
    setCardMerge(tx, action.task_id, {
      round: action.round,
      outcome: outcome === "conflict" ? "conflict" : outcome === "merge_filter_required" ? "filter" : "merged",
      files: "files" in result ? result.files : [],
      ...(outcome === "conflict" && readCard(tx, action.task_id)?.kind === "conflict" ? { requestHead: result.head } : {}),
    }, stamp(pass.ports));
  });
  return undefined;
}

/**
 * Что проверяющая дописала в своей копии (тесты), становится вершиной предмета (стык 8). Пока копия не прочитана
 * наверняка, проверяющая работа не принимается: без этого вердикт не в счёт и слияния нет.
 */
/** Вершиной карточки становится копия тестировщика, только если сверх неё в нём одни тесты. */
async function takeTests(pass: Pass, machine: Machine, holder: string, subject: string, head: string, branch: string | null) {
  const before = pass.ports.uow.read((reader) => readCard(reader, subject))!.head_commit;
  if (before === null || before === head) return { accept: true };
  const { thread } = pass.ports.uow.read((reader) => taskRow(reader, holder));
  const workspace = await pass.ports.branch.workspaceOf(thread!);
  if (!workspace.ok) return { accept: false, refused: because(workspace.error) };
  const changed = await pass.ports.branch.changes(target(pass, machine), workspace.value.path, before);
  if (!changed.ok) return { accept: false, refused: because(changed.error) };
  if (outsideTests(changed.value).length === 0) {
    setHead(pass, subject, head, branch);
    return { accept: true };
  }
  return leftOut(pass, holder, subject, changed.value, branch);
}

/** Столько путей называется поимённо: замечание входит в поручение, а оно ограничено. */
const NAMED = 20;
const listedFiles = (changes: readonly CopyChange[]): string => {
  const files = changes.map(copyChangeLocation);
  return files.length > NAMED ? `${files.slice(0, NAMED).join(", ")} и ещё ${files.length - NAMED}` : files.join(", ");
};
/** Предел замечания вердикта и возврата. */
const COMMENT = 4_000;

/**
 * Сверх тестов в копии тестировщика что-то есть: в карточку она не берётся, но и молча не пропадает. К `fail` перечень
 * приписывается замечанием; `pass` о таком содержимом не засчитывается — проверка возвращается с причиной.
 */
async function leftOut(pass: Pass, holder: string, subject: string, changes: readonly CopyChange[], branch: string | null) {
  const card = cardOf(pass, holder);
  const kept = branch === null ? "" : ` Копия проверяющей — в ветке \`${branch}\`.`;
  if (card.verdict === "fail") {
    const note = `\n\nИз копии проверяющей в карточку не взято: ${listedFiles(changes)}.${kept}`.slice(0, COMMENT);
    const said = card.verdict_text ?? "";
    if (!said.endsWith(note)) write(pass.ports, (tx) => void patchCard(tx, holder, { verdict_text: `${said.slice(0, COMMENT - note.length)}${note}` }, stamp(pass.ports)));
    return { accept: true };
  }
  return { accept: false, refused: await redoCheck(pass, card, subject,
    `Вердикт не засчитан: тестировщик только добавляет тесты, а в копии изменено и другое — ${listedFiles(outsideTests(changes))}. Проверь заново; нашёл ошибку — вердикт fail.${kept}`) };
}

/** Та же проверка того же круга ещё раз: вердикт снят, в пределе возвратов стадии; сверх него — вопрос владельцу. */
async function redoCheck(pass: Pass, check: PipelineCard, subject: string, comment: string): Promise<Refused> {
  if (!allowed(pass, "return")) return undefined;
  const stage = pass.version.stages.find((one) => one.key === check.stage_key) as WorkStage;
  if (!mayReturn(check.returns, stage.returns)) return void waitOwner(pass, exhausted(pass, subject), {}, subject);
  if (pass.ports.uow.read((reader) => taskRow(reader, check.task_id)).phase === "work") {
    const moved = await onTask(pass, check.task_id, "task.transition", { to: "review" });
    if (!moved.ok) return moved.code;
  }
  write(pass.ports, (tx) => {
    const cleared = patchCard(tx, check.task_id, { verdict: null, verdict_text: null, verdict_at: null, returns: check.returns + 1, return_cause: { reason: "tester_scope" } }, stamp(pass.ports));
    if (cleared) {
      removeRequirementVerdict(tx, check.task_id);
      reopenReviewAnswers(tx, check.task_id);
    }
  });
  return failed(await onTask(pass, check.task_id, "review.reject", { comment: comment.slice(0, COMMENT) }));
}

async function adopt(pass: Pass, taskId: string): Promise<{ readonly accept: boolean; readonly refused?: string }> {
  const card = cardOf(pass, taskId);
  if (card.step === SCHEME_ADVICE_STEP) return { accept: true };
  const subject = card.kind === "verify" ? card.subject_task_id : null;
  if (subject === null || pass.ports.uow.read((reader) => taskRow(reader, taskId)).thread === null) return { accept: true };
  // Работу меняет только тестировщик: что закоммитили прочие проверяющие, в карточку не берётся никогда.
  if (!pass.ports.uow.read((reader) => verifierWrites(reader, card.role))) return { accept: true };
  // Вердикт прошлого круга нынешнюю вершину не трогает.
  if (pass.ports.uow.read((reader) => readCard(reader, subject))!.round !== card.round) return { accept: true };
  const machine = await machineOf(pass);
  if (machine === undefined) return { accept: false, refused: "machine_unavailable" };
  const done = await commitOf(pass, machine, taskId, subject);
  if ("refused" in done) return { accept: false, refused: done.refused };
  const { committed, branch } = done;
  if (committed.outcome === "merge_filter_required") return { accept: false, refused: void waitOwner(pass, "merge_filter", { files: committed.files.join(", ") }, subject) };
  if (committed.outcome === "nested_repository" || committed.outcome === "conflict_markers") {
    // Такую копию не зафиксировать (стык 7): карточка идёт новым кругом, а проверяющая прошлого закрывается.
    const { outcome: reason, files } = committed;
    const refused = await returnOrAsk(pass, subject, `В копии проверяющей: ${UNCOMMITTABLE[reason]}: ${files.join(", ")}`, { reason: "commit", kind: reason, files });
    return { accept: pass.ports.uow.read((reader) => readCard(reader, subject))!.round !== card.round, refused };
  }
  return takeTests(pass, machine, taskId, subject, committed.head, branch);
}

/** Отказы приёмки, которые повтор не снимет: шаг считает карточку готовой, ядро — нет. */
const UNRESOLVABLE: readonly string[] = ["acceptance_not_permitted", "acceptance_requires_evidence"];

/**
 * `commands_stale` шаг снимает сам — повторной проверкой на вершине; прочее неснимаемое — сразу вопрос владельцу с
 * причиной. Остальные отказы (занято, ревизия, открытая подзадача) повторяются с паузой и считаются.
 */
function unaccepted(pass: Pass, taskId: string, { code, reason }: { code: string; reason?: string }): Refused {
  if (!UNRESOLVABLE.includes(code) || reason === "commands_stale") return reason ?? code;
  const about = aboutTask(pass, taskId);
  if (allowed(pass, "ask_owner")) waitOwner(pass, "reconcile_question", { reason: reason ?? code, ...(about.task === undefined ? {} : { task: about.task }) }, about.card);
  return undefined;
}

/** Проверяющая работа кончается вердиктом, а не сдачей: ядро принимает только из `review`, поэтому переводит код. */
async function accept(pass: Pass, action: Of<"accept">): Promise<Refused> {
  const card = cardOf(pass, action.task_id);
  if (isSchemeCard(pass.run, card)) {
    const changed = pass.ports.uow.read(reader => schemeChangedNote(reader, pass.project, card));
    return changed === undefined ? acceptTask(pass, action.task_id) : returnChangedScheme(pass, action.task_id, changed);
  }
  if (card.step === SCHEME_ADVICE_STEP) return acceptSchemeAdvice(pass, card);
  const survey = card.kind === "work" ? surveyPath(pass, card.stage_key) : undefined;
  if (survey === undefined) return acceptTask(pass, action.task_id);

  const questions = await readQuestions(pass, card.task_id, survey);
  if (questions === undefined) return "survey_unavailable";
  if ("fault" in questions) return returnOrAsk(pass, card.task_id, questions.fault, { reason: "survey" });
  if (!allowed(pass, "accept")) return undefined;

  const refused = await acceptTask(pass, card.task_id);
  if (refused === undefined && pass.ports.uow.read((reader) => taskRow(reader, card.task_id).phase) === "accepted") {
    showSurvey(pass, card.stage_key, survey, questions.text);
  }
  return refused;
}

function acceptSchemeAdvice(pass: Pass, card: CardFacts): Promise<Refused> {
  write(pass.ports, tx => {
    const report = lastTaskReport(tx, card.task_id);
    if (report) patchCard(tx, card.task_id, { verdict: report.result === "pass" ? "pass" : "fail",
      verdict_text: report.summary, verdict_at: pass.ports.now() }, stamp(pass.ports));
  });
  return acceptTask(pass, card.task_id);
}

async function acceptTask(pass: Pass, taskId: string): Promise<Refused> {
  const adopted = await adopt(pass, taskId);
  if (!adopted.accept) return adopted.refused;
  if (pass.ports.uow.read((reader) => taskRow(reader, taskId)).phase === "work") {
    const moved = await onTask(pass, taskId, "task.transition", { to: "review" });
    if (!moved.ok) return moved.code;
  }
  if (pass.ports.uow.read(reader => finishStartedTaskHeld(reader, pass, taskId))) return undefined;
  // Приёмка называет и проект карточки: без него ядро её не принимает.
  const done = await onTask(pass, taskId, "task.accept", {}, pass.project);
  return done.ok ? undefined : unaccepted(pass, taskId, done);
}

const REDO = {
  commands: "Команды проверки не прошли",
  quality: "Проверка качества не пройдена",
  scheme: "Проверка архитектурной схемы не пройдена",
  verdict: "Проверяющая работа вернула карточку",
  plan: "План не разобран",
  merge_conflict: "Конфликт слияния",
  commit: "Фиксация работы отклонена",
  owner: "Владелец вернул карточку с замечанием",
  report: "Ты сам сообщил, что работа не выполнена",
  blocked: "Повтори работу после блокировки из прошлого отчёта",
} as const;

function rememberFailures(tx: Tx, runId: string, now: number): void {
  const projected = requirementProjection(tx, runId);
  if (projected) rememberRequirementFailures(tx, runId, projected.basis, projected.view, now);
}

function sendBack(pass: Pass, action: Of<"return">): Promise<Refused> {
  const from = action.from_task_id === undefined ? undefined : cardOf(pass, action.from_task_id);
  if (action.reason === "verdict" && pass.planOrigin) {
    write(pass.ports, (tx) => rememberFailures(tx, pass.run.campaign_id, pass.ports.now()));
  }
  const output = failureWords(pass, action);
  const said = action.words ?? output;
  const redo = said === "" ? REDO[action.reason] : `${REDO[action.reason]}: ${said}`;
  const comment = from?.verdict_text || (action.plan === undefined ? redo : planFault(action.plan));
  return giveBack(pass, action.task_id, comment, {
    reason: action.reason, ...(action.step === undefined ? {} : { step: action.step }),
    ...(action.plan?.ids === undefined ? {} : { kind: action.plan.code }),
  });
}

function failureWords(pass: Pass, { task_id, step, reason }: Of<"return">): string {
  if (step === undefined || (reason !== "commands" && reason !== "quality")) return "";
  const round = cardOf(pass, task_id).round;
  return pass.ports.uow.read((reader) => reason === "commands"
    ? failedCommands(reader, task_id, step, round, pass.ports.renderCheckDigest, COMMENT - REDO.commands.length - 2)
    : qualityFailureText(reader, { task_id, step, round }));
}

/** Последние слова исполнителя нужны и для отказов фиксации, где нет шага проверки. */
function returnedParams(pass: Pass, taskId: string, cause: string): Readonly<Record<string, string | number>> {
  const note = pass.ports.uow.read(reader => lastWords(reader, taskId));
  return { cause, ...(note === undefined ? {} : { note }) };
}

function failureQuestion(pass: Pass, action: Extract<Of<"ask_owner">, { reason: "returns" }>, card: PipelineCard): Readonly<Record<string, string | number>> {
  const { task_id: task, cause: reason, step, words, plan } = action;
  const authorReport = pass.ports.uow.read(reader => lastWords(reader, task));
  if (reason === "report") return { cause: reason, note: questionWords(words ?? authorReport ?? "") };

  const cause = { reason, ...(step === undefined ? {} : { step }) };
  const files = reason === "merge_conflict" ? card.merge?.files.join(", ") : undefined;
  const verdict = action.from_task_id === undefined ? null : cardOf(pass, action.from_task_id).verdict_text;
  const evidence = failureWords(pass, { kind: "return", task_id: task, ...cause });
  const detail = (plan ? planFault(plan) : verdict || words || evidence).slice(0, 900);
  const params: Record<string, string | number> = { cause: reason, ...specialistQuestion(pass, task, cause) };
  if (step !== undefined) params.step = step;
  if (files) params.files = files;
  if (detail) params[plan || params.specialist !== undefined ? "note" : "detail"] = detail;
  if (authorReport && authorReport !== questionWords(detail)) params.authorReport = authorReport;
  return params;
}

/** Вопрос шага — причиной окна (стык 6); причины одной карточки различаются её видом и видом стадии. */
function ask(pass: Pass, action: Of<"ask_owner">, offered?: OfferedResult): void {
  if (action.task_id === null) {
    if (action.reason === "stage") return waitOwner(pass, "stage_ready", { stageKey: action.stage_key }, null);
    if (action.reason === "cards") return waitOwner(pass, "cards_waiting", { cards: action.cards }, null);
    return waitOwner(pass, "limit_time", {}, null);
  }
  if (action.reason === "blocked") return waitOwner(pass, "report_blocked", { note: action.words.slice(0, 500) }, action.task_id);
  const card = cardOf(pass, action.task_id);
  const planning = pass.version.stages.find((stage) => stage.key === card.stage_key)?.kind === "plan";
  const exhausted: WaitReason = card.kind === "conflict" ? "conflict_unresolved" : planning ? "plan_rejected" : "returns_exceeded";
  const reasons: Record<Exclude<Extract<Of<"ask_owner">, { task_id: string }>["reason"], "blocked">, WaitReason> = {
    returns: exhausted, summary: "result_ready", plan: "plan_rejected", cards_limit: "limit_cards", merge_filter: "merge_filter",
    verify_cancelled: "check_cancelled",
  };
  const params: Readonly<Record<string, string | number>> = action.reason === "merge_filter" ? { files: action.files.join(", ") }
    : action.reason === "returns" ? failureQuestion(pass, action, card) : {};
  const plan = "plan" in action ? action.plan : undefined;
  waitOwner(pass, reasons[action.reason], pass.introduction && plan ? { ...params, note: planFault(plan) } : params, action.task_id, offered);
}

const lastSurveyCard = (pass: Pass, stageKey: string): CardFacts | undefined =>
  pass.cards.filter((one) => one.stage_key === stageKey && one.kind === "work" && one.phase === "accepted")
    .sort((a, b) => b.round - a.round || (b.no ?? 0) - (a.no ?? 0))[0];

function surveyPath(pass: Pass, stageKey: string): string | undefined {
  const stage = pass.version.stages.find((one) => one.key === stageKey);
  if (!researchSurvey(pass.version, stage)) return undefined;
  return stage?.produces?.replaceAll("{run}", pass.run.campaign_id);
}

async function readQuestions(pass: Pass, taskId: string, path: string): Promise<{ text: string } | { fault: string } | undefined> {
  const { thread } = pass.ports.uow.read((reader) => taskRow(reader, taskId));
  if (thread === null) return undefined;
  try {
    const workspace = await pass.ports.branch.workspaceOf(thread);
    if (!workspace.ok) return undefined;
    const file = await pass.ports.readFile(workspace.value.hostId, workspace.value.path, path);
    if (file === undefined) return undefined;
    if (file.kind !== "text") return { fault: "Нужен текстовый файл вопросов" };
    if (!file.text.trim()) return { fault: "Файл вопросов пуст" };
    if ([...file.text].length > 16_000) return { fault: "В файле вопросов больше 16 000 символов" };
    return { text: file.text };
  } catch {
    return undefined;
  }
}

function showSurvey(pass: Pass, stageKey: string, path: string, text: string): void {
  if (pass.ports.uow.read((reader) => readRun(reader, pass.run.campaign_id)?.stage_key) !== stageKey) return;
  waitOwner(pass, "stage_ready", { stageKey, questionsPath: path, questions: text }, null);
}

/** Уже принятая карточка могла пережить остановку между приёмкой и записью вопроса. */
async function offerStage(pass: Pass, action: Extract<Of<"ask_owner">, { reason: "stage" }>): Promise<Refused> {
  const path = surveyPath(pass, action.stage_key);
  if (path === undefined) return void ask(pass, action);
  const card = lastSurveyCard(pass, action.stage_key);
  const questions = card === undefined ? undefined : await readQuestions(pass, card.task_id, path);
  const current = pass.ports.uow.read((reader) => readRun(reader, pass.run.campaign_id));
  if (current?.stage_key !== action.stage_key || current.rev !== pass.run.rev) return undefined;
  if (questions === undefined || "fault" in questions) return "survey_unavailable";
  showSurvey(pass, action.stage_key, path, questions.text);
  return undefined;
}

/** Чей это отказ: действие и его предмет. Круг в ключ не входит: отказ подряд остаётся им и после возврата. */
const keyOf = (action: StepAction): string => JSON.stringify([
  action.kind, "task_id" in action ? action.task_id : null, "subject_task_id" in action ? action.subject_task_id : null,
  "stage_key" in action ? action.stage_key : null, action.kind === "create" ? action.plan?.key ?? null : null,
  "step" in action ? action.step ?? null : null,
]);

interface About {
  /** Карточка, на которой спрашивают; `null` — карточки ещё нет, вопрос о заявке. */
  readonly card: string | null;
  /** Проверяющая работа, если отказ по ней. */
  readonly task?: string;
  readonly wholeCheckHead?: string;
  readonly wholeCheckBasis?: string | undefined;
}

/** Видимая карточка задачи: у проверяющей работы вопрос стоит на предмете. */
function aboutTask(pass: Pass, taskId: string): About {
  const card = cardOf(pass, taskId);
  return card.kind === "verify" && card.subject_task_id !== null ? { card: card.subject_task_id, task: card.task_id } : { card: card.task_id };
}

function aboutOf(pass: Pass, action: StepAction): About {
  if (action.kind === "verify" || action.kind === "create") return { card: action.subject_task_id };
  return !("task_id" in action) || action.task_id === null ? { card: null } : aboutTask(pass, action.task_id);
}

const asked = (pass: Pass, taskId: string | null): boolean => taskId !== null && pass.ports.uow.read((reader) => {
  const card = readCard(reader, taskId);
  return card !== undefined && card.asked_round === card.round;
});

/** Карточка, чья копия выписала ветку заявки: пока это так, в ветку не вливается ничья работа. */
async function holderOf(pass: Pass): Promise<string | undefined> {
  const threads = pass.ports.uow.read((reader) => reader.all<{ task: string; thread: string }>(
    "SELECT c.task_id AS task, a.thread_id AS thread FROM pipeline_card c JOIN task t ON t.id = c.task_id " +
      "JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.campaign_id = ? AND a.thread_id IS NOT NULL ORDER BY c.no", [pass.run.campaign_id],
  ));
  for (const { task, thread } of threads) {
    const workspace = await pass.ports.branch.workspaceOf(thread);
    if (workspace.ok && workspace.value.branch === pass.run.branch) return task;
  }
  return undefined;
}

function missingModelOf(pass: Pass, taskId: string | null): Record<string, string> {
  if (taskId === null) return {};
  const card = cardOf(pass, taskId);
  const stage = pass.version.stages.find(({ key }) => key === card.stage_key);
  if (!stage || stage.kind === "owner") return {};
  const check = stage.verify?.[card.step ?? -1];
  const seat = card.kind === "verify" ? (check?.kind === "agent" ? check : undefined)
    : stage.roles.find(({ role }) => role === card.role) ?? stage.roles[0];
  if (!seat) return {};
  const role = pass.ports.uow.read((reader) => readRole(reader, seat.role))?.name ?? seat.role;
  return { role, model: card.assignedModel?.model_id ?? seat.model.model_id };
}

/** Учитывает исход действия: успех снимает счёт, третий отказ подряд спрашивает владельца. */
async function settle(pass: Pass, key: string, about: About, refused: Refused | RepoRefusal, durableKey?: string): Promise<void> {
  const { refusals } = pass.ports;
  if (refused === undefined) return void refusals.delete(key);
  if (about.card !== null && isReviewMerge(pass, about.card)) {
    skipReviewMerge(pass, about.card);
    return void refusals.delete(key);
  }
  if (refused === "frozen") return;
  const params = stepParams(refused);
  if (!refuse(refusals, key, params.code, pass.ports.now()) || !allowed(pass, "ask_owner")) return;
  const holder = refused === "branch_in_use" ? await holderOf(pass) : undefined;
  const on = holder === undefined ? about : aboutTask(pass, holder);
  const model = params.code === "model_unavailable" ? missingModelOf(pass, on.task ?? on.card) : {};
  const whole: Record<string, string> = on.wholeCheckHead === undefined ? {}
    : { wholeCheckHead: on.wholeCheckHead, wholeCheckWarning: wholeUnavailableWarning(params.code),
      ...(on.wholeCheckBasis === undefined ? {} : { wholeCheckBasis: on.wholeCheckBasis }) };
  waitOwner(pass, "step_refused", { ...params, ...model, ...whole, ...(on.task === undefined ? {} : { task: on.task }) }, on.card, undefined, durableKey);
  Object.assign(refusals.get(key)!, { asked: true, on: on.card });
}

/** Исключение действия — тот же отказ: прочие карточки идут, а причина не остаётся молчаливой. */
const thrown = (pass: Pass) => (error: unknown): string | RepoRefusal => {
  if (error instanceof RepositoryRefused) return error.refusal;
  pass.ports.report(error);
  return "internal_error";
};

/** Долгий повтор сохраняется под ключом заявки, действия и круга карточки. */
function refusalKey(pass: Pass, key: string, about: About): string {
  const task = about.task ?? about.card;
  const round = task === null ? pass.run.stage_key : cardOf(pass, task).round;
  return `pipeline-refusal:${JSON.stringify([pass.run.campaign_id, key, round])}`;
}

function restoreRefusal(ports: DriverPorts, key: string): void {
  if (ports.refusals.has(key)) return;
  const saved = ports.uow.read((reader) => readRefusal(reader, key));
  if (saved !== undefined) ports.refusals.set(key, { ...saved, woken: false });
}

/** Действие с учётом паузы после отказа; спрошенную карточку шаг не трогает, пока владелец не ответил. */
async function attempted(pass: Pass, actionKey: string, about: About, work: () => Promise<Refused | typeof LATER>, durable = true): Promise<void> {
  const { ports } = pass;
  const key = durable ? refusalKey(pass, actionKey, about) : actionKey;
  if (durable) restoreRefusal(ports, key);
  if (paused(ports.refusals, key, ports.now()) || asked(pass, about.card) || asked(pass, ports.refusals.get(key)?.on ?? null)) return;
  const previous = ports.refusals.get(key);
  const outcome = await work().catch(thrown(pass));
  if (outcome === LATER) return;
  await settle(pass, key, about, outcome, durable ? key : undefined);
  if (durable) saveRefusal(ports, key, previous);
}

function saveRefusal(ports: DriverPorts, key: string, previous: Refusal | undefined): void {
  const current = ports.refusals.get(key);
  if (current !== undefined && !current.asked && durableRefusal(current)) {
    write(ports, (tx) => storeRefusal(tx, key, current, ports.now()));
  } else if (!current?.asked && durableRefusal(previous)) {
    write(ports, (tx) => storeRefusal(tx, key, undefined, ports.now()));
  }
}

/** Провал общей проверки держит стадию так же, как доработка по замечанию. */
async function repairResult(pass: Pass, action: Of<"ask_owner">, report: WholeCheckReport): Promise<Refused> {
  if (pass.ports.stopped() || !allowed(pass, "create")) return undefined;
  const repair = pass.ports.uow.read((reader) => wholeRepair(reader, report, pass.version, pass.run, pass.cards, pass.ports.renderCheckDigest));
  if (typeof repair === "string") {
    const reason = repair === "returns_exceeded" || repair === "limit_cards" ? repair : "step_refused";
    return void waitOwner(pass, reason, {
      cause: failedProjectCheck(report) !== undefined || report.checks.some(({ exitCode, timedOut }) => exitCode !== 0 || timedOut)
        ? "commands" : report.architecture?.failed ? "scheme" : "quality",
      code: repair, wholeCheckHead: report.candidateHead, wholeCheckWarning: wholeFailureWarning(report),
      ...(report.basis === undefined ? {} : { wholeCheckBasis: report.basis }),
    }, action.task_id);
  }
  return place(pass, repair, "Исправление общей проверки", null);
}

type WholeCommands = ReturnType<typeof wholeCommands>;

const wholeCheckStopped = ({ ports, run }: Pass): boolean =>
  ports.stopped() || ports.uow.read(reader => !!damagedChange(reader, run.campaign_id) || readRun(reader, run.campaign_id)?.state !== "running");

async function wholeArchitecture(pass: Pass, where: RequestBranchTarget, head: string) {
  const pinned = pass.ports.uow.read(reader => ({ base: schemeRunBase(reader, pass.run.campaign_id), snapshot: schemeFor(pass, reader) }));
  if (!pinned.base || !pinned.snapshot) return undefined;
  const outcome = await graphOutcome(pass, pinned.snapshot, { projectId: pass.project, target: where, head, initial: { commit: pinned.base } });
  return { head, round: 1, basis: pinned.snapshot.basis, outcome };
}

function wholeWithArchitecture(proof: WholeCheckReport, outcome: SchemeOutcome | undefined): WholeCheckReport {
  if (outcome?.kind !== "failed") return proof;
  const note = ["Общая сверка архитектурной схемы не пройдена.", ...outcome.findings.map(schemeLine)].join("\n").slice(0, 1000);
  return { ...proof, outcome: "fail", architecture: { failed: true, note } };
}

function wholeResultCurrent(pass: Pass, reader: SqlReader, key: string, basis: string | undefined, architecture: string | undefined): boolean {
  const id = pass.run.campaign_id;
  return activeCheckStart(reader, key) && readRun(reader, id)?.state === "running" && !damagedChange(reader, id)
    && (basis === undefined || requirementBasis(reader, id) === basis)
    && (architecture === undefined || schemeFor(pass, reader)?.basis === architecture);
}

async function saveWholeMeasurement(pass: Pass, where: RequestBranchTarget, proof: WholeCheckReport,
  tail: string, basis: string | undefined, key: string, stopped: () => boolean, setting: string | undefined): Promise<void> {
  const architecture = await wholeArchitecture(pass, where, proof.candidateHead);
  if (stopped()) return;
  const result = wholeWithArchitecture(proof, architecture?.outcome);
  const { ports, run } = pass;
  write(ports, tx => {
    if (!wholeResultCurrent(pass, tx, key, basis, architecture?.basis)) return;
    if (!ruleChecksCurrent(tx, run.campaign_id, proof)) return;
    if (setting !== undefined && currentProjectSetting(tx, pass.project) !== (proof.projectSetting ?? setting)) return;
    saveCheckedResult(tx, { ...result, ...(basis !== undefined ? { basis } : {}) }, tail, ports.now());
    if (architecture) keepScheme(tx, "run", run.campaign_id, architecture, ports.now());
    metaDelete(tx, wholeCheckStarts(run.campaign_id));
    forgetProjectCheckProgress(tx, run.campaign_id);
    if (basis !== undefined && result.outcome === "fail") rememberFailures(tx, run.campaign_id, ports.now());
    touchRun(tx, run.campaign_id);
  });
}

function wholeCommandOptions(pass: Pass, commands: WholeCommands, passport: ProjectCheckSelection, rules: readonly string[]) {
  const passportCommand = passport.check?.command;
  const shared = passportCommand && commands.some(one => one.command === passportCommand)
    && pass.ports.uow.read(reader => currentProjectSetting(reader, pass.project) === passport.setting) ? passportCommand : undefined;
  const projectCommands = commands.filter(({ command }) => rules.includes(command)).map(({ command }) => command);
  if (!projectCommands.length) return shared ? { projectCommand: shared } : undefined;
  if (shared && !projectCommands.includes(shared)) projectCommands.push(shared);
  return { projectCommands };
}

function wholeCommandOutput(options: Parameters<WholeCheckPort["run"]>[4], value: WholeCheckResult): Pick<CheckProgress, "projectOutput" | "projectOutputs"> {
  if (value.projectTails !== undefined) return { projectOutputs: value.projectTails };
  if (options?.projectCommand && value.projectTail !== undefined) {
    return { projectOutput: { command: options.projectCommand, tail: value.projectTail } };
  }
  return {};
}

async function measureWholeCards(pass: Pass, where: RequestBranchTarget, head: string, commands: WholeCommands,
  action: Of<"ask_owner">, startsKey: string, passport: ProjectCheckSelection, rules: readonly string[]) {
  const { ports, run } = pass;
  const task = action.task_id;
  const stopped = checkStopped(pass, startsKey);
  if (stopped()) return undefined;
  const scope = { project: pass.project, campaign: run.campaign_id };
  const control = performanceControl(ports, run.campaign_id, reader =>
    activeCheckStart(reader, startsKey) && !damagedChange(reader, run.campaign_id) && (task === null || readCard(reader, task) !== undefined));
  const discovery = ports.refusals.get(wholeQualityDiscoveryKey(pass, action));
  const quality = ordinaryAttemptsExhausted(discovery) ? unavailableWholeQuality(pass.version, head, ports.now())
    : needsWholeQuality(ports, run, pass.version)
    ? await collectWholeQuality(ports, run, pass.version, { ...scope, task }, where, head, control) : undefined;
  if (control.stopped()) return undefined;
  const options = wholeCommandOptions(pass, commands, passport, rules);
  const empty: WholeCheckResult = { checks: [], tail: "" };
  const checked = commands.length === 0 ? { ok: true as const, value: empty }
    : await runWholeCommands(ports, scope, commands, where, head, stopped, options);
  if (stopped()) return undefined;
  if (!checked.ok) return { code: checked.code };
  const commandReport = ports.uow.read(reader => checkReport(run.campaign_id, head, commands, checked.value.checks, reader));
  if (commandReport === undefined) return { code: "invalid_response" };
  const output = wholeCommandOutput(options, checked.value);
  const failed = commandReport.checks.findIndex(failedWholeCommand);
  const firstFailure = checked.value.checks.findIndex(failedCommand);
  const tail = checked.value.commandTails?.[failed] ?? (failed === firstFailure ? checked.value.tail : "");
  return { proof: includeQuality(commandReport, quality), tail, ...output };
}

async function measureProjectCommand(pass: Pass, where: RequestBranchTarget, check: PassportCheck, head: string,
  task: string | undefined, stopped: () => boolean, candidate?: string) {
  const { ports, run } = pass;
  const scope = task && { project: pass.project, campaign: run.campaign_id, task };
  const host = ports.wholeCheck;
  const checked = host && scope && ports.uow.read(reader => host.allowed(reader, scope))
    ? await host.run(where, head, [check.command], stopped, candidate ? { baselineOf: candidate } : {}) : undefined;
  const value = checked && checked.ok ? checked.value : undefined;
  return projectCommandEvidence(head, check.command, value?.checks[0], value?.tail ?? "", ports.renderCheckDigest, ports.uow);
}

async function projectBaseline(pass: Pass, where: RequestBranchTarget, check: PassportCheck, candidate: ProjectCommandEvidence,
  task: string | undefined, current: () => boolean): Promise<ProjectCommandEvidence | undefined> {
  const { ports, run } = pass;
  const base = ports.uow.read(reader => projectCheckBase(reader, run.campaign_id) ?? schemeRunBase(reader, run.campaign_id));
  if (!base || !current()) return undefined;
  if (base === candidate.head) return candidate;
  let baselineCheck = check;
  if (check.by === "code" && ports.readPassportFiles) {
    const files = await ports.readPassportFiles(where, base).catch(() => undefined);
    if (!current()) return undefined;
    if (!files) return { head: base, exitCode: null, summary: FILES_UNREADABLE, unavailable: FILES_UNREADABLE };
    const found = checkOnBaseline(files, check);
    if (!found) return { head: base, exitCode: null, summary: "Цель отсутствует", targetMissing: true };
    baselineCheck = { ...found, by: "code" };
  }
  const baseline = await measureProjectCommand(pass, where, baselineCheck, base, task, () => !current(), candidate.head);
  const ownCommand = baselineCheck.command !== check.command ? { command: baselineCheck.command } : {};
  const measuredBase = { ...baseline, ...ownCommand };
  if (!baseline.targetMissing || check.by === "owner") return measuredBase;
  const { targetMissing: _targetMissing, ...measured } = measuredBase;
  return measured;
}

interface WholeMeasurement {
  readonly pass: Pass;
  readonly where: RequestBranchTarget;
  readonly task: string | null;
  readonly startsKey: string;
  readonly basis: string | undefined;
  readonly stopped: () => boolean;
  readonly plan: string;
}

async function measureWholeProject(context: WholeMeasurement, saved: CheckProgress, selection: ProjectCheckSelection) {
  const { pass, stopped } = context;
  const { ports } = pass;
  const { proof } = saved;
  const { check, unavailable, setting } = selection;
  if (setting === undefined) return proof;
  const readSetting = () => ports.uow.read(reader => currentProjectSetting(reader, pass.project));
  const current = () => !stopped() && readSetting() === setting;
  const changed = () => !stopped() && readSetting() === "off" ? { ...proof, projectSetting: "off" } : undefined;
  if (!current()) return changed();
  const configured = setting === "auto" ? proof : { ...proof, projectSetting: setting };
  if (!check) return unavailable ? { ...configured, projectCheck: unavailableProjectCheck(proof.candidateHead, unavailable) } : configured;
  const measured = await measureProjectCheck(context, saved, check, { selection, current });
  if (!current()) return changed();
  if (!measured) return undefined;
  return { ...configured, projectCheck: measured, outcome: measured.outcome === "fail" ? "fail" as const : proof.outcome };
}

interface ProjectMeasurement {
  readonly selection: ProjectCheckSelection;
  readonly current: () => boolean;
  readonly ruleKey?: string;
}

function keepProjectMeasurement(context: WholeMeasurement, saved: CheckProgress, progress: ProjectProgress, ruleKey?: string): boolean {
  const { pass, startsKey, basis, plan } = context;
  const { ports } = pass;
  return write(ports, tx => {
    if (!wholeResultCurrent(pass, tx, startsKey, basis, undefined)) return false;
    const { runId, candidateHead } = saved.proof;
    const latest = projectCheckProgress(tx, runId, candidateHead, plan) ?? saved;
    const next = ruleKey === undefined ? { project: progress } : { rules: { ...latest.rules, [ruleKey]: progress } };
    saveProjectCheckProgress(tx, plan, { ...latest, ...next }, ports.now());
    return true;
  }) === true;
}

function priorProjectMeasurement(saved: CheckProgress, key: string | undefined, selection: ProjectCheckSelection, check: PassportCheck) {
  const previous = key === undefined ? saved.project : saved.rules?.[key];
  if (previous?.selection.setting === selection.setting && previous?.selection.check?.command === check.command) return previous;
}

async function measureProjectCheck(context: WholeMeasurement, saved: CheckProgress, check: PassportCheck,
  { selection, current, ruleKey }: ProjectMeasurement) {
  const { pass, where, task } = context;
  const { ports } = pass;
  if (!current()) return undefined;
  const shared = sharedProjectCheck(ports.uow, check, saved, ports.renderCheckDigest);
  if (shared) return shared;
  const card = task ?? pass.cards.find(one => one.phase === "accepted" && one.kind === "work")?.task_id;
  const kept = priorProjectMeasurement(saved, ruleKey, selection, check);
  const candidate = kept?.candidate ?? await measureProjectCommand(pass, where, check, saved.proof.candidateHead, card, () => !current());
  if (!current()) return undefined;
  const save = (baseline?: ProjectCommandEvidence) => keepProjectMeasurement(context, saved,
    { selection, candidate, ...(baseline ? { baseline } : {}) }, ruleKey);
  if (!kept?.candidate && !save()) return undefined;
  if (candidate.unavailable || candidate.exitCode === 0) return projectCheckReport(check, candidate);
  const baseline = kept?.baseline ?? await projectBaseline(pass, where, check, candidate, card, current);
  if (!current() || (baseline && baseline !== kept?.baseline && !save(baseline))) return undefined;
  return projectCheckReport(check, candidate, baseline);
}

async function measureWholeRules(context: WholeMeasurement, saved: CheckProgress, proof: WholeCheckReport, groups: ReturnType<typeof ruleCommands>) {
  if (!groups.length) return proof;
  const source = "Правило проекта";
  const ruleChecks: RuleCheckEvidence[] = [];
  for (const { command, ids } of groups) {
    const check = { command, source, by: "owner" as const };
    const measured = proof.projectCheck?.command === command ? proof.projectCheck
      : await measureProjectCheck(context, saved, check, { selection: { check }, current: () => !context.stopped(), ruleKey: sha256Hex(command) });
    if (!measured) return undefined;
    ruleChecks.push({ ...measured, source, ids });
  }
  return { ...proof, ruleChecks, outcome: ruleChecks.some(check => check.outcome === "fail") ? "fail" as const : proof.outcome };
}

function measurementPlan(pass: Pass, commands: WholeCommands, basis: string | undefined, passport: ProjectCheckSelection) {
  const id = pass.run.campaign_id;
  return pass.ports.uow.read(reader => {
    const groups = ruleCommands(reader, id);
    const base = groups.length ? projectCheckBase(reader, id) ?? schemeRunBase(reader, id) : undefined;
    const plan = sha256Hex(JSON.stringify(groups.length ? [basis, commands, groups, base] : [basis, commands]));
    return { groups, plan, keep: passport.setting !== undefined || groups.length > 0 };
  });
}

async function runWholeCheck(pass: Pass, where: RequestBranchTarget, head: string, commands: WholeCommands, basis: string | undefined,
  action: Of<"ask_owner">, startsKey: string, passport: ProjectCheckSelection): Promise<Refused> {
  const { ports, run } = pass;
  const stopped = checkStopped(pass, startsKey);
  const { groups, plan, keep } = measurementPlan(pass, commands, basis, passport);
  const prior = keep ? ports.uow.read(reader => projectCheckProgress(reader, run.campaign_id, head, plan)) : undefined;
  const measured = prior ?? await measureWholeCards(pass, where, head, commands, action, startsKey, passport, groups.map(({ command }) => command));
  if (!measured || stopped()) return undefined;
  if ("code" in measured) return measured.code;
  if (keep && !prior) {
    const kept = write(ports, tx => {
      if (!wholeResultCurrent(pass, tx, startsKey, basis, undefined)) return false;
      saveProjectCheckProgress(tx, plan, { ...measured, ...(passport.check ? { project: { selection: passport } } : {}) }, ports.now());
      return true;
    });
    if (!kept) return undefined;
  }
  const context = { pass, where, task: action.task_id, startsKey, basis, stopped, plan };
  const withPassport = await measureWholeProject(context, measured, passport);
  const proof = withPassport && await measureWholeRules(context, measured, withPassport, groups);
  if (proof) await saveWholeMeasurement(pass, where, proof, measured.tail, basis, startsKey, stopped, passport.setting);
  return undefined;
}

async function runWholeCommands(ports: DriverPorts, scope: { project: string; campaign: string }, commands: WholeCommands,
  where: RequestBranchTarget, head: string, stopped: () => boolean, options: Parameters<WholeCheckPort["run"]>[4]) {
  const check = ports.wholeCheck;
  if (check === undefined) return { ok: false as const, code: "check_unavailable" };
  const tasks = new Set(commands.flatMap(({ sourceRefs }) => sourceRefs.map(({ taskId }) => taskId)));
  if (!ports.uow.read((reader) => [...tasks].every((task) => check.allowed(reader, { ...scope, task })))) {
    return { ok: false as const, code: "permission_denied" };
  }
  const checked = await check.run(where, head, commands.map(({ command }) => command), stopped, ...(options === undefined ? [] : [options]));
  return checked.ok ? checked : { ok: false as const, code: because(checked.error) };
}

function startWholeCheck(pass: Pass, action: Of<"ask_owner">, where: RequestBranchTarget, head: string, commands: WholeCommands, passport: ProjectCheckSelection): Refused | typeof LATER {
  const { ports, run } = pass;
  if (wholeCheckStopped(pass)) return undefined;
  const basis = ports.uow.read((reader) => requirementBasis(reader, run.campaign_id));
  const key = wholeCheckKey(run.campaign_id);
  const startsKey = wholeCheckStarts(run.campaign_id);
  const started = write(ports, tx => {
    if (interruptedTooOften(tx, startsKey, head)) return false;
    recordCheckStart(tx, startsKey, head, ports.now(), run.campaign_id);
    return true;
  });
  if (!started) return void waitOwner(pass, "step_refused", { code: "check_interrupted", wholeCheckHead: head }, action.task_id);
  ports.running.add(key);
  ports.detach(async () => {
    try {
      const about = { ...aboutOf(pass, action), wholeCheckHead: head, wholeCheckBasis: basis };
      const refusal = refusalKey(pass, keyOf(action), about);
      const previous = ports.refusals.get(refusal);
      const outcome = await runWholeCheck(pass, where, head, commands, basis, action, startsKey, passport).catch(thrown(pass));
      if (wholeCheckStopped(pass)) return;
      if (basis !== ports.uow.read((reader) => requirementBasis(reader, run.campaign_id))) return;
      await settle(pass, refusal, about, outcome, refusal);
      saveRefusal(ports, refusal, previous);
    } finally {
      ports.running.delete(key);
      if (!ports.stopped()) write(ports, tx => finishCheckStart(tx, startsKey, ports.now()));
    }
  });
  return LATER;
}

type WholeOffer = { readonly candidateHead: string; readonly basis?: string | undefined; readonly projectSetting?: string | undefined;
  readonly live?: RequirementLiveReport | undefined }
  & ({ readonly commands: number } | { readonly warning: string });

function boundContent(reader: SqlReader, pass: Pass, result: WholeOffer) {
  const projection = requirementProjection(reader, pass.run.campaign_id, "warning" in result ? "as_is" : "live", result.live);
  if (result.basis !== projection?.basis || (!projection && requirementsVersion(reader, pass.run.campaign_id) === 1)) return undefined;
  const whole = "warning" in result ? result : { commands: result.commands, head: result.candidateHead };
  const report = wholeCheckOf(reader, pass.run.campaign_id);
  const check = report?.candidateHead === result.candidateHead ? report.projectCheck : undefined;
  const projectCheckNote = check?.outcome === "unavailable"
    ? `Команда проекта не проверена: ${check.reason ?? check.candidate.unavailable ?? check.baseline?.unavailable ?? "исходная вершина недоступна"}`
    : undefined;
  return { projection, projectCheckNote, ...resultFile(reader, pass.run, pass.version, whole, projection?.view) };
}

async function offerBoundResult(pass: Pass, action: Of<"ask_owner">, where: RequestBranchTarget, result: WholeOffer): Promise<Refused | false | typeof LATER> {
  const content = pass.ports.uow.read((reader) => boundContent(reader, pass, result));
  if (!content) return false;
  const { path, text, projection } = content;
  const { candidateHead } = result;
  const put = await pass.ports.branch.put(where, path, text, "Итог заявки", pass.run.author, { resultBase: candidateHead });
  if (!put.ok) return put.error.originalDetail === "branch_moved" ? false : because(put.error);
  const tip = await pass.ports.branch.head(where);
  if (!tip.ok) return because(tip.error);
  if (tip.value === null) return "branch_missing";
  if (tip.value !== put.value.head) return false;
  if (pass.ports.stopped()) return undefined;
  const result_head = put.value.head;
  const checkedHead = "warning" in result ? null : candidateHead;
  const summary = action.task_id === null ? undefined : cardOf(pass, action.task_id);
  const snapshot = projection && summary ? { runId: pass.run.campaign_id, summaryTaskId: summary.task_id, round: summary.round,
    resultHead: result_head, checkedHead, basis: projection.basis,
    view: { ...projection.view, mode: "snapshot" as const, resultHead: result_head, checkedHead } } : undefined;
  const params: Record<string, string | number> = "warning" in result
    ? { wholeCheckWarning: result.warning, wholeCheckHead: candidateHead, asIsResultHead: result_head }
    : { checkedCommands: result.commands, checkedHead: candidateHead, checkedResultHead: result_head };
  if (content.projectCheckNote) params.projectCheckNote = content.projectCheckNote;
  waitOwner(pass, "result_ready", params, action.task_id, { result_head, fileHash: sha256Hex(text),
    ...(result.projectSetting === undefined ? {} : { projectSetting: result.projectSetting }), ...(snapshot ? { snapshot } : {}) });
  return undefined;
}

function dismissCandidate(pass: Pass, previous: WholeCheckReport, tip: string): void {
  if (previous.basis === undefined || previous.candidateHead === tip) return;
  write(pass.ports, (tx) => {
    const saved = wholeCheckOf(tx, previous.runId);
    if (saved?.basis !== previous.basis || saved?.candidateHead !== previous.candidateHead) return;
    metaDelete(tx, wholeCheckKey(previous.runId));
    touchRun(tx, previous.runId);
  });
}

function savedWholeOffer(pass: Pass, commands: WholeCommands, passport: ProjectCheckSelection): WholeCheckReport | undefined {
  const { ports, run } = pass;
  return ports.uow.read(reader => {
    const record = storedCheck(reader, run.campaign_id, commands);
    if (!record || record.basis !== requirementBasis(reader, run.campaign_id) || !ruleChecksCurrent(reader, run.campaign_id, record)) return undefined;
    if (passport.setting !== undefined && shownProjectSetting(record) !== passport.setting) return undefined;
    // Отказ чтения не меняет уже найденную команду. Если чтение удалось и цель появилась, проверяем её.
    if (passport.check && record.projectCheck?.command !== passport.check.command) return undefined;
    return record;
  });
}

const liveCards = (pass: Pass) => pass.cards.filter(card => card.kind === "verify" && card.step === LIVE_STEP);
const liveFinished = (card: CardFacts) => ["cancelled", "archived", "accepted"].includes(card.phase);
const liveKey = (head: string, basis: string, rows: readonly LiveRow[]): RequirementLiveReport => ({ head, basis, rows });
const uncheckedLive = (required: readonly LiveRequirement[], reason: string): LiveRow[] =>
  required.map(({ id }) => ({ id, state: "unchecked", reason }));

function liveAttempt(reader: SqlReader, taskId: string) {
  return reader.get<{ id: string; state: string; thread: string | null; startedAt: number }>(`SELECT a.id,a.execution_state AS state,a.thread_id AS thread,a.created_at AS startedAt
    FROM task t JOIN execution_attempt a ON a.id=t.current_attempt_id WHERE t.id=?`, [taskId]);
}

function finishLive(pass: Pass, card: CardFacts, plan: NonNullable<ReturnType<typeof readLivePlan>>, reason?: string): typeof LATER {
  if (wholeCheckStopped(pass)) return LATER;
  if (reason) write(pass.ports, tx => {
    const attempt = liveAttempt(tx, card.task_id);
    const key = { campaignId: pass.run.campaign_id, head: plan.head, basis: plan.basis, round: card.round };
    if (attempt) saveLiveUnchecked(tx, { ...key, attemptId: attempt.id }, reason);
    saveLivePlan(tx, card.task_id, { ...plan, reason }, pass.ports.now());
  });
  if (!liveFinished(card)) withdraw(pass, [card.task_id]);
  return LATER;
}

type LiveLaunchStep = "assign" | "launch";
const liveRefusalKey = (pass: Pass, card: CardFacts, step: LiveLaunchStep) =>
  refusalKey(pass, `live-${step}:${card.task_id}`, { card: card.task_id });

async function tryLiveLaunch(pass: Pass, card: CardFacts, step: LiveLaunchStep, work: () => Promise<DriverResult | undefined>):
  Promise<"ready" | "pending" | { reason: string }> {
  const { ports } = pass;
  const key = liveRefusalKey(pass, card, step);
  restoreRefusal(ports, key);
  const previous = ports.refusals.get(key);
  const reason = (code: string) => ({ reason: `Не удалось ${step === "assign" ? "назначить" : "пустить"} приёмщика (${code})` });
  if (previous && ordinaryAttemptsExhausted(previous)) return reason(previous.code);
  if (paused(ports.refusals, key, ports.now())) return "pending";
  const result = await work().catch((error: unknown): DriverFailure =>
    ({ ok: false, code: stepParams(thrown(pass)(error)).code, retryable: true }));
  if (result === undefined || result.ok) {
    if (ports.refusals.delete(key)) write(ports, tx => storeRefusal(tx, key, undefined, ports.now()));
    return "ready";
  }
  if (result.code === "launch_limit_reached") {
    pass.queued.add(card.task_id);
    return "pending";
  }
  if (!result.retryable) return reason(result.code);
  const exhausted = refuse(ports.refusals, key, result.code, ports.now());
  write(ports, tx => storeRefusal(tx, key, ports.refusals.get(key), ports.now()));
  return exhausted ? reason(result.code) : "pending";
}

async function beginLive(pass: Pass, card: CardFacts, role: StageRole): Promise<string | undefined> {
  if (pass.holdLaunch || !allowed(pass, "launch")) return undefined;
  if (!["claude-code", "codex"].includes(role.model.provider_id)) return "Для модели приёмщика недоступен imperium_live";
  if (!seatFree(pass, card)) { pass.queued.add(card.task_id); return undefined; }
  const assigned = pass.ports.uow.read(reader => taskRow(reader, card.task_id).assignment !== null);
  const placement = assigned ? "ready" : await tryLiveLaunch(pass, card, "assign", () => assignResult(pass, { kind: "assign", task_id: card.task_id, role }));
  if (placement !== "ready") return placement === "pending" ? undefined : placement.reason;
  if (pass.ports.stopped() || blocked(pass, { kind: "launch", task_id: card.task_id })) return undefined;
  const started = await tryLiveLaunch(pass, card, "launch", () => onTask(pass, card.task_id, "attempt.start", {}));
  return typeof started === "string" ? undefined : started.reason;
}

async function liveFailure(pass: Pass, card: CardFacts, role: NonNullable<OwnerStage["live"]>) {
  if (liveFinished(card)) return "Приёмщик остановлен до сдачи отчёта";
  const attempt = pass.ports.uow.read(reader => liveAttempt(reader, card.task_id));
  if (!attempt) return beginLive(pass, card, role);
  if (pass.ports.now() >= attempt.startedAt + role.cardMinutes * 60_000) return "Истёк срок живой приёмки";
  if (["failed_infra", "failed_agent", "lost", "stopped", "finished"].includes(attempt.state)) return "Приёмщик завершился без отчёта";
  // Перезапуск BB обрывает ход и при ещё не подтверждённом пуске: смотрим сам тред, а не состояние попытки.
  if (attempt.thread) {
    const turn = (await pass.ports.turnStates([attempt.thread])).get(attempt.thread);
    if (turn?.seat === "failed" || turn?.seat === "gone") return "Приёмщик завершился без отчёта";
    if (turn?.seat === "idle" && !turn.active && await pass.ports.liveTurnEnded?.(attempt.thread)) return "Приёмщик закончил ход без отчёта";
  }
  return undefined;
}

async function checkLive(pass: Pass, action: Of<"ask_owner">, where: RequestBranchTarget, head: string, basis: string):
  Promise<RequirementLiveReport | Refused | false | typeof LATER> {
  const { ports, run } = pass;
  const required = ports.uow.read(reader => liveRequired(readRequirementData(reader, run.campaign_id)?.plan.items ?? []));
  if (!required.length || !action.task_id) return undefined;
  const subject = cardOf(pass, action.task_id);
  const stage = pass.version.stages.find(stage => stage.key === subject.stage_key);
  const role = stage?.kind === "owner" ? stage.live : undefined;
  if (!role) return liveKey(head, basis, uncheckedLive(required, "Живая приёмка не настроена в версии заявки"));
  const all = liveCards(pass);
  const cards = all.filter(card => card.subject_task_id === subject.task_id);
  const card = cards.reduce<CardFacts | undefined>((latest, item) => !latest || item.round > latest.round ? item : latest, undefined);
  const plan = card && ports.uow.read(reader => readLivePlan(reader, card.task_id));
  const same = plan?.head === head && plan.basis === basis;
  if (card && plan && same) {
    const report = ports.uow.read(reader => readLive(reader, run.campaign_id));
    if (report?.head === head && report.basis === basis && report.round === card.round) {
      return liveFinished(card) ? report : finishLive(pass, card, plan);
    }
    if (plan.reason) return liveFinished(card) ? liveKey(head, basis, uncheckedLive(required, plan.reason)) : finishLive(pass, card, plan);
  }
  const tip = await ports.branch.head(where);
  if (!tip.ok) return because(tip.error);
  if (tip.value !== head) return false;
  if (wholeCheckStopped(pass)) return LATER;
  if (!same || !card || !plan) {
    const obsolete = all.filter(item => !liveFinished(item));
    if (obsolete.length) { withdraw(pass, obsolete.map(item => item.task_id)); return LATER; }
    const round = 1 + Math.max(0, ...all.map(item => item.round));
    const refused = await place(pass, { stage_key: subject.stage_key, kind: "verify", plan_key: null, role: role.role,
      label: null, what: null, commands: null, subject_task_id: subject.task_id, step: LIVE_STEP, round }, "Живая приёмка", subject.task_id,
    undefined, (tx, now, taskId) => {
      patchCard(tx, taskId, { head_commit: head }, { actor: ACTOR, now });
      saveLivePlan(tx, taskId, { head, basis, requirements: required }, now);
    });
    return refused ? liveKey(head, basis, uncheckedLive(required, "Не удалось создать карточку живой приёмки")) : LATER;
  }
  const reason = await liveFailure(pass, card, role);
  return reason ? finishLive(pass, card, plan, reason) : LATER;
}

async function repairLive(pass: Pass, proof: RequirementLiveReport): Promise<Refused> {
  if (wholeCheckStopped(pass) || !allowed(pass, "create")) return undefined;
  const step = pass.version.stages.find(stage => stage.kind === "owner");
  const stage = requirementsRoute(pass.version)?.fanout;
  const limit = step?.kind === "owner" ? step.live?.returns ?? 0 : 0;
  const fixes = pass.cards.filter(card => card.plan_key?.startsWith(LIVE_REPAIR_PREFIX));
  const plan_key = `${LIVE_REPAIR_PREFIX}${proof.basis}`;
  if (!stage || fixes.some(card => card.plan_key === plan_key)) {
    return void waitOwner(pass, "returns_exceeded", { cause: "live", code: "returns_exceeded" }, null);
  }
  if (repairCardLimitReached(pass.cards, pass.run.limits!.cards)) {
    return void waitOwner(pass, "limit_cards", { cause: "live", code: "limit_cards" }, null);
  }
  if (!mayReturn(fixes.length, limit)) {
    return void waitOwner(pass, "returns_exceeded", { cause: "live", code: "returns_exceeded", retryStage: stage.key }, null);
  }
  const what = liveRepairNote(proof.rows);
  const commands = pass.ports.uow.read(reader => liveRepairCommands(reader, pass.run.campaign_id, pass.cards, proof.rows));
  return place(pass, { stage_key: stage.key, kind: "work", plan_key, role: null, label: null, what, commands,
    subject_task_id: null, step: null, round: 1 }, "Исправление живой приёмки", null);
}

function checkedCommandCount(report: WholeCheckReport): number {
  const extra = [report.projectCheck, ...(report.ruleChecks ?? [])]
    .flatMap(check => check?.outcome === "pass" && !check.sourceRefs ? [check.command] : []);
  return report.checks.filter(({ exitCode, timedOut }) => exitCode === 0 && !timedOut).length + new Set(extra).size;
}

async function checkBeforeOffer(pass: Pass, action: Of<"ask_owner">, where: RequestBranchTarget, commands: WholeCommands,
  passport: ProjectCheckSelection, passportHead: string | undefined, saved: WholeCheckReport | undefined): Promise<Refused | typeof LATER> {
  const { ports } = pass;
  if (saved?.outcome === "pass") {
    if (commands.length === 0 && saved.basis === undefined && saved.quality === undefined && !saved.projectCheck && !saved.ruleChecks?.length) {
      const offer = await offerPlainResult(pass, action, where, saved.candidateHead, passport.setting);
      if (offer !== false) return offer;
    } else {
      const live = saved.basis === undefined ? undefined : await checkLive(pass, action, where, saved.candidateHead, saved.basis);
      if (live === LATER || typeof live === "string") return live;
      if (live !== false) {
        if (live?.rows.some(row => row.state === "fail")) {
          const current = await ports.branch.head(where);
          if (!current.ok) return because(current.error);
          if (current.value === null) return "branch_missing";
          if (current.value === saved.candidateHead) return repairLive(pass, live);
        } else {
          const offer = await offerBoundResult(pass, action, where, {
            candidateHead: saved.candidateHead, commands: checkedCommandCount(saved),
            basis: saved.basis, projectSetting: passport.setting, live,
          });
          if (offer !== false) return offer;
        }
      }
    }
  }
  const tip = await ports.branch.head(where);
  if (!tip.ok) return because(tip.error);
  if (tip.value === null) return "branch_missing";
  if (passportHead !== undefined && passportHead !== tip.value) return LATER;
  if (!allowed(pass, "ask_owner")) return undefined;
  const obsolete = liveCards(pass).filter(card => !liveFinished(card));
  if (obsolete.length) { withdraw(pass, obsolete.map(card => card.task_id)); return LATER; }
  if (saved) dismissCandidate(pass, saved, tip.value);
  if (saved?.outcome === "fail" && saved.candidateHead === tip.value) return repairResult(pass, action, saved);
  return startWholeCheck(pass, action, where, tip.value, commands, passport);
}

function currentCheckCards(pass: Pass): readonly CardFacts[] {
  const cards = pass.cards.filter(card => !isChangeWork(card) && !card.replacedPreparation);
  const plan = pass.planOrigin;
  const runId = pass.run.campaign_id;
  return pass.ports.uow.read(reader => {
    const retests = appliedChanges(reader, runId).retests;
    if (!plan) return cards.map(card => withRetests(card, retests));
    const data = readRequirementData(reader, runId);
    if (!data) return [];
    const selected = [...data.works.values(), ...data.cards.filter(card => card.stage === plan.fanoutKey && card.key?.startsWith(NOTE_KEY))];
    const current = new Set(selected.flatMap(card => card ? acceptanceGroup(data, card).map(({ taskId }) => taskId) : []));
    return cards.filter(card => card.stage_key !== plan.fanoutKey || current.has(card.task_id)).map(card => withRetests(card, retests));
  });
}

function withRetests(card: CardFacts, retests: ReadonlyMap<string, string[]>): CardFacts {
  const commands = card.plan_key === null ? undefined : retests.get(card.plan_key);
  return commands?.length ? { ...card, commands: [...new Set([...(card.commands ?? []), ...commands])] } : card;
}

async function offerWithCommands(pass: Pass, action: Of<"ask_owner">, where: RequestBranchTarget, commands: WholeCommands,
  passport: ProjectCheckSelection, passportHead: string | undefined, saved: WholeCheckReport | undefined): Promise<Refused | typeof LATER> {
  const { ports, run } = pass;
  const choice = ports.uow.read((reader) => {
    const report = wholeCheckOf(reader, run.campaign_id);
    if (brokenWholeTail(reader, report)) return undefined;
    const terms = wholeAsIs(reader, run.campaign_id);
    if (!terms || (passport.setting !== undefined && (terms.projectSetting ?? shownProjectSetting(report)) !== passport.setting)) return undefined;
    if (!asIsRulesCurrent(reader, run.campaign_id, terms, report)) return undefined;
    if (report?.candidateHead !== terms.candidateHead) return terms;
    return report.outcome === "fail" && wholeFailureWarning(report) === terms.warning ? terms : undefined;
  });
  if (choice !== undefined) {
    const required = ports.uow.read(reader => liveRequired(readRequirementData(reader, run.campaign_id)?.plan.items ?? []));
    const live = choice.basis === undefined ? undefined : liveKey(choice.candidateHead, choice.basis, uncheckedLive(required, "Итог показан без живой приёмки"));
    const shown = await offerBoundResult(pass, action, where, { ...choice, projectSetting: passport.setting, live });
    if (shown !== false) return shown;
    write(ports, (tx) => {
      if (readRun(tx, run.campaign_id)?.rev === run.rev) forgetWholeAsIs(tx, run.campaign_id);
    });
  }
  return checkBeforeOffer(pass, action, where, commands, passport, passportHead, saved);
}

const wholeQualityDiscoveryKey = (pass: Pass, action: Of<"ask_owner">): string =>
  refusalKey(pass, keyOf(action), aboutOf(pass, action)) + ":quality-policy";

async function prepareWholeQuality(pass: Pass, action: Of<"ask_owner">, where: RequestBranchTarget): Promise<boolean | typeof LATER> {
  const { ports, run } = pass;
  const key = wholeQualityDiscoveryKey(pass, action);
  restoreRefusal(ports, key);
  const previous = ports.refusals.get(key);
  if (ordinaryAttemptsExhausted(previous)) return true;
  if (paused(ports.refusals, key, ports.now())) return LATER;
  const found = await discoverWholeQuality(ports, run, pass.version, pass.project, action.task_id, where).catch(error => {
    ports.report(error);
    return false;
  });
  if (wholeCheckStopped(pass) || ports.uow.read(reader => readRun(reader, run.campaign_id)?.rev !== run.rev)) return LATER;
  if (found) ports.refusals.delete(key);
  const exhausted = !found && refuse(ports.refusals, key, "quality_measure_failed", ports.now());
  saveRefusal(ports, key, previous);
  return found ? false : exhausted || LATER;
}

async function checkOfProject(pass: Pass, where: RequestBranchTarget): Promise<{ selection: ProjectCheckSelection; head?: string }> {
  if (!usesProjectCheck(pass.version)) return { selection: {} };
  const { ports } = pass;
  const read = ports.readPassportFiles;
  let head: string | undefined;
  const selection = await effectiveProjectCheck(ports.uow, pass.project, ports.now(), read && (async () => {
    const tip = await ports.branch.head(where);
    if (!tip.ok || !tip.value) return undefined;
    head = tip.value;
    return read(where, tip.value);
  }), () => head === undefined ? undefined : ports.uow.read(reader => knownProjectCheck(reader, pass.run.campaign_id, head!)));
  return { selection, ...(head === undefined ? {} : { head }) };
}

/** Без команд итог предлагается сразу после записи файла, как у исследовательских заявок. */
async function offerResult(pass: Pass, action: Of<"ask_owner">): Promise<Refused | typeof LATER> {
  if (pass.ports.running.has(wholeCheckKey(pass.run.campaign_id))) return LATER;
  const machine = await machineOf(pass);
  if (machine === undefined) return "machine_unavailable";
  const where = target(pass, machine);
  if (pass.ports.stopped() || !allowed(pass, "ask_owner")) return undefined;
  const unavailable = await prepareWholeQuality(pass, action, where);
  if (unavailable === LATER) return LATER;
  if (wholeCheckStopped(pass)) return undefined;
  const { selection: passport, head: passportHead } = await checkOfProject(pass, where);
  if (wholeCheckStopped(pass)) return undefined;
  const commands = isResearch(pass.version) ? [] : wholeCommands(currentCheckCards(pass));
  const saved = savedWholeOffer(pass, commands, passport);
  if (saved || passport.check || passport.unavailable || commands.length > 0 || pass.ports.uow.read((reader) => requirementsVersion(reader, pass.run.campaign_id)) === 1
      || pass.ports.uow.read(reader => schemeRunBase(reader, pass.run.campaign_id) !== undefined && schemeFor(pass, reader) !== undefined)
      || pass.ports.uow.read(reader => ruleCommands(reader, pass.run.campaign_id).length > 0)
      || unavailable || needsWholeQuality(pass.ports, pass.run, pass.version)) {
    return offerWithCommands(pass, action, where, commands, passport, passportHead, saved);
  }
  const offered = await offerPlainResult(pass, action, where, passportHead, passport.setting);
  return offered === false ? "branch_moved" : offered;
}

async function offerPlainResult(pass: Pass, action: Of<"ask_owner">, where: RequestBranchTarget, head?: string, projectSetting?: string): Promise<Refused | false> {
  const { path, text } = pass.ports.uow.read((reader) => resultFile(reader, pass.run, pass.version));
  const put = await pass.ports.branch.put(where, path, text, "Итог заявки", pass.run.author, ...(head === undefined ? [] : [{ resultBase: head }]));
  if (!put.ok) return put.error.originalDetail === "branch_moved" ? false : because(put.error);
  ask(pass, action, { result_head: put.value.head, fileHash: sha256Hex(text), ...(projectSetting === undefined ? {} : { projectSetting }) });
  return undefined;
}

function act(pass: Pass, action: Exclude<StepAction, { kind: "ask_owner" | "finish" | "finish_started" | "record_introduction" | "skip_review_merge" }>): Promise<Refused | typeof LATER> {
  switch (action.kind) {
    case "create": return create(pass, action);
    case "verify": return verify(pass, action);
    case "return": return sendBack(pass, action);
    case "assign": return assign(pass, action);
    case "launch": return launch(pass, action);
    case "merge": return merge(pass, action);
    case "accept": return accept(pass, action);
    case "skip_opponent": return Promise.resolve(withdraw(pass, [action.task_id]));
    case "run_commands": return runCommands(pass, action);
    case "check_scheme": return checkCardScheme(pass, action);
    case "link": return onTask(pass, action.task_id, "task.dependency_add", { depends_on: action.after_task_id }).then(failed);
    default: return Promise.resolve(localAction(pass, action));
  }
}

function localAction(pass: Pass, action: Extract<StepAction, { kind: "withdraw" | "restop" | "run_quality" }>): Refused | Promise<Refused | typeof LATER> {
  switch (action.kind) {
    case "withdraw": return withdraw(pass, action.works);
    case "restop": return restop(pass, action.task_id);
    case "run_quality": return runQuality(pass, action);
  }
}

async function offerQuestion(pass: Pass, action: Of<"ask_owner">): Promise<void> {
  if (action.reason === "stage") return attempted(pass, keyOf(action), aboutOf(pass, action), () => offerStage(pass, action), surveyPath(pass, action.stage_key) !== undefined);
  if (action.reason === "summary") return attempted(pass, keyOf(action), aboutOf(pass, action), () => offerResult(pass, action));
  if (action.reason === "returns" && pass.introduction === undefined) {
    const cause = { reason: action.cause, ...(action.step === undefined ? {} : { step: action.step }) };
    if (await handoff(pass, action.task_id, cause, "Последний заход после исчерпания возвратов")) return;
  }
  ask(pass, action);
}

/** У оппонента истёк штатный надзор. Его отмена не ждёт ответа на вопрос этой карточки. */
async function skipOpponent(pass: Pass, action: Of<"skip_opponent">): Promise<void> {
  const outcome = await act(pass, action).catch(thrown(pass));
  if (outcome !== undefined && outcome !== LATER) pass.ports.report(new Error("opponent_cancel_failed"));
}

async function perform(pass: Pass, action: StepAction): Promise<void> {
  if (pass.ports.stopped()) return;
  // Действие по задаче — только по карточке этой заявки: обычные задачи владельца конвейеру недоступны.
  if ("task_id" in action && action.task_id !== null && !pass.cards.some((card) => card.task_id === action.task_id)) return;
  if (blocked(pass, action)) return;
  if (action.kind === "skip_opponent") return skipOpponent(pass, action);
  if (action.kind === "skip_review_merge") return skipReviewMerge(pass, action.task_id);
  if (action.kind === "ask_owner") return offerQuestion(pass, action);
  if (action.kind === "create" && action.stage_key === "ex-merge" && pass.introduction !== undefined) {
    // Без карточки нечего возвращать. Отказ её создания не удерживает подтверждённые находки.
    const refused = await create(pass, action).catch(thrown(pass));
    if (refused !== undefined) await recordIntroduction(pass);
    return;
  }
  if (action.kind === "finish_started") {
    write(pass.ports, tx => {
      const id = pass.run.campaign_id;
      const run = readRun(tx, id);
      if (!run?.finish_started || run.rev !== pass.run.rev || !mayAct(run.state, "finish_started")) return;
      const { cards } = driveCards(pass.ports, tx, { ...pass, run }, pass.turns);
      const pause = finishStartedPause({ run, cards, finishRunWaiting: runHasPendingOutcome(pass.ports, tx, run) });
      if (!pause) return;
      const blockers = pause.blockers?.map(taskId => {
        const task = tx.get<{ no: number | null; title: string }>(
          "SELECT c.no, t.title FROM task t LEFT JOIN pipeline_card c ON c.task_id = t.id WHERE t.id = ?", [taskId]);
        return task?.no != null ? `№${task.no} ${task.title}` : task?.title ?? taskId;
      });
      const by = stamp(pass.ports);
      pauseAfterFinishing(tx, run, blockers?.join(", "), by);
      forgetStall(tx, id, by);
    });
    return;
  }
  if (action.kind === "record_introduction") return recordIntroduction(pass);
  if (action.kind === "finish") return finishWithoutOwner(pass);
  await attempted(pass, keyOf(action), aboutOf(pass, action), () => act(pass, action));
}

const returnChangedScheme = (pass: Pass, taskId: string, note: string): Promise<Refused> =>
  returnOrAsk(pass, taskId, note, { reason: "introduction_report", kind: "scheme_changed" });

/** Если база сдвинулась после приёмки карточки, возвращаем её через штатный переход из review. */
function reopenChangedScheme(tx: Tx, pass: Pass, stage: string, planRound: number) {
  const row = readIntroductionReportEntries(tx, pass.run.campaign_id, stage, planRound)[0];
  const card = row && readCard(tx, row.taskId);
  if (!card) return undefined;
  const note = schemeChangedNote(tx, pass.project, card);
  if (note === undefined) return undefined;
  const task = taskRow(tx, card.task_id);
  tx.updateByRev({ table: "task", key: { column: "id", value: card.task_id }, rev: task.rev,
    set: { phase: "review", updated_at: pass.ports.now() } });
  return { taskId: card.task_id, note };
}

async function finishWithoutOwner(pass: Pass): Promise<void> {
  const runId = pass.run.campaign_id;
  const changed = write(pass.ports, tx => {
    const by = stamp(pass.ports);
    if (readRun(tx, runId)?.finish_started) return;
    if (pass.run.pipeline_id !== SCHEME_PIPELINE) return void setRunState(tx, runId, "done", by);
    if (readRun(tx, runId)?.state !== "running") return;
    const stale = reopenChangedScheme(tx, pass, SCHEME_STAGE, 0);
    if (stale) return stale;
    const recorded = recordComposedScheme(tx, { ...by, runId, projectId: pass.project, stage: SCHEME_STAGE, planRound: 0 }, pass.ports.schemeInspect);
    if (!recorded) return;
    pipelineRunsPort.finish(tx, runId, "branch_kept", by);
  });
  if (changed) await returnChangedScheme(pass, changed.taskId, changed.note);
}

function skipReviewMerge(pass: Pass, taskId: string): void {
  write(pass.ports, tx => abandonReviewMerge(tx, pass.ports, cardOf(pass, taskId)));
}

function recordIntroduction(pass: Pass): Promise<void> {
  const action = { kind: "record_introduction" } as const;
  return attempted(pass, keyOf(action), aboutOf(pass, action), async () => {
    const changed = write(pass.ports, tx => {
      const current = readRun(tx, pass.run.campaign_id);
      if (current?.state !== "running" || current.rev !== pass.run.rev) return;
      const round = pass.introduction?.scheme ? reportRound(tx, pass.run) : undefined;
      const stale = round === undefined ? undefined : reopenChangedScheme(tx, pass, INTRODUCTION_SCHEME_STAGE, round);
      if (stale) return stale;
      finishIntroduction(tx, { runId: pass.run.campaign_id, projectId: pass.project, expectedRev: pass.run.rev, by: stamp(pass.ports) },
        pass.ports.introductionRecord);
    });
    return changed && returnChangedScheme(pass, changed.taskId, changed.note);
  });
}

function finishStartedTaskHeld(reader: SqlReader, pass: Pass, taskId: string): boolean {
  const finishing = pass.run.finish_started || readRun(reader, pass.run.campaign_id)?.finish_started;
  return Boolean(finishing) && !belongsToStartedWork(reader, taskId, true);
}

function blocked(pass: Pass, action: StepAction): boolean {
  const drainBlocked = pass.ports.uow.read(reader => {
    const run = readRun(reader, pass.run.campaign_id);
    if (!run?.finish_started) return false;
    if (action.kind === "finish_started") return false;
    if (action.kind === "ask_owner" && action.task_id === null) return !["cards", "run_hours"].includes(action.reason);
    if ("subject_task_id" in action) return action.subject_task_id === null || !belongsToStartedWork(reader, action.subject_task_id, true);
    if ("task_id" in action && action.task_id !== null) return !belongsToStartedWork(reader, action.task_id, true);
    return true;
  });
  if (drainBlocked) return true;
  const mayAnalyzeAtResult = "task_id" in action && action.task_id !== null && (action.kind === "assign" || action.kind === "launch")
    && pass.ports.uow.read(reader => changeAfterResult(reader, pass.run.campaign_id, action.task_id));
  if ((!allowed(pass, action.kind) && !mayAnalyzeAtResult) || (action.kind === "launch" && pass.holdLaunch)) return true;
  if (action.kind === "ask_owner" && action.reason === "summary") {
    return pass.ports.uow.read(reader => hasOpenProposal(reader, pass.run.campaign_id) || pendingChangeRevision(reader, pass.run.campaign_id) !== undefined);
  }
  if (action.kind !== "assign" && action.kind !== "launch") return false;
  return pass.ports.uow.read((reader) => {
    const card = readCard(reader, action.task_id);
    return card === undefined || changeLaunchHeld(reader, pass.run.campaign_id, card.plan_key, card.stage_key) || isFrozen(reader, action.task_id, pass.ports.nodeId);
  });
}

/** Ненужные проверяющие работы снимаются все или ни одна. */
function withdraw(pass: Pass, works: readonly string[]): Refused {
  const deps = { now: pass.ports.now, newId: pass.ports.newId };
  const done = write(pass.ports, (tx) => works.every((task) => withdrawWork(tx, deps, task)));
  return done ? undefined : "verify_not_withdrawn";
}

/** Повторы остановки кончились: она ставится снова и считается отказом шага — на третий спрашивают владельца. */
function restop(pass: Pass, taskId: string): Refused {
  write(pass.ports, (tx) => restopWork(tx, { now: pass.ports.now, newId: pass.ports.newId }, taskId));
  return "thread_stop_failed";
}

/** Замечание техлиду: что не так в плане и где. */
const planFault = ({ code, key, field, path, ids, detail }: PlanRejection): string => {
  if (code === "product_choice_invalid") return `Исправь раздел «Существенный выбор».${detail === undefined ? "" : ` Что не принято: ${detail}.`} Номера пиши как "R9". Существенный конфликт, разные последствия и готовые поправки по образцу из поручения.`;
  if (code === "product_choice_unapplied") return "Внеси в требования именно согласованный вариант и убери раздел «Существенный выбор».";
  const name = ["missing_requirements", "empty_requirements", "untitled_requirement", "duplicate_requirement"].includes(code)
    ? "Требования не разобраны" : REDO.plan;
  return `${name}: ${code}${key === undefined ? "" : ` (карточка ${key})`}${field === undefined ? "" : `, поле ${field}`}${path === undefined ? "" : `: ${path.join(" → ")}`}${ids === undefined ? "" : ` ${ids.join(", ")}`}${detail === undefined ? "" : ` ${detail}`}`;
};

async function pinAnalyst(pass: Pass, card: CardFacts, path: string): Promise<Refused> {
  const machine = await machineOf(pass);
  if (!machine) return "machine_unavailable";
  const fixed = await headOf(pass, machine, card.task_id);
  if (!fixed.ready) return fixed.refused;
  const head = pass.ports.uow.read((reader) => readCard(reader, card.task_id)?.head_commit);
  if (!head) return "head_unavailable";
  const file = await pass.ports.readBlob?.(machine, head, path);
  if (!file) return "file_unavailable";
  const text = file.kind === "text" ? file.text : "";
  const revision = { taskId: card.task_id, round: card.round, head, path, fileHash: sha256Hex(text) };
  const by = stamp(pass.ports);
  write(pass.ports, (tx) => {
    const draft = checkProductDraft(tx, productQuestionContext(pass, by), card.campaign_id, revision, text, parseRequirements(text));
    saveRequirementsEdition(tx, card.campaign_id, revision, draft.result, by);
    if (draft.opened) pauseWorkTime(tx, card.campaign_id, by.now, card.task_id);
  });
}

function productQuestionContext({ ports }: Pass, by: Stamp) {
  return { now: by.now, actor: { kind: "system" as const, id: by.actor }, originNodeId: ports.nodeId,
    correlationId: ports.newId(), newId: () => ports.newId() };
}

async function analystGate(pass: Pass, stage: WorkStage): Promise<NonNullable<StepInput["requirements"]>> {
  const card = pass.cards.find((one) => !isChangeWork(one) && one.stage_key === stage.key && one.kind === "work" && one.phase === "review");
  const read = () => pass.ports.uow.read((reader) => {
    const current = card && readCard(reader, card.task_id);
    return current && requirementsEditionOf(reader, current);
  });
  if (card && !card.turnActive && card.asked_round !== card.round && allowed(pass, "return") && !card.gave_up && !read()) {
    const path = stage.produces!.replaceAll("{run}", pass.run.campaign_id);
    await attempted(pass, JSON.stringify(["requirements", card.task_id, card.round]), { card: card.task_id }, () => pinAnalyst(pass, card, path));
  }
  const edition = read();
  if (card && edition?.result.ok && await waitingForProductChoice(pass, card, edition.revision)) return { stageKey: stage.key, revision: undefined, result: undefined, productPending: true };
  return { stageKey: stage.key, revision: edition?.revision, result: edition?.result };
}

async function waitingForProductChoice(pass: Pass, card: CardFacts, revision: NonNullable<StepInput["requirements"]>["revision"]) {
  const hold = pass.ports.uow.read((reader) => choiceHold(reader, card.campaign_id, revision));
  if (!hold) return false;
  if (hold.stale && allowed(pass, "return") && !card.turnActive) {
    await replaceStaleChoice(pass, card);
    return true;
  }
  if (hold.comment && allowed(pass, "return") && !card.turnActive) {
    const note = hold.comment;
    await attempted(pass, JSON.stringify(["product_choice", card.task_id, card.round]), { card: card.task_id },
      () => giveBack(pass, card.task_id, note, { reason: "product_choice" }));
  }
  return true;
}

async function replaceStaleChoice(pass: Pass, card: CardFacts) {
  await attempted(pass, JSON.stringify(["product_choice_stale", card.task_id, card.round]), { task: card.task_id, card: null }, async () => {
    const refused = await giveBack(pass, card.task_id, "Вопрос устарел. Сверься с текущей заявкой и заново сдай требования.", { reason: "product_choice" });
    if (refused === undefined) write(pass.ports, tx => {
      retireRequirementChoice(tx, productQuestionContext(pass, stamp(pass.ports)), card.campaign_id, "product_choice_stale");
    });
    return refused;
  });
}

/** Сданные планы читаются из зафиксированной копии и закрепляются за кругом (стадия `plan`). */
async function pinPlans(pass: Pass, plans: readonly UnreadPlan[], coveredStage: string | undefined): Promise<void> {
  for (const unread of plans) {
    // Отказ плана возвращает карточку, поэтому читает только идущая заявка.
    if (!allowed(pass, "return")) return;
    const { card } = unread;
    await attempted(pass, JSON.stringify(["plan", card.task_id, card.round]), { card: card.task_id },
      () => pinPlan(pass, unread, card.stage_key === coveredStage));
  }
}

async function legacyPlanFile(pass: Pass, machine: Machine, threadId: string, path: string): Promise<StageFile | { refused: string } | undefined> {
  const workspace = await pass.ports.branch.workspaceOf(threadId);
  if (!workspace.ok) return { refused: because(workspace.error) };
  return pass.ports.readFile(machine.hostId, workspace.value.path, path);
}

async function planSource(pass: Pass, machine: Machine, { card, path, context }: UnreadPlan, covered: boolean) {
  const runId = card.campaign_id;
  const { thread, head, base } = pass.ports.uow.read((reader) => ({
    thread: taskRow(reader, card.task_id).thread, head: readCard(reader, card.task_id)?.head_commit,
    base: covered ? readAcceptedRequirements(reader, runId) : undefined,
  }));
  if (!thread) return { refused: "workspace_unavailable" } as const;
  if (pass.introduction !== undefined) {
    const inventory = pass.ports.uow.read(reader => readIntroductionInventory(reader, runId));
    if (inventory?.commit !== pass.introduction.commit) return { refused: "introduction_inventory_unavailable" } as const;
    if (!head) return { refused: "file_unavailable" } as const;
    return {
      thread, file: await pass.ports.readBlob?.(machine, head, path),
      context: { ...context, inventory, maxCards: introductionPlanRoom(pass.version, pass.introduction) },
      stillCurrent: (tx: Tx) => readRun(tx, runId)?.state === "running" && readCard(tx, card.task_id)?.head_commit === head,
    } as const;
  }
  if (!covered) return { thread, file: await legacyPlanFile(pass, machine, thread, path), context } as const;
  if (!base || !head) return { refused: "requirements_unavailable" } as const;
  return {
    thread, file: await pass.ports.readBlob?.(machine, head, path),
    context: { ...context, requirements: { revision: base.revision, ids: base.items.map((item) => item.id) } },
    stillCurrent: (tx: Tx) => readCard(tx, card.task_id)?.head_commit === head
      && sameRequirements(readAcceptedRequirements(tx, runId)?.revision, base.revision),
  } as const;
}

async function pinPlan(pass: Pass, unread: UnreadPlan, covered: boolean): Promise<Refused> {
  const { card } = unread;
  const machine = await machineOf(pass);
  if (machine === undefined) return "machine_unavailable";
  const fixed = await headOf(pass, machine, card.task_id);
  if (!fixed.ready) return fixed.refused;
  const source = await planSource(pass, machine, unread, covered);
  if ("refused" in source) return source.refused;
  if (source.file === undefined) return "file_unavailable";
  if ("refused" in source.file) return source.file.refused;
  const schemeChanges = pass.ports.uow.read(reader => schemeProposalRemoved(reader, card.campaign_id)
    ? null : proposalDiff(reader, card.campaign_id)?.ids ?? []);
  let plan = readPlan(source.file, pass.ports.core, { ...source.context, schemeChanges });
  if (plan?.ok && covered) {
    const retired = pass.ports.uow.read(reader => retiredPlanKeys(reader, card.campaign_id));
    const repeated = plan.cards.find(row => retired.has(row.key));
    if (repeated) plan = { ok: false, code: "duplicate_key", key: repeated.key };
  }
  if (plan === undefined) return "core_unavailable";
  if (plan.ok && pass.introduction !== undefined) plan = maskIntroductionReport(plan, false).report as typeof plan;
  pinPlanWithEstimate(pass.ports, {
    card, plan, threadId: source.thread, by: stamp(pass.ports), pipelineVersion: pass.version.version, fanoutKey: source.context.fanout.key,
    eventId: stableId(["pipeline.plan_estimated", card.campaign_id, card.task_id, card.round]),
    ...(pass.introduction === undefined ? {} : { estimate: false as const }),
    ...("stillCurrent" in source ? { stillCurrent: source.stillCurrent } : {}),
  });
}

/**
 * Ожидание одних карточек не вечно: каждый проход спрашивает, есть ли по-прежнему тупик, и без него заявка идёт дальше сама.
 */
function resumed(pass: Pass, input: StepInput): PipelineRun {
  const { run } = input;
  if (run.state !== "waiting_owner" || run.wait_reason !== "cards_waiting") return run;
  const still = advance({ ...input, run: { ...run, state: "running" } }).some((action) =>
    action.kind === "finish_started" || (action.kind === "ask_owner" && action.task_id === null && action.reason === "cards"));
  if (still) return run;
  write(pass.ports, (tx) => {
    const by = stamp(pass.ports);
    patchRun(tx, run.campaign_id, { wait_reason: null, wait_params: null, wait_since: null }, by);
    setRunState(tx, run.campaign_id, "running", by);
  });
  return pass.ports.uow.read((reader) => readRun(reader, run.campaign_id))!;
}

/** Если предъявленный проверенный итог уже сменился, прежняя приёмка больше не доступна. */
async function refreshCheckedResult(pass: Pass): Promise<boolean> {
  const { run, ports } = pass;
  if (run.state !== "waiting_owner" || run.wait_reason !== "result_ready" || run.merging_head !== null) return false;
  if (run.wait_params?.resultVerification === "pending") return false;
  const proof = ports.uow.read((reader) => wholeOfferState(reader, run));
  if (proof === "unneeded") return false;
  const reset = () => write(ports, (tx) => resetCheckedOffer(tx, run, stamp(ports)));
  if (proof === "stale") return reset();
  const machine = await machineOf(pass);
  if (machine === undefined || ports.stopped()) return false;
  const tip = await ports.branch.head(target(pass, machine));
  if (!tip.ok || tip.value === run.result_head || ports.stopped()) return false;
  return reset();
}

function noteSeatQueue(pass: Pass, queued: ReadonlySet<string>): void {
  const campaign = pass.run.campaign_id;
  const key = SEAT_QUEUE_PREFIX + campaign;
  const value = queued.size === 0 ? undefined : JSON.stringify([...queued]);
  const previous = pass.ports.uow.read((reader) => metaGet(reader, key));
  if (previous === value) return;
  write(pass.ports, (tx) => {
    if (value === undefined) metaDelete(tx, key);
    else metaSet(tx, key, value, pass.ports.now(), ACTOR);
    touchRun(tx, campaign);
    noteSeatWaits(tx, campaign, previous, [...queued], pass.ports.now());
  });
}

function wantsOutsideSeat(pass: Pass, input: StepInput, actions: readonly StepAction[]): boolean {
  const { outside, caps } = input;
  if (outside === undefined || pass.holdLaunch || pass.queued.size === 0 || input.run.merging_head !== null) return false;
  const current = currentCardsForClock(input.cards);
  const moves = actions.some((action) => !("task_id" in action) || action.task_id === null || current.has(action.task_id));
  if (moves || [...current.values()].some(workingForClock)) return false;
  const ready = [...current.values()].filter((card) =>
    pass.queued.has(card.task_id) && !blocked(pass, { kind: "launch", task_id: card.task_id }));
  return ready.length > 0 && ready.every((card) => {
    const seat = card.kind === "verify" ? "reviewers" : "authors";
    return caps[seat] > 0 && outside[seat] >= caps[seat];
  });
}

function actionsWithClock(pass: Pass, input: StepInput, deferSeats: boolean): readonly StepAction[] {
  const { run, now } = input;
  if (run.state !== "running") return advance(input, pass.queued, pass.limited, deferSeats);
  const { clock, questionOpen, seatWasHeld } = pass.ports.uow.read(reader => ({
    clock: readRun(reader, run.campaign_id) ?? run, questionOpen: hasOpenProductQuestion(reader, run.campaign_id),
    seatWasHeld: outsideSeatWaiting(reader, run.campaign_id),
  }));
  const timed = { ...input, run: { ...run, deadline_at: deadlineAfterWait(clock, now) } };
  const actions = advance(timed, pass.queued, pass.limited, deferSeats);
  const moving = actions.filter(action => (action.kind !== "launch" && action.kind !== "assign") || !pass.queued.has(action.task_id));
  const seatWaiting = wantsOutsideSeat(pass, timed, moving);
  if (seatWasHeld !== seatWaiting || (clock.paused_at !== null) !== (questionOpen || seatWaiting)) {
    write(pass.ports, tx => setSeatWait(tx, run.campaign_id, seatWaiting, now));
  }
  return actions;
}

type RunThread = ThreadAttempt & { readonly task: string; readonly thread: string };

type ObservedTurns = {
  readonly active: ReadonlySet<string>;
  readonly unsettledTasks: ReadonlySet<string>;
  readonly asked: ReadonlySet<string>;
};

async function readActiveTurns(ports: DriverPorts, threads: readonly RunThread[], main: string | null) {
  const ids = threads.map(({ thread }) => thread);
  if (main !== null) ids.push(main);
  const states = await ports.turnStates(ids);
  const active = new Set<string>();
  const unsettledTasks = new Set<string>();
  const asked = new Set(threads.map(({ thread }) => thread));
  const working = ids.some((id) => unsettled(states.get(id)));
  const mainBusy = main !== null && unsettled(states.get(main));
  if (threads.length === 0) return { active, unsettledTasks, asked, working, mainBusy };
  const now = ports.now();
  write(ports, (tx) => {
    for (const work of threads) {
      const state = states.get(work.thread);
      noteSeatRead(tx, work, state?.seat ?? "unknown", now);
      if (state?.active ?? true) active.add(work.task);
      if (unsettled(state)) unsettledTasks.add(work.task);
    }
  });
  return { active, unsettledTasks, asked, working, mainBusy };
}

const unsettled = (turn: ThreadTurn | undefined): boolean =>
  turn === undefined || turn.active || turn.seat === "busy" || turn.seat === "unknown";

function isRetryWaiting(pass: Pass, action: StepAction): boolean {
  const key = keyOf(action);
  const { refusals, now } = pass.ports;
  if (action.kind === "ask_owner" && action.reason === "summary" && liveCards(pass).some(card => !liveFinished(card) &&
    (paused(refusals, liveRefusalKey(pass, card, "assign"), now()) || paused(refusals, liveRefusalKey(pass, card, "launch"), now())))) return true;
  return paused(refusals, key, now()) || paused(refusals, refusalKey(pass, key, aboutOf(pass, action)), now());
}

async function liveOutside(pass: Pass, caps: LaunchCaps, outside: NonNullable<StepInput["outside"]>): Promise<boolean> {
  const { ports, run, cards, queued } = pass;
  const seats = new Set(cards.filter((card) => queued.has(card.task_id)).map((card) => card.kind === "verify" ? "review" : "author"));
  if (seats.size === 0) return false;
  const counts = { author: caps.authors, review: caps.reviewers };
  const occupied = { author: outside.authors, review: outside.reviewers };
  const filled = [...seats].every((seat) => counts[seat] > 0 && occupied[seat] >= counts[seat]);
  if (!filled) return false;
  const groups = ports.uow.read((reader) => [...seats].map((seat) => ({
    seats: counts[seat], threads: seatHolders(reader, "", seat, run.campaign_id).flatMap(({ thread }) => thread === null ? [] : [thread]),
  })));
  const ids = [...new Set(groups.flatMap(({ threads }) => threads))];
  const turns = await ports.turnStates(ids);
  return groups.every(({ seats, threads }) => threads.filter((id) => unsettled(turns.get(id))).length >= seats);
}

function mainHasDeadline(pass: Pass): boolean {
  const { ports, run, holdLaunch } = pass;
  return holdLaunch && run.main_thread === null && ports.uow.read((reader) => mainThreadCooling(reader, run.campaign_id, ports.now()));
}

function launchesFrozen(pass: Pass, actions: readonly StepAction[]): boolean {
  const { ports, queued } = pass;
  const tasks = [...queued, ...actions.flatMap((action) => action.kind === "launch" ? [action.task_id] : [])];
  return tasks.length > 0 && ports.uow.read((reader) => tasks.every((task) => isFrozen(reader, task, ports.nodeId)));
}

async function stallBranch(pass: Pass): Promise<string | undefined> {
  const machine = await pass.ports.machine(pass.project, pass.run.campaign_id).catch(() => undefined);
  if (machine === undefined || "refused" in machine || pass.ports.stopped()) return undefined;
  const found = await pass.ports.branch.head(target(pass, machine)).catch(() => undefined);
  return found?.ok ? found.value ?? undefined : undefined;
}

function knownWait(pass: Pass, actions: readonly StepAction[], timed: boolean): boolean {
  return timed || pass.limited.size > 0 || mainHasDeadline(pass) || launchesFrozen(pass, actions)
    || actions.some((action) => isRetryWaiting(pass, action));
}

async function stallSignal(pass: Pass, input: StepInput, actions: readonly StepAction[], working: boolean, timed: boolean) {
  const { run, holdLaunch, queued, cards } = pass;
  const timedWait = input.requirements?.productPending === true || knownWait(pass, actions, timed);
  const checking = pass.ports.running.has(wholeCheckKey(run.campaign_id)) || cards.some((card) => Object.values(card.runs).includes("running"));
  const idle = run.state === "running" && !working && !timedWait && !checking;
  const held = idle && input.outside !== undefined && await liveOutside(pass, input.caps, input.outside);
  const branchHead = idle && !held ? await stallBranch(pass) : undefined;
  return { working, timedWait, checking, liveOutside: held, queued: queued.size > 0, mainHeld: holdLaunch, branchHead };
}

async function noteStall(pass: Pass, input: StepInput, actions: readonly StepAction[], working: boolean, timed: boolean) {
  const { ports, run } = pass;
  if (ports.stopped()) return;
  const signal = await stallSignal(pass, input, actions, working, timed);
  if (!ports.stopped()) write(ports, (tx) => observeStall(tx, run.campaign_id, signal, stamp(ports)));
}

function plansForPass(pass: Pass, cards: readonly CardFacts[], coveredStage: string | undefined): StepInput["plans"] {
  if (pass.introduction?.refresh) {
    const layout = pass.ports.uow.read(reader => activeIntroductionPlan(reader, pass.run.campaign_id));
    return layout === undefined ? {} : { "ex-split": layout.plan };
  }
  const pinned = pinnedPlans(pass.version, cards);
  if (coveredStage === undefined || !pinned[coveredStage]?.ok) return pinned;
  const planCard = cards.find(card => card.stage_key === coveredStage && card.phase === "accepted" && card.plan_round === card.round);
  const changed = planCard && pass.ports.uow.read(reader => appliedPlan(reader, pass.run.campaign_id,
    { taskId: planCard.task_id, round: planCard.round, head: planCard.head_commit }));
  if (changed === null) return {};
  if (changed) return { ...pinned, [coveredStage]: { ...pinned[coveredStage], cards: changed.plan } };
  const accepted = pass.ports.uow.read((reader) => readAcceptedRequirements(reader, pass.run.campaign_id));
  if (sameRequirements(pinned[coveredStage].requirementsRevision, accepted?.revision)) return pinned;
  return { ...pinned, [coveredStage]: { ok: false, code: "requirements_revision_changed" } };
}

async function reviewChange(pass: Pass, mainBusy: boolean): Promise<string | undefined> {
  const { ports, run, version } = pass;
  const review = ports.reviewChange;
  const runId = run.campaign_id;
  if (!review || !analysisAllowed(run, ports.now())) return undefined;
  if (ports.uow.read(reader => pendingChangeRevision(reader, runId) !== undefined)) return undefined;
  const row = ports.uow.read(reader => nextChangeAnalysis(reader, runId));
  const source = row && analysisImpact(row);
  if (!row || !source || !["proposal", "pending"].includes(source.classification)) return undefined;
  if (row.state === "received") return run.finish_started ? undefined : createChangeAnalysis(pass, row, source, mainBusy);
  if (row.state === "awaiting_decision") {
    await refreshChangeReview(pass, row, source);
    return undefined;
  }
  if (row.state !== "analyzing") return undefined;
  const taskId = ports.uow.read(reader => metaGet(reader, changeTaskKey(row.id)));
  const task = pass.cards.find(card => card.task_id === taskId);
  if (!task || !taskId || ports.uow.read(reader => finishStartedTaskHeld(reader, pass, taskId))) return undefined;
  const submitted = submittedChangeProposal(source.proposal);
  if (!submitted || task.turnActive || (task.phase !== "accepted" && !ports.uow.read(reader => hasCurrentChangeProposal(reader, taskId)))) return taskId;
  if (!ports.uow.read(reader => changeBasisCurrent(reader, runId, source.basis))) {
    await closeStaleAnalysis(pass, row, source, task);
    return undefined;
  }
  const progress = ports.uow.read(reader => changeProgressFingerprint(reader, runId));
  const result = await review(source, submitted.body, run, version, ports.now()).catch(thrown(pass));
  if (typeof result === "string" || "refused" in result || !result.ok) {
    const code = typeof result === "string" ? result : "refused" in result ? "analysis_unavailable" : result.code;
    const returned = await retryAnalysis(pass, task, code).catch(error => {
      thrown(pass)(error);
      return false;
    });
    finishAnalysisFailure(pass, row, task, code, returned);
    return undefined;
  }
  if (!await acceptAnalysisTask(pass, row, task)) return undefined;
  write(ports, tx => {
    const live = nextChangeAnalysis(tx, runId);
    if (live?.id !== row.id || live.rev !== row.rev || taskRow(tx, taskId).phase !== "accepted") return;
    if (canonicalJson(changeBasisOf(tx, runId)) !== canonicalJson(source.basis)) {
      queueChangeReanalysis(tx, row, source, "basis_changed", productQuestionContext(pass, stamp(ports)));
      return;
    }
    const preview = rememberChangeReview(tx, runId, row.id, result.proposal, submitted.body, progress, ports);
    const { failure: _failure, ...kept } = source;
    const classification = result.discussion ? "discussion" : "proposal";
    tx.updateByRev({ table: "change_request", key: { column: "id", value: row.id }, rev: row.rev,
      set: { kind: classification, state: result.discussion ? "rejected" : "awaiting_decision",
        impact_json: JSON.stringify({ ...kept, classification, proposal: preview }), updated_at: ports.now() } });
    touchRun(tx, runId);
  });
  return undefined;
}

type ChangeRow = NonNullable<ReturnType<typeof nextChangeAnalysis>>;

async function createChangeAnalysis(pass: Pass, row: ChangeRow, source: PipelineChangeImpact, mainBusy: boolean): Promise<undefined> {
  const { ports } = pass;
  const runId = row.campaign_id;
  if (pass.holdLaunch || (source.classification === "pending" && mainBusy)) return;
  if (source.failure && (source.creation?.after ?? Infinity) > ports.now()) return;
  if (ports.uow.read(reader => requirementsVersion(reader, runId)) !== 1) {
    write(ports, tx => analysisFailure(tx, row, "requirements_unavailable", productQuestionContext(pass, stamp(ports)), true));
    return;
  }
  const done = await ports.command({ name: "task.create", scope: { campaign: runId },
    payload: { title: "Разбор изменения заявки", change_analysis_id: row.id }, commandId: stableId([runId, "change", row.id, row.rev]) });
  if (!done.ok) write(ports, tx => {
    if (!readRun(tx, runId)?.finish_started) analysisCreateFailure(tx, row, done.code, productQuestionContext(pass, stamp(ports)));
  });
}

/** Закрывается только служебная сдача. Её разница не предлагается владельцу. */
async function closeStaleAnalysis(pass: Pass, row: ChangeRow, source: PipelineChangeImpact, task: CardFacts): Promise<void> {
  const { ports } = pass;
  const taskId = task.task_id;
  if (!await acceptAnalysisTask(pass, row, task)) return;
  write(ports, tx => {
    const live = nextChangeAnalysis(tx, row.campaign_id);
    if (live?.id === row.id && live.rev === row.rev && taskRow(tx, taskId).phase === "accepted") {
      queueChangeReanalysis(tx, row, source, "basis_changed", productQuestionContext(pass, stamp(ports)));
    }
  });
}

function rememberChangeReview(tx: Tx, runId: string, id: string, raw: unknown, body: unknown, progress: string, ports: DriverPorts): unknown {
  const now = ports.now();
  const choice = rememberChangeAlternatives(tx, {
    now, actor: { kind: "system", id: ACTOR }, originNodeId: ports.nodeId,
    correlationId: id, newId: () => ports.newId(),
  }, runId, id, raw);
  if (choice) {
    metaSet(tx, reviewKey(id), JSON.stringify({ body, fingerprint: choice.fingerprint, progress }), now, ACTOR);
    return choice;
  }
  const preview = changePreview(raw);
  if (!preview) return raw;
  const fingerprint = changeWorkFingerprint(tx, runId, preview);
  metaSet(tx, reviewKey(id), JSON.stringify({ body, fingerprint, progress }), now, ACTOR);
  return { ...(raw as object), previewHash: sha256Hex(canonicalJson([preview.previewHash, fingerprint])) };
}

function proposalFingerprint(reader: SqlReader, runId: string, value: unknown): string | undefined {
  const preview = changePreview(value);
  return preview ? changeWorkFingerprint(reader, runId, preview) : changeAlternativesFingerprint(reader, runId, value);
}

async function refreshChangeReview(pass: Pass, row: NonNullable<ReturnType<typeof nextChangeAnalysis>>, source: PipelineChangeImpact): Promise<void> {
  const { ports, run, version } = pass;
  if (!ports.reviewChange || source.failure?.code === CHANGE_REANALYSIS_EXHAUSTED) return;
  const runId = run.campaign_id;
  const prepared = ports.uow.read(reader => ({
    stored: readJson(metaGet(reader, reviewKey(row.id))) as { body?: unknown; fingerprint?: string; progress?: string } | undefined,
    basis: changeBasisOf(reader, runId), fingerprint: proposalFingerprint(reader, runId, source.proposal),
    progress: changeProgressFingerprint(reader, runId),
  }));
  if (!prepared.stored?.body || !prepared.fingerprint) return;
  const basisChanged = canonicalJson(prepared.basis) !== canonicalJson(source.basis);
  const sameWork = prepared.fingerprint === prepared.stored.fingerprint && !basisChanged;
  if (sameWork && prepared.progress === prepared.stored.progress && !source.failure) return;
  const result = await ports.reviewChange({ ...source, basis: prepared.basis }, prepared.stored.body, run, version, ports.now()).catch(thrown(pass));
  const checked = typeof result === "object" && "ok" in result ? result : undefined;
  const next = checked?.ok && !checked.discussion;
  write(ports, tx => {
    const live = nextChangeAnalysis(tx, runId);
    if (live?.id !== row.id || live.rev !== row.rev || prepared.fingerprint !== proposalFingerprint(tx, runId, source.proposal)) return;
    if (!checked?.ok || !next) {
      if (checked && !checked.ok && repairableChange(checked.code)) {
        queueChangeReanalysis(tx, row, source, checked.code, productQuestionContext(pass, stamp(ports)));
      }
      else analysisFailure(tx, row, "change_stale", productQuestionContext(pass, stamp(ports)));
      return;
    }
    const reviewed = rememberChangeReview(tx, runId, row.id, checked.proposal, prepared.stored!.body, prepared.progress, ports);
    if (sameWork && !source.failure && preserveChoice(tx, row, source, reviewed, ports.now())) return;
    const { failure: _failure, ...kept } = source;
    tx.updateByRev({ table: "change_request", key: { column: "id", value: row.id }, rev: row.rev,
      set: { impact_json: JSON.stringify({ ...kept, basis: prepared.basis, proposal: reviewed }), updated_at: ports.now() } });
    touchRun(tx, runId);
  });
}

/** Квитанция выбора относится к разнице, сроки можно обновить под той же ревизией. */
function preserveChoice(tx: Tx, row: ChangeRow, source: PipelineChangeImpact, updated: unknown, now: number): boolean {
  const before = source.proposal;
  const after = updated as { previewHash?: string };
  if (!before || typeof before !== "object" || Array.isArray(before) || before.previewHash !== after.previewHash) return false;
  if (canonicalJson(before) === canonicalJson(after)) return true;
  tx.run("UPDATE change_request SET impact_json=?,updated_at=? WHERE id=? AND rev=?",
    [JSON.stringify({ ...source, proposal: after }), now, row.id, row.rev]);
  touchRun(tx, row.campaign_id);
  return true;
}

const repairableChange = (code: string) => ["invalid_proposal", "compensation_required", "meaningful_checks_required", "uncovered_requirements", "unknown_requirement", "analysis_incomplete",
  "unknown_after", "cycle", "shape", "role", "no_commands", "duplicate_key", "duplicate_covers", "unknown_scheme_change"].includes(code.split(" ")[0]!);

async function retryAnalysis(pass: Pass, task: CardFacts, code: string): Promise<boolean> {
  const stage = pass.version.stages.find(stage => stage.key === task.stage_key);
  if (!stage || stage.kind === "owner" || !mayReturn(task.returns, stage.returns) || !repairableChange(code)) return false;
  if (task.phase === "work" && !(await onTask(pass, task.task_id, "task.transition", { to: "review" })).ok) return false;
  if (task.phase !== "work" && task.phase !== "review") return false;
  return await giveBack(pass, task.task_id, `Исправь предложение: ${code}`, { reason: "change_proposal" }) === undefined;
}

async function acceptAnalysisTask(pass: Pass, row: ChangeRow, task: CardFacts): Promise<boolean> {
  if (task.phase === "accepted") return true;
  const refused = await acceptTask(pass, task.task_id).catch(thrown(pass));
  if (refused === undefined) return true;
  finishAnalysisFailure(pass, row, task, typeof refused === "string" ? refused : refused.refused, false);
  return false;
}

function finishAnalysisFailure(pass: Pass, row: ChangeRow, task: CardFacts, code: string, returned: boolean): void {
  const { ports } = pass;
  write(ports, tx => {
    const live = nextChangeAnalysis(tx, row.campaign_id);
    if (live?.id !== row.id || live.rev !== row.rev || !analysisAllowed(readRun(tx, row.campaign_id)!, ports.now())) return;
    if (!returned && !["accepted", "archived", "cancelled"].includes(taskRow(tx, task.task_id).phase)) {
      withdrawWork(tx, ports, task.task_id);
    }
    analysisFailure(tx, row, code, productQuestionContext(pass, stamp(ports)), !returned);
  });
}

function launchEdition(reader: SqlReader, runId: string): string {
  const revision = reader.get<{ rev: number | null }>("SELECT MAX(rev_no) AS rev FROM plan_revision WHERE campaign_id = ?", [runId]);
  const plans = reader.all(`SELECT task_id,round,plan_round,head_commit FROM pipeline_card
    WHERE campaign_id = ? AND plan_round IS NOT NULL ORDER BY task_id`, [runId]);
  return canonicalJson([revision?.rev ?? null, plans]);
}

function currentAnalysis(reader: SqlReader, run: PipelineRun, taskId: string, now: number): boolean {
  if (!analysisAllowed(run, now)) return false;
  const analysis = nextChangeAnalysis(reader, run.campaign_id);
  return analysis?.state === "analyzing" && metaGet(reader, changeTaskKey(analysis.id)) === taskId;
}

function launchRunCurrent(pass: Pass, reader: SqlReader, card: CardFacts, edition: string): boolean {
  const { campaign_id, pipeline_id, version } = pass.run;
  const run = readRun(reader, campaign_id);
  if (!run || run.pipeline_id !== pipeline_id || run.version !== version || damagedChange(reader, campaign_id)) return false;
  const now = pass.ports.now();
  const due = deadlineAfterWait(run, now);
  const ready = isChangeWork(card) ? currentAnalysis(reader, run, card.task_id, now)
    : run.state === "running" && run.merging_head === null && (due === null || due > now);
  return ready && launchEdition(reader, campaign_id) === edition;
}

/** Под блокировкой заявки проверяем, что предложение относится к действующей карточке. */
function launchStillReady(pass: Pass, card: CardFacts, edition: string): boolean {
  return pass.ports.uow.read(reader => {
    if (!launchRunCurrent(pass, reader, card, edition) || metaGet(reader, replacedPreparationKey(card.task_id)) !== undefined) return false;
    const fresh = readCard(reader, card.task_id);
    if (fresh?.round !== card.round || (fresh.wait_reason !== null && fresh.asked_round === fresh.round)) return false;
    const task = launchTask(reader, card.task_id);
    return task?.phase === card.phase && task.ready === 1;
  });
}

const launchTask = (reader: SqlReader, taskId: string) => reader.get<{ phase: string; ready: number; sent: number }>(`
  SELECT t.phase, ${LAUNCH_ATTEMPT_READY} AS ready, ${LAUNCH_SENT} AS sent
  FROM task t LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = ?`, [taskId]);

/** Назначение ждёт выдачи места вместе с пуском. */
function offerLaunch(pass: Pass, action: Of<"launch">, assignment: Of<"assign"> | undefined, sweep: LaunchSweep, edition: string): void {
  if (blocked(pass, action) || isRetryWaiting(pass, action)) return;
  const card = cardOf(pass, action.task_id);
  const runId = pass.run.campaign_id;
  sweep.offer({ runId, taskId: card.task_id, background: pass.introduction?.refresh === true, seat: card.kind === "verify" ? "review" : "author", startedAt: pass.run.started_at ?? 0,
    async launch() {
      if (pass.ports.stopped() || !launchStillReady(pass, card, edition) || blocked(pass, action)) {
        pass.queued.delete(card.task_id);
        return false;
      }
      if (!seatFree(pass, card) || !stageSeatFree(pass, card)) {
        pass.queued.add(card.task_id);
        return false;
      }
      pass.queued.delete(card.task_id);
      if (assignment) await perform(pass, assignment);
      await perform(pass, action);
      return pass.ports.uow.read(reader => launchTask(reader, card.task_id)?.sent === 1);
    },
  });
}

function stageSeatFree(pass: Pass, card: CardFacts): boolean {
  if (card.kind === "verify") return true;
  const stage = pass.version.stages.find(one => one.key === card.stage_key);
  if (stage === undefined || stage.kind === "owner") return false;
  const own = new Set(pass.cards.filter(one => one.stage_key === card.stage_key).map(one => one.task_id));
  return pass.ports.uow.read(reader => seatHolders(reader, "", "author").filter(holder => own.has(holder.taskId)).length < stage.parallel);
}

async function offerActions(pass: Pass, actions: readonly StepAction[], sweep: LaunchSweep): Promise<void> {
  const assignments = new Map<string, Of<"assign">>();
  const edition = actions.some(action => action.kind === "launch")
    ? pass.ports.uow.read(reader => launchEdition(reader, pass.run.campaign_id)) : "";
  for (const action of actions) {
    if (action.kind === "assign") assignments.set(action.task_id, action);
    else if (action.kind === "launch") offerLaunch(pass, action, assignments.get(action.task_id), sweep, edition);
    else await perform(pass, action);
  }
}

function reviewMergeState(pass: Pass, cards: readonly CardFacts[]): StepInput["reviewMerge"] {
  if (!pass.introduction?.review || !pass.version.stages.some(stage => stage.key === "ex-merge")) return undefined;
  const live = cards.filter(card => card.phase !== "cancelled" && card.phase !== "archived");
  const checks = live.filter(card => card.stage_key === "ex-recheck");
  if (checks.length === 0 || checks.some(card => card.phase !== "accepted") || live.some(card => card.stage_key === "ex-merge")) return undefined;
  const runId = pass.run.campaign_id;
  return pass.ports.uow.read(reader => {
    const round = activeIntroductionPlan(reader, runId)?.round;
    if (round === undefined) return undefined;
    if (reviewMergeAbandoned(reader, runId, round)) return "abandoned";
    return reviewMergeSubjects(reader, runId, round).length >= 2 ? "ready" : undefined;
  });
}

function runHasPendingOutcome(ports: DriverPorts, reader: SqlReader, run: PipelineRun): boolean {
  return ports.running.has(wholeCheckKey(run.campaign_id)) || hasOpenProductQuestion(reader, run.campaign_id);
}

function driveCards(ports: DriverPorts, reader: SqlReader, { run, version, project }: Pick<Pass, "run" | "version" | "project">, turns: ObservedTurns) {
  const id = run.campaign_id;
  const scheme = schemeRunBase(reader, id) === undefined ? undefined : schemeBasis(reader, project, id);
  const checks = readChecks(reader, id);
  const cards = readCardFacts(reader, id, turns.active, turns.asked).map(card => {
    const previous = scheme && cardScheme(reader, card);
    // У закрытой карточки метка ещё нужна для проверки предложенного изменения, но режим она не держит.
    const pending = run.finish_started && (ports.running.has(cardSchemeRunningKey(card.task_id)) ||
      (openCard(card) && (turns.unsettledTasks.has(card.task_id) || metaGet(reader, mergeKey(card.task_id)) !== undefined)));
    return { ...card,
      ...(pending ? { finishOutcomePending: true as const } : {}),
      ...(metaGet(reader, replacedPreparationKey(card.task_id)) ? { replacedPreparation: true as const } : {}),
      ...(previous && previous.basis === scheme?.basis && previous.outcome.kind !== "failed" ? { schemeChecked: true as const } : {}),
    };
  });
  return { cards: standingRuns(version, cards, checks, ports.running), checkArchitecture: scheme !== undefined };
}

/** Один проход по заявке. В общем такте пуски выдаются после обхода всех заявок. */
export async function drive(ports: DriverPorts, campaignId: string, holdLaunch = false, timedWait = false, sweep?: LaunchSweep): Promise<void> {
  if (ports.uow.read(reader => damagedChange(reader, campaignId))) {
    write(ports, tx => holdDamagedChange(tx, campaignId, stamp(ports), ports));
    return;
  }
  const seen = ports.uow.read((reader) => {
    const run = readRun(reader, campaignId);
    if (run === undefined || run.version === null) return undefined;
    const version = readVersion(reader, run.pipeline_id, run.version);
    const project = reader.get<{ id: string }>("SELECT project_id AS id FROM campaign WHERE id = ?", [campaignId])?.id;
    const threads = reader.all<RunThread>(
      "SELECT c.task_id AS task, a.id AS attempt, a.thread_id AS thread FROM pipeline_card c JOIN task t ON t.id = c.task_id " +
        "JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.campaign_id = ? AND a.thread_id IS NOT NULL", [campaignId],
    );
    if (version === undefined || project === undefined) return undefined;
    const introduction = isIntroduction(version) ? readIntroductionOptions(reader, campaignId) : undefined;
    const effective = introduction?.refresh ? { ...version, stages: version.stages.map(stage => stage.key === "ex-read" && stage.kind === "fanout"
      ? { ...stage, returns: 0, parallel: 1, waitOwner: false } : stage) } : version;
    return { run, version: effective, project, threads, introduction };
  });
  if (seen === undefined) return;
  const turns = await readActiveTurns(ports, seen.threads, seen.run.main_thread);
  const facts = () => ports.uow.read(reader => ({
    ...driveCards(ports, reader, seen, turns), caps: ports.caps(reader, campaignId),
    outside: { authors: occupiedPlaces(reader, "", "author", campaignId), reviewers: occupiedPlaces(reader, "", "review", campaignId) },
    finishRunWaiting: !!seen.run.finish_started && runHasPendingOutcome(ports, reader, seen.run),
  }));
  let first = facts();
  if (first.cards.some(card => card.wait_params?.productChoice === 1)) {
    write(ports, tx => clearLegacyProductWaits(tx, campaignId, ports.now()));
    first = facts();
  }
  const pass: Pass = { ports, holdLaunch, queued: new Set(), limited: new Set(), run: seen.run, version: seen.version, project: seen.project, cards: first.cards, turns, introduction: seen.introduction };
  if (!ports.stopped() && ports.uow.read(reader => pendingChangeRevision(reader, campaignId) !== undefined)) {
    const machine = await machineOf(pass);
    if (machine && !ports.stopped()) await publishChangeRevision(ports.uow, ports.branch, target(pass, machine), seen.run, stamp(ports));
  }
  const analysisTaskId = await reviewChange(pass, turns.mainBusy);
  if (!seen.run.finish_started && await refreshCheckedResult(pass)) return;
  const route = ports.uow.read((reader) => activeRequirementsRoute(reader, campaignId, seen.version));
  const requirements = route && await analystGate(pass, route.analyst);
  const plans = unreadPlans(pass.run, pass.version, first.cards);
  if (plans.length > 0) await pinPlans(pass, plans, route?.plan.key);
  // Читаем повторно, только если разбор плана мог изменить карточки.
  const { cards, caps, outside, checkArchitecture, finishRunWaiting } = plans.length > 0 || route ? facts() : first;
  const planOrigin = route && ports.uow.read((reader) => coveredRequirementPlan(reader, campaignId))?.origin;
  const reviewMerge = reviewMergeState(pass, cards);
  const input = { run: seen.run, version: seen.version, cards, plans: plansForPass(pass, cards, route?.plan.key), caps, outside, now: ports.now(), finishRunWaiting,
    ...(checkArchitecture ? { checkArchitecture: true } : {}),
    ...(reviewMerge === undefined ? {} : { reviewMerge }),
    ...(analysisTaskId ? { analysisTaskId } : {}),
    ...(seen.introduction === undefined ? {} : { introduction: seen.introduction }),
    planOrigin, ...(requirements ? { requirements } : {}) };
  const planned: Pass = { ...pass, cards, planOrigin, run: resumed(pass, input) };
  const actions = actionsWithClock(planned, { ...input, run: planned.run }, sweep !== undefined);
  const finish = async () => {
    noteSeatQueue(planned, pass.queued);
    await noteStall(planned, input, actions, turns.working, timedWait);
  };
  if (sweep !== undefined) {
    await offerActions(planned, actions, sweep);
    sweep.after(finish);
    return;
  }
  for (const action of actions) await perform(planned, action);
  await finish();
}
