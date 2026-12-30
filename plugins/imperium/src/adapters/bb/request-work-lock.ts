import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";

const locks = new WeakMap<UnitOfWork, Set<string>>();

/** Отказ без очереди: владелец видит занятую уборку, такт пропускает занятое удаление. */
export function holdRequestWork(uow: UnitOfWork, ids: readonly string[]): (() => void) | undefined {
  const active = locks.get(uow) ?? new Set<string>();
  if (ids.some(id => active.has(id))) return undefined;
  for (const id of ids) active.add(id);
  locks.set(uow, active);
  return () => { for (const id of ids) active.delete(id); };
}
