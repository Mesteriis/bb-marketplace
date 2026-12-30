import { EMPTY_ROLE_SELECTION, roleSelection, type RoleSelection } from "../domain/role-resources.ts";
import type { SqlReader } from "./sql-port.ts";

export const roleResourcesKey = (roleId: string): string => `role-resources:${roleId}`;

export function readRoleSelection(reader: SqlReader, roleId: string): RoleSelection {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [roleResourcesKey(roleId)]);
  return parseStoredRoleSelection(row?.value);
}

export function parseStoredRoleSelection(value: string | undefined): RoleSelection {
  if (value === undefined) return EMPTY_ROLE_SELECTION;
  try {
    const found = roleSelection.safeParse(JSON.parse(value));
    return found.success ? found.data : EMPTY_ROLE_SELECTION;
  } catch {
    return EMPTY_ROLE_SELECTION;
  }
}
