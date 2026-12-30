// Необязательный хук `message.dispatch` (P3C-03, ADR-0004 B6, T009 п.3). Выключен по умолчанию: неверная форма решения
// ломает ВСЕ `spawn` (502 dispatch_hook_failed), поэтому включённый хук отвечает только проверенной формой и при любой
// ошибке или задержке отвечает `{action:"proceed"}`. Обработчик не бросает и не вызывает хост.
import type { MessageDispatchHookContext, PluginHooks } from "@get-bb/plugin-sdk";
import { describeError, safeLog, type AdapterLog } from "./events.ts";

export type DispatchDecision =
  | { readonly action: "proceed" }
  | { readonly action: "wait"; readonly reason: string; readonly recheckAt?: number | null }
  | { readonly action: "reject"; readonly message: string };

export type DispatchDecider = (context: MessageDispatchHookContext) => unknown | Promise<unknown>;

/** Хост ждёт решение 10 с (ADR-0004 B6); отвечаем раньше. */
const DEFAULT_TIMEOUT_MS = 8000;
const HOST_TIMEOUT_MS = 10_000;
/** Значение вне (0, 10000) мс не годится: хост ждёт 10 с и отвечает отказом раньше нашего `proceed`. */
const validTimeout = (ms: number | undefined): number =>
  typeof ms === "number" && Number.isFinite(ms) && ms > 0 && ms < HOST_TIMEOUT_MS ? ms : DEFAULT_TIMEOUT_MS;
const proceed = (): DispatchDecision => ({ action: "proceed" });

export interface DispatchHookDeps {
  /** `bb.experimental_hooks`; у хоста без него — `undefined`. */
  readonly hooks: Pick<PluginHooks, "on"> | undefined;
  /** Только литерал `true` включает хук. */
  readonly enableDispatchHook?: boolean | undefined;
  readonly log: AdapterLog;
  /** Логика решения (лимиты — P3D); по умолчанию — всегда `proceed`. */
  readonly decide?: DispatchDecider;
  readonly timeoutMs?: number;
}

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null && !Array.isArray(v);
const reasonOf = describeError;

type PlainRecord = Readonly<Record<string, unknown>>;

/** Приводит ответ логики к форме хоста; `null` — форма неверна. Лишние поля отбрасываются. */
function normalize(value: unknown): DispatchDecision | null {
  if (!isRecord(value)) return null;
  if (value["action"] === "proceed") return proceed();
  if (value["action"] === "reject") return normalizeReject(value);
  if (value["action"] === "wait") return normalizeWait(value);
  return null;
}

function normalizeReject(value: PlainRecord): DispatchDecision | null {
  const message = value["message"];
  return typeof message === "string" && message !== "" ? { action: "reject", message } : null;
}

function normalizeWait(value: PlainRecord): DispatchDecision | null {
  const reason = value["reason"];
  if (typeof reason !== "string" || reason === "") return null;
  return waitWithRecheck(reason, value["recheckAt"]);
}

/** `recheckAt`: отсутствует — ключа нет; `null` — `null`; конечное число — оно; иначе форма неверна. */
function waitWithRecheck(reason: string, at: unknown): DispatchDecision | null {
  if (at === undefined) return { action: "wait", reason };
  if (at === null) return { action: "wait", reason, recheckAt: null };
  return typeof at === "number" && Number.isFinite(at) ? { action: "wait", reason, recheckAt: at } : null;
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms);
  });
  try {
    return await Promise.race([work.then((value) => ({ timedOut: false as const, value })), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Регистрирует хук только при `enableDispatchHook === true`; не бросает при любом отказе хоста. */
export function registerDispatchHook(deps: DispatchHookDeps): { readonly registered: boolean } {
  if (deps.enableDispatchHook !== true) return { registered: false };
  const log = safeLog(deps.log);
  if (deps.hooks === undefined || typeof deps.hooks.on !== "function") {
    log("dispatch hook not registered: host has no experimental_hooks");
    return { registered: false };
  }
  const decide: DispatchDecider = deps.decide ?? (() => proceed());
  const timeoutMs = validTimeout(deps.timeoutMs);

  // Внешняя оболочка: что бы ни случилось внутри, хост получает `{action:"proceed"}`, а не отказ (T009 п.3).
  const answer = async (context: MessageDispatchHookContext): Promise<DispatchDecision> => {
    try {
      return await decideSafely(context);
    } catch {
      return proceed();
    }
  };
  const decideSafely = async (context: MessageDispatchHookContext): Promise<DispatchDecision> => {
    try {
      const outcome = await withTimeout(Promise.resolve().then(() => decide(context)), timeoutMs);
      if (outcome.timedOut) {
        log(`dispatch hook timed out after ${timeoutMs} ms, proceeding`);
        return proceed();
      }
      const decision = normalize(outcome.value);
      if (decision === null) {
        log("dispatch hook returned an invalid decision, proceeding");
        return proceed();
      }
      return decision;
    } catch (error) {
      log(`dispatch hook failed, proceeding: ${reasonOf(error)}`);
      return proceed();
    }
  };

  try {
    deps.hooks.on("message.dispatch", answer);
  } catch (error) {
    log(`dispatch hook not registered: ${reasonOf(error)}`);
    return { registered: false };
  }
  return { registered: true };
}
