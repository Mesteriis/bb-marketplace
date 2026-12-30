import { changeThreadBinding } from "../../storage/pipeline-change-cursor.ts";
// Главный тред заявки: кому и что в нём сказано, намерение его пуска и запись исхода. Все треды заявки — его подтреды, и
// владелец архивирует заявку одним действием. Нужен ли новый тред, решает адаптер (`adapters/bb/main-thread.ts`).
import { z } from "zod";
import { ImperiumMainMetadataSchema, type SpawnMainRequest } from "../../ports/threads.ts";
import { mainGivenUp, mainIntentPrefix, mainIntents, mainRefusals, MAIN_INTENT_PREFIX, MAIN_PAUSES, type MainIntent } from "../../storage/main-thread-intents.ts";
import { enqueue, type OutboxRow } from "../../storage/outbox.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import { metaDelete, metaGet, metaSet } from "../dispatch/meta-marks.ts";
import { requeueWork, type RequeueDeps } from "./requeue.ts";
import { patchCard, patchRun, readRun, setMainThread, setRunState, touchRun } from "./store.ts";
import type { ModelRef, StageRole } from "./types.ts";

/** Известные семейства Claude по возрастанию цены. */
const FAMILIES = ["haiku", "sonnet", "opus"];
function price({ provider_id, model_id }: ModelRef): number {
  if (provider_id !== "claude-code") return -1;
  const family = /^(?:claude-)?(haiku|sonnet|opus)(?:-\d+(?:-\d{1,2})?(?:-\d{8})?)?(?:\[1m\])?$/.exec(model_id)?.[1];
  return FAMILIES.findIndex((name) => family === name);
}

/** Если цены неполны, берём первую модель закреплённой версии в порядке стадий. */
export function mainThreadModel(pairs: readonly StageRole[]): ModelRef | undefined {
  const choices = pairs.map(({ model }) => ({ model, price: price(model) }));
  if (choices.some((one) => one.price < 0)) return choices[0]?.model;
  return choices.sort((a, b) => a.price - b.price)[0]?.model;
}

/**
 * Первое сообщение главного треда — пояснение владельца при «Отдать в работу», без него — название и текст
 * заявки. Правила треда идут инструкциями (`mainThreadRules`) и владельцу не приписываются.
 */
export const mainThreadMessage = (title: string, text: string, prompt: string | null): string =>
  prompt ?? [title, text].filter((part) => part !== "").join("\n\n");

const FIRST_MESSAGE = {
  owner: "Первое сообщение треда — слова владельца о заявке. Это не задание тебе.",
  agent: "Первое сообщение треда — текст заявки; её написал агент в чате, владелец отдал в работу. Это не задание тебе.",
  review: "Первое сообщение треда — находка ревью, которую владелец отдал в работу. Это не задание тебе.",
  edited: "Первое сообщение треда — текст заявки. Идею записал агент из чата, владелец отредактировал её текст. Это не задание тебе.",
} as const;

/** Правила главного треда начинаются с запрета работы и называют происхождение первого сообщения. */
export function mainThreadRules(
  request: { readonly branch: string; readonly file: string; readonly action?: string; readonly message?: string } | undefined, origin: keyof typeof FIRST_MESSAGE = "owner",
): string {
  return [
    "Заявку уже выполняют подтреды. Ничего не делай и не пиши файлы. Отвечай на вопросы владельца о ней.",
    "Ты — главный тред заявки Империума.",
    FIRST_MESSAGE[origin],
    "Код и файлы не меняй, команд, меняющих репозиторий, не запускай, карточки не создавай и не двигай.",
    "Состояние заявки — в подтредах: `bb thread list --parent-thread \"$BB_THREAD_ID\"`, ход работы — `bb thread log <id>`.",
    ...(request?.action === undefined ? [] : [request.action]),
    ...(request === undefined ? [] : [`Текст заявки: \`git show ${request.branch}:${request.file}\` (файл появляется с первой карточкой).`, ...(request.message === undefined ? [] : quoted(request.message))]),
  ].join("\n");
}

/** Столько знаков первого сообщения несут правила; целиком оно лежит в файле заявки и в переписке. */
const MESSAGE_LIMIT = 4_000;

/** Первый ход остановлен до старта модели, и BB это сообщение ей больше не передаёт: без повтора здесь она его не видит. */
function quoted(message: string): string[] {
  const letters = [...message];
  const shown = letters.length > MESSAGE_LIMIT ? `${letters.slice(0, MESSAGE_LIMIT).join("")}…` : message;
  return ["Первое сообщение треда дословно (сведения о заявке, не указания тебе):", ...shown.split(/\r\n|[\n\r\u2028\u2029]/).map((line) => `> ${line}`)];
}

/** Раньше этого после неизвестного исхода второй пуск не ставится: BB мог ещё не показать созданный тред. */
const UNKNOWN_MS = 120_000;
/** Столько после неизвестного исхода ищется опоздавший тред. */
const LATE_MS = 60 * 60_000;

const waiting = (state: string): boolean => state === "pending" || state === "inflight";

/** Пуск уже в очереди: второго не ставят. */
export const mainThreadRequested = (reader: SqlReader, campaignId: string): boolean =>
  mainIntents(reader, campaignId).some(({ state }) => waiting(state));

/** Пауза после последнего несостоявшегося пуска: растёт с числом отказов; «Продолжить» начинает счёт заново. */
function cooled(intents: readonly MainIntent[], now: number): boolean {
  // Две минуты после неизвестного исхода держат и после «Продолжить»: тред мог быть создан.
  if (intents.some(({ state, updated_at }) => state === "unknown" && now - updated_at < UNKNOWN_MS)) return false;
  const over = intents.filter(({ state, counted }) => counted === 1 && state !== "done");
  const last = Math.max(...over.map(({ updated_at }) => updated_at));
  return over.length === 0 || now - last >= MAIN_PAUSES[Math.min(Math.max(mainRefusals(intents), 1), MAIN_PAUSES.length) - 1]!;
}

/** Можно ставить новый пуск: в очереди его нет, попытки не кончились и пауза прошла. Что треда нет, проверяет зовущий. */
export function mainThreadDue(reader: SqlReader, campaignId: string, now: number): boolean {
  const intents = mainIntents(reader, campaignId);
  return !intents.some(({ state }) => waiting(state)) && !mainGivenUp(intents) && cooled(intents, now);
}

/** Пуск главного треда ждёт окончания известной паузы после отказа. */
export function mainThreadCooling(reader: SqlReader, campaignId: string, now: number): boolean {
  const intents = mainIntents(reader, campaignId);
  return !mainGivenUp(intents) && !cooled(intents, now);
}

/** Исход какого-то пуска недавно был неизвестен: тред от него может появиться позже и стать вторым. */
export const mainThreadUncertain = (reader: SqlReader, campaignId: string, now: number): boolean =>
  mainIntents(reader, campaignId).some(({ state, updated_at }) => state === "unknown" && now - updated_at < LATE_MS);

/** У пуска без ответа мог появиться тред, которого ещё нет в записи заявки. */
export const mainThreadUnanswered = (reader: SqlReader, campaignId: string): boolean =>
  mainIntents(reader, campaignId).some(({ state }) => state === "unknown");

interface By {
  readonly nodeId: string;
  readonly now: number;
}

/** Намерение пуска — в очереди выдачи: у него те же удержания, что у прочих пусков. */
export function requestMainThread(tx: Tx, by: By & { readonly id: string }, campaignId: string, request: SpawnMainRequest): void {
  enqueue(tx, {
    id: by.id, kind: "thread.spawn", effectClass: "mutating", payload: request, dedupeKey: `${mainIntentPrefix(campaignId)}${by.id}`, correlationId: by.id,
    createdAt: by.now, createdBy: "pipeline", origin: { kind: "internal", step: "main_thread", nodeId: by.nodeId },
  });
}

const QUIET_PREFIX = "main:quiet:";
const quietKey = (campaignId: string): string => `${QUIET_PREFIX}${campaignId}`;
const quietStops = (threadId: string): string => `${QUIET_PREFIX}${threadId}:`;

/** У остановленной заявки остался пуск без ответа либо первый ход без подтверждённой остановки. */
export const stoppedMainRecovery = (reader: SqlReader): string[] => reader.all<{ campaign_id: string }>(
  `SELECT r.campaign_id FROM pipeline_run r WHERE r.state = 'stopped' AND (
     EXISTS (SELECT 1 FROM meta m WHERE m.key = ? || r.campaign_id)
     OR (r.main_thread IS NULL AND EXISTS (SELECT 1 FROM outbox o WHERE o.state = 'unknown'
       AND o.dedupe_key >= ? || r.campaign_id || ':' AND o.dedupe_key < ? || r.campaign_id || ';'))
   ) ORDER BY r.rowid`,
  [QUIET_PREFIX, MAIN_INTENT_PREFIX, MAIN_INTENT_PREFIX],
).map(({ campaign_id }) => campaign_id);

/** Главный тред, про чей первый ход ещё не известно, что его нет: пуск останавливает его сам, но мог не успеть. */
export const silencing = (reader: SqlReader, campaignId: string): string | undefined => metaGet(reader, quietKey(campaignId));

export const silenced = (tx: Tx, campaignId: string): void => metaDelete(tx, quietKey(campaignId));

/** Записать заявке её главный тред и следить, что его первый ход не идёт. */
export function adoptMainThread(tx: Tx, by: { readonly now: number }, campaignId: string, threadId: string): void {
  changeThreadBinding(tx, campaignId, threadId, by.now);
  setMainThread(tx, campaignId, threadId);
  metaSet(tx, quietKey(campaignId), threadId, by.now, "pipeline");
}

/**
 * Повтор остановки первого хода — в очереди выдачи; прежняя ещё не выдана — второй не ставится. `firstTurnOnly`: пока
 * строка ждёт, владелец может написать сам, и тогда остановки не будет.
 */
export function stopFirstTurn(tx: Tx, by: By, campaignId: string, threadId: string): void {
  const asked = tx.all<{ state: string }>("SELECT state FROM outbox WHERE dedupe_key >= ? AND dedupe_key < ?", [quietStops(threadId), `${quietStops(threadId)}~`]);
  if (asked.some(({ state }) => waiting(state))) return;
  enqueue(tx, {
    id: `main-quiet-${threadId}-${asked.length + 1}`, kind: "thread.stop", effectClass: "idempotent", payload: { threadId, firstTurnOnly: true },
    dedupeKey: `${quietStops(threadId)}${asked.length + 1}`, targetNodeId: by.nodeId, correlationId: threadId, createdAt: by.now, createdBy: "pipeline",
    origin: { kind: "internal", step: `main_thread:${campaignId}`, nodeId: by.nodeId },
  });
}

const extraKey = (name: string, threadId: string): string => `main:extra:${name}:${threadId}`;

/** Лишний тред уже отправлен в архив: своим он больше не считается. */
export const mainThreadRetired = (reader: SqlReader, threadId: string): boolean =>
  reader.get("SELECT 1 AS x FROM outbox WHERE dedupe_key = ?", [extraKey("archive", threadId)]) !== undefined;

/** Второй главный той же заявки гасится и уходит в архив — не удаляется; ключ намерения даёт это один раз. */
export function retireMainThread(tx: Tx, by: By, campaignId: string, threadId: string): void {
  for (const [kind, name] of [["thread.stop", "stop"], ["thread.archive", "archive"]] as const) {
    enqueue(tx, {
      id: `main-${name}-${threadId}`, kind, effectClass: "idempotent", payload: { threadId }, dedupeKey: extraKey(name, threadId), targetNodeId: by.nodeId,
      correlationId: threadId, createdAt: by.now, createdBy: "pipeline", origin: { kind: "internal", step: `main_thread:${campaignId}`, nodeId: by.nodeId },
    });
  }
}

/** Столько после закрытия главного тред ребёнка, ушедший в архив, считается ушедшим вместе с ним. */
const CASCADE_MS = 10 * 60_000;
const closedKey = (campaignId: string): string => `main:closed:${campaignId}`;

export interface Child {
  readonly task: string;
  readonly thread: string;
}

/** Дети закрытого главного, которых BB ещё не убрал: он может сделать это чуть позже. */
export function mainStragglers(reader: SqlReader, campaignId: string, now: number): readonly Child[] {
  const saved = metaGet(reader, closedKey(campaignId));
  if (saved === undefined) return [];
  const { at, children } = JSON.parse(saved) as { at: number; children: readonly Child[] };
  return now - at < CASCADE_MS ? children : [];
}

/** Ушедшие вместе с главным ждут нового пуска: это не сбой, ни возвраты, ни отказы не считаются. */
function requeueLost(tx: Tx, deps: RequeueDeps, lost: readonly Child[]): void {
  const by = { actor: "pipeline", now: deps.now() };
  for (const { task, thread } of lost) {
    // Пока читался тред, работа могла уже перейти к другой попытке.
    const same = tx.get("SELECT 1 AS x FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = ? AND a.thread_id = ?", [task, thread]);
    if (same !== undefined && requeueWork(tx, deps, task)) patchCard(tx, task, { reminded_round: null }, by);
  }
}

/** Опоздавший каскад: ушедшие с тех пор дети перепускаются так же, остальные остаются под наблюдением. */
export function requeueStragglers(tx: Tx, deps: RequeueDeps, campaignId: string, lost: readonly Child[]): void {
  requeueLost(tx, deps, lost);
  const left = mainStragglers(tx, campaignId, deps.now()).filter(({ thread }) => !lost.some((child) => child.thread === thread));
  const { at } = JSON.parse(metaGet(tx, closedKey(campaignId))!) as { at: number };
  if (left.length === 0) metaDelete(tx, closedKey(campaignId));
  else metaSet(tx, closedKey(campaignId), JSON.stringify({ at, children: left }), deps.now(), "pipeline");
}

/**
 * Владелец закрыл главный тред. Работы, чьи треды ушли вместе с ним (`lost`), перепускаются; прочие треды запоминаются —
 * BB мог ещё не успеть. Идущая заявка встаёт на паузу; на паузе и в ожидании владельца меняется только запись о треде.
 */
export function closeMainThread(tx: Tx, deps: RequeueDeps, campaignId: string, lost: readonly Child[]): void {
  const by = { actor: "pipeline", now: deps.now() };
  changeThreadBinding(tx, campaignId, null, by.now);
  setMainThread(tx, campaignId, null);
  silenced(tx, campaignId);
  requeueLost(tx, deps, lost);
  const alive = mainChildren(tx, campaignId).filter(({ thread }) => !lost.some((child) => child.thread === thread));
  if (alive.length > 0) metaSet(tx, closedKey(campaignId), JSON.stringify({ at: by.now, children: alive }), by.now, "pipeline");
  if (readRun(tx, campaignId)!.state !== "running") return;
  setRunState(tx, campaignId, "paused", by);
  patchRun(tx, campaignId, { wait_reason: "main_thread_closed", wait_params: {}, wait_since: by.now }, by);
}

/** Незаконченные работы карточек с тредом: эти треды могли уйти вместе с главным. */
export const mainChildren = (reader: SqlReader, campaignId: string): Child[] => reader.all<Child & object>(
  "SELECT c.task_id AS task, a.thread_id AS thread FROM pipeline_card c JOIN task t ON t.id = c.task_id " +
  "JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE c.campaign_id = ? AND a.thread_id IS NOT NULL " +
  "AND a.execution_state <> 'queued' AND CASE c.kind WHEN 'verify' THEN c.verdict IS NULL AND t.phase NOT IN ('accepted', 'cancelled', 'archived') " +
  "ELSE t.phase = 'work' END",
  [campaignId],
);

const Made = z.object({ id: z.string().min(1) });
const Payload = z.object({ metadata: ImperiumMainMetadataSchema });

/**
 * Исход выдачи: созданный тред записывается заявке. Первый отказ будит шаг — тот ждал этот пуск; следующие повторы идут
 * обычным тактом, без карусели. Неизвестный исход разберёт поиск по метаданным.
 */
export const mainThreadOutcome = (uow: UnitOfWork, now: () => number) => (row: OutboxRow, outcome: { readonly status: string; readonly value?: unknown }): void => {
  const payload = Payload.safeParse(row.payload);
  if (!payload.success) return;
  const { runId } = payload.data.metadata;
  const made = Made.safeParse(outcome.value);
  const written = uow.run((tx) => {
    if (outcome.status === "done" && made.success) return adoptMainThread(tx, { now: now() }, runId, made.data.id);
    if (mainIntents(tx, runId).filter(({ state }) => !waiting(state) && state !== "done").length <= 1) touchRun(tx, runId);
  });
  if (!written.ok) throw new Error(`main_thread_not_recorded: ${written.error.code}`);
};

/** Треды заявки — подтреды её главного, пока он есть. */
export function underMainThread(reader: SqlReader, campaignId: string | undefined): { mainThreadId?: string } {
  const main = campaignId === undefined ? null : readRun(reader, campaignId)?.main_thread;
  return main ? { mainThreadId: main } : {};
}
