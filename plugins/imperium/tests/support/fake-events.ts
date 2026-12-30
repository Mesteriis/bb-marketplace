// Фейк событий и хуков ХОСТА BB (`bb.events`, `bb.experimental_hooks`), а не интеграция с BB (P3C-03, C-PORTS-1 1.1).
// Типизирован против `PluginEvents`/`PluginHooks` SDK 0.6.255 (`satisfies`): форма `on` та же, что у хоста; значение
// возврата `on` у хоста — `void` (отписки нет), поэтому фейк её не выдаёт. Не импортируется из src/**.
// Что записывает: единый журнал `log` — порядок регистраций событий и хука и меток (`mark`), которые тест ставит из
// кода, запускаемого после регистрации (например, начало сверки). Хост не принимает имя, если оно в `refuse`:
// `on` бросает исключение (ASSUMPTION P3C-07, ADR4:A-4: форма отказа хоста на неизвестное имя не наблюдалась).
// Выгрузка плагина теряет обработчики и ничего не воспроизводит (T009 п.4).
import type { PluginEvents, PluginHooks } from "@get-bb/plugin-sdk";

export type FakeEventsLogEntry =
  | { readonly kind: "event"; readonly name: string }
  | { readonly kind: "hook"; readonly name: string }
  | { readonly kind: "mark"; readonly name: string };

export interface FakeHostEventsOptions {
  /** Имена событий и хуков, которые хост не принимает (`on` бросает). */
  readonly refuseEvents?: readonly string[];
  readonly refuseHooks?: readonly string[];
}

/** Состояние фейка: отказы, подписки и общий журнал. Выгрузка заменяет подписки, журнал остаётся. */
interface HostEventsState {
  readonly refuseEvents: ReadonlySet<string>;
  readonly refuseHooks: ReadonlySet<string>;
  eventHandlers: Map<string, Function[]>;
  hookHandlers: Map<string, Function[]>;
  readonly log: FakeEventsLogEntry[];
}

export function createFakeHostEvents(options: FakeHostEventsOptions = {}) {
  const state: HostEventsState = {
    refuseEvents: new Set(options.refuseEvents ?? []),
    refuseHooks: new Set(options.refuseHooks ?? []),
    eventHandlers: new Map<string, Function[]>(),
    hookHandlers: new Map<string, Function[]>(),
    log: [],
  };
  return {
    events: {
      on: (event: string, handler: Function): void => onEvent(state, event, handler),
    } satisfies Pick<PluginEvents, "on">,
    hooks: {
      on: (hook: string, handler: Function): void => onHook(state, hook, handler),
    } satisfies Pick<PluginHooks, "on">,
    log: state.log,
    /** Метка в общем журнале порядка. */
    mark: (name: string): void => {
      state.log.push({ kind: "mark", name });
    },
    /** Доставляет событие всем подписчикам; возвращает число вызванных обработчиков. Исключения обработчика уходят хосту. */
    emit: (name: string, payload: unknown): Promise<number> => emit(state, name, payload),
    /** Как `emit`, но синхронно: хост не ждёт обработчик события. Возвращает число вызванных. */
    emitSync: (name: string, payload: unknown): number => emitSync(state, name, payload),
    /** Спрашивает хук; без зарегистрированного — `undefined` (хост продолжил бы сам). Исключение обработчика пробрасывается. */
    askHook: (name: string, context: unknown): Promise<unknown> => askHook(state, name, context),
    registrations: {
      events: (): string[] => registrationsOf(state, "event"),
      hooks: (): string[] => registrationsOf(state, "hook"),
    },
    /** Выгрузка плагина: подписки теряются, события после неё не воспроизводятся (T009 п.4). */
    unloadPlugin: (): void => unloadPlugin(state),
  };
}

function onEvent(state: HostEventsState, event: string, handler: Function): void {
  if (state.refuseEvents.has(event)) throw new Error(`unknown event name: ${event}`);
  state.log.push({ kind: "event", name: event });
  state.eventHandlers.set(event, [...(state.eventHandlers.get(event) ?? []), handler]);
}

function onHook(state: HostEventsState, hook: string, handler: Function): void {
  if (state.refuseHooks.has(hook)) throw new Error(`unknown hook name: ${hook}`);
  state.log.push({ kind: "hook", name: hook });
  state.hookHandlers.set(hook, [...(state.hookHandlers.get(hook) ?? []), handler]);
}

async function emit(state: HostEventsState, name: string, payload: unknown): Promise<number> {
  const list = state.eventHandlers.get(name) ?? [];
  for (const h of list) await Reflect.apply(h, undefined, [payload]);
  return list.length;
}

function emitSync(state: HostEventsState, name: string, payload: unknown): number {
  const list = state.eventHandlers.get(name) ?? [];
  for (const h of list) Reflect.apply(h, undefined, [payload]);
  return list.length;
}

async function askHook(state: HostEventsState, name: string, context: unknown): Promise<unknown> {
  const list = state.hookHandlers.get(name) ?? [];
  if (list.length === 0) return undefined;
  return Reflect.apply(list[0] as Function, undefined, [context]);
}

function registrationsOf(state: HostEventsState, kind: "event" | "hook"): string[] {
  return state.log.filter((e) => e.kind === kind).map((e) => e.name);
}

function unloadPlugin(state: HostEventsState): void {
  state.eventHandlers = new Map();
  state.hookHandlers = new Map();
}
