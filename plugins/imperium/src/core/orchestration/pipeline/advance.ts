import { isIntroduction, type IntroductionOptions } from "../../domain/introduction.ts";
import { introductionCards, skippedStages } from "./introduction.ts";
import { verificationOrder } from "../../domain/pipeline-checks.ts";
import { isChangeWork } from "../../domain/pipeline-change.ts";
// К2 (T1575, design.md §2, §5): шаг конвейера — «прогон, версия, карточки из базы → действия». Чистая функция: того,
// что уже есть в состоянии, она не повторяет, поэтому её можно звать после любой перезагрузки. Имён стадий в коде нет.
import { isSuccess, type ExecutionState, type TaskPhase } from "../../domain/vocab.ts";
import { seatOccupied, type SeatObservation } from "../../domain/attempt-seat.ts";
import { isFinishStartedPause, launchAttempt, launchPhase } from "../../domain/pipeline-launch.ts";
import { matchesPlanOrigin, type PlanWorkOrigin } from "../../domain/pipeline-requirements.ts";
import { allot, mayReturn, runExpired, type LaunchCaps, type Seat } from "./limits.ts";
import type { PlanCard, PlanParse, PlanRejection } from "./plan-file.ts";
import { closedOpinion, DISPUTE_ROUNDS, opponentStage } from "./research.ts";
import { SCHEME_ADVICE_STEP, schemeArchitect } from "./scheme-design.ts";
import { NOTE_KEY, type CardKind, type PipelineCard, type PipelineRun, type PipelineVersion, type Stage, type StageRole, type WorkStage } from "./types.ts";

/** Карточка с тем, что о её задаче известно из базы. */
export interface CardFacts extends PipelineCard {
  readonly schemeChecked?: true;
  readonly replacedPreparation?: true;
  /** Пуск, проверка или слияние, чей исход ещё неизвестен шагу. */
  readonly finishOutcomePending?: true;
  readonly specialist?: true;
  readonly specialistUsed?: true;
  readonly phase: TaskPhase;
  readonly planOrigin?: PlanWorkOrigin | undefined;
  /** У автора уже была попытка, даже если текущая сброшена. */
  readonly started?: boolean;
  /** Состояние текущей попытки; `null` — текущей попытки нет. */
  readonly attempt: ExecutionState | null;
  /** Пуск текущей попытки уже отправлен. */
  readonly dispatched: boolean;
  readonly dispatchPending?: true;
  readonly assigned: boolean;
  readonly assignedModel?: StageRole["model"];
  /** Задачи, от которых эта уже зависит. */
  readonly after: readonly string[];
  /** Запуски команд текущего круга по номеру записи `verify` (`pipeline_check`). */
  readonly runs: Readonly<Partial<Record<number, "running" | "pass" | "fail" | "unmeasured" | "preexisting">>>;
  /** Ход треда ещё идёт: рабочую копию сданной работы фиксировать рано. */
  readonly turnActive: boolean;
  /** У попытки уже есть тред, включая закончивший ход. */
  readonly threadKnown?: boolean;
  readonly seatObservation?: SeatObservation;
  /** Слова исполнителя из последнего отчёта нынешней попытки, когда он сообщил `fail` или `blocked`. */
  readonly gave_up?: string | undefined;
  readonly reportBlocked?: boolean;
  /** Для текстового отчёта оппонента фаза review не обязательна. */
  readonly reported?: boolean;
  readonly opinionFailed?: boolean;
  /** Остановка прежнего треда этой задачи: `pending` — ещё не подтверждена, `failed` — повторы выдачи кончились. */
  readonly stop?: "pending" | "failed" | undefined;
}

export interface StepInput {
  readonly checkArchitecture?: boolean;
  readonly run: PipelineRun;
  readonly version: PipelineVersion;
  readonly cards: readonly CardFacts[];
  /** Разобранный файл стадии `plan` по её ключу; нет ключа — файл ещё не читали. */
  readonly plans: Readonly<Record<string, PlanParse>>;
  readonly planOrigin?: Omit<PlanWorkOrigin, "planKey"> | undefined;
  readonly requirements?: {
    readonly stageKey: string;
    readonly productPending?: true;
    readonly revision: { readonly taskId: string; readonly round: number; readonly head: string } | undefined;
    readonly result: { ok: true } | PlanRejection | undefined;
  };
  readonly caps: LaunchCaps;
  readonly outside?: Pick<LaunchCaps, "authors" | "reviewers">;
  /** Мс UTC. */
  readonly now: number;
  readonly analysisTaskId?: string;
  readonly introduction?: IntroductionOptions;
  readonly reviewMerge?: "ready" | "abandoned";
  readonly finishRunWaiting?: boolean;
}

/** `commit` — фиксацию работы отклонил хост; такой возврат делает исполнитель действий, шаг его не выдаёт (стык 7). */
export type ReturnReason = "commands" | "quality" | "scheme" | "verdict" | "plan" | "merge_conflict" | "commit" | "owner" | "report" | "blocked";

/** Причина возврата карточки — она же `pipeline_card.return_cause`. */
export interface Fault {
  readonly reason: ReturnReason;
  /** Запись `verify`, давшая отказ. */
  readonly step?: number;
  /** Проверяющая работа с замечанием. */
  readonly from_task_id?: string;
  readonly plan?: PlanRejection;
  /** Слова самого исполнителя, сказавшего, что работа не выполнена. */
  readonly words?: string;
}

type Question =
  /** Возвраты исчерпаны; `cause` — причина последнего отказа. */
  | ({ readonly task_id: string; readonly reason: "returns"; readonly cause: ReturnReason } & Omit<Fault, "reason">)
  | { readonly task_id: string; readonly reason: "blocked"; readonly words: string }
  | { readonly task_id: string; readonly reason: "verify_cancelled"; readonly step: number }
  | { readonly task_id: string; readonly reason: "plan"; readonly plan: PlanRejection }
  | { readonly task_id: string; readonly reason: "cards_limit" | "summary" }
  | { readonly task_id: string; readonly reason: "merge_filter"; readonly files: readonly string[] }
  | { readonly task_id: null; readonly reason: "stage"; readonly stage_key: string }
  | { readonly task_id: null; readonly reason: "run_hours" }
  /** Двигать без ответа владельца нечего: ждут только карточки, их `cards` штук (стык 13). */
  | { readonly task_id: null; readonly reason: "cards"; readonly cards: number };

export type StepAction =
  | {
    readonly kind: "create"; readonly card_kind: Exclude<CardKind, "verify">; readonly stage_key: string;
    readonly subject_task_id: string | null; readonly plan: PlanCard | null; readonly role: string | null; readonly round: number;
  }
  | { readonly kind: "link"; readonly task_id: string; readonly after_task_id: string }
  | { readonly kind: "verify"; readonly subject_task_id: string; readonly stage_key: string; readonly step: number; readonly role: StageRole; readonly round: number }
  | { readonly kind: "assign"; readonly task_id: string; readonly role: StageRole }
  | { readonly kind: "launch"; readonly task_id: string }
  /** Проверяющие работы `works` карточки `task_id` больше не нужны: снять. */
  | { readonly kind: "withdraw"; readonly task_id: string; readonly works: readonly string[] }
  /** Остановка прежнего треда задачи не прошла: поставить снова. */
  | { readonly kind: "restop"; readonly task_id: string }
  | { readonly kind: "run_commands"; readonly task_id: string; readonly step: number; readonly round: number }
  | { readonly kind: "check_scheme"; readonly task_id: string; readonly round: number }
  | { readonly kind: "run_quality"; readonly task_id: string; readonly step: number; readonly round: number }
  | ({ readonly kind: "return"; readonly task_id: string } & Fault)
  | { readonly kind: "merge"; readonly task_id: string; readonly round: number }
  | { readonly kind: "accept"; readonly task_id: string }
  | { readonly kind: "skip_opponent"; readonly task_id: string }
  | { readonly kind: "skip_review_merge"; readonly task_id: string }
  | ({ readonly kind: "ask_owner" } & Question)
  | { readonly kind: "finish_started"; readonly blockers?: readonly string[] }
  | { readonly kind: "finish" }
  | { readonly kind: "record_introduction" };

interface Step {
  readonly input: StepInput;
  /** Без отменённых и архивных: прошлые карточки помнятся для нумерации. */
  readonly cards: readonly CardFacts[];
  readonly out: StepAction[];
}

/**
 * Занимает ли карточка место по пределу пуска. Попытку сданной работы ядро держит `running` до приёмки, но сданный автор,
 * ждущий проверки, и вынесшая вердикт проверка новым тредам не мешают.
 */
export function takesSeat(card: CardFacts): boolean {
  const submitted = card.kind === "verify" ? card.verdict !== null : card.phase === "review";
  if (submitted || (card.attempt === "queued" && !card.dispatched)) return false;
  return seatOccupied(card.attempt, card.seatObservation ?? "unknown");
}

const latest = (cards: readonly CardFacts[]): CardFacts | undefined =>
  cards.reduce<CardFacts | undefined>((best, card) => (best === undefined || card.round > best.round ? card : best), undefined);

/** Круг новой карточки: после отменённых с тем же местом. */
const nextRound = (step: Step, same: (card: CardFacts) => boolean): number =>
  1 + Math.max(0, ...step.input.cards.filter(same).map((card) => card.round));

interface Opened {
  readonly plan?: PlanCard;
  /** Карточка, которую новая выручает: её роль и не меньше её круга. */
  readonly origin?: CardFacts;
}

function create(step: Step, card_kind: "work" | "conflict" | "summary", stage_key: string, { plan, origin }: Opened = {}): void {
  const subject_task_id = origin?.task_id ?? null;
  const next = nextRound(step, (card) =>
    card.kind === card_kind && card.stage_key === stage_key && card.plan_key === (plan?.key ?? null) && card.subject_task_id === subject_task_id);
  const role = plan?.role ?? origin?.role ?? null;
  step.out.push({ kind: "create", card_kind, stage_key, subject_task_id, plan: plan ?? null, role, round: Math.max(next, origin?.round ?? 1) });
}

const returnCause = (card: CardFacts): string | undefined => (card.return_cause as { reason?: string } | null)?.reason;

/** Владелец ответил по карточке с замечанием (К11): сданное возвращается автору, не проверяясь заново. */
const ownerReturned = (card: CardFacts): boolean => card.phase === "review" && returnCause(card) === "owner_note";

/** Отказ проверки: вернуть автору, а после предела возвратов — спросить владельца, назвав последний отказ. */
function giveBack(step: Step, stage: WorkStage, card: CardFacts, fault: Fault): void {
  const { reason: cause, ...rest } = fault;
  if (!card.specialist && mayReturn(card.returns, stage.returns)) step.out.push({ kind: "return", task_id: card.task_id, ...fault });
  else step.out.push({ kind: "ask_owner", task_id: card.task_id, reason: "returns", cause, ...rest });
}

/** Карточка без идущей и без сданной работы: пустить. Сбои и остановки разбирает надзор за тредами (design.md §8). */
function start(step: Step, card: CardFacts, role: StageRole): void {
  const fresh = card.attempt === null;
  if (!launchPhase(card.phase, card.kind === "verify") || !launchAttempt(card.attempt, card.dispatched)) return;
  // Замена проверяющего не пускается, пока остановка прежнего не подтверждена: вердикт выносит один.
  if (card.kind === "verify" && card.stop !== undefined) {
    if (card.stop === "failed") step.out.push({ kind: "restop", task_id: card.task_id });
    return;
  }
  if (fresh && !card.assigned) step.out.push({ kind: "assign", task_id: card.task_id, role });
  step.out.push({ kind: "launch", task_id: card.task_id });
}

const roleOf = (stage: WorkStage, card: CardFacts): StageRole => stage.roles.find((entry) => entry.role === card.role) ?? stage.roles[0]!;

/** Разбор плана кодом — первая проверка карточки плана. Истина — пройдена. */
function planRead(step: Step, stage: WorkStage, card: CardFacts): boolean {
  if (stage.kind !== "plan") return true;
  const plan = step.input.plans[stage.key];
  if (plan === undefined) return false;
  if (plan.ok) return true;
  if (plan.code !== "core_unavailable") giveBack(step, stage, card, { reason: "plan", plan });
  return false;
}

function requirementsRead(step: Step, stage: WorkStage, card: CardFacts): boolean {
  const gate = step.input.requirements;
  if (card.kind !== "work" || gate?.stageKey !== stage.key) return true;
  if (!gate.result || gate.revision?.taskId !== card.task_id || gate.revision.round !== card.round || gate.revision.head !== card.head_commit) return false;
  if (gate.result.ok) return true;
  giveBack(step, stage, card, { reason: "plan", plan: gate.result });
  return false;
}

/** Проверяющая работа записи `verify` этого круга. Истина — вердикт `pass`. */
function reviewed(step: Step, stage: WorkStage, card: CardFacts, index: number, role: StageRole): boolean {
  const same = (other: CardFacts) => other.kind === "verify" && other.subject_task_id === card.task_id && other.step === index && other.round === card.round;
  const work = step.cards.find(same);
  if (work === undefined) {
    // Отменённую заводить снова нельзя: вторая запись того же круга и шага запрещена базой.
    if (step.input.cards.some(same)) step.out.push({ kind: "ask_owner", task_id: card.task_id, reason: "verify_cancelled", step: index });
    else step.out.push({ kind: "verify", subject_task_id: card.task_id, stage_key: stage.key, step: index, role, round: card.round });
  } else if (work.verdict !== null && !isSuccess(work.phase)) {
    // Вердикт засчитывается, когда проверяющая работа принята: до того её копия — а в ней могут быть дописанные тесты —
    // не прочитана наверняка.
    return false;
  } else if (work.verdict === "fail") {
    giveBack(step, stage, card, { reason: "verdict", step: index, from_task_id: work.task_id });
  } else if (work.verdict === null && !isSuccess(work.phase) && work.asked_round !== work.round) {
    start(step, work, role);
  }
  return work?.verdict === "pass" && isSuccess(work.phase);
}

/** Проверка без агента. Истина — прошла. */
function ran(step: Step, stage: WorkStage, card: CardFacts, index: number, kind: "commands" | "quality"): boolean {
  const result = card.runs[index];
  if (result === undefined) step.out.push({ kind: `run_${kind}`, task_id: card.task_id, step: index, round: card.round });
  if (result === "fail") giveBack(step, stage, card, { reason: kind, step: index });
  return result === "pass" || (kind === "quality" ? result === "unmeasured" : result === "preexisting");
}

function schemeReady(step: Step, stage: WorkStage, card: CardFacts): boolean {
  if (!step.input.checkArchitecture || stage.kind !== "fanout" || card.merge?.round === card.round) return true;
  const advice = step.cards.find(other => other.step === SCHEME_ADVICE_STEP && other.subject_task_id === card.task_id && other.round === card.round);
  if (advice && !isSuccess(advice.phase)) return advanceAdvice(step, advice);
  if (card.schemeChecked) return true;
  step.out.push({ kind: "check_scheme", task_id: card.task_id, round: card.round });
  return false;
}

function advanceAdvice(step: Step, advice: CardFacts): false {
  const architect = schemeArchitect(step.input.version.stages);
  if (advice.reported && !advice.turnActive) step.out.push({ kind: "accept", task_id: advice.task_id });
  else if (architect && !awaits(advice)) start(step, advice, architect);
  return false;
}

/** Сверка идёт после машинных проверок автора, прежде чем назначается первый агент. */
function verified(step: Step, stage: WorkStage, card: CardFacts): boolean {
  return verificationOrder(stage.verify).every(index => {
    const entry = stage.verify[index]!;
    return entry.kind === "agent"
      ? schemeReady(step, stage, card) && reviewed(step, stage, card, index, { role: entry.role, model: entry.model })
      : ran(step, stage, card, index, entry.kind);
  }) && schemeReady(step, stage, card);
}

/** Всё проверено: влить ветку, затем принять. Принимается только влитое. */
function settle(step: Step, card: CardFacts): void {
  if (card.merge?.round !== card.round) step.out.push({ kind: "merge", task_id: card.task_id, round: card.round });
  else if (card.merge.outcome === "merged") step.out.push({ kind: "accept", task_id: card.task_id });
  // Слияние, отклонённое фильтром git, повторять нечем: решает владелец.
  else step.out.push({ kind: "ask_owner", task_id: card.task_id, reason: "merge_filter", files: card.merge.files });
}

/** Карточка «Конфликт слияния» тоже видима: сверх предела карточек заявки она не заводится. */
function openConflict(step: Step, stage: WorkStage, origin: CardFacts): void {
  const visible = step.input.cards.filter((card) => card.kind !== "verify" && card.phase !== "archived" && card.phase !== "cancelled"
    && !isChangeWork(card) && !card.replacedPreparation).length;
  if (visible < step.input.run.limits!.cards) create(step, "conflict", stage.key, { origin });
  else step.out.push({ kind: "ask_owner", task_id: origin.task_id, reason: "cards_limit" });
}

/** «Конфликт слияния»: отдельная карточка с теми же проверками; исходная принимается вслед за ней. */
function resolve(step: Step, stage: WorkStage, origin: CardFacts): void {
  // Решение заводится одно на конфликт, не раньше круга исходной: решение прошлого круга нынешний конфликт не решало.
  const fix = step.cards.find((card) => card.kind === "conflict" && card.subject_task_id === origin.task_id && card.round >= origin.round);
  if (fix === undefined) openConflict(step, stage, origin);
  else if (isSuccess(fix.phase)) step.out.push({ kind: "accept", task_id: origin.task_id });
  else advanceCard(step, stage, fix);
}

/** Возврат по слову владельца ждёт конца хода, как и прочие решения о сданной работе. */
function returnToOwnerWord(step: Step, card: CardFacts): void {
  if (!card.turnActive) step.out.push({ kind: "return", task_id: card.task_id, reason: "owner" });
}

const conflicted = (card: CardFacts): boolean => card.merge?.round === card.round && card.merge.outcome === "conflict";

/** Конфликт слияния: решающая карточка возвращается автору, прочей заводится решение. */
function unmerge(step: Step, stage: WorkStage, card: CardFacts): void {
  if (card.specialistUsed && card.kind === "work") step.out.push({ kind: "ask_owner", task_id: card.task_id, reason: "returns", cause: "merge_conflict" });
  else if (card.kind === "conflict") giveBack(step, stage, card, { reason: "merge_conflict" });
  else resolve(step, stage, card);
}

/** Проверяющие работы карточки, ещё не закрытые: и нынешнего круга, и оставшиеся от прежних. */
const openReviews = (step: Step, card: CardFacts): CardFacts[] =>
  step.cards.filter((one) => one.kind === "verify" && one.subject_task_id === card.task_id && !isSuccess(one.phase));

/**
 * Убрать названные проверки с дороги. Идущая снимается; вынесшую вердикт шаг принимает сам — снимать её нельзя. Истина — ещё
 * не убраны: есть открытая либо остановка снятой не подтверждена.
 */
function withdrawing(step: Step, card: CardFacts, open: readonly CardFacts[]): boolean {
  const works = open.filter((work) => work.verdict === null);
  if (works.length > 0) step.out.push({ kind: "withdraw", task_id: card.task_id, works: works.map((work) => work.task_id) });
  const stopping = step.input.cards.filter((one) => one.subject_task_id === card.task_id && one.phase === "cancelled" && one.stop !== undefined);
  for (const work of stopping.filter((one) => one.stop === "failed")) step.out.push({ kind: "restop", task_id: work.task_id });
  return open.length > 0 || stopping.length > 0;
}

/** Один автоматический повтор отчёта о блокировке, без расхода возвратов по проверке. */
function reportBack(step: Step, stage: WorkStage, card: CardFacts, words: string): void {
  if (withdrawing(step, card, openReviews(step, card)) || Object.values(card.runs).includes("running")) return;
  if (card.specialist || !card.reportBlocked) return giveBack(step, stage, card, { reason: "report", words });
  const kind = returnCause(card) === "blocked" ? "ask_owner" : "return";
  step.out.push({ kind, task_id: card.task_id, reason: "blocked", words });
}

/**
 * Сданная работа: не выполненную по словам самого исполнителя не проверяют — она возвращается ему с этими словами. Отчёт
 * мог прийти, когда проверка уже идёт: сперва она снимается, а начатые команды дожидаются.
 */
function handedIn(step: Step, stage: WorkStage, card: CardFacts): void {
  if (card.gave_up !== undefined) {
    reportBack(step, stage, card, card.gave_up);
    return;
  }
  if (!requirementsRead(step, stage, card) || !planRead(step, stage, card)) return;
  if (verified(step, stage, card)) settle(step, card);
}

function advanceCard(step: Step, stage: WorkStage, card: CardFacts): void {
  if (isSuccess(card.phase) || card.asked_round === card.round) return;
  // Проверяющая прежнего круга, оставшаяся открытой, держала бы приёмку незакрытой подзадачей.
  const stale = openReviews(step, card).filter((work) => work.round < card.round);
  if (stale.length > 0) return void withdrawing(step, card, stale);
  if (ownerReturned(card)) returnToOwnerWord(step, card);
  else if (conflicted(card)) unmerge(step, stage, card);
  // Признак сдачи — фаза: попытку ядро держит `running` и после неё.
  else if (card.phase !== "review") start(step, card, roleOf(stage, card));
  else if (!card.turnActive) handedIn(step, stage, card);
}

/** Стадия из одной карточки. Истина — стадия пройдена. */
function single(step: Step, stage: WorkStage): boolean {
  const card = latest(step.cards.filter((one) => one.kind === "work" && one.stage_key === stage.key));
  if (card === undefined) create(step, "work", stage.key);
  else advanceCard(step, stage, card);
  return card !== undefined && isSuccess(card.phase);
}

function skipOpinion(step: Step, card: CardFacts): boolean {
  step.out.push({ kind: "skip_opponent", task_id: card.task_id });
  return false;
}

const opinionEnded = (card: CardFacts): boolean => card.threadKnown === true || card.phase === "review";

function liveOpinion(step: Step, card: CardFacts, stage: WorkStage): boolean {
  if (card.asked_round === card.round || card.wait_reason === "permission_pending") return skipOpinion(step, card);
  if (card.turnActive) return false;
  if (card.opinionFailed || (!card.reported && opinionEnded(card))) return skipOpinion(step, card);
  if (card.reported) step.out.push({ kind: "accept", task_id: card.task_id });
  else start(step, card, roleOf(stage, card));
  return false;
}

/** Принимаем отчёт или закрываем раунд без мнения после завершения хода или отказа. */
function opinion(step: Step, stage: WorkStage): boolean {
  const works = step.input.cards.filter((one) => one.kind === "work" && one.stage_key === stage.key);
  const card = latest(works);
  const spent = works.filter(closedOpinion).length >= DISPUTE_ROUNDS;
  if (card !== undefined && card.phase !== "archived") {
    if (closedOpinion(card)) return true;
    return spent ? skipOpinion(step, card) : liveOpinion(step, card, stage);
  }
  if (spent) return true;
  create(step, "work", stage.key);
  return false;
}

/** Связи и ход одной карточки плана. */
function planned(step: Step, stage: WorkStage, plan: PlanCard, byKey: ReadonlyMap<string, CardFacts>): void {
  const card = byKey.get(plan.key);
  if (card === undefined) {
    create(step, "work", stage.key, { plan });
    return;
  }
  const before = plan.after.map((key) => byKey.get(key));
  for (const other of before) {
    if (other && !card.after.includes(other.task_id)) step.out.push({ kind: "link", task_id: card.task_id, after_task_id: other.task_id });
  }
  // Пускается только связанная: пока связь не записана, ядро зависимую ничем не держит.
  if (before.every((other) => other !== undefined && isSuccess(other.phase) && card.after.includes(other.task_id))) advanceCard(step, stage, card);
}

/** План принят, а файл перестал разбираться: чинить нечем, решает владелец. */
function planLost(step: Step, planKey: string, plan: PlanRejection): void {
  const card = latest(step.cards.filter((one) => one.kind === "work" && one.stage_key === planKey));
  if (card && card.asked_round !== card.round) step.out.push({ kind: "ask_owner", task_id: card.task_id, reason: "plan", plan });
}

/** Разбор плана, по которому разворачивать стадию. */
function planFor(step: Step, planKey: string | undefined): PlanParse | undefined {
  const plan = planKey === undefined ? undefined : step.input.plans[planKey];
  if (plan && !plan.ok && plan.code !== "core_unavailable") planLost(step, planKey!, plan);
  return plan;
}

/** Доработки по замечаниям владельца (К11): вне плана, стадию держат наравне с ним. Истина — все приняты. */
function extrasDone(step: Step, stage: WorkStage): boolean {
  const extras = step.cards.filter((one) => one.kind === "work" && one.stage_key === stage.key && one.plan_key?.startsWith(NOTE_KEY));
  for (const card of extras) advanceCard(step, stage, card);
  return extras.every((card) => isSuccess(card.phase));
}

/** Стадия по карточкам плана ближайшей стадии `plan` перед ней. */
function fanout(step: Step, stage: WorkStage, planKey: string | undefined): boolean {
  const plan = planFor(step, stage.source ?? planKey);
  if (!plan?.ok) return false;
  const cards = step.input.introduction === undefined ? plan.cards : introductionCards(stage.key, plan.cards);
  const byKey = new Map<string, CardFacts>();
  const origin = step.input.planOrigin?.fanoutKey === stage.key ? step.input.planOrigin : undefined;
  const current = origin ? step.cards.filter((card) => matchesPlanOrigin(card.planOrigin, origin, card.plan_key)) : step.cards;
  for (const { key } of cards) {
    const card = latest(current.filter((one) => one.kind === "work" && one.stage_key === stage.key && one.plan_key === key));
    if (card) byKey.set(key, card);
  }
  for (const card of cards) planned(step, stage, card, byKey);
  return extrasDone(step, stage) && cards.every(({ key }) => {
    const card = byKey.get(key);
    return card !== undefined && isSuccess(card.phase);
  });
}

/** Итог владельцу: карточка появляется, когда всё до неё принято, и ждёт его решения. */
function summary(step: Step, stage: Stage): boolean {
  const card = latest(step.cards.filter((one) => one.kind === "summary" && one.stage_key === stage.key));
  if (card === undefined) create(step, "summary", stage.key);
  else if (!isSuccess(card.phase) && card.asked_round !== card.round) step.out.push({ kind: "ask_owner", task_id: card.task_id, reason: "summary" });
  return card !== undefined && isSuccess(card.phase);
}

/**
 * Ожидание владельца после стадии — один вопрос на всю стадию, когда её карточки приняты. Спрашивает только идущая
 * заявка: заданный вопрос переводит её в ожидание, и повторять его нечему.
 */
function confirmed(step: Step, stage: Stage): boolean {
  if (stage.kind === "owner" || !stage.waitOwner) return true;
  const { stages } = step.input.version;
  const upTo = stages.findIndex((one) => one.key === step.input.run.confirmed_stage_key);
  if (stages.indexOf(stage) <= upTo) return true;
  if (step.input.run.state === "running") step.out.push({ kind: "ask_owner", task_id: null, reason: "stage", stage_key: stage.key });
  return false;
}

function reviewMergePassed(step: Step, stage: WorkStage): boolean {
  const card = latest(step.cards.filter(one => one.kind === "work" && one.stage_key === stage.key));
  const expired = runExpired(step.input.run.deadline_at, step.input.now);
  if (card === undefined) {
    const visible = step.cards.filter(one => one.kind !== "verify").length;
    if (step.input.reviewMerge !== "ready" || expired || visible >= step.input.run.limits!.cards) return true;
    create(step, "work", stage.key);
    return false;
  }
  if (isSuccess(card.phase)) return true;
  const before = step.out.length;
  if (!expired && card.asked_round !== card.round && card.wait_reason !== "permission_pending") {
    advanceCard(step, stage, card);
    const next = step.out.slice(before);
    if (!next.some(action => action.kind === "ask_owner" || (action.kind === "launch" && !launchAllowed(step, card, undefined)))) return false;
  }
  step.out.splice(before, step.out.length - before, { kind: "skip_review_merge", task_id: card.task_id });
  return false;
}

function passed(step: Step, stage: Stage, planKey: string | undefined): boolean {
  if (stage.kind === "owner") return summary(step, stage);
  if (stage.kind === "fanout") return fanout(step, stage, planKey);
  if (stage.key === "ex-merge" && step.input.introduction !== undefined) return reviewMergePassed(step, stage);
  return opponentStage(step.input.version, stage) ? opinion(step, stage) : single(step, stage);
}

/** Стадии идут по порядку: следующая открывается, когда пройдена предыдущая. */
function walk(step: Step): void {
  const { version, introduction } = step.input;
  let planKey = introduction?.refresh ? "ex-split" : undefined;
  if (isIntroduction(version) && introduction === undefined) return;
  const skipped = introduction && skippedStages(version, introduction);
  for (const stage of version.stages) {
    if (skipped?.has(stage.key)) continue;
    if (stage.kind === "owner" && stage.decision === "existing-project") {
      step.out.push({ kind: "record_introduction" });
      return;
    }
    if (!passed(step, stage, planKey) || !confirmed(step, stage)) return;
    if (stage.kind === "plan") planKey = stage.key;
  }
  step.out.push({ kind: "finish" });
}

/** Провайдер модели, на которой пойдёт пуск: у проверяющей — модель её записи `verify`. */
function providerOf(step: Step, card: CardFacts): string {
  if (card.assignedModel !== undefined) return card.assignedModel.provider_id;
  if (card.step === SCHEME_ADVICE_STEP) return schemeArchitect(step.input.version.stages)!.model.provider_id;
  const stage = step.input.version.stages.find((one) => one.key === card.stage_key) as WorkStage;
  const role = card.kind === "verify" ? stage.verify[card.step!] as StageRole : roleOf(stage, card);
  return role.model.provider_id;
}

function launchAllowed(step: Step, card: CardFacts, limited: Set<string> | undefined): boolean {
  const halted = step.input.caps.halted;
  if (!halted?.size) return true;
  const provider = providerOf(step, card);
  if (!halted.has(provider)) return true;
  limited?.add(provider);
  return false;
}

/** Оставляет пуски, которым досталось место; после срока — ни одного. */
function seated(step: Step, mayLaunch: boolean, queued: Set<string> | undefined, limited: Set<string> | undefined, deferSeats: boolean): readonly StepAction[] {
  const seat = (card: CardFacts): Seat => ({ task_id: card.task_id, stage_key: card.stage_key, reviewer: card.kind === "verify" });
  const byId = new Map(step.cards.map((card) => [card.task_id, card]));
  const open = (card: CardFacts) => launchAllowed(step, card, mayLaunch ? limited : undefined);
  const wanted = step.out.flatMap((action) => (action.kind === "launch" && open(byId.get(action.task_id)!) ? [seat(byId.get(action.task_id)!)] : []));
  const parallel = (key: string) => {
    const stage = step.input.version.stages.find((one) => one.key === key);
    return stage && stage.kind !== "owner" ? stage.parallel : 0;
  };
  const { caps, outside } = step.input;
  const available = { authors: caps.authors - (outside?.authors ?? 0), reviewers: caps.reviewers - (outside?.reviewers ?? 0) };
  const granted = mayLaunch ? allot(wanted, step.input.cards.filter(takesSeat).map(seat), available, parallel) : new Set<string>();
  if (mayLaunch && queued !== undefined) {
    for (const { task_id } of wanted) if (!granted.has(task_id)) queued.add(task_id);
  }
  const offers = deferSeats && mayLaunch ? new Set(wanted.map(seat => seat.task_id)) : granted;
  return step.out.filter((action) => (action.kind !== "launch" && action.kind !== "assign") || offers.has(action.task_id));
}

/** Новые треды — только до срока идущей заявки; о наступившем спрашивает владельца. */
function mayOpenThreads(step: Step): boolean {
  const { run, now } = step.input;
  if (!runExpired(run.deadline_at, now)) return true;
  // Дошедшую до конца заявку вопрос о часах назад к владельцу не возвращает.
  if (!step.out.some((action) => action.kind === "finish" || action.kind === "finish_started" || action.kind === "record_introduction" || action.kind === "skip_review_merge")) step.out.push({ kind: "ask_owner", task_id: null, reason: "run_hours" });
  return false;
}

const IDLE: readonly PipelineRun["state"][] = ["backlog", "stopped", "done"];
/** Что идёт и без `running` (стык 3): слияние и приёмка уже сделанного; `finish` — их итог, а не новое действие. */
const HELD: readonly StepAction["kind"][] = ["merge", "accept", "finish"];

/** Разрешено ли действие в этом состоянии заявки. Спрашивают и шаг, и исполнитель перед самим действием. */
export const mayAct = (state: PipelineRun["state"], kind: StepAction["kind"]): boolean =>
  state === "running" || (state === "waiting_owner" && kind === "finish_started") || (!IDLE.includes(state) && HELD.includes(kind));

/** Карточка ждёт ответа на свой вопрос; вопрос о заявке (итог, план) причины на карточке не оставляет. */
const awaits = (card: CardFacts): boolean => card.wait_reason !== null && card.asked_round === card.round && !isSuccess(card.phase);

/** Ждёт ли эта карточка одну из тех, что без владельца не сдвинутся. */
function waitsFor(card: CardFacts, cards: readonly CardFacts[], held: ReadonlySet<string>): boolean {
  if (card.kind === "verify") return held.has(card.subject_task_id!);
  // Предшественница, своя проверяющая работа этого круга либо карточка своего конфликта.
  return card.after.some((id) => held.has(id)) || cards.some((other) => held.has(other.task_id) && other.subject_task_id === card.task_id && other.round >= card.round);
}

/** Карточки, которым без ответа владельца не сдвинуться: спрошенные и всё, что их ждёт. */
function heldCards(cards: readonly CardFacts[], blocked: readonly string[]): ReadonlySet<string> {
  const held = new Set([...blocked, ...cards.filter(awaits).map((card) => card.task_id)]);
  for (let size = -1; size !== held.size; ) {
    size = held.size;
    for (const card of cards) if (!isSuccess(card.phase) && waitsFor(card, cards, held)) held.add(card.task_id);
  }
  return held;
}

/** Проверяющая работа прошлого круга ничего уже не решает. */
const stale = (card: CardFacts, cards: readonly CardFacts[]): boolean =>
  card.kind === "verify" && cards.find((other) => other.task_id === card.subject_task_id)?.round !== card.round;

/**
 * Тупик: владельца ждут карточки, а любая другая незаконченная сама ждёт одну из них. Судится по тому, кто кого ждёт, а не
 * по тому, что идёт прямо сейчас: ход, чтение копии, пауза повтора и место — это «подожди», а не тупик.
 */
function stuck(step: Step, blocked: readonly string[] = []): readonly StepAction[] {
  // Ещё не заведённое и не связанное судить рано.
  if (step.out.some((action) => action.kind === "create" || action.kind === "link" || action.kind === "skip_opponent" || action.kind === "skip_review_merge")) return [];
  const asked = step.cards.filter(card => awaits(card) && card.wait_params?.productChoice !== 1).length;
  if (asked === 0) return [];
  const held = heldCards(step.cards, blocked);
  const movable = step.cards.some((card) => card.kind !== "summary" && !isSuccess(card.phase) && !held.has(card.task_id) && !stale(card, step.cards));
  return movable ? [] : [{ kind: "ask_owner", task_id: null, reason: "cards", cards: asked }];
}

function acceptVerdicts(step: Step): void {
  for (const card of step.cards) {
    if (card.kind !== "verify" || card.verdict === null || card.turnActive || isSuccess(card.phase)) continue;
    const subject = step.cards.find((one) => one.task_id === card.subject_task_id);
    if (subject !== undefined && awaits(subject) && subject.wait_params?.task === card.task_id) continue;
    step.out.push({ kind: "accept", task_id: card.task_id });
  }
}

export const openCard = (card: CardFacts): boolean =>
  !isSuccess(card.phase) && card.phase !== "cancelled" && card.phase !== "archived";

/** Служебная работа принадлежит предмету, включая тест карточки конфликта. */
function relatedCards(cards: readonly CardFacts[], work: readonly CardFacts[], currentRoundOnly = false): CardFacts[] {
  const subjects = new Map(work.map(card => [card.task_id, card.round]));
  const subjectRound = (card: CardFacts) => card.subject_task_id === null ? undefined : subjects.get(card.subject_task_id);
  for (const card of cards) {
    if (card.kind !== "conflict") continue;
    const round = subjectRound(card);
    if (round !== undefined && (!currentRoundOnly || card.round >= round)) subjects.set(card.task_id, card.round);
  }
  return cards.filter(card => {
    if (subjects.has(card.task_id)) return true;
    const round = subjectRound(card);
    return round !== undefined && (!currentRoundOnly || (card.kind === "verify" && card.round === round));
  });
}

function startedDependencies(cards: readonly CardFacts[]) {
  const work = cards.filter(card => card.kind === "work" && card.started);
  const started = work.filter(card => openCard(card) && !card.replacedPreparation);
  const accepted = new Set(cards.filter(card => isSuccess(card.phase)).map(card => card.task_id));
  const pending = new Map(started.map(card => [card.task_id, card.after.filter(id => !accepted.has(id))]));
  const startedIds = new Set(started.map(card => card.task_id));
  const blockers = [...new Set([...pending.values()].flat().filter(id => !startedIds.has(id)))];
  return { started, pending, blockers, related: relatedCards(cards, work.filter(card => !card.replacedPreparation), true) };
}

function awaitingOutcome(card: CardFacts): boolean {
  if (card.finishOutcomePending || Object.values(card.runs).includes("running")) return true;
  if (!openCard(card)) return false;
  const asking = awaits(card) || card.wait_reason === "run_stalled";
  // Сданная работа может оставаться в `running` до приёмки. Судим только о текущей попытке открытой карточки.
  const attempting = card.dispatchPending || card.attempt === "dispatching" || card.attempt === "unknown" ||
    card.attempt === "awaiting_input" || card.attempt === "stop_requested" ||
    (card.attempt === "queued" && (card.dispatched || card.threadKnown)) ||
    (card.attempt === "running" && takesSeat(card));
  return asking || card.turnActive || card.seatObservation === "busy" || attempting === true;
}

type FinishInput = Pick<StepInput, "run" | "cards" | "finishRunWaiting">;

function finishPause(input: FinishInput, { started, pending, blockers, related }: ReturnType<typeof startedDependencies>): Extract<StepAction, { kind: "finish_started" }> | undefined {
  if (input.run.merging_head !== null || input.finishRunWaiting || related.some(awaitingOutcome)) return;
  if (started.length === 0) return { kind: "finish_started" };
  if (started.some(card => pending.get(card.task_id)!.length === 0)) return;

  const unstarted = new Set(input.cards.filter(card => card.kind === "work" && !card.started && openCard(card)).map(card => card.task_id));
  if (blockers.length > 0 && blockers.every(id => unstarted.has(id))) return { kind: "finish_started", blockers };
}

/** Проверяет автопаузу снова перед записью: состав начатых, их работа и зависимости могли измениться. */
export const finishStartedPause = (input: FinishInput) => finishPause(input, startedDependencies(input.cards));

function finishStarted(step: Step): void {
  const deps = startedDependencies(step.input.cards);
  const pause = finishPause(step.input, deps);
  if (pause) {
    step.out.push(pause);
    return;
  }
  const eligible = deps.started.filter(card => deps.pending.get(card.task_id)!.length === 0 && !isChangeWork(card));
  const work = { ...step, cards: relatedCards(step.cards, eligible) };
  acceptVerdicts(work);
  for (const card of eligible) {
    const stage = step.input.version.stages.find(one => one.key === card.stage_key);
    if (!stage || stage.kind === "owner") continue;
    if (opponentStage(step.input.version, stage)) liveOpinion(work, card, stage);
    else advanceCard(work, stage, card);
  }
  if (step.input.run.state === "running") {
    step.out.push(...stuck({ ...work, cards: deps.related.filter(openCard) }, deps.blockers));
  }
}

export function advance(input: StepInput, queued?: Set<string>, limited?: Set<string>, deferSeats = false): readonly StepAction[] {
  const { run } = input;
  if (IDLE.includes(run.state) || isFinishStartedPause(run.wait_reason) || run.limits === null) return [];
  const normal = input.cards.filter((card) => !isChangeWork(card) && !card.replacedPreparation && card.phase !== "cancelled" && card.phase !== "archived");
  const step: Step = { input, cards: normal, out: [] };
  const analysis = input.cards.find(card => card.task_id === input.analysisTaskId && isChangeWork(card) &&
    launchPhase(card.phase, false) && !awaits(card));
  const stage = input.version.stages.find(stage => stage.key === analysis?.stage_key);
  if (analysis && stage && stage.kind !== "owner" && (!run.finish_started || (analysis.started &&
    analysis.after.every(id => input.cards.some(card => card.task_id === id && isSuccess(card.phase)))))) {
    start({ ...step, cards: [...normal, analysis] }, analysis, roleOf(stage, analysis));
  }
  const analysisActions = step.out.splice(0);
  if (run.finish_started) finishStarted(step);
  else {
    acceptVerdicts(step);
    walk(step);
  }
  if (step.out.some(action => action.kind === "finish_started")) return step.out;
  if (run.state !== "running") {
    const side = seated({ ...step, cards: analysis ? [analysis] : [], out: analysisActions }, analysis !== undefined, queued, limited, deferSeats);
    return [...side, ...step.out.filter((action) => mayAct(run.state, action.kind))];
  }
  step.out.unshift(...analysisActions);
  const forSeats = analysis ? { ...step, cards: [...normal, analysis] } : step;
  const granted = seated(forSeats, mayOpenThreads(step), queued, limited, deferSeats);
  return run.finish_started ? granted : [...granted, ...stuck(step)];
}
