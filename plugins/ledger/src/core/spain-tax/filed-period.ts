// A filed 303 keeps the quarter as it was filed (rows, casillas, result, 349). What appeared or changed later for that
// quarter is listed apart with its base and IVA and never applied: a correction in a later period or a complementaria is
// the owner's decision, not Ledger's.
import type { VatQuarterView, VatRow } from "./contract.ts";
import { dayText, euro } from "./text.ts";

const vatOf = (row: VatRow) => BigInt(row.kind === "sale" ? row.outputMinor : row.deductibleMinor);

/** The filed quarter with what is different now listed apart. */
export function applyFiledVat(live: VatQuarterView, filed: { at: string; view: VatQuarterView }): VatQuarterView {
  const before = new Map(filed.view.rows.map(row => [`${row.kind}:${row.id}`, row]));
  const now = new Map(live.rows.map(row => [`${row.kind}:${row.id}`, row]));
  const rows: NonNullable<VatQuarterView["afterFiling"]>["rows"] = [];
  for (const [key, row] of now) {
    const was = before.get(key);
    const base = BigInt(row.baseMinor) - BigInt(was?.baseMinor ?? "0");
    const vat = vatOf(row) - (was ? vatOf(was) : 0n);
    if (base !== 0n || vat !== 0n) rows.push({ kind: row.kind, id: row.id, date: row.date, title: row.title, baseMinor: base.toString(), vatMinor: vat.toString() });
  }
  for (const [key, row] of before) {
    if (now.has(key)) continue;
    rows.push({ kind: row.kind, id: row.id, date: row.date, title: row.title, baseMinor: (-BigInt(row.baseMinor)).toString(), vatMinor: (-vatOf(row)).toString() });
  }
  rows.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const base = rows.reduce((sum, row) => sum + BigInt(row.baseMinor), 0n);
  const vat = rows.reduce((sum, row) => sum + BigInt(row.vatMinor), 0n);
  const note = rows.length
    ? `После подачи: не вошло в декларацию — ${rows.length}, база ${euro(base.toString())}, IVA ${euro(vat.toString())}. Поправка следующим периодом или complementaria — решение владельца; Ledger ничего не применяет сам.`
    : `Квартал подан ${dayText(filed.at.slice(0, 10))}: цифры — как при подаче, после неё ничего не изменилось.`;
  return { ...filed.view, afterFiling: { filedAt: filed.at, rows, baseMinor: base.toString(), vatMinor: vat.toString(), note } };
}
