// `view.revision` (P4-02b): источник единственной сверки связи интерфейса. Только чтение: без записи в журнал и
// `command_log`, не операция каталога — как чтения в `ops/view.ts`. Регистрацию RPC подключает P3C-06.
// Ревизия видит только то, что записано в журнал: изменение без события её не меняет (T1229: места эскалации сверки
// закрывают P3D-02e и P3D-02d).
import type { SqlReader } from "../../storage/sql-port.ts";
import { OPERATION_ACTIONS } from "../ops/operation-actions.ts";
import { actionClass } from "../permissions/vocab.ts";

/** Операции чтения — по классу действия права, а не по списку: их события ревизию не поднимают. */
export const READ_OPERATIONS: readonly string[] = Object.entries(OPERATION_ACTIONS)
  .filter(([, action]) => actionClass(action) === "observe")
  .map(([name]) => name);

// Событие команды несёт `command_id` и имя операции; доменное событие обработчика — без `command_id` и всегда изменение.
const LAST_CHANGE = `SELECT seq FROM event WHERE command_id IS NULL OR action NOT IN (${READ_OPERATIONS.map(() => "?").join(", ")}) ORDER BY seq DESC LIMIT 1`;

/** Номер (`seq`) последнего события-изменения; 0 — журнал пуст или в нём одни чтения. */
export function readRevision(reader: SqlReader): { readonly rev: number } {
  return { rev: reader.get<{ seq: number }>(LAST_CHANGE, READ_OPERATIONS)?.seq ?? 0 };
}
