// Отображения DTO хоста BB (SDK 0.6.255) в типы портов ядра и классификация ошибок хоста (P3C-02, ADR-0004 §2а).
// Чистые функции без обращений к хосту: вызовы `bb.sdk.threads.*` — только в threads.ts (ADR-0007 §3.4).
// Сырые DTO наружу не отдаются (ADR-0004 §1): каждая функция возвращает тип порта.
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import {
  adapterError,
  threadStatusFromHost,
  type AdapterError,
  type ImperiumMetadata,
  type QueuedMessage,
  type ThreadEnvironment,
  type ThreadEvent,
  type ThreadSnapshot,
} from "../../core/ports/index.ts";

type Threads = PluginBbSdk["threads"];
type HostThread = Awaited<ReturnType<Threads["get"]>>;
type HostListRow = Awaited<ReturnType<Threads["list"]>>[number];
type HostEvent = Awaited<ReturnType<Threads["events"]["list"]>>[number];
type HostQueueRow = Awaited<ReturnType<Threads["queue"]["list"]>>[number];
export type HostEnvironment = NonNullable<Parameters<Threads["spawn"]>[0]["environment"]>;

/** Общие поля ответа `threads.get` и строки `threads.list`, из которых строится снимок. */
export type HostThreadRow = Pick<
  HostThread & HostListRow,
  | "id" | "projectId" | "parentThreadId" | "lifecycleOwnerThreadId" | "providerId" | "status" | "title"
  | "visibility" | "environmentId" | "archivedAt" | "deletedAt"
> & {
  /** Только у ответа `threads.get`: строка `threads.list` отказ хода не несёт — в снимке списка `failedTurn=null`, подробности читает `getThread`. */
  readonly failedTurn?: HostThread["failedTurn"];
};

/** Снимок треда. `imperium` и `model` приходят отдельными вызовами адаптера (в строке треда их нет, ADR-0004 §2а.2). */
export function snapshotFromHost(row: HostThreadRow, extra: { readonly imperium: ImperiumMetadata; readonly model: string | null }): ThreadSnapshot {
  return {
    id: row.id,
    projectId: row.projectId,
    parentThreadId: row.parentThreadId ?? null,
    lifecycleOwnerThreadId: row.lifecycleOwnerThreadId ?? null,
    providerId: row.providerId ?? null,
    model: extra.model,
    status: threadStatusFromHost(row.status),
    failedTurn:
      row.failedTurn === null || row.failedTurn === undefined
        ? null
        : { inputAccepted: row.failedTurn.inputAccepted, retryQueued: row.failedTurn.retryQueued, turnRequestId: row.failedTurn.turnRequestId },
    title: row.title ?? null,
    visibility: row.visibility,
    environmentId: row.environmentId ?? null,
    archivedAt: row.archivedAt ?? null,
    deletedAt: row.deletedAt ?? null,
    imperium: extra.imperium,
  };
}

type InputPart = { readonly type: string; readonly text?: string };
const textOfParts = (parts: readonly InputPart[]): string =>
  parts.flatMap((p) => (p.type === "text" && typeof p.text === "string" ? [p.text] : [])).join("");

/**
 * Событие треда. `text` — только у `client/turn/requested` (текст сообщения, для поиска маркера), `detail` — только у
 * `client/turn/rejected` (`<причина>: <сообщение>`, источник `block_reason=model_unavailable`, ADR-0004 §2а.2).
 */
export function eventFromHost(row: HostEvent): ThreadEvent {
  const base = { seq: row.seq, type: row.type, at: row.createdAt };
  if (row.type === "client/turn/requested") return { ...base, text: textOfParts(row.data.input), detail: null };
  if (row.type === "client/turn/rejected") return { ...base, text: null, detail: `${row.data.reason}: ${row.data.message}` };
  return { ...base, text: null, detail: null };
}

export function queuedMessageFromHost(row: HostQueueRow): QueuedMessage {
  return { id: row.id, text: textOfParts(row.content), state: row.state };
}

/** Окружение порта → `CreateThreadRequest.environment`. Три варианта порта — подмножество SDK (вариант `provider` не поддержан). */
export function hostEnvironmentFromPort(env: ThreadEnvironment): HostEnvironment {
  switch (env.type) {
    case "project-default":
      return { type: "project-default" };
    case "reuse":
      return { type: "reuse", environmentId: env.environmentId };
    case "host":
      return { type: "host", hostId: env.hostId, workspace: env.workspace };
  }
}

export interface HostErrorContext {
  /** Изменяющий вызов: исход при потере ответа и сбое хоста неизвестен. */
  readonly mutating: boolean;
  /** `spawn`: 404 — не «нет треда». `thread`: вызов над существующим тредом. */
  readonly op: "spawn" | "thread";
}

interface HostErrorFacts {
  readonly status: number | null;
  readonly code: string | null;
  readonly body: string | null;
  readonly text: string;
}

/**
 * Разбор брошенного значения по признакам, а не по классу: форма ошибки HTTP хоста запуском не наблюдалась
 * (ASSUMPTION (P3C-07, A-2/A-3/A-5): поля `status`, `code`, `body`; для 400 и 502 — по зонду T009 п.2–п.3).
 */
function factsOf(error: unknown): HostErrorFacts {
  if (typeof error !== "object" || error === null) return { status: null, code: null, body: null, text: String(error) };
  const status: unknown = Reflect.get(error, "status");
  const code: unknown = Reflect.get(error, "code");
  const body: unknown = Reflect.get(error, "body");
  const message: unknown = Reflect.get(error, "message");
  return {
    status: typeof status === "number" ? status : null,
    code: typeof code === "string" ? code : null,
    body: typeof body === "string" ? body : null,
    text: typeof message === "string" ? message : String(error),
  };
}

/** Правило классификации: ошибка либо `null`, если случай ему не принадлежит. Порядок таблицы — порядок ветвей. */
type HostErrorRule = (f: HostErrorFacts, detail: string, ctx: HostErrorContext) => AdapterError | null;

/** Признак «до создания объекта» только у изменяющего вызова: обработчик не вызывался. */
const beforeCreationIfMutating = (ctx: HostErrorContext): { readonly beforeCreation?: true } => (ctx.mutating ? { beforeCreation: true } : {});

const dispatchHookRule: HostErrorRule = (f, detail) =>
  f.status === 502 && (f.code === "dispatch_hook_failed" || (f.body ?? "").includes("dispatch_hook_failed"))
    ? adapterError("AdapterRejected", "host rejected the request: 502 dispatch_hook_failed", {
        originalDetail: detail,
        beforeCreation: true,
        reason: "dispatch_hook_failed",
      })
    : null;

// 408: таймаут запроса не доказывает, что хост не выполнил действие (ADR-0004 §2а.5) — как собственный таймаут адаптера.
const timeoutRule: HostErrorRule = (f, detail, ctx) => {
  if (f.status !== 408) return null;
  return ctx.mutating
    ? adapterError("AdapterUnknownOutcome", "outcome of the host call is unknown: 408 request timeout", { originalDetail: detail })
    : adapterError("AdapterTimeout", "host call timed out: 408 request timeout", { originalDetail: detail });
};

// 501: метод не реализован, обработчик не вызывался — у изменяющего вызова отказ определённый (ADR-0004 §2а.5а п.5, R157-01).
const notImplementedRule: HostErrorRule = (f, detail, ctx) =>
  f.status === 501
    ? adapterError("AdapterUnsupported", "host does not support the call: 501", { originalDetail: detail, ...beforeCreationIfMutating(ctx) })
    : null;

const badRequestRule: HostErrorRule = (f, detail) =>
  f.status === 400
    ? adapterError("AdapterRejected", `host rejected the request: 400 ${f.code ?? "bad_request"}`, { originalDetail: detail, reason: "invalid_request" })
    : null;

// 404 «маршрута» (метод недоступен у хоста) — не «тред не найден»: иначе пропали бы все строки (ADR-0004 §2а.5а, условие 3).
// Не зависит от `op`: и для spawn, и для thread — AdapterUnsupported (поправка T1316).
const routeNotFoundRule: HostErrorRule = (f, detail, ctx) =>
  f.status === 404 && f.code === "route_not_found"
    ? adapterError("AdapterUnsupported", "host does not support the call: 404 route_not_found", { originalDetail: detail, ...beforeCreationIfMutating(ctx) })
    : null;

const threadNotFoundRule: HostErrorRule = (f, detail, ctx) =>
  f.status === 404 && ctx.op === "thread"
    ? adapterError("AdapterRejected", "host rejected the request: 404 not_found", { originalDetail: detail, reason: "thread_not_found" })
    : null;

const clientRejectedRule: HostErrorRule = (f, detail) =>
  f.status !== null && f.status >= 400 && f.status < 500
    ? adapterError("AdapterRejected", `host rejected the request: ${f.status} ${f.code ?? ""}`.trimEnd(), { originalDetail: detail })
    : null;

const HOST_ERROR_RULES: readonly HostErrorRule[] = [
  dispatchHookRule,
  timeoutRule,
  notImplementedRule,
  badRequestRule,
  routeNotFoundRule,
  threadNotFoundRule,
  clientRejectedRule,
];

/** Всё остальное: изменяющий вызов — исход неизвестен (тред мог появиться), чтение — недоступность. */
function unclassified(f: HostErrorFacts, detail: string, ctx: HostErrorContext): AdapterError {
  return ctx.mutating
    ? adapterError("AdapterUnknownOutcome", `outcome of the host call is unknown: ${f.text}`, { originalDetail: detail })
    : adapterError("AdapterUnavailable", `host call failed: ${f.text}`, { originalDetail: detail });
}

/**
 * Ошибка хоста → AdapterError. Закрытое правило: отказ с кодом HTTP 4xx — `AdapterRejected` (отказ до действия);
 * всё остальное у изменяющего вызова — `AdapterUnknownOutcome` (тред мог появиться), у чтения — `AdapterUnavailable`.
 * Адаптер ничего не повторяет: решение о повторе принимает ядро после сверки (ADR-0003 §4).
 */
export function classifyHostError(error: unknown, ctx: HostErrorContext): AdapterError {
  const f = factsOf(error);
  const detail = f.body ?? f.text;
  for (const rule of HOST_ERROR_RULES) {
    const classified = rule(f, detail, ctx);
    if (classified !== null) return classified;
  }
  return unclassified(f, detail, ctx);
}
