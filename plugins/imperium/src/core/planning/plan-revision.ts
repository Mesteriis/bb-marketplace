// Ревизии контракта и плана (P5-03): раздельные последовательности номеров в пределах кампании и сборка разницы плана.
// Только чтение и чистые функции: строки пишет переход, рядом со своим событием.
import type { SqlReader } from "../storage/sql-port.ts";

export type RevisionTable = "product_contract_revision" | "plan_revision";

/** Следующий номер и предыдущая ревизия. `undefined` — номера кампании идут не подряд с 1 (`history_invalid`). */
export function nextRevision(reader: SqlReader, table: RevisionTable, campaignId: string) {
  const rows = reader.all<{ id: string; rev_no: number }>(`SELECT id, rev_no FROM ${table} WHERE campaign_id = ? ORDER BY rev_no`, [campaignId]);
  if (rows.some((row, index) => row.rev_no !== index + 1)) return undefined;
  return { revNo: rows.length + 1, previousId: rows.at(-1)?.id ?? null };
}

/** `diff_json` плана: что появилось и что ушло между требованиями ревизии `from` и ревизии `to`; идентификаторы по возрастанию. */
export function planDiff(from: string | null, to: string, before: readonly string[], after: readonly string[]) {
  const had = new Set(before);
  const has = new Set(after);
  return { from, to, added: after.filter((id) => !had.has(id)).sort(), withdrawn: before.filter((id) => !has.has(id)).sort() };
}
