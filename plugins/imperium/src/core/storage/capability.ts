// Порт записи и чтения `adapter_capability` (P3A-09, data-schema.md §7): состояние зонда, а не журнал — строка перезаписывается.
// Строку и закрытый перечень `detail` определяет `ports` (C-PORTS-1 1.4); текст отказа хоста не записывается.
import { CapabilityRowSchema, type CapabilityRow } from "../ports/index.ts";
import type { SqlReader, SqlValue } from "./sql-port.ts";
import { InvalidArgument, type Tx } from "./unit-of-work.ts";

const refuse = (reason: string, message: string): never => {
  throw new InvalidArgument(message, reason);
};

/** Записывает результат зонда; повтор по `(nodeId, surface)` перезаписывает строку. Вызывать внутри `UnitOfWork.run`. */
export function recordCapability(tx: Tx, input: CapabilityRow): void {
  const parsed = CapabilityRowSchema.safeParse(input);
  if (!parsed.success) {
    const detailBad = parsed.error.issues.some((i) => i.path[0] === "detail");
    return refuse(detailBad ? "capability_detail_invalid" : "capability_row_invalid", detailBad ? "Пояснение возможности должно быть кодом из закрытого перечня." : "Строка возможности не соответствует схеме.");
  }
  const row = parsed.data;
  const available: SqlValue = row.available === null ? null : row.available ? 1 : 0;
  tx.run(
    "INSERT INTO adapter_capability (node_id, surface, available, detail, probed_at, sdk_version) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(node_id, surface) DO UPDATE SET available = excluded.available, detail = excluded.detail, probed_at = excluded.probed_at, sdk_version = excluded.sdk_version",
    [row.nodeId, row.surface, available, row.detail, row.probedAt, row.sdkVersion],
  );
}

interface CapabilityRecord {
  readonly node_id: string;
  readonly surface: string;
  readonly available: number | null;
  readonly detail: string;
  readonly probed_at: number;
  readonly sdk_version: string | null;
}

export interface CapabilityList {
  readonly rows: CapabilityRow[];
  /** Сколько строк узла отвергла `CapabilityRowSchema` (например, имя события, которого больше нет): они пропущены. */
  readonly invalid: number;
}

/** Строки узла по возрастанию поверхности; недопустимая строка пропускается и считается, исключения нет. Хранилище ничего не выводит. */
export function listCapability(reader: SqlReader, nodeId: string): CapabilityList {
  const rows: CapabilityRow[] = [];
  let invalid = 0;
  for (const r of reader.all<CapabilityRecord>(
    "SELECT node_id, surface, available, detail, probed_at, sdk_version FROM adapter_capability WHERE node_id = ? ORDER BY surface",
    [nodeId],
  )) {
    const parsed = CapabilityRowSchema.safeParse({
      nodeId: r.node_id, surface: r.surface, available: r.available, detail: r.detail, probedAt: r.probed_at, sdkVersion: r.sdk_version,
    });
    if (parsed.success) rows.push(parsed.data);
    else invalid += 1;
  }
  return { rows, invalid };
}
