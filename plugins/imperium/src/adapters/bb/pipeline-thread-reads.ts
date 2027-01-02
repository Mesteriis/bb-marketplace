// К8 (T1575): чтения тредов для надзора конвейера. Только чтения; несостоявшееся чтение о треде ничего не говорит.
import { ZodError } from "zod";
import { advanceUsage, UsageInteger, type UsageSnapshot } from "../../core/context/measure/usage.ts";
import { usageEvent, USAGE_TYPES } from "./pipeline-usage-event.ts";
import type { SeatObservation } from "../../core/domain/attempt-seat.ts";
import type { ThreadSnapshot } from "../../core/ports/threads.ts";
import type { ThreadTurn } from "../../core/orchestration/pipeline/types.ts";
import type { PreviousSeat } from "../../core/orchestration/stop/previous.ts";
import type { ThreadSeen, WatchPorts } from "../../core/orchestration/pipeline/watch.ts";
import { classifyHostError, eventFromHost } from "./dto-mapping.ts";
import { buildMessageMarker } from "../../core/orchestration/dispatcher/message-marker.ts";
import { hasOutstandingInteraction } from "./executor-attention.ts";
import { queuedFromPlugin } from "./queued-messages.ts";
import type { TransportsContext } from "./imperium-start.ts";
import { archivedSeat, backgroundWork, cutByRestart, currentFailure, lastAgentText, lastEventAt, listInteractions } from "./threads.ts";

const HOST_MS = 30_000;

const STATUSES: Readonly<Record<string, ThreadSeen["status"]>> = {
  idle: "idle", error: "failed", active: "busy", starting: "busy", pending: "busy", stopping: "stopping",
};

type Sdk = TransportsContext["bb"]["sdk"];
type Thread = Awaited<ReturnType<Sdk["threads"]["get"]>>;

/** Ход кончен, но фоновая команда или субагент ещё работают — это не простой. */
async function backgroundStatus(sdk: Sdk, thread: Thread, signal: AbortSignal): Promise<boolean | undefined> {
  if (thread.activeBackgroundAgentCount > 0) return true;
  if (thread.environmentId == null) return false;
  // Простой подтверждает только успешно прочитанное отсутствие фоновой работы.
  return backgroundWork(sdk, thread.environmentId, thread.id, signal, true, thread.archivedAt != null).catch(() => undefined);
}

const stillWorking = async (sdk: Sdk, thread: Thread, signal: AbortSignal): Promise<boolean> =>
  (await backgroundStatus(sdk, thread, signal)) !== false;

const gone = (why: string, deleted?: true): ThreadSeen => ({ status: "gone", gone: why, asking: false, ...(deleted ? { deleted } : {}) });

const lost = (error: unknown): boolean => classifyHostError(error, { mutating: false, op: "thread" }).reason === "thread_not_found";

const placed = ({ environmentId }: Thread): Pick<ThreadSeen, "environmentId"> => (environmentId ? { environmentId } : {});

/** Владелец вправе удалить или убрать в архив любой тред: тогда работы в нём нет, что бы ни говорил статус. */
function removed({ deletedAt, archivedAt }: Thread): ThreadSeen | undefined {
  if (deletedAt != null) return gone("Тред удалён", true);
  return archivedAt != null ? gone("Тред в архиве") : undefined;
}

/** Состояния, в которых сообщение в очереди означает, что ход ещё не начат. */
const NOT_TURNING: ReadonlySet<string> = new Set(["idle", "pending", "starting", "error"]);

/**
 * Сообщение треда держит очередь BB (лимит подтредов Pepel и подобное): хода нет, и это не молчание, сколько бы ни ждал.
 * Очередь не прочиталась при ненулевом счётчике — считается, что держит: напоминать вслепую нельзя.
 */
async function queuedUp(sdk: Sdk, thread: Thread, signal?: AbortSignal, ignorePluginId?: string): Promise<boolean> {
  if (!NOT_TURNING.has(thread.status) || !thread.queuedMessageCount) return false;
  return sdk.threads.queue.list({ threadId: thread.id, ...(signal === undefined ? {} : { signal }) })
    .then((rows) => rows.some((row) => row.state !== "failed_exhausted" && !queuedFromPlugin(row, ignorePluginId)), () => true);
}

/** Чем сорвался тред: категория ошибки провайдера и прерывание перезапуском BB; не прочиталось — не названо. */
async function broke(sdk: Sdk, threadId: string, signal: AbortSignal): Promise<Pick<ThreadSeen, "failure" | "retryAt" | "restarted">> {
  const failure = await currentFailure(sdk, threadId, signal).catch(() => ({}));
  const restarted = await cutByRestart(sdk, threadId, signal).catch(() => false);
  return { ...failure, ...(restarted ? { restarted } : {}) };
}

/** Статус, запросы, время последнего события и категория сбоя живого треда; неизвестный статус о нём не говорит. */
async function liveSeen(sdk: Sdk, thread: Thread, signal: AbortSignal): Promise<ThreadSeen | undefined> {
  const status = STATUSES[thread.status];
  // Запросы не прочитаны — ждёт ли тред ответа, неизвестно; статус от этого не пропадает.
  const asking = await listInteractions(sdk, thread.id, signal).then(hasOutstandingInteraction, () => undefined);
  if (status === undefined) return undefined;
  const at = await lastEventAt(sdk, thread.id, signal).catch(() => undefined);
  const queued = await queuedUp(sdk, thread, signal);
  const held = status === "idle" ? await stillWorking(sdk, thread, signal)
    : status === "failed" && (queued || await stillWorking(sdk, thread, signal));
  const current = held ? "busy" : status;
  return {
    status: current, asking, ...placed(thread), ...(queued ? { queued: true } : {}),
    ...(at === undefined ? {} : { lastEventAt: at }), ...(current === "failed" ? await broke(sdk, thread.id, signal) : {}),
  };
}

async function reminderDeliveredAt(sdk: Sdk, threadId: string, outboxId: string): Promise<number | undefined> {
  const marker = buildMessageMarker(outboxId);
  const signal = AbortSignal.timeout(HOST_MS);
  let afterSeq = 0;
  for (;;) {
    const rows = await sdk.threads.events.list({ threadId, types: ["client/turn/requested"], afterSeq, limit: 100, signal });
    const found = rows.map(eventFromHost).find((event) => event.text?.includes(marker));
    if (found !== undefined) return found.at;
    const last = rows.at(-1)?.seq;
    if (rows.length < 100 || last === undefined || last <= afterSeq) return undefined;
    afterSeq = last;
  }
}

export function threadWatchReads(bb: TransportsContext["bb"]): Pick<WatchPorts, "thread" | "lastText" | "reminderDeliveredAt"> {
  return {
    reminderDeliveredAt: (id, outboxId) => reminderDeliveredAt(bb.sdk, id, outboxId).catch(() => undefined),
    async thread(threadId) {
      try {
        const signal = AbortSignal.timeout(HOST_MS);
        const thread = await bb.sdk.threads.get({ threadId, signal });
        const absent = removed(thread);
        return absent === undefined ? await liveSeen(bb.sdk, thread, signal) : { ...absent, ...placed(thread) };
      } catch (error) {
        return lost(error) ? gone("Тред удалён", true) : undefined;
      }
    },
    async lastText(threadId) {
      try {
        return await lastAgentText(bb.sdk, threadId, AbortSignal.timeout(HOST_MS));
      } catch {
        return undefined;
      }
    },
  };
}

/** Тред удалён или в архиве; `undefined` — прочитать не удалось. */
export const threadRemoved = (bb: TransportsContext["bb"]) => async (threadId: string): Promise<boolean | undefined> => {
  try {
    return removed(await bb.sdk.threads.get({ threadId, signal: AbortSignal.timeout(HOST_MS) })) !== undefined;
  } catch (error) {
    return lost(error) ? true : undefined;
  }
};

type ReadSeat = { readonly seat: SeatObservation; readonly previous: PreviousSeat };
const seatIs = (seat: SeatObservation): ReadSeat => ({ seat, previous: seat });

/** Место держим и при неизвестном фоне, а при повторном пуске называем причину. */
async function seatOf(sdk: Sdk, thread: Thread, queued: boolean, signal: AbortSignal): Promise<ReadSeat> {
  if (thread.deletedAt != null) return seatIs("gone");
  if (thread.status === "stopping") return { seat: "busy", previous: "stopping" };
  if (queued || (thread.status !== "idle" && thread.status !== "error")) return seatIs("busy");
  const background = await backgroundStatus(sdk, thread, signal);
  if (background === undefined) return { seat: "busy", previous: "unknown" };
  if (background) return { seat: "busy", previous: "background" };
  return seatIs(thread.status === "idle" ? "idle" : "failed");
}

/** Для фиксации сохраняем исходное правило: status и очередь при idle, независимо от архива и места. */
async function turnOf(sdk: Sdk, threadId: string, previousPluginId?: string): Promise<ThreadTurn & ReadSeat> {
  try {
    const thread = await sdk.threads.get({ threadId });
    const signal = AbortSignal.timeout(HOST_MS);
    const ended = thread.status === "idle" || thread.status === "error";
    // Игнорируем остаток собственной очереди только у простаивающего прежнего треда перед перепуском.
    const ignored = thread.status === "idle" ? previousPluginId : undefined;
    const queued = ended && await queuedUp(sdk, thread, signal, ignored).catch(() => true);
    const active = thread.status !== "error" && (!ended || queued);
    return { active, ...await seatOf(sdk, thread, queued, signal) };
  } catch (error) {
    return lost(error) ? { active: false, ...seatIs("gone") } : { active: true, ...seatIs("unknown") };
  }
}

export const turnStates = (bb: TransportsContext["bb"]) => async (threadIds: readonly string[]): Promise<ReadonlyMap<string, ThreadTurn>> =>
  new Map(await Promise.all(threadIds.map(async (id) => {
    const { active, seat } = await turnOf(bb.sdk, id);
    return [id, { active, seat }] as const;
  })));

/** Простой без события конца хода возможен до запуска первого поручения. */
export const liveTurnEnded = (bb: TransportsContext["bb"]) => (threadId: string): Promise<boolean> =>
  bb.sdk.threads.events.list({ threadId, types: ["turn/completed"], limit: 1, signal: AbortSignal.timeout(HOST_MS) })
    .then(rows => rows.some(row => row.type === "turn/completed"), () => false);

export const previousSeat = (bb: Pick<TransportsContext["bb"], "sdk" | "pluginId">) => async ({ id, archivedAt }: ThreadSnapshot): Promise<PreviousSeat> => {
  const { previous } = await turnOf(bb.sdk, id, bb.pluginId);
  if (previous !== "unknown" || archivedAt === null) return previous;
  return archivedSeat(bb.sdk, id, AbortSignal.timeout(HOST_MS)).catch(() => "unknown");
};

type UsageJournal = { threads: { events: Pick<Sdk["threads"]["events"], "list"> } };
type UsageRow = Awaited<ReturnType<UsageJournal["threads"]["events"]["list"]>>[number];

function applyUsageRow(state: UsageSnapshot, row: UsageRow, provider: string, seq: number, at: number | null): UsageSnapshot {
  if (at === null) return { ...advanceUsage(state, { seq, at: state.at ?? 0, kind: "invalid_reading" }), at: state.at };
  const mark = { seq, at };
  try {
    return advanceUsage(state, usageEvent(row, provider, mark));
  } catch (error) {
    // Идентификатор и позиция уже проверены. Порча показания не мешает дочитать следующие события.
    if (!(error instanceof ZodError)) throw error;
    return advanceUsage(state, { ...mark, kind: "invalid_reading" });
  }
}

function usagePage(rows: readonly UsageRow[], state: UsageSnapshot, cursor: number, provider: string, through: number | undefined) {
  let last = cursor;
  let next = state;
  let laterTokens = false;
  for (const row of rows) {
    const seq = UsageInteger.parse(row.seq);
    if (row.threadId !== state.threadId) throw new Error("Событие расхода из другого треда.");
    if (seq <= cursor || seq === last) continue;
    if (seq < last) throw new Error("Нарушен порядок событий расхода.");
    last = seq;
    const at = UsageInteger.safeParse(row.createdAt);
    if (at.success && through !== undefined && at.data > through) {
      laterTokens ||= row.type === "thread/tokenUsage/updated";
    } else {
      next = applyUsageRow(next, row, provider, seq, at.success ? at.data : null);
    }
  }
  return { next, last, laterTokens };
}

/** Ничего не сохраняет до конца чтения: оборванная страница будет запрошена снова. */
export async function readThreadUsage(
  sdk: UsageJournal, provider: string, previous: UsageSnapshot, signal: AbortSignal, through?: number,
): Promise<UsageSnapshot> {
  const threadId = previous.threadId;
  let next = previous;
  let afterSeq = previous.cursor;
  let laterTokens = false;
  for (;;) {
    signal.throwIfAborted();
    const rows = await sdk.threads.events.list({ threadId, types: USAGE_TYPES, afterSeq, order: "asc", limit: 100, signal });
    signal.throwIfAborted();
    const page = usagePage(rows, next, afterSeq, provider, through);
    next = page.next;
    laterTokens ||= page.laterTokens;
    if (rows.length < 100) break;
    if (page.last === afterSeq) throw new Error("Курсор чтения расхода не продвинулся.");
    afterSeq = page.last;
  }
  if (laterTokens && next.tokens === null && !next.gaps.includes("missing")) return { ...next, gaps: [...next.gaps, "missing"] };
  return next;
}
