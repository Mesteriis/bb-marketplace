// Адаптер событий BB (P3C-03, ADR-0004 B5, ADR-0003 §3 п.3): реализует `EventsPort` над `bb.events` и принимает события
// в `inbox`. События — только ускорение: обработчик пишет строку `inbox` с ключом `bb:<kind>:<threadId>:<observedRev>` и
// возвращается; доменной логики и вызовов хоста здесь нет (запуски и отправки — только в адаптере потоков).
import type { PluginEvents } from "@get-bb/plugin-sdk";
import {
  adapterError, HOST_EVENT_NAMES, type EventsPort, type HostEvent, type HostEventName,
} from "../../core/ports/index.ts";
import { putInbox } from "../../core/storage/inbox.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";

/** Журнал может быть и асинхронным: отклонённое обещание гасится в `safeLog`. */
export type AdapterLog = (line: string) => unknown;

/** Строка таблицы `adapter_capability` (ADR-0004 §3): таблицу и зонд ведёт отдельная задача, здесь — только запись факта. */
export interface CapabilityRecord {
  readonly surface: string;
  readonly available: boolean;
  readonly detail: string;
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";
const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  (typeof v === "object" || typeof v === "function") && v !== null && typeof Reflect.get(v, "then") === "function";
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Перечень `PluginThreadSettledEvent` SDK 0.6.255: другое значение ключа не даёт (склейка с чужим ключом). */
const SETTLED_OUTCOMES: readonly string[] = ["completed", "failed", "cancelled", "archived", "deleted"];

interface Observed {
  readonly threadId: string;
  readonly observedRev: string;
}

function observedFromThread(payload: Readonly<Record<string, unknown>>): { id: string; updatedAt: number } | null {
  const t = payload["thread"];
  if (!isRecord(t) || !nonEmpty(t["id"]) || !isTime(t["updatedAt"])) return null;
  return { id: t["id"], updatedAt: t["updatedAt"] };
}

/** Из данных события — `threadId` и `observedRev`; `null`, если форма не та, что в SDK 0.6.255. Никогда не бросает. */
function observe(name: HostEventName, payload: unknown): Observed | null {
  if (!isRecord(payload)) return null;
  if (name === "turn.failed") {
    const attempt = payload["attemptNumber"];
    return nonEmpty(payload["threadId"]) && nonEmpty(payload["requestId"]) && typeof attempt === "number" && Number.isInteger(attempt) && attempt >= 1
      ? { threadId: payload["threadId"], observedRev: `${payload["requestId"]}:${attempt}` }
      : null;
  }
  if (name === "message.queued" || name === "message.dispatched" || name === "message.cancelled") {
    const entry = payload["entry"];
    if (!isRecord(entry) || !nonEmpty(entry["id"]) || !nonEmpty(entry["threadId"]) || !isTime(entry["updatedAt"])) return null;
    return { threadId: entry["threadId"], observedRev: `${entry["id"]}:${entry["updatedAt"]}` };
  }
  const t = observedFromThread(payload);
  if (t === null) return null;
  if (name === "interaction.pending") {
    const interaction = payload["interaction"];
    return isRecord(interaction) && nonEmpty(interaction["id"]) ? { threadId: t.id, observedRev: interaction["id"] } : null;
  }
  if (name === "experimental_thread.events") {
    return isTime(payload["sequence"]) ? { threadId: t.id, observedRev: String(payload["sequence"]) } : null;
  }
  if (name === "experimental_thread.settled") {
    const outcome = payload["outcome"];
    if (!SETTLED_OUTCOMES.includes(String(outcome))) return null;
    if (outcome === "cancelled") {
      const entry = payload["entry"];
      if (!isRecord(entry) || !nonEmpty(entry["id"]) || !isTime(entry["updatedAt"])) return null;
      return { threadId: t.id, observedRev: `cancelled:${entry["id"]}:${entry["updatedAt"]}` };
    }
    return { threadId: t.id, observedRev: `${outcome}:${t.updatedAt}` };
  }
  return { threadId: t.id, observedRev: String(t.updatedAt) };
}

/** Текст причины без исключений: значение без прототипа, бросающий `toString`, Symbol и т. п. дают запасной текст. */
export function describeError(error: unknown): string {
  try {
    return error instanceof Error ? String(error.message) : String(error);
  } catch {
    return "unprintable error";
  }
}
const reasonOf = describeError;

/** Журнал, который не бросает: сбой журнала не должен ломать ни обработчик события, ни ответ хуку. */
export function safeLog(log: AdapterLog): AdapterLog {
  return (line) => {
    try {
      const result: unknown = log(line);
      if (isThenable(result)) Promise.resolve(result).catch(() => undefined);
    } catch {
      // журнал недоступен — писать некуда
    }
  };
}

export interface EventsPortDeps {
  readonly events: Pick<PluginEvents, "on">;
  /** Часы адаптера, мс UTC. */
  readonly now: () => number;
  readonly log: AdapterLog;
}

/**
 * `EventsPort` над `bb.events`. На хосте — одна подписка на имя (отменить её хост не умеет), локальные обработчики
 * добавляются и снимаются в памяти. Исключения обработчиков и неразборчивые данные до хоста не доходят.
 */
export function createEventsPort(deps: EventsPortDeps): EventsPort {
  const log = safeLog(deps.log);
  const handlers = new Map<HostEventName, Set<(event: HostEvent) => void>>();
  const hostSubscribed = new Set<HostEventName>();

  function dispatch(name: HostEventName, payload: unknown): void {
    const observed = observe(name, payload);
    if (observed === null) {
      log(`event ${name} skipped: unreadable payload`);
      return;
    }
    const event: HostEvent = { name, threadId: observed.threadId, at: deps.now(), observedRev: observed.observedRev };
    for (const handler of [...(handlers.get(name) ?? [])]) {
      try {
        handler(event);
      } catch (error) {
        log(`event ${name} handler failed: ${reasonOf(error)}`);
      }
    }
  }

  return {
    on(name, handler) {
      if (!hostSubscribed.has(name)) {
        try {
          deps.events.on(name, (payload) => dispatch(name, payload));
        } catch (error) {
          return {
            ok: false,
            error: adapterError("AdapterUnsupported", `Хост не принял событие «${name}».`, { originalDetail: reasonOf(error) }),
          };
        }
        hostSubscribed.add(name);
      }
      const set = handlers.get(name) ?? new Set();
      set.add(handler);
      handlers.set(name, set);
      return { ok: true, value: () => void set.delete(handler) };
    },
  };
}

export interface EventIntakeDeps {
  readonly events: EventsPort;
  readonly uow: UnitOfWork;
  readonly now: () => number;
  /** Идентификатор строки `inbox` (адаптер передаёт `crypto.randomUUID`). */
  readonly newId: () => string;
  /** Запись факта «имя принято/не принято хостом» в `adapter_capability`. */
  readonly recordCapability: (record: CapabilityRecord) => void;
  readonly log: AdapterLog;
  /** Запуск сверки (P3D-01): вызывается строго после регистрации всех имён. */
  readonly startReconciliation: () => void;
}

export interface EventIntakeResult {
  readonly registered: readonly HostEventName[];
  /** Имена, которые хост не принял: пропущены, сходимость по ним даёт опрос (ADR-0004 B5). */
  readonly skipped: readonly HostEventName[];
  /** Сбои записи в `adapter_capability`: регистрация и сверка от них не зависят, но сбой не проглатывается. */
  readonly capabilityFailures: readonly { readonly surface: string; readonly error: string }[];
}

/**
 * Старт приёма событий (ADR-0003 §3 п.3): регистрирует все имена B5, затем запускает сверку. Ничего не бросает, в том числе при сбое записи в `adapter_capability` и журнала.
 * Обработчик только кладёт строку в `inbox` (дубль по `(source, source_key)` не создаёт строку) и возвращается.
 */
export function startEventIntake(deps: EventIntakeDeps): EventIntakeResult {
  const log = safeLog(deps.log);
  const registered: HostEventName[] = [];
  const skipped: HostEventName[] = [];
  const capabilityFailures: { surface: string; error: string }[] = [];
  const record = (record: CapabilityRecord): void => {
    try {
      deps.recordCapability(record);
    } catch (error) {
      const text = describeError(error);
      capabilityFailures.push({ surface: record.surface, error: text });
      log(`adapter_capability not recorded for ${record.surface}: ${text}`);
    }
  };
  for (const name of HOST_EVENT_NAMES) {
    const result = deps.events.on(name, (event) => store(deps, log, event));
    const surface = `events.${name}`;
    if (result.ok) {
      registered.push(name);
      record({ surface, available: true, detail: "registered" });
    } else {
      skipped.push(name);
      record({ surface, available: false, detail: result.error.originalDetail ?? result.error.message });
    }
  }
  try {
    deps.startReconciliation();
  } catch (error) {
    log(`reconciliation start failed: ${reasonOf(error)}`);
  }
  return { registered, skipped, capabilityFailures };
}

function store(deps: EventIntakeDeps, log: AdapterLog, event: HostEvent): void {
  const outcome = deps.uow.run((tx) =>
    putInbox(tx, {
      id: deps.newId(),
      source: "bb",
      sourceKey: `bb:${event.name}:${event.threadId}:${event.observedRev}`,
      payload: { kind: event.name, threadId: event.threadId, observedRev: event.observedRev },
      receivedTs: deps.now(),
    }),
  );
  if (!outcome.ok) log(`event ${event.name} not stored: ${outcome.error.reason ?? outcome.error.code}`);
}
