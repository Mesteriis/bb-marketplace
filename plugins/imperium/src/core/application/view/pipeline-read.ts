import { acceptedCommandFailureReviews, previousCardFailures } from "../../storage/pipeline-command-check.ts";
import { FINISH_STARTED_BLOCKED, FINISH_STARTED_DONE, isFinishStartedPause } from "../../domain/pipeline-launch.ts";
import { ruleOffers } from "../../storage/project-rules.ts";
import { projectCheckAtOffer, ruleChecksAtOffer } from "../../storage/pipeline-whole-check.ts";
import { readLiveRepair } from "../../storage/live-store.ts";
import { INTRODUCTION_BINDING_LOST, skippedStages } from "../../domain/introduction.ts";
import { readIntroductionOptions } from "../../storage/pipeline-introduction.ts";
import { scopeNotes } from "../../storage/pipeline-card-scope.ts";
import { schemeUncheckedLine } from "../../domain/scheme-check.ts";
import { cardScheme, uncheckedSchemeFiles } from "../../storage/pipeline-scheme-check.ts";
import { damagedChange } from "../../storage/applied-pipeline-change.ts";
import { openRequirementChoiceView } from "../../storage/requirement-choice.ts";
import { readRequirementAssumptions } from "../../storage/pipeline-requirements.ts";
import { readActiveChangeChoices } from "../../storage/product-question-read.ts";
import { isChangeWork } from "../../domain/pipeline-change.ts";
import { readChangeIntakeIssue } from "../../storage/pipeline-change-cursor.ts";
import { readPipelineChanges } from "../../storage/pipeline-changes.ts";
import { mergeAfterDecision } from "../../storage/pipeline-merge.ts";
import { proposalDiff } from "../../storage/project-scheme.ts";
import { isResearch } from "../../domain/pipeline-research.ts";
import { choiceOf } from "../ops/pipeline-choice.ts";
import { pinnedIdeasPipeline } from "../projects/ideas.ts";
// К8 (T1575, contract.md «Чтения»): `view.runs` и `view.run`. Чужой проект неотличим от отсутствующей заявки.
import { mainGivenUp, mainIntents } from "../../storage/main-thread-intents.ts";
import { mainWaits, type MainWait } from "../../storage/main-thread-wait.ts";
import { readMeta } from "../../storage/meta.ts";
import { skippedLine } from "../../storage/skipped-paths.ts";
import { readRunRequirements } from "../../storage/pipeline-requirement-view.ts";
import { readLeftovers } from "../../storage/pipeline-tidy.ts";
import { outsideReviewCounts, readFindings } from "../../storage/review-findings.ts";
import { readStageNote } from "../../storage/pipeline-stage-note.ts";
import { limitedProviders } from "../../storage/provider-limits.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { cardView, type CardContext, type CardView } from "./pipeline-cards.ts";
import { attemptViews } from "./pipeline-attempts.ts";
import { readUsageFacts } from "../../storage/pipeline-usage-read.ts";
import { buildUsage, usageCards } from "./pipeline-usage.ts";
import {
  readCardFacts, readFactSets, readRoleNames, readRunRecord, readRunRecords, readVersionBody, type CardFactSet, type RunRecord, type StageBody, type VersionBody, type CardRecord } from "./pipeline-facts.ts";
import { runNote } from "./pipeline-note.ts";
import { runSources, type RunSource } from "./pipeline-source.ts";
import { waitingOf, type Waiting } from "./pipeline-waiting.ts";

type Allowed = (projectId: string) => boolean;

export interface ProjectReadFilter {
  readonly projectId?: string | undefined;
  readonly projectIds?: readonly string[] | undefined;
}

export function projectsMatching(filter: ProjectReadFilter, allowed: Allowed): Allowed {
  const group = filter.projectIds === undefined ? undefined : new Set(filter.projectIds);
  return (project) => (filter.projectId ?? project) === project && (group === undefined || group.has(project)) && allowed(project);
}

/** Идущие заявки: остановленная и законченная ничего не ждут, в бэклоге спрашивать нечего. */
export const ASKING: ReadonlySet<string> = new Set(["running", "paused", "waiting_owner"]);

interface Loaded {
  readonly run: RunRecord;
  readonly version: VersionBody;
  readonly facts: CardFactSet;
  readonly cards: readonly CardView[];
  /** Идущая стадия: последняя, где уже есть карточки, — они заводятся по порядку стадий. */
  readonly current: StageBody;
}

/** Что известно о пусках сейчас: закрытые лимитом провайдеры. */
export interface Launching {
  readonly halted: ReadonlySet<string>;
  readonly temporary?: ReadonlyMap<string, readonly string[]>;
  readonly mainWaits?: ReadonlyMap<string, MainWait>;
}

export function contextOf(run: RunRecord, facts: CardFactSet, roles: ReadonlyMap<string, string>, launching?: Launching): CardContext {
  // Вне идущей заявки пусков нет: лимит карточку не держит.
  const running = run.state === "running" ? launching : undefined;
  const halted = new Set([...(running?.halted ?? []), ...(running?.temporary?.get(run.campaign_id) ?? [])]);
  const introductionBindingLost = run.wait_reason === INTRODUCTION_BINDING_LOST;
  return { facts, roles, halted, introductionBindingLost, finishStarted: run.finish_started === 1, mainWait: introductionBindingLost ? undefined : launching?.mainWaits?.get(run.campaign_id) };
}

export function loadRun(reader: SqlReader, run: RunRecord, roles: ReadonlyMap<string, string>, depth: "rows" | "full", launching?: Launching): Loaded {
  return loadFacts(reader, run, roles, readCardFacts(reader, run.campaign_id, depth), launching, depth === "full");
}

function loadFacts(reader: SqlReader, run: RunRecord, roles: ReadonlyMap<string, string>, facts: CardFactSet, launching?: Launching, includeScheme = false): Loaded {
  const version = readVersionBody(reader, run);
  const context = { ...contextOf(run, facts, roles, launching), missed: (card: CardRecord) => skippedLine(reader, card.task_id, card.round) };
  const stageOf = (key: string) => version.stages.find((stage) => stage.key === key)!;
  const research = isResearch(version);
  const visible = facts.cards.filter((card) => !isChangeWork(card) && card.kind !== "verify" && (!research || card.phase !== "archived"));
  const finished = run.state === "done" || run.state === "stopped";
  const notices = scopeNotes(reader, visible);
  const cards = visible.map((card) => {
    const scopeNotice = notices.get(card.task_id);
    const scheme = includeScheme ? cardScheme(reader, { task_id: card.task_id, round: card.round })?.outcome : undefined;
    const partial = uncheckedSchemeFiles(scheme);
    return { ...cardView(context, card, stageOf(card.stage_key), finished), ...(scopeNotice ? { scopeNotice } : {}),
      ...(scheme?.kind === "unavailable" ? { schemeNotice: scheme.reason } : {}),
      ...(partial ? { schemeUnchecked: schemeUncheckedLine(partial) } : {}) };
  });
  const reached = [...version.stages].reverse().find((stage) => cards.some((card) => card.stageKey === stage.key && card.state !== "cancelled"));
  return { run, version, facts, cards, current: reached ?? version.stages[0]! };
}

type NowKind = "planned" | "working" | "waiting_slot" | "rework" | "checking" | "waiting_owner" | "paused" | "stopped" | "done";
interface NowMark {
  readonly kind: NowKind;
  readonly cardNo?: number;
}

const RESTING: Readonly<Record<string, NowKind>> = { backlog: "planned", paused: "paused", stopped: "stopped", done: "done" };
/** Что заявка делает сейчас, по убыванию важности. */
const DOING: readonly { readonly kind: NowKind; readonly states: readonly string[] }[] = [
  { kind: "waiting_owner", states: ["waiting_owner"] },
  { kind: "checking", states: ["commands", "quality", "review", "test", "merging"] },
  { kind: "rework", states: ["rework"] },
  { kind: "working", states: ["work"] },
];

function analysisWaiting({ run, facts }: Loaded): CardRecord[] {
  return run.finish_started ? facts.cards.filter(card => card.started === 1 && isChangeWork(card) &&
    card.wait_reason === "permission_pending" && card.asked_round === card.round &&
    !["accepted", "cancelled", "archived"].includes(card.phase)) : [];
}

function nowOf(loaded: Loaded): NowMark {
  const { run, cards } = loaded;
  const resting = RESTING[run.state];
  if (resting !== undefined) return { kind: resting };
  const productChoice = cards.find(card => card.waiting?.params.productChoice === 1);
  if (productChoice) return { kind: "waiting_owner", cardNo: productChoice.no };
  if (run.finish_started && (run.state === "waiting_owner" || analysisWaiting(loaded).length > 0 || cards.some(card => card.state === "waiting_owner" && !card.heldForFinishStarted))) return { kind: "waiting_owner" };
  if (run.state === "running" && run.paused_at !== null) return { kind: "waiting_slot" };
  for (const { kind, states } of DOING) {
    const card = cards.find((one) => states.includes(one.state));
    if (card) return { kind, cardNo: card.no };
  }
  return { kind: run.state === "waiting_owner" ? "waiting_owner" : "working" };
}

export function finishStartedPauseFields(run: RunRecord) {
  if (run.state !== "paused") return {};
  if (run.wait_reason === FINISH_STARTED_DONE) return { finishStartedDone: true as const };
  if (run.wait_reason === FINISH_STARTED_BLOCKED) {
    const blockers = waitingOf(run, null)?.params.blockers;
    return { finishStartedBlocked: typeof blockers === "string" ? blockers : "" };
  }
  return {};
}

/** `from` — кто записал заявку; текст списку нужен, пока владелец ещё не пустил её. */
function rowOf(loaded: Loaded, from: RunSource, changeChoice = false) {
  const { run, cards, current } = loaded;
  const counted = cards.filter((card) => card.state !== "cancelled");
  const productChoice = changeChoice || counted.some((card) => card.waiting?.params.productChoice === 1);
  return {
    runId: run.campaign_id, title: run.title, projectId: run.project_id, projectName: run.project_name, pipelineId: run.pipeline_id,
    pipelineName: run.pipeline_name, version: run.version, state: run.state, stageKey: current.key, stageTitle: current.title,
    accepted: counted.filter((card) => card.state === "accepted").length, total: counted.length,
    waitingCards: counted.filter((card) => card.waiting !== null).length + analysisWaiting(loaded).length, now: changeChoice && run.state === "running"
      ? { kind: "waiting_owner" as const } : nowOf(loaded),
    ...(run.finish_started ? { finishStarted: true as const } : {}),
    ...finishStartedPauseFields(run),
    ...(productChoice ? { productChoice: true as const } : {}),
    ...(from.source === "review" ? { source: from.source, thread: from.thread, review: from.review } : from),
    ...(run.state === "backlog" ? { text: run.goal ?? "" } : {}),
  };
}

export type RunRow = ReturnType<typeof rowOf>;

export function readRunsView(reader: SqlReader, filter: ProjectReadFilter & { readonly pipelineId?: string | undefined }, allowed: Allowed): { runs: RunRow[] } {
  // Убранная идея — остановленная, ни разу не пущенная: в списках её нет.
  const inProject = projectsMatching(filter, allowed);
  const wanted = readRunRecords(reader).filter((run) => !(run.state === "stopped" && run.started_at === null)).filter((run) =>
    (filter.pipelineId ?? run.pipeline_id) === run.pipeline_id && inProject(run.project_id));
  if (wanted.length === 0) return { runs: [] };
  const roles = readRoleNames(reader);
  const ids = wanted.map((run) => run.campaign_id);
  const source = runSources(reader, ids);
  const facts = readFactSets(reader, ids, "rows");
  const changeChoices = readActiveChangeChoices(reader, wanted.filter(run => ASKING.has(run.state)).map(run => run.campaign_id));
  return { runs: wanted.map((run) => rowOf(loadFacts(reader, run, roles, facts.get(run.campaign_id)!), source(run.campaign_id), changeChoices.has(run.campaign_id))) };
}

function runWaiting(reader: SqlReader, { run, version, facts }: Loaded, cardLimit: number): Waiting | null {
  const waiting = waitingOf(run, null, pinnedIdeasPipeline(reader, run.campaign_id));
  if (waiting?.reason !== "returns_exceeded" || waiting.params.cause !== "live") return waiting;
  const { retryStage: _retryStage, ...params } = waiting.params;
  const repair = run.state === "waiting_owner" ? readLiveRepair(reader, run.campaign_id, cardLimit, facts.cards) : undefined;
  const reached = version.stages.findIndex(stage => stage.key === run.stage_key);
  const at = repair ? version.stages.findIndex(stage => stage.key === repair.stage) : -1;
  return repair && at >= 0 && at <= reached
    ? { ...waiting, params: { ...params, retryStage: repair.stage }, actions: ["repeat", "stop"] }
    : { ...waiting, params, actions: ["stop"] };
}

function limitsOf({ run, version }: Loaded): VersionBody["limits"] {
  return run.limits_json === null ? version.limits : JSON.parse(run.limits_json) as VersionBody["limits"];
}

function runOf(reader: SqlReader, loaded: Loaded, from: RunSource) {
  const { run, current } = loaded;
  const proposal = proposalDiff(reader, run.campaign_id);
  const picked = choiceOf(reader, run.campaign_id);
  const changeChoice = ASKING.has(run.state) && readActiveChangeChoices(reader, [run.campaign_id]).has(run.campaign_id);
  const projectCheck = projectCheckAtOffer(reader, run, loaded.facts.wholeReport);
  const ruleChecks = ruleChecksAtOffer(reader, run, loaded.facts.wholeReport);
  const offers = run.wait_reason === "result_ready" ? ruleOffers(reader, run.campaign_id).map(({ id, text }) => ({ id, text })) : [];
  const limits = limitsOf(loaded);
  const earlier = run.wait_reason !== "result_ready" ? [] : loaded.facts.cards.flatMap(card => {
    if (card.phase !== "accepted" || card.no === null) return [];
    const names = [...new Set(previousCardFailures(reader, card.task_id, card.round, card.head_commit).flatMap(item => item.old))];
    return names.length ? [{ no: card.no, title: card.title, names,
      reviewed: acceptedCommandFailureReviews(reader, card.task_id).some(item => item.head === card.head_commit) }] : [];
  });
  return {
    ...picked, ...rowOf(loaded, from, changeChoice), ...(from.source === "review" ? { reference: from.reference } : {}), rev: run.rev, branch: run.branch, text: run.goal ?? "", permissionMode: current.permissionMode ?? "full", result: run.result,
    resultHead: run.wait_reason === "result_ready" || picked.decision !== null ? run.result_head : null,
    mergeUnconfirmed: run.state === "stopped" && run.merging_head !== null,
    ...(mergeAfterDecision(reader, run.campaign_id) ? { mergeAfterDecision: true } : {}),
    ...(proposal ? { schemeProposal: proposal } : {}),
    ...(projectCheck ? { projectCheck } : {}),
    ...(ruleChecks ? { ruleChecks } : {}),
    ...(earlier.length ? { previousCardFailures: earlier } : {}),
    ...(offers.length ? { ruleOffers: offers } : {}),
    limits,
    startedAt: run.started_at, endedAt: run.ended_at, waiting: run.state === "stopped" && run.wait_reason === INTRODUCTION_BINDING_LOST
      ? null : runWaiting(reader, loaded, limits.cards),
    note: ASKING.has(run.state) ? runNote(loaded.cards) : null,
  };
}

function stageMarks(reader: SqlReader, { run, version, current }: Loaded, roles: ReadonlyMap<string, string>) {
  const at = version.stages.indexOf(current);
  const confirmed = version.stages.findIndex((stage) => stage.key === run.confirmed_stage_key);
  const options = readIntroductionOptions(reader, run.campaign_id);
  const skipped = options === undefined ? undefined : skippedStages(version, options);
  return version.stages.map((stage, index) => {
    const role = stage.roles?.[0]?.role;
    const state = skipped?.has(stage.key) ? "skipped" : run.state === "done" || index < at ? "done" : index === at && run.state !== "backlog" ? "current" : "ahead";
    const note = index <= confirmed ? readStageNote(reader, run.campaign_id, stage.key) : null;
    return { key: stage.key, title: stage.title, kind: stage.kind, roleTitle: role === undefined ? "" : (roles.get(role) ?? role), parallel: stage.parallel ?? 0, state, note };
  });
}

export interface PipelineWaiting extends Waiting {
  readonly runId: string;
  /** Ревизия того, чей вопрос: задачи карточки либо записи заявки. */
  readonly rev: number;
  readonly runTitle: string;
  readonly card: { readonly no: number; readonly title: string } | null;
}

function waitingIn(reader: SqlReader, run: RunRecord, roles: ReadonlyMap<string, string>): PipelineWaiting[] {
  const loaded = loadRun(reader, run, roles, "rows");
  const own = isFinishStartedPause(run.wait_reason) ? null : runWaiting(reader, loaded, limitsOf(loaded).cards);
  const about = { runId: run.campaign_id, runTitle: run.title };
  const cards = loaded.cards.flatMap((card) => (card.waiting === null
    ? [] : [{ ...card.waiting, ...about, rev: card.rev, card: { no: card.no, title: card.title } }]));
  const analyses = analysisWaiting(loaded).map(card => ({
    ...waitingOf(card, card.task_id)!, ...about, rev: card.card_rev, card: { no: card.no!, title: card.title },
  }));
  // `cards_waiting` — о тех же карточках, что уже в списке (стык 13).
  const questions = [...cards, ...analyses];
  return own === null || own.reason === "cards_waiting" ? questions : [...questions, { ...own, ...about, rev: run.rev, card: null }];
}

/** Всё, что в проекте ждёт владельца: по записи на ждущую карточку и на вопрос самой заявки; сначала давние. */
export function readPipelineWaiting(reader: SqlReader, projectId: string): PipelineWaiting[] {
  const roles = readRoleNames(reader);
  return readRunRecords(reader).filter((run) => run.project_id === projectId && ASKING.has(run.state))
    .flatMap((run) => waitingIn(reader, run, roles)).sort((a, b) => a.since - b.since);
}

function localNode(reader: SqlReader): string | undefined {
  const meta = readMeta(reader);
  return meta.ok ? meta.value?.nodeId : undefined;
}

const NO_MAIN = "Главный тред не создан. Нажмите «Пауза», затем «Продолжить», чтобы повторить пуск";

/** Пометка заявки: кто кого ждёт и, когда попытки кончились, что главного треда нет. */
function noteOf(reader: SqlReader, { run, cards }: Loaded): string | null {
  if (!ASKING.has(run.state) || run.wait_reason === INTRODUCTION_BINDING_LOST) return null;
  const missing = run.main_thread === null && mainGivenUp(mainIntents(reader, run.campaign_id));
  return [runNote(cards), missing ? NO_MAIN : null].filter((line) => line !== null).join(". ") || null;
}

function optionalUsageFacts(reader: SqlReader, run: RunRecord) {
  try {
    return readUsageFacts(reader, run.campaign_id, run.ended_at);
  } catch {
    // Расход дополняет заявку: отказ этого чтения не должен скрывать карточки и управление.
    return null;
  }
}

function damagedView(run: RunRecord, damage: NonNullable<ReturnType<typeof damagedChange>>) {
  if (run.state === "stopped" || run.state === "done") return run;
  return { ...run, state: "waiting_owner" as const, result_head: null, wait_reason: "change_damaged",
    wait_params_json: JSON.stringify({ id: damage.id, ...(damage.revNo === null ? {} : { revision: damage.revNo }) }), wait_since: run.wait_since ?? run.created_at };
}

function damagedNote(damage: NonNullable<ReturnType<typeof damagedChange>>) {
  const title = "Изменение заявки повреждено";
  return damage.revNo === null ? `${title} · ${damage.id}` : `${title} · редакция ${damage.revNo} (${damage.id})`;
}

/** `now` — часы сервера в момент ответа: по ним окно рисует идущие полосы. */
export function readRunView(reader: SqlReader, runId: string, allowed: Allowed, now: number) {
  const saved = readRunRecord(reader, runId);
  if (saved === undefined || !allowed(saved.project_id)) return undefined;
  const damage = damagedChange(reader, runId);
  const run = damage ? damagedView(saved, damage) : saved;
  const roles = readRoleNames(reader);
  const loaded = loadRun(reader, run, roles, "full", { halted: limitedProviders(reader, now, run.campaign_id), mainWaits: mainWaits(reader, now) });
  const leftovers = readLeftovers(reader, runId);
  const nodeId = localNode(reader);
  const mainThread = run.main_thread !== null && nodeId !== undefined ? { nodeId, threadId: run.main_thread } : null;
  const cardTitles = new Map(loaded.facts.cards.map(({ task_id, title, no }) => [task_id, no === null ? title : `№${no} · ${title}`]));
  const outsideReview = outsideReviewCounts(reader, runId);
  const info = { ...runOf(reader, loaded, runSources(reader, [runId])(runId)), mainThread, prompt: run.prompt, note: damage ? damagedNote(damage) : noteOf(reader, loaded), leftovers,
    ...(outsideReview === undefined ? {} : { outsideReview }) };
  const stages = stageMarks(reader, loaded, roles);
  const history = attemptViews(loaded.facts);
  const facts = optionalUsageFacts(reader, run);
  const measured = facts === null ? null : buildUsage(history, facts, mainThread, roles, nodeId, cardTitles);
  const attempts = measured?.attempts ?? history;
  const usage = measured?.usage ?? null;
  return { run: info, stages, cards: usageCards(loaded.cards, attempts, usage), attempts, usage, now, requirements: damage ? { status: "unavailable" as const } : readRunRequirements(reader, run),
    changes: readPipelineChanges(reader, runId), changeIntakeIssue: readChangeIntakeIssue(reader, runId),
    productQuestion: damage ? undefined : openRequirementChoiceView(reader, runId), requirementAssumptions: readRequirementAssumptions(reader, runId) };
}

export function readCardReviewFindings(reader: SqlReader, runId: string, cardId: string, allowed: Allowed) {
  const run = readRunRecord(reader, runId);
  if (!run || !allowed(run.project_id)) return undefined;
  if (!reader.get("SELECT 1 FROM pipeline_card WHERE task_id = ? AND campaign_id = ?", [cardId, runId])) return undefined;
  return readFindings(reader, cardId);
}
