import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";

const queues = new WeakMap<UnitOfWork, Map<string, Promise<unknown>>>();

/** Решение владельца и выпуск действий по одной заявке читают и пишут её по очереди. */
export async function inChangeOrder<T>(uow: UnitOfWork, runId: string, work: () => T | Promise<T>): Promise<T> {
  const queued = queues.get(uow) ?? new Map<string, Promise<unknown>>();
  queues.set(uow, queued);
  const ahead = queued.get(runId);
  const current = Promise.resolve(ahead).catch(() => undefined).then(work);
  queued.set(runId, current);
  try { return await current; }
  finally { if (queued.get(runId) === current) queued.delete(runId); }
}
