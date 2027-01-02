// Адаптер событий BB (P3C-03, ADR-0004 B5, ADR-0003 §3 п.3): реализует `EventsPort` над `bb.events` и принимает события
// в `inbox`. События — только ускорение: обработчик пишет строку `inbox` с ключом `bb:<kind>:<threadId>:<observedRev>` и
// возвращается; доменной логики и вызовов хоста здесь нет (запуски и отправки — только в адаптере потоков).
import type { PluginEvents } from "@get-bb/plugin-sdk";
import {
  adapterError, HOST_EVENT_NAMES, type CapabilityRow, type EventsPort, type HostEvent, type HostEventName,
} from "../../core/ports/index.ts";
import { putInbox } from "../../core/storage/inbox.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createSanitizer } from "../../core/context/sanitizer.ts";

/** Журнал может быть и асинхронным: отклонённое обещание гасится в `safeLog`. */
export type AdapterLog = (line: string) => unknown;

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";
const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  (typeof v === "object" || typeof v === "function") && v !== null && typeof Reflect.get(v, "then") === "function";
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Перечень `PluginThreadSettledEvent` SDK 0.6.255: другое значение ключа не даёт (склейка с чужим ключом). */
const SETTLED_OUTCOMES: readonly string[] = ["completed", "failed", "cancelled", "archived", "deleted"];

interface Observed {
  readonly createdByPlugin?: string;
  readonly threadId: string;
  readonly observedRev: string;
  readonly dispatchedByPlugin?: string;
  /** Строка журнала, если ключ построен по запасному правилу. */
  readonly note?: string;
}

function observedFromThread(payload: Readonly<Record<string, unknown>>): ThreadRef | null {
  const t = payload["thread"];
  if (!isRecord(t) || !nonEmpty(t["id"]) || !isTime(t["updatedAt"])) return null;
  const origin = t["originPluginId"];
  return { id: t["id"], updatedAt: t["updatedAt"], ...(nonEmpty(origin) ? { origin } : {}) };
}

/** Из данных события — `threadId` и `observedRev`; `null`, если форма не та, что в SDK 0.6.255. Никогда не бросает (T257 G-1). */
function observe(name: HostEventName, payload: unknown): Observed | null {
  try {
    return observeUnsafe(name, payload);
  } catch {
    return null; // геттер, бросающий `toString`, значение без прототипа и т. п.
  }
}

/** `e(s)` (contracts.md C-PORTS-1 1.1, T419 R-02): `\` → `\\`, затем `:` → `\:`; для обычных идентификаторов ключ не меняется. */
const escapeKeyPart = (s: string): string => s.replace(/\\/g, "\\\\").replace(/:/g, "\\:");

/** Номер попытки: целое ≥ 0 в десятичной записи без знака, пробелов и ведущих нулей (кроме `0`). */
const isAttemptNumber = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && !Object.is(v, -0) && v >= 0 && /^(0|[1-9][0-9]*)$/.test(String(v));

type Rec = Readonly<Record<string, unknown>>;
type ThreadRef = { id: string; updatedAt: number; origin?: string };

function observeTurnFailed(payload: Rec): Observed | null {
  const attempt = payload["attemptNumber"];
  if (!nonEmpty(payload["threadId"]) || !nonEmpty(payload["requestId"])) return null;
  const request = escapeKeyPart(payload["requestId"]);
  // T257 G-2, T419 R-02: основной ключ содержит неэкранированное «:» перед номером, запасной `<e(requestId)>` — никогда.
  return isAttemptNumber(attempt)
    ? { threadId: payload["threadId"], observedRev: `${request}:${attempt}` }
    : { threadId: payload["threadId"], observedRev: request, note: "attemptNumber missing" };
}

function observeMessage(name: HostEventName, payload: Rec): Observed | null {
  const entry = payload["entry"];
  if (!isRecord(entry) || !nonEmpty(entry["id"]) || !nonEmpty(entry["threadId"]) || !isTime(entry["updatedAt"])) return null;
  const origin = entry["originPluginId"];
  const ownsDispatch = name === "message.dispatched" && entry["origin"] === "plugin" && nonEmpty(origin);
  return {
    threadId: entry["threadId"], observedRev: `${escapeKeyPart(entry["id"])}:${entry["updatedAt"]}`,
    ...(ownsDispatch ? { dispatchedByPlugin: origin } : {}),
  };
}

function observeSettled(payload: Rec, t: ThreadRef): Observed | null {
  const outcome = payload["outcome"];
  if (typeof outcome !== "string" || !SETTLED_OUTCOMES.includes(outcome)) return null;
  if (outcome !== "cancelled") return { threadId: t.id, observedRev: `${outcome}:${t.updatedAt}` };
  const entry = payload["entry"];
  if (!isRecord(entry) || !nonEmpty(entry["id"]) || !isTime(entry["updatedAt"])) return null;
  return { threadId: t.id, observedRev: `cancelled:${escapeKeyPart(entry["id"])}:${entry["updatedAt"]}` };
}

function observeThreadScoped(name: HostEventName, payload: Rec, t: ThreadRef): Observed | null {
  if (name === "interaction.pending") {
    const interaction = payload["interaction"];
    return isRecord(interaction) && nonEmpty(interaction["id"]) ? { threadId: t.id, observedRev: interaction["id"] } : null;
  }
  if (name === "experimental_thread.events") {
    return isTime(payload["sequence"]) ? { threadId: t.id, observedRev: String(payload["sequence"]) } : null;
  }
  if (name === "experimental_thread.settled") return observeSettled(payload, t);
  return { threadId: t.id, observedRev: String(t.updatedAt),
    ...(name === "thread.created" && t.origin !== undefined ? { createdByPlugin: t.origin } : {}) };
}

function observeUnsafe(name: HostEventName, payload: unknown): Observed | null {
  if (!isRecord(payload)) return null;
  if (name === "turn.failed") return observeTurnFailed(payload);
  if (name === "message.queued" || name === "message.dispatched" || name === "message.cancelled") return observeMessage(name, payload);
  const t = observedFromThread(payload);
  return t === null ? null : observeThreadScoped(name, payload, t);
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

/** Очистка записи диагностики (P7-08b). Без списка значений — только форма секретов и имена полей. */
export type LogClean = <T>(value: T) => T;
const byShape: LogClean = createSanitizer(() => null).record;

/** Часть строки журнала: объект — очищенным по именам полей, у ошибки — только сообщение. */
function rendered(part: unknown, clean: LogClean): string {
  if (typeof part === "string") return part;
  if (part instanceof Error) return describeError(part);
  return JSON.stringify(clean(part)) ?? String(part);
}

/**
 * Журнал, который не бросает: сбой журнала не должен ломать ни обработчик события, ни ответ хуку. Всё выдаваемое очищено
 * (P7-08b); журнал хоста берут только через эту обёртку.
 */
export function safeLog(log: AdapterLog, clean: LogClean = byShape): (...parts: unknown[]) => void {
  return (...parts) => {
    try {
      const result: unknown = log(clean(parts.map((part) => rendered(part, clean)).join(" ")));
      if (isThenable(result)) Promise.resolve(result).catch(() => undefined);
    } catch {
      // журнал недоступен — писать некуда
    }
  };
}

/** Журнал хоста для проводки: все уровни — через `safeLog`. */
export function cleanLog(log: { error(message: string): void; warn(message: string): void; info?(message: string): void }, clean?: LogClean) {
  return { error: safeLog((line) => log.error(line), clean), warn: safeLog((line) => log.warn(line), clean), info: safeLog((line) => log.info?.(line), clean) };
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
    if (observed.note !== undefined) log(`event ${name}: ${observed.note}`);
    let at: number;
    try {
      at = deps.now();
    } catch (error) {
      log(`event ${name} skipped: clock failed: ${reasonOf(error)}`);
      return;
    }
    const { note: _note, ...facts } = observed;
    const event: HostEvent = { name, at, ...facts };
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
  /** Идентификатор узла и версия хост-SDK для строк `adapter_capability` (`null` — версия не определена, P3C-05b). */
  readonly nodeId: string;
  readonly sdkVersion: string | null;
  /** Тред Империума: известен `execution_attempt.thread_ref`, либо несёт метку `imperium`, либо его родитель/владелец жизненного цикла — тред Империума (ADR-0004 §2а.4). Остальные события не пишутся. */
  readonly isImperiumThread: (threadId: string) => boolean;
  /** У треда есть активная попытка: только такие принимают `experimental_thread.events`. */
  readonly hasActiveAttempt: (threadId: string) => boolean;
  /** Запись факта «имя принято/не принято хостом» в `adapter_capability` (`recordCapability`, P3A-09): строка `B5/<имя>`, `detail` из закрытого перечня. */
  readonly recordCapability: (row: CapabilityRow) => void;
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
  /** Сколько событий не записано фильтром, потому что предикат не ответил строгим `true` (или не передан): отказ по умолчанию. */
  readonly foreignSkipped: () => number;
  /** Сколько событий не записано, потому что предикат бросил исключение (отдельно от «чужих»). */
  readonly filterFailed: () => number;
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
  const counter = { foreign: 0, failed: 0 };
  // Часы (`probedAt`) и запись строки — под одним перехватом: сбой любого из них не прерывает подписки и запуск сверки.
  const record = (surface: string, available: boolean, detail: "accepted" | "host_rejected"): void => {
    try {
      // Текст отказа хоста (`originalDetail`) в строку не попадает: только код из закрытого перечня (data-schema.md §7).
      const row: CapabilityRow = { nodeId: deps.nodeId, surface, probedAt: deps.now(), sdkVersion: deps.sdkVersion, available, detail };
      deps.recordCapability(row);
    } catch (error) {
      const text = describeError(error);
      capabilityFailures.push({ surface, error: text });
      log(`adapter_capability not recorded for ${surface}: ${text}`);
    }
  };
  for (const name of HOST_EVENT_NAMES) {
    const result = deps.events.on(name, (event) => store(deps, log, counter, event));
    if (result.ok) {
      registered.push(name);
      record(`B5/${name}`, true, "accepted");
    } else {
      skipped.push(name);
      record(`B5/${name}`, false, "host_rejected");
    }
  }
  try {
    deps.startReconciliation();
  } catch (error) {
    log(`reconciliation start failed: ${reasonOf(error)}`);
  }
  return { registered, skipped, capabilityFailures, foreignSkipped: () => counter.foreign, filterFailed: () => counter.failed };
}

function store(deps: EventIntakeDeps, log: AdapterLog, counter: { foreign: number; failed: number }, event: HostEvent): void {
  const predicate = event.name === "experimental_thread.events" ? deps.hasActiveAttempt : deps.isImperiumThread;
  const fail = (why: string): void => {
    counter.failed += 1;
    log(`event ${event.name} filter failed: ${why}`); // решить не смогли — не пишем: сверка догонит
  };
  // Тип обязывает композицию передать предикаты; проверка во время работы — на случай обхода типов (отказ по умолчанию).
  if (typeof predicate !== "function") return fail("predicate missing");
  let answer: unknown;
  try {
    answer = predicate(event.threadId);
  } catch (error) {
    return fail(reasonOf(error));
  }
  if (typeof answer !== "boolean") {
    if (isThenable(answer)) Promise.resolve(answer).catch(() => undefined); // без unhandledRejection
    return fail("non-boolean answer");
  }
  if (!answer) {
    counter.foreign += 1;
    return;
  }
  const outcome = deps.uow.run((tx) =>
    putInbox(tx, {
      id: deps.newId(),
      source: "bb",
      sourceKey: `bb:${event.name}:${escapeKeyPart(event.threadId)}:${event.observedRev}`,
      payload: { kind: event.name, threadId: event.threadId, observedRev: event.observedRev },
      receivedTs: deps.now(),
    }),
  );
  if (!outcome.ok) log(`event ${event.name} not stored: ${outcome.error.reason ?? outcome.error.code}`);
}
