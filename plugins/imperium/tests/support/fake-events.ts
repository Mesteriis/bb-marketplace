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

export function createFakeHostEvents(options: FakeHostEventsOptions = {}) {
  const refuseEvents = new Set(options.refuseEvents ?? []);
  const refuseHooks = new Set(options.refuseHooks ?? []);
  let eventHandlers = new Map<string, Function[]>();
  let hookHandlers = new Map<string, Function[]>();
  const log: FakeEventsLogEntry[] = [];

  const events = {
    on(event: string, handler: Function): void {
      if (refuseEvents.has(event)) throw new Error(`unknown event name: ${event}`);
      log.push({ kind: "event", name: event });
      eventHandlers.set(event, [...(eventHandlers.get(event) ?? []), handler]);
    },
  } satisfies Pick<PluginEvents, "on">;

  const hooks = {
    on(hook: string, handler: Function): void {
      if (refuseHooks.has(hook)) throw new Error(`unknown hook name: ${hook}`);
      log.push({ kind: "hook", name: hook });
      hookHandlers.set(hook, [...(hookHandlers.get(hook) ?? []), handler]);
    },
  } satisfies Pick<PluginHooks, "on">;

  return {
    events,
    hooks,
    log,
    /** Метка в общем журнале порядка. */
    mark(name: string): void {
      log.push({ kind: "mark", name });
    },
    /** Доставляет событие всем подписчикам; возвращает число вызванных обработчиков. Исключения обработчика уходят хосту. */
    async emit(name: string, payload: unknown): Promise<number> {
      const list = eventHandlers.get(name) ?? [];
      for (const h of list) await Reflect.apply(h, undefined, [payload]);
      return list.length;
    },
    /** Как `emit`, но синхронно: хост не ждёт обработчик события. Возвращает число вызванных. */
    emitSync(name: string, payload: unknown): number {
      const list = eventHandlers.get(name) ?? [];
      for (const h of list) Reflect.apply(h, undefined, [payload]);
      return list.length;
    },
    /** Спрашивает хук; без зарегистрированного — `undefined` (хост продолжил бы сам). Исключение обработчика пробрасывается. */
    async askHook(name: string, context: unknown): Promise<unknown> {
      const list = hookHandlers.get(name) ?? [];
      if (list.length === 0) return undefined;
      return Reflect.apply(list[0] as Function, undefined, [context]);
    },
    registrations: {
      events: (): string[] => log.filter((e) => e.kind === "event").map((e) => e.name),
      hooks: (): string[] => log.filter((e) => e.kind === "hook").map((e) => e.name),
    },
    /** Выгрузка плагина: подписки теряются, события после неё не воспроизводятся (T009 п.4). */
    unloadPlugin(): void {
      eventHandlers = new Map();
      hookHandlers = new Map();
    },
  };
}
