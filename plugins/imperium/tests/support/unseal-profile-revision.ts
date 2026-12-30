// Тесты порчи (N06–N08, N23, N24) повреждают строку ревизии в обход правил базы и проверяют, что приложение это
// обнаруживает. Помощник снимает триггеры 0301; на базе без 0301 ничего не делает (`IF EXISTS`).
import { AGENT_PROFILE_REVISION_TRIGGERS } from "../../src/core/storage/migrations/0301-agent-profile-revision.ts";
import type { SqlPort } from "../../src/core/storage/sql-port.ts";

export function unsealProfileRevision(port: Pick<SqlPort, "run">): void {
  for (const name of AGENT_PROFILE_REVISION_TRIGGERS) port.run(`DROP TRIGGER IF EXISTS ${name}`);
}
