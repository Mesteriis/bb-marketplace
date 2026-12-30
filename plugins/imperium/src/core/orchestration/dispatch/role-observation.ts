import type { RoleCatalogObservation } from "../../domain/role-observation.ts";
import type { RoleSelection } from "../../domain/role-resources.ts";
import { pendingRoleObservations, saveRoleCatalog, selectionAt, type PendingRoleObservation, type RoleObservationTarget } from "../../storage/role-observation.ts";
import { readAttemptRoleVersion } from "../../storage/role-versions.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";

export const NO_ROLE_CATALOG: RoleCatalogObservation = { observed: null, skills: null, servers: null };
const READ_LIMIT = 4;

export function createRoleObserver(deps: {
  uow: UnitOfWork; now(): number; ready(): boolean;
  read(target: RoleObservationTarget, selection: RoleSelection): Promise<RoleCatalogObservation>;
  changed(taskId: string): void;
}) {
  const active = new Set<string>();
  async function observe(target: PendingRoleObservation) {
    active.add(target.id);
    try {
      const selection = deps.uow.read((reader) => {
        const pin = readAttemptRoleVersion(reader, target.id);
        return pin && selectionAt(reader, pin);
      });
      const seen = selection
        ? await deps.read(target, selection).catch(() => NO_ROLE_CATALOG)
        : NO_ROLE_CATALOG;
      if (!deps.ready()) return;
      const saved = deps.uow.run((tx) => saveRoleCatalog(tx, target, cleanerOf(tx)?.record(seen) ?? seen, deps.now()));
      if (saved.ok && saved.value) deps.changed(target.taskId);
    } finally {
      active.delete(target.id);
    }
  }
  return async () => {
    if (active.size >= READ_LIMIT || !deps.ready()) return;
    const targets = deps.uow.read((reader) => pendingRoleObservations(reader, READ_LIMIT - active.size, [...active]));
    await Promise.all(targets.map(observe));
  };
}
