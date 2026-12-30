// P3D-01e (D893, п. 3): после выгрузки прежний запуск не читает хост и не пишет в базу — на той же базе уже может идти новый.
// Проверка стоит на портах: каждый вызов хоста (до и после ожидания) и каждая единица работы отказывают, ядро не меняется.
import type { ThreadsPort } from "../../core/ports/index.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";

export function guardedUnitOfWork(uow: UnitOfWork, alive: () => void): UnitOfWork {
  return {
    run: (fn, options) => (alive(), uow.run(fn, options)),
    read: (fn) => (alive(), uow.read(fn)),
  };
}

export function guardedThreads(threads: ThreadsPort, alive: () => void): ThreadsPort {
  const guard = (call: (...args: never[]) => Promise<unknown>) => async (...args: never[]) => {
    alive();
    const result = await call(...args);
    alive();
    return result;
  };
  return Object.fromEntries(Object.entries(threads).map(([name, call]) => [name, guard(call as never)])) as unknown as ThreadsPort;
}
