// A filed 303 keeps the quarter as it was filed (rows, casillas, result, 349). What appeared or changed later for that
// quarter is listed apart with its base and IVA and never applied: a correction in a later period or a complementaria is
// the owner's decision, not Ledger's.
import type { VatQuarterView, VatRow } from "./contract.ts";
import { dayText, euro, romanQuarter } from "./text.ts";

const vatOf = (row: VatRow) => BigInt(row.kind === "sale" ? row.outputMinor : row.deductibleMinor);

/** The filed quarter with what is different now listed apart. */
export function applyFiledVat(live: VatQuarterView, filed: { at: string; view: VatQuarterView; reason: "declaration" | "result" | "migration";
  filedResultMinor: string | null }): VatQuarterView {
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
  const day = dayText(filed.at.slice(0, 10));
  // Fixed at the update of a quarter filed before it: whether a later row was in the filed form cannot be known.
  const changes = !rows.length ? filed.reason === "migration" ? "" : "После фиксации ничего не изменилось."
    : filed.reason === "migration"
      ? `После фиксации при обновлении изменилось — ${rows.length}, база ${euro(base.toString())}, IVA ${euro(vat.toString())}: вошло ли это в поданную декларацию, Ledger не знает — сверьте с поданной формой. Поправка следующим периодом или complementaria — решение владельца; Ledger ничего не применяет сам.`
      : `После фиксации: не вошло в декларацию — ${rows.length}, база ${euro(base.toString())}, IVA ${euro(vat.toString())}. Поправка следующим периодом или complementaria — решение владельца; Ledger ничего не применяет сам.`;
  // The entered result against the fixed composition: a difference is shown, never hidden.
  const fixedResult = filed.view.resultMinor;
  const difference = filed.filedResultMinor !== null && fixedResult !== null && filed.filedResultMinor !== fixedResult
    ? `Внесённый результат подачи ${euro(filed.filedResultMinor)}, по зафиксированному составу ${euro(fixedResult)} — расхождение ${euro(
      (BigInt(fixedResult) - BigInt(filed.filedResultMinor) < 0n ? BigInt(filed.filedResultMinor) - BigInt(fixedResult) : BigInt(fixedResult) - BigInt(filed.filedResultMinor)).toString())}: сверьте с поданной формой.`
    : null;
  const head = filed.reason !== "migration" ? `Зафиксировано ${day} (запись в архиве AEAT).`
    : filed.filedResultMinor === null
      ? `Подан до обновления Ledger: зафиксировано при обновлении ${day}, цифры подачи не внесены — внесите результат поданной формы.`
      : `Подан до обновления Ledger: состав зафиксирован при обновлении ${day} по данным на ту дату.`;
  const note = [head, difference, changes].filter(Boolean).join(" ");
  const issues = difference ? [...filed.view.issues, `${romanQuarter[filed.view.quarter - 1]} квартал ${filed.view.year}: ${difference}`] : filed.view.issues;
  return { ...filed.view, issues, afterFiling: { filedAt: filed.at, basis: filed.reason, filedResultMinor: filed.filedResultMinor, rows,
    baseMinor: base.toString(), vatMinor: vat.toString(), note } };
}
