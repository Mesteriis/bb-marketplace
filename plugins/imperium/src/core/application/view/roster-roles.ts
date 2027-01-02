// P6A-10b (13): чтения ролей и моделей для экрана «Агенты». Только чтение; проводка к каналу — P3C-06.
import { mapResourceNames, mapServerNames } from "../../domain/role-resources.ts";
import type { RoleDetails } from "../../domain/role-versions.ts";
import { defaultRoleToolset } from "../../domain/role-toolset-defaults.ts";
import { typicalRoleDuties } from "../../domain/typical-role-duties.ts";
import { readAttemptToolsetObservation } from "../../storage/attempt-toolset.ts";
import { readRoleVersions } from "../../storage/role-versions.ts";
import type { ModelCatalog, ModelChoice, RoleView } from "../../ports/roster.ts";
import { isBuiltinRole, listRoles } from "../../storage/profiles.ts";
import { latestRoleAttempt, latestRoleFallback, roleStartupTokens } from "../../storage/role-toolset-read.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

/** `view.roles`: по имени, затем по идентификатору. */
export const readRoles = (reader: SqlReader): RoleView[] =>
  listRoles(reader).map(({ id, name, department, permissions, rev }) => ({ roleId: id, name, department, permissions, rev }));

export function roleDetails(reader: SqlReader, roleId: string, clean: (text: string) => string): Pick<RoleDetails, "currentVersion" | "versions" | "typicalDuties" | "defaultToolset" | "startupTokens" | "latestToolset" | "previousToolsetReason"> | undefined {
  const versions = readRoleVersions(reader, roleId).map((snapshot) => ({
    ...snapshot, duties: clean(snapshot.duties), instructions: clean(snapshot.instructions),
    selected: mapResourceNames(snapshot.selected, clean),
    ...(snapshot.copiedFrom === undefined ? {} : { copiedFrom: {
      ...snapshot.copiedFrom, skippedServers: mapServerNames(snapshot.copiedFrom.skippedServers, clean),
    } }),
  }));
  const currentVersion = versions[0];
  if (!currentVersion) return undefined;
  const defaultToolset = isBuiltinRole(reader, roleId) ? defaultRoleToolset(roleId) : undefined;
  const last = latestRoleAttempt(reader, roleId);
  const startupTokens = last ? roleStartupTokens(reader, last) : undefined;
  const observation = last ? readAttemptToolsetObservation(reader, last.id) : undefined;
  const previous = observation?.reason === undefined ? latestRoleFallback(reader, roleId) : undefined;
  const latestToolset = observation && { ...observation, missing: observation.missing.map(clean) };
  return {
    currentVersion, versions, typicalDuties: typicalRoleDuties(currentVersion.typicalRoleId ?? roleId),
    ...(defaultToolset === undefined ? {} : { defaultToolset }),
    ...(startupTokens === undefined ? {} : { startupTokens }),
    ...(latestToolset === undefined ? {} : { latestToolset }),
    ...(previous === undefined ? {} : { previousToolsetReason: clean(previous) }),
  };
}

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export const CATALOG_UNAVAILABLE = { ok: false, code: "catalog_unavailable" } as const;

/** `view.models`: по провайдеру, затем по модели. Сбой чтения отделён от пустого перечня. */
export function readModels(catalog: ModelCatalog | null | undefined) {
  if (catalog == null || (catalog.models.length === 0 && catalog.unreadable.length > 0)) return CATALOG_UNAVAILABLE;
  const value = [...catalog.models].sort((a: ModelChoice, b) => order(a.providerId, b.providerId) || order(a.modelId, b.modelId));
  return { ok: true as const, value };
}
