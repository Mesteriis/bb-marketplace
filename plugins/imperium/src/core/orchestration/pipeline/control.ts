import { isIntroduction } from "../../domain/introduction.ts";
// К11 (T1575): «вернуть на стадию» и «повторить стадию» — что сделать с карточками. В исследовании принятые
// результаты следующих стадий уходят в архив. Заведение и отмена задач — у операции.
import { isSuccess, type TaskPhase } from "../../domain/vocab.ts";
import { matchesPlanOrigin, type PlanWorkOrigin } from "../../domain/pipeline-requirements.ts";
import type { ControlAction, ControlCard as CardRecord, ControlPlan, ControlTarget } from "../../ports/pipeline-runs.ts";
import { NOTE_KEY, type PipelineVersion, type Stage } from "./types.ts";
import { closedOpinion, DISPUTE_ROUNDS, isResearch, opponentStage } from "./research.ts";

/** С этой строки в `what` начинается замечание владельца: по ней его видят исполнитель и проверяющий. */
export const NOTE_HEAD = "Замечание владельца: ";

/** Задание с замечаниями входит в поручение, а оно ограничено: старые замечания уступают место новым. */
const NOTED_CHARS = 9_000;
const DROPPED = "Более ранние замечания опущены.";

/** Начало задания цело, последнее замечание — тоже; из прежних выпадают самые давние. */
function fitted(text: string): string {
  if (text.length <= NOTED_CHARS) return text;
  const at = text.indexOf(NOTE_HEAD);
  const base = text.slice(0, at).replace(`${DROPPED}\n\n`, "");
  const notes = text.slice(at).split(`\n\n${NOTE_HEAD}`).map((part, index) => (index === 0 ? part : `${NOTE_HEAD}${part}`));
  const build = () => `${base}${DROPPED}\n\n${notes.join("\n\n")}`;
  while (notes.length > 1 && build().length > NOTED_CHARS) notes.shift();
  return build();
}

/** «Что сделать» с замечанием: прежние остаются, пока помещаются; то же дважды подряд не пишется. */
export function noted(what: string | null, note: string): string {
  const line = `${NOTE_HEAD}${note}`;
  if (what === null || what === "") return line;
  return what === line || what.endsWith(`\n\n${line}`) ? what : fitted(`${what}\n\n${line}`);
}

type ControlCard = CardRecord & { readonly planOrigin?: PlanWorkOrigin | undefined };

export interface ControlInput extends Omit<ControlTarget, "stage_key"> {
  readonly version: PipelineVersion;
  /** Идущая стадия заявки. */
  readonly current: string | null;
  readonly cards: readonly ControlCard[];
  readonly planOrigin?: Omit<PlanWorkOrigin, "planKey"> | undefined;
  readonly target: string;
}

const samePlace = (a: ControlCard, b: ControlCard): boolean => a.stage_key === b.stage_key && a.kind === b.kind && a.plan_key === b.plan_key;

/** Круг после всех, что были на этом месте, — и отменённых. */
const nextRound = (cards: readonly ControlCard[], same: (card: ControlCard) => boolean): number =>
  1 + Math.max(0, ...cards.filter(same).map((card) => card.round));

/** Карточки стадии по одной на место: новейшая из неотменённых. */
function placesOf(live: readonly ControlCard[], stageKey: string): ControlCard[] {
  const work = live.filter((card) => card.stage_key === stageKey && (card.kind === "work" || card.kind === "summary"));
  return work.filter((card) => !work.some((other) => samePlace(card, other) && other.round > card.round));
}

const asked = (card: ControlCard): boolean => card.asked_round === card.round;

const closed = (card: ControlCard): boolean => card.phase === "cancelled" || card.phase === "archived" || isSuccess(card.phase as TaskPhase);
const unmark = (card: ControlCard): ControlAction => ({ kind: "unmark", task_id: card.task_id });

/** Работа, чей вопрос записан на карточке: проверяющая, названная в нём, иначе сама карточка. */
const stopped = (card: ControlCard): string => (typeof card.wait_params?.task === "string" ? card.wait_params.task : card.task_id);

/** Дело в самом шаге, а не в работе (стык 15): снять пометку, и шаг повторит его тем же кругом. */
const SAME_STEP: ReadonlySet<string | null> = new Set(["step_refused", "reconcile_question", "limit_cards"]);

/** Без замечания: шаг, на котором встали, ещё раз и без автора. */
function again(card: ControlCard): ControlAction[] {
  const own = { task_id: card.task_id };
  if (card.wait_params?.specialist !== undefined) return card.phase === "review"
    ? [{ kind: "send_back", ...own }] : [{ kind: "relaunch", ...own }];
  if (SAME_STEP.has(card.wait_reason)) return [];
  switch (card.wait_reason) {
    case "report_blocked": return [{ kind: "send_back", ...own, keepReturns: true }];
    case "thread_failed": return [{ kind: "relaunch", task_id: stopped(card) }];
    case "silent":
    case "permission_pending": return [{ kind: "listen", task_id: stopped(card) }];
    // Причины на карточке нет — это вопрос о заявке (план не разобран): тот же файл разбирать незачем.
    case null: return card.phase === "review" ? [{ kind: "send_back", ...own }] : [];
    case "merge_filter": return [{ kind: card.merge?.round === card.round ? "remerge" : "round", ...own }];
    default: return [{ kind: "round", ...own }];
  }
}

/** С замечанием: карточка идёт автору. */
function toAuthor(card: ControlCard, note: string): ControlAction[] {
  const own = { task_id: card.task_id };
  const work = stopped(card);
  // Сданную работу возвращает шаг; проверяющая, что ещё идёт по прежней сдаче, больше не нужна.
  if (card.phase === "review") return [...(work === card.task_id ? [] : [{ kind: "cancel" as const, task_id: work }]), { kind: "send_back", ...own }];
  if (card.wait_reason === "thread_failed") return [{ kind: "forgive", ...own }, { kind: "round", ...own }, { kind: "relaunch", ...own }];
  // Тред автора жив: второго на карточку не заводят, замечание доходит до него самого.
  return [{ kind: "forgive", ...own }, { kind: "tell", ...own, text: noted(null, note) }];
}

/** Ответ на вопрос одной карточки. */
function answered(card: ControlCard, note: string | null): ControlAction[] {
  if (note === null) return [unmark(card), ...again(card)];
  const what = noted(card.what, note);
  return [...(what === card.what ? [] : [{ kind: "note" as const, task_id: card.task_id, what }]), unmark(card), ...toAuthor(card, note)];
}

function stallResponse(card: ControlCard, note: string | null): ControlPlan {
  return { ok: true, actions: note === null ? [unmark(card)] : [
    { kind: "note", task_id: card.task_id, what: noted(card.what, note) }, unmark(card),
  ] };
}

export function answer(card: ControlCard | undefined, note: string | null): ControlPlan {
  if (card === undefined) return { ok: false, code: "card_not_found" };
  // Надзор за простоем не блокирует исполнение: повтор снимает только его вопрос.
  if (!closed(card) && card.wait_reason === "run_stalled") return stallResponse(card, note);
  // Отметка без причины — вопрос о самой заявке: по карточке на него не отвечают.
  if (closed(card) || !asked(card) || card.wait_reason === null) return { ok: false, code: "card_not_waiting" };
  // «Итог» — стадия владельца: исполнителя у неё нет, замечание пропало бы.
  if (card.kind === "summary" && note !== null) return { ok: false, code: "stage_not_found" };
  return { ok: true, actions: answered(card, note) };
}

interface Split {
  /** Новый круг. */
  readonly redo: ReadonlySet<ControlCard>;
  /** Остаются как есть: замечание дописывается. */
  readonly keep: readonly ControlCard[];
  readonly cancelled: ReadonlySet<string>;
}

/**
 * Непринятые стадии: что заводить заново, а что оставить. Ни разу не пущенная остаётся, если не держится за отменяемую:
 * прежняя связь не дала бы её пустить никогда.
 */
function split(open: readonly ControlCard[], places: readonly ControlCard[], later: readonly ControlCard[]): Split {
  const redo = new Set(places.filter((card) => card.attempt !== null || asked(card)));
  for (;;) {
    const cancelled = new Set([...redo, ...later].map((card) => card.task_id));
    // Проверяющая работа и решение конфликта отменяются вместе со своим предметом.
    for (const card of open) if (card.subject_task_id !== null && cancelled.has(card.subject_task_id)) cancelled.add(card.task_id);
    const bound = places.filter((card) => !redo.has(card) && card.after.some((id) => cancelled.has(id)));
    if (bound.length === 0) return { redo, keep: places.filter((card) => !redo.has(card)), cancelled };
    for (const card of bound) redo.add(card);
  }
}

/** Непринятые на стадии есть: переделываются только они. */
function redoOpen(input: ControlInput, open: readonly ControlCard[], todo: readonly ControlCard[], later: readonly ControlCard[], fresh: readonly ControlAction[]): ControlAction[] {
  const { cards, note } = input;
  // Повтор при помеченных «ждут вас» действует только на них — как ответ по каждой.
  const marked = input.kind === "repeat" ? open.filter((card) => card.stage_key === input.target && card.kind !== "verify" && asked(card)) : [];
  if (marked.length > 0) return marked.flatMap((card) => answered(card, note));
  const { redo, keep, cancelled } = split(open, todo, later);
  const written = (card: ControlCard) => (note === null ? card.what : noted(card.what, note));
  return [
    ...cards.filter((card) => cancelled.has(card.task_id)).map((card) => ({ kind: "cancel" as const, task_id: card.task_id })),
    ...fresh,
    ...cards.filter((card) => redo.has(card))
      .map((card) => ({ kind: "renew" as const, of: card.task_id, round: nextRound(cards, (other) => samePlace(card, other)), what: written(card) })),
    ...keep.flatMap((card) => (written(card) === card.what ? [] : [{ kind: "note" as const, task_id: card.task_id, what: written(card)! }])),
  ];
}

/** Команды входят в поручение целиком: «Доработка» берёт столько, сколько помещается. */
const COMMANDS_CHARS = 2_000;
const UNFIT = "Команды карточек плана не поместились в поручение целиком: прогони все проверки проекта.";

function fitting(commands: readonly string[]): string[] {
  let left = COMMANDS_CHARS;
  return commands.filter((command) => {
    if (command.length > left) return false;
    left -= command.length;
    return true;
  });
}

const extraCard = (stageKey: string) => (card: ControlCard): boolean =>
  card.stage_key === stageKey && card.kind === "work" && card.plan_key !== null && card.plan_key.startsWith(NOTE_KEY);

/** На стадии всё принято: новый круг поверх влитого. У стадии карточек плана — своя карточка на это замечание. */
function redoAccepted(input: ControlInput, stage: Stage, places: readonly ControlCard[], later: readonly ControlAction[], note: string): ControlAction[] {
  const { cards } = input;
  if (stage.kind !== "fanout") {
    return [...later, ...places.map((card) => ({
      kind: "renew" as const, of: card.task_id, round: nextRound(cards, (other) => samePlace(card, other)), what: noted(card.what, note),
    }))];
  }
  const extra = extraCard(stage.key);
  const all = [...new Set(places.filter((card) => !extra(card)).flatMap((card) => card.commands ?? []))];
  const commands = fitting(all);
  const plan_key = `${NOTE_KEY}${1 + new Set(cards.filter(extra).map((card) => card.plan_key)).size}`;
  return [...later, { kind: "extra", stage_key: stage.key, plan_key, round: 1, what: commands.length === all.length ? noted(null, note) : `${noted(null, note)}\n\n${UNFIT}`, commands }];
}

/**
 * Пустить заново нельзя (профиль назначения изъят): работа карточки заводится новой задачей вместе с теми, кто держится
 * за прежнюю, — их связь не дала бы пустить никогда; проверяющая — новым кругом предмета.
 */
export function replacement(cards: readonly ControlCard[], taskId: string): ControlAction[] {
  const card = cards.find((one) => one.task_id === taskId)!;
  if (card.kind === "verify") return [{ kind: "cancel", task_id: taskId }, { kind: "round", task_id: card.subject_task_id! }];
  const redo = new Set([taskId]);
  const open = cards.filter((one) => !closed(one) && one.kind !== "verify");
  for (let size = 0; size !== redo.size;) {
    size = redo.size;
    for (const one of open) if (one.after.some((id) => redo.has(id))) redo.add(one.task_id);
  }
  return open.filter((one) => redo.has(one.task_id)).flatMap((one) => [
    { kind: "cancel" as const, task_id: one.task_id },
    { kind: "renew" as const, of: one.task_id, round: nextRound(cards, (other) => samePlace(one, other)), what: one.what },
  ]);
}

const stageAt = (version: PipelineVersion, key: string | null): number => version.stages.findIndex((stage) => stage.key === key);

/** Почему названная стадия не годится ни для возврата, ни для повтора; `null` — годится. */
export function targetRefusal(version: PipelineVersion, current: string | null, target: string): "stage_not_found" | "stage_ahead" | null {
  const at = stageAt(version, target);
  if (at < 0) return "stage_not_found";
  if (at > stageAt(version, current)) return "stage_ahead";
  // Переделывать стадию владельца некому: принятое замечание никто бы не увидел.
  return version.stages[at]!.kind === "owner" ? "stage_not_found" : null;
}

const cancelLater = (cards: readonly ControlCard[]): ControlAction[] =>
  cards.map((card) => ({ kind: "cancel", task_id: card.task_id }));

/** Если предыдущая работа оппонента снята, следующий раунд создаём по явному возврату. */
function newOpinion(works: readonly ControlCard[], note: string | null): ControlAction[] {
  const prior = [...works].sort((a, b) => b.round - a.round)[0];
  if (prior === undefined || works.length >= DISPUTE_ROUNDS) return [];
  return [{ kind: "renew", of: prior.task_id, round: prior.round + 1, what: note === null ? prior.what : noted(prior.what, note) }];
}

/** Результаты следующих стадий исследования относятся к прежнему предложению. */
function rebuildLater(version: PipelineVersion, cards: readonly ControlCard[], at: number): ControlAction[] {
  const introduction = isIntroduction(version) && version.stages[at]?.key === "ex-split";
  if (!introduction && !isResearch(version)) return [];
  const all = cards.filter((card) => stageAt(version, card.stage_key) > at);
  const archives: ControlAction[] = all.filter((card) => isSuccess(card.phase as TaskPhase))
    .map((card) => ({ kind: "archive", task_id: card.task_id }));
  if (introduction) return archives;
  const works = all.filter((card) => card.kind === "work" && opponentStage(version, version.stages[stageAt(version, card.stage_key)]));
  const latest = [...works].sort((a, b) => b.round - a.round)[0];
  // Принятую карточку или стадию без карточки шаг сам пересоздаст, когда до неё дойдёт.
  const reopen = latest !== undefined && !isSuccess(latest.phase as TaskPhase) && latest.phase !== "archived"
    ? newOpinion(works, null) : [];
  return [...archives, ...reopen];
}

function controlOpinion(input: ControlInput, later: readonly ControlAction[]): ControlPlan | undefined {
  const works = input.cards.filter((card) => card.stage_key === input.target && card.kind === "work");
  if (works.filter(closedOpinion).length >= DISPUTE_ROUNDS) return { ok: false, code: "run_state_conflict" };
  if (works.some((card) => !closedOpinion(card))) return { ok: false, code: "run_state_conflict" };
  const again = newOpinion(works, input.note);
  return again.length ? { ok: true, actions: [...later, ...again] } : undefined;
}

function currentPlace(input: ControlInput, card: ControlCard): boolean {
  const plan = input.planOrigin;
  return !plan || plan.fanoutKey !== card.stage_key || card.plan_key?.startsWith(NOTE_KEY) === true
    || matchesPlanOrigin(card.planOrigin, plan, card.plan_key);
}

export function control(input: ControlInput): ControlPlan {
  const { stages } = input.version;
  const refused = targetRefusal(input.version, input.current, input.target);
  if (refused !== null) return { ok: false, code: refused };
  const at = stageAt(input.version, input.target);
  const live = input.cards.filter((card) => card.phase !== "cancelled" && card.phase !== "archived");
  const open = live.filter((card) => !isSuccess(card.phase as TaskPhase));
  const places = placesOf(live.filter((card) => currentPlace(input, card)), input.target);
  const todo = places.filter((card) => !isSuccess(card.phase as TaskPhase));
  const later = open.filter((card) => stageAt(input.version, card.stage_key) > at);
  const fresh = rebuildLater(input.version, input.cards, at);
  const actions = [...cancelLater(later), ...fresh];
  if (opponentStage(input.version, stages[at])) {
    const opinion = controlOpinion(input, actions);
    if (opinion !== undefined) return opinion;
  }
  if (todo.length > 0) return { ok: true, actions: redoOpen(input, open, todo, later, fresh) };
  // Повторять без замечания нечего: всё принято.
  if (input.note === null) return { ok: false, code: "run_state_conflict" };
  return { ok: true, actions: redoAccepted(input, stages[at]!, places, actions, input.note) };
}
