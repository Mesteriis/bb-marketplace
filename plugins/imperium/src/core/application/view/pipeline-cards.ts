import { commandCheckReport } from "../../domain/check-digest.ts";
import { headBoundSteps, verificationOrder } from "../../domain/pipeline-checks.ts";
import { SPECIALIST_ROLE } from "../../domain/pipeline-specialist.ts";
import { SCHEME_ADVICE_STEP } from "../../domain/scheme-check.ts";
// К8 (T1575, contract.md «Card», «Времена»): карточка окна из записей — состояние, держатель, шаги и времена. Только
// случившееся: чего не было, то `null`.
import { shownModel } from "../pipeline-model-retry.ts";
import type { QualityReport } from "../../domain/quality-report.ts";
import type { MainWait } from "../../storage/main-thread-wait.ts";
import { decodedQuality, qualityCheckOutcome } from "../../storage/pipeline-quality.ts";
import type { AttemptRecord, CardFactSet, CardRecord, CheckRecord, CommandOutput, ModelBody, RoleBody, StageBody, VerifyBody } from "./pipeline-facts.ts";
import { isLive } from "./pipeline-facts.ts";
import { waitingOf, type Waiting } from "./pipeline-waiting.ts";

export type CardState = "new" | "work" | "commands" | "quality" | "review" | "test" | "rework" | "merging" | "accepted" | "waiting_owner" | "cancelled";
export type StepState = "queued" | "running" | "pass" | "fail" | "unmeasured";

export interface Step {
  readonly taskId?: string;
  readonly attemptId?: string;
  readonly step?: number;
  readonly verifyTaskId?: string;
  readonly checkRunId?: string;
  readonly threadRef?: Holder["threadRef"];
  readonly kind: "author" | "commands" | "quality" | "review" | "test" | "architecture";
  readonly round: number;
  readonly state: StepState;
  readonly previousFailures?: readonly string[];
  readonly startedAt: number | null;
  readonly endedAt: number | null;
  readonly text: string | null;
  readonly commands?: readonly CommandOutput[];
  readonly quality?: Omit<QualityReport, "base" | "head">;
}

export interface Holder {
  readonly kind: "author" | "reviewer" | "tester" | "commands" | "quality" | "merge";
  readonly roleTitle: string | null;
  readonly model: { readonly providerId: string; readonly modelId: string } | null;
  readonly threadRef: { readonly nodeId: string; readonly threadId: string } | null;
}

export interface CardContext {
  readonly facts: CardFactSet;
  readonly roles: ReadonlyMap<string, string>;
  /** Провайдеры, на которых новых пусков сейчас нет. */
  readonly halted: ReadonlySet<string>;
  readonly mainWait?: MainWait | undefined;
  readonly introductionBindingLost?: boolean;
  readonly finishStarted?: boolean;
}

/** Открытой заявке нужны и шаги. */
export interface ViewContext extends CardContext {
  /** Что из копии автора не вошло в ветку на нынешнем круге карточки. */
  readonly missed: (card: CardRecord) => string | undefined;
}

/** Позиция шага среди проверок агента: первая — ревью, следующие — тест. */
const checkKind = (verify: readonly VerifyBody[], index: number): "review" | "test" =>
  (verify.slice(0, index).some((entry) => entry.kind === "agent") ? "test" : "review");

const verifyCards = (context: CardContext, card: CardRecord) =>
  context.facts.cards.filter((other) => other.kind === "verify" && other.subject_task_id === card.task_id);

function stepPassed(context: CardContext, card: CardRecord, entry: VerifyBody, index: number, bound: readonly number[]): boolean {
  if (entry.kind !== "agent") {
    return context.facts.checks.some((check) => check.task_id === card.task_id && check.step === index
      && check.round === card.round && (check.outcome === "pass" || (entry.kind === "quality" ? check.quality_status === "unmeasured" : check.command_previous === 1))
      && (!bound.includes(index) || check.commit_sha === card.head_commit));
  }
  return verifyCards(context, card).some((work) => work.step === index && work.round === card.round && work.verdict === "pass");
}

/** Сданная карточка: первый непройденный шаг проверки, а после всех — слияние. */
function checking(context: CardContext, card: CardRecord, stage: StageBody): CardState {
  const verify = stage.verify ?? [];
  const bound = headBoundSteps(verify);
  const index = verificationOrder(verify).find(at => !stepPassed(context, card, verify[at]!, at, bound));
  if (index === undefined) return "merging";
  const { kind } = verify[index]!;
  return kind === "agent" ? checkKind(verify, index) : kind;
}

const CLOSED: Readonly<Record<string, CardState>> = { cancelled: "cancelled", accepted: "accepted", archived: "accepted" };

export function stateOf(context: CardContext, card: CardRecord, stage: StageBody): CardState {
  const closed = CLOSED[card.phase];
  if (closed !== undefined) return closed;
  if (card.wait_reason !== null || card.asked_round === card.round) return "waiting_owner";
  if (card.phase === "review") return checking(context, card, stage);
  if (card.round > 1) return "rework";
  return isLive(card) ? "work" : "new";
}

const model = ({ provider_id, model_id }: ModelBody) => ({ providerId: provider_id, modelId: model_id });
const threadOf = (card: CardRecord) =>
  (card.thread_node_id === null || card.thread_id === null ? null : { nodeId: card.thread_node_id, threadId: card.thread_id });

function actualModel(card: CardRecord, planned: RoleBody | undefined) {
  const { assigned_provider: providerId, assigned_model: modelId } = card;
  if (providerId && modelId) return { providerId, modelId };
  return planned === undefined ? null : model(planned.model);
}

function held(context: CardContext, kind: "author" | "reviewer" | "tester", role: RoleBody | undefined, thread: CardRecord): Holder {
  return {
    kind, roleTitle: roleTitle(context, thread, role),
    model: actualModel(thread, role), threadRef: threadOf(thread),
  };
}

function roleTitle(context: CardContext, thread: CardRecord, role: RoleBody | undefined): string | null {
  if (thread.assigned_role === SPECIALIST_ROLE.id) return `${SPECIALIST_ROLE.name} · 1 из 1`;
  return role === undefined ? null : context.roles.get(role.role) ?? role.role;
}

const roleOf = (stage: StageBody, card: CardRecord): RoleBody | undefined => stage.roles?.find((entry) => entry.role === card.role) ?? stage.roles?.[0];
const nobody = (kind: "commands" | "quality" | "merge"): Holder => ({ kind, roleTitle: null, model: null, threadRef: null });

/** Проверяющая работа, чья сейчас очередь. */
function reviewerOf(context: CardContext, card: CardRecord, stage: StageBody, kind: "review" | "test"): Holder | null {
  const work = verifyCards(context, card).find((one) => one.round === card.round && one.verdict === null);
  const entry = work === undefined ? undefined : stage.verify?.[work.step ?? 0];
  if (work === undefined || entry?.kind !== "agent") return null;
  return held(context, kind === "test" ? "tester" : "reviewer", entry, work);
}

/** Для вопроса владельца нужен тред проверяющего этого круга либо тред автора. */
function waitingHolder(context: CardContext, card: CardRecord, stage: StageBody): Holder | null {
  const kind = card.phase === "review" ? checking(context, card, stage) : null;
  const reviewer = kind === "review" || kind === "test" ? reviewerOf(context, card, stage, kind) : null;
  return reviewer ?? (threadOf(card) === null ? null : held(context, "author", roleOf(stage, card), card));
}

function holderOf(context: CardContext, card: CardRecord, stage: StageBody, state: CardState): Holder | null {
  if (state === "waiting_owner") return waitingHolder(context, card, stage);
  if (state === "review" || state === "test") return reviewerOf(context, card, stage, state);
  if (state === "commands" || state === "quality") return nobody(state);
  if (state === "merging") return nobody("merge");
  return (state === "work" || state === "rework") && isLive(card) ? held(context, "author", roleOf(stage, card), card) : null;
}

/** Провайдер, на котором пошёл бы следующий пуск карточки; `undefined` — пуска она не ждёт. */
function awaited(context: CardContext, card: CardRecord, stage: StageBody, state: CardState): string | undefined {
  if (state === "new" || state === "rework") return isLive(card) ? undefined : actualModel(card, roleOf(stage, card))?.providerId;
  return state === "review" || state === "test" ? awaitedReviewer(context, card, stage) : undefined;
}

function awaitedReviewer(context: CardContext, card: CardRecord, stage: StageBody): string | undefined {
  const work = verifyCards(context, card).find((one) => one.round === card.round && one.verdict === null);
  if (work === undefined || isLive(work)) return undefined;
  const entry = stage.verify?.[work.step ?? 0];
  return entry?.kind === "agent" ? actualModel(work, entry)?.providerId : undefined;
}

/** Закрытый лимитом провайдер, из-за которого карточка стоит. */
function heldBy(context: CardContext, card: CardRecord, stage: StageBody, state: CardState): string | null {
  const provider = awaited(context, card, stage, state);
  return provider !== undefined && context.halted.has(provider) ? provider : null;
}

const parsed = (json: string | null): Record<string, unknown> => (json === null ? {} : (JSON.parse(json) as Record<string, unknown>));

/** Сдача работы — переход задачи в `review`. */
function handedIn(context: CardContext, taskId: string, from: number, before: number): number | null {
  const found = context.facts.events.find((event) => event.task_id === taskId && event.at >= from && event.at < before
    && (event.action === "task.transition" || event.action === "review.request") && parsed(event.payload_json).to === "review");
  return found?.at ?? null;
}

function reportOf(context: CardContext, attempt: AttemptRecord): string | null {
  const reports = context.facts.events.filter((event) => event.task_id === attempt.task_id && event.action === "result.report")
    .map((event) => parsed(event.payload_json)).filter((payload) => payload.attempt_id === attempt.id);
  const summary = reports.at(-1)?.summary;
  return typeof summary === "string" ? summary : null;
}

/** Задача сдана и не возвращена: на проверке, принята или снята. */
const HANDED_OVER = ["review", "accepted", "archived", "cancelled"];

function authorState(card: CardRecord, last: boolean, handed: boolean): StepState {
  if (handed || (last && (card.phase === "review" || card.phase === "accepted"))) return "pass";
  if (!last) return "fail";
  if (isLive(card)) return "running";
  return card.execution_state === "queued" ? "queued" : "fail";
}

/** Последний шаг автора называет и то, что из его копии не вошло в ветку. */
function noted(steps: Step[], missed: string | undefined): Step[] {
  const last = steps.at(-1);
  if (last === undefined || missed === undefined) return steps;
  return [...steps.slice(0, -1), { ...last, text: [last.text, missed].filter((part) => part !== null).join("\n\n") }];
}

/**
 * Шаг автора на попытку. Круг считается назад от нынешнего: его закрывает только возвращённая сдача — сбой и перепуск
 * остаются в своём круге.
 */
function authorSteps(context: ViewContext, card: CardRecord): Step[] {
  const attempts = context.facts.attempts.filter((attempt) => attempt.task_id === card.task_id);
  const steps: Step[] = [];
  let round = card.round;
  for (let index = attempts.length - 1; index >= 0; index -= 1) {
    const attempt = attempts[index]!;
    const last = index === attempts.length - 1;
    const endedAt = handedIn(context, card.task_id, attempt.created_at, attempts[index + 1]?.created_at ?? Number.MAX_SAFE_INTEGER);
    if (endedAt !== null && !(last && HANDED_OVER.includes(card.phase))) round = Math.max(1, round - 1);
    const state = authorState(card, last, endedAt !== null);
    steps.unshift({ taskId: card.task_id, attemptId: attempt.id,
      threadRef: attempt.thread_node_id && attempt.thread_id ? {nodeId:attempt.thread_node_id, threadId:attempt.thread_id} : null,
      kind: "author", round, state, startedAt: state === "queued" ? null : attempt.created_at, endedAt, text: reportOf(context, attempt) });
  }
  return noted(steps, context.missed(card));
}

function executedStep(context: CardContext, check: CheckRecord, verify: readonly VerifyBody[]): Step {
  const kind = verify[check.step]?.kind === "quality" ? "quality" : "commands";
  const commands = kind === "commands" && check.run_id !== null ? context.facts.outputs.get(check.run_id) : undefined;
  const quality = kind === "quality" ? qualityOf(check) : {};
  const old = kind === "commands" ? commandCheckReport(check.report_json)?.previousFailures : undefined;
  return {
    ...(kind === "commands" ? { taskId: check.task_id, step: check.step, checkRunId: check.run_id ?? undefined } : {}),
    kind, round: check.round, state: (kind === "quality" ? quality.quality?.status ?? qualityCheckOutcome(check.outcome, check.report_json)
      : check.outcome) ?? "running", startedAt: check.started_at, endedAt: check.finished_at, text: null,
    ...(commands === undefined ? {} : { commands }),
    ...(old === undefined ? {} : { previousFailures: [...new Set(old.flatMap(item => item.old))] }), ...quality,
  };
}

function qualityOf(check: CheckRecord): Pick<Step, "quality"> {
  const report = decodedQuality(check.report_json);
  if (report === undefined) return {};
  const { base: _base, head: _head, blocked: _blocked, blockedTotal: _blockedTotal, returned: _returned, ...quality } = report;
  return { quality };
}

function reviewStep(context: CardContext, work: CardRecord, verify: readonly VerifyBody[]): Step {
  const attempt = context.facts.attempts.filter((one) => one.task_id === work.task_id).at(-1);
  const state = work.verdict ?? (isLive(work) ? "running" : "queued");
  return {
    taskId: work.subject_task_id ?? undefined, step: work.step ?? undefined, verifyTaskId: work.task_id,
    attemptId: attempt?.id, threadRef: threadOf(work),
    kind: work.step === SCHEME_ADVICE_STEP ? "architecture" : checkKind(verify, work.step ?? 0), round: work.round, state,
    startedAt: state === "queued" ? null : (attempt?.created_at ?? null), endedAt: work.verdict_at, text: work.verdict_text,
  };
}

function wholeQualitySteps(context: ViewContext, card: CardRecord): Step[] {
  const found = context.facts.wholeQuality;
  if (card.kind !== "summary" || found === undefined) return [];
  const { base: _base, head: _head, ...quality } = found.report;
  return [{ kind: "quality", round: card.round, state: found.outcome,
    startedAt: found.startedAt, endedAt: found.endedAt, text: null, quality }];
}

/** По кругам, внутри круга — в порядке проверок стадии: автор раньше всех. */
function stepsOf(context: ViewContext, card: CardRecord, stage: StageBody): Step[] {
  const verify = stage.verify ?? [];
  const order = verificationOrder(verify);
  const position = (index: number) => order.includes(index) ? order.indexOf(index) : index;
  const firstReview = order.findIndex(index => verify[index]?.kind === "agent");
  const adviceAt = firstReview === -1 ? verify.length : firstReview - 0.5;
  const ordered = [
    ...authorSteps(context, card).map((step) => ({ step, at: -1 })),
    ...verifyCards(context, card).map((work) => ({ step: reviewStep(context, work, verify), at: work.step === SCHEME_ADVICE_STEP ? adviceAt : position(work.step ?? 0) })),
    ...context.facts.checks.filter((check) => check.task_id === card.task_id).map((check) => ({ step: executedStep(context, check, verify), at: position(check.step) })),
  ];
  return [...ordered.sort((a, b) => a.step.round - b.step.round || a.at - b.at).map((entry) => entry.step), ...wholeQualitySteps(context, card)];
}

function endedAt(context: CardContext, card: CardRecord): number | null {
  if (card.phase === "cancelled") return context.facts.events.find((event) => event.task_id === card.task_id && event.action === "task.cancel")?.at ?? null;
  // «Итог» принимается вместе с заявкой без записи приёмки: его время — время последней записи задачи.
  return context.facts.accepted.get(card.task_id) ?? (card.kind === "summary" && card.phase === "accepted" ? card.task_updated : null);
}

/** Карточка для списков: без описания и шагов — их читает только открытая заявка. */
export function cardRow(context: CardContext, card: CardRecord, stage: StageBody) {
  const state = stateOf(context, card, stage);
  const { links } = context.facts;
  const held = context.finishStarted && !card.started && card.kind !== "conflict" && state !== "accepted" && state !== "cancelled";
  // Оставшаяся на принятой или снятой карточке запись вопроса окну не нужна.
  const waiting: Waiting | null = state === "waiting_owner" && !context.introductionBindingLost ? waitingOf(card, card.task_id) : null;
  return {
    cardId: card.task_id, rev: card.card_rev, no: card.no!, title: card.title, kind: card.kind, stageKey: card.stage_key,
    label: card.label, state, round: card.round, returns: { used: card.returns, limit: stage.returns ?? 0 },
    createdAt: card.task_created, startedAt: context.facts.attempts.find((attempt) => attempt.task_id === card.task_id)?.created_at ?? null,
    endedAt: endedAt(context, card), holder: holderOf(context, card, stage, state),
    after: links.filter((link) => link.task_id === card.task_id).map((link) => link.depends_on_task_id),
    blocks: links.filter((link) => link.depends_on_task_id === card.task_id).map((link) => link.task_id),
    ...(held ? { heldForFinishStarted: true as const } : {}),
    ...(!held && context.mainWait !== undefined && awaited(context, card, stage, state) !== undefined ? { waitingForMain: context.mainWait } : {}),
    waiting, heldBy: held ? null : heldBy(context, card, stage, state), waitingForSlot: !held && context.facts.queued.has(card.task_id),
  };
}

function threadHistory(context: ViewContext, card: CardRecord): string[] {
  const tasks = new Set([card.task_id, ...verifyCards(context, card).map((review) => review.task_id)]);
  const threads = context.facts.attempts.flatMap((attempt) => tasks.has(attempt.task_id) && attempt.thread_id ? [attempt.thread_id] : []);
  return [...new Set(threads)];
}

function modelOverrideOf(context: ViewContext, task: string) {
  const events = context.facts.events;
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.task_id !== task || event.action !== "pipeline.run.repeat") continue;
    const model = (JSON.parse(event.payload_json ?? "null") as { model_override?: ModelBody } | null)?.model_override;
    if (model !== undefined) return shownModel(model);
  }
  return null;
}

export function cardView(context: ViewContext, card: CardRecord, stage: StageBody, finished: boolean) {
  const row = cardRow(context, card, stage);
  const history = finished || row.state === "accepted" || row.state === "cancelled";
  const threads = history ? threadHistory(context, card).filter((id) => id !== row.holder?.threadRef?.threadId) : [];
  return {
    ...row, what: card.what ?? "", steps: stepsOf(context, card, stage), modelOverride: modelOverrideOf(context, card.task_id),
    ...(threads.length === 0 ? {} : { threadHistory: threads }),
  };
}

export type CardView = ReturnType<typeof cardView>;
