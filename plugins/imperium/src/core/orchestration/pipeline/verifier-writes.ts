// Кто из проверяющих вправе менять проверяемую работу (hot1, T1575): только роль с правом записи в копию — тестировщик.
import type { SqlReader } from "../../storage/sql-port.ts";

export const verifierWrites = (reader: SqlReader, role: string | null): boolean => role !== null && reader.get(
  "SELECT 1 AS x FROM agent_role r, json_each(r.permissions_json) p WHERE r.id = ? AND p.value = 'workspace.write'", [role],
) !== undefined;
