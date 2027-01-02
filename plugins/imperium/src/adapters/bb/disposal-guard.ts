// P3D-01e (D893, п. 3): после выгрузки прежний запуск не читает хост и не пишет в базу — на той же базе уже может идти новый.
// Проверка стоит на портах: каждый вызов хоста (до и после ожидания) и каждая единица работы отказывают, ядро не меняется.
import type { ThreadsPort } from "../../core/ports/index.ts";
import type { CallOptions } from "../../core/ports/errors.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";

export function guardedUnitOfWork(uow: UnitOfWork, alive: () => void): UnitOfWork {
  return {
    run: (fn, options) => (alive(), uow.run(fn, options)),
    read: (fn) => (alive(), uow.read(fn)),
  };
}

export function guardedThreads(threads: ThreadsPort, alive: () => void, signal?: AbortSignal): ThreadsPort {
  const guard = (call: (request: never, options?: CallOptions) => Promise<unknown>) => async (request: never, options?: CallOptions) => {
    alive();
    const caller = options?.signal;
    const bridge = signal && caller && !(caller instanceof AbortSignal) ? new AbortController() : undefined;
    const abort = () => bridge?.abort();
    if (bridge) {
      if (caller?.aborted) abort();
      else caller?.addEventListener("abort", abort, { once: true });
    }
    const external = caller instanceof AbortSignal ? caller : bridge?.signal;
    try {
      const result = await call(request, signal === undefined ? options : {
        ...options, signal: external === undefined ? signal : AbortSignal.any([signal, external]),
      });
      alive();
      return result;
    } finally { if (bridge) caller?.removeEventListener("abort", abort); }
  };
  return Object.fromEntries(Object.entries(threads).map(([name, call]) => [name, guard(call as never)])) as unknown as ThreadsPort;
}
