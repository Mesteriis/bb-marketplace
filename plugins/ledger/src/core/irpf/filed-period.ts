// A quarter whose model 130 is filed keeps the deduction rows it was filed with. What appeared or changed later for that
// quarter (a late invoice, a compensation received after it) is listed apart with its difference and never applied: a
// correction in a later period or a complementaria is the owner's decision, not Ledger's.
import type { DeductionsView } from "./contract.ts";

type Row = DeductionsView["rows"][number];
/** `reason: migration` — filed before this version: the rows are those of the update day, not of the filing. */
export type FiledDeductions = { quarter: number; rows: readonly Row[]; reason?: "declaration" | "result" | "migration"; at?: string };
const romans = ["I", "II", "III", "IV"];

const counted = (row: Row) => row.irpfMinor !== null && row.assetId === null;
const amount = (row: Row | undefined) => row && counted(row) ? row.irpfMinor : null;

/** A quarter's deduction rows now against the rows it was fixed with (a filing, or a closing without filing — K3c-3): what
 * appeared, changed or went, with its difference — one code for «После подачи» and «изменено после закрытия». */
export function deductionChanges(live: readonly Row[], fixed: readonly Row[], quarter: number) {
  const result: { quarter: number; id: string; date: string; title: string; filedMinor: string | null; nowMinor: string | null; differenceMinor: string }[] = [];
  const byId = new Map(fixed.map(row => [row.id, row]));
  for (const row of live) {
    const was = amount(byId.get(row.id));
    const now = amount(row);
    const difference = BigInt(now ?? "0") - BigInt(was ?? "0");
    if (difference !== 0n) result.push({ quarter, id: row.id, date: row.date, title: row.title, filedMinor: was, nowMinor: now, differenceMinor: difference.toString() });
  }
  for (const row of fixed) {
    if (live.some(item => item.id === row.id) || amount(row) === null) continue;
    result.push({ quarter, id: row.id, date: row.date, title: row.title, filedMinor: amount(row), nowMinor: null, differenceMinor: (-BigInt(amount(row)!)).toString() });
  }
  return result;
}

/** The view with the filed quarters' rows as filed and the later differences apart; unchanged when nothing is filed. */
export function applyFiledDeductions(view: DeductionsView, filed: readonly FiledDeductions[]): DeductionsView {
  const own = filed.filter(row => row.rows.every(item => item.date.startsWith(`${view.year}-`)));
  if (!own.length) return view;
  const frozen = new Map(own.map(row => [row.quarter, row.rows]));
  // A quarter fixed at the update (filed before it): whether a later row was in the filed form is unknown.
  const unknown = (quarter: number) => own.some(row => row.quarter === quarter && row.reason === "migration") ? { unknown: true as const } : {};
  const after: NonNullable<DeductionsView["afterFiling"]> = [];
  for (const [quarter, rows] of frozen) {
    after.push(...deductionChanges(view.rows.filter(row => row.quarter === quarter), rows, quarter).map(row => ({ ...row, ...unknown(quarter) })));
  }
  const rows = [...view.rows.filter(row => !frozen.has(row.quarter)), ...own.flatMap(row => row.rows)]
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const sum = (list: readonly Row[]) => list.filter(counted).reduce((total, row) => total + BigInt(row.irpfMinor!), 0n);
  const quarters = view.quarters.map(row => {
    if (!frozen.has(row.quarter)) return row;
    const list = rows.filter(item => item.quarter === row.quarter);
    const expenses = sum(list);
    return { ...row, expensesMinor: expenses.toString(), totalMinor: (expenses + BigInt(row.depreciationMinor)).toString(), count: list.filter(counted).length };
  });
  const expenses = sum(rows);
  const migrated = own.filter(row => row.reason === "migration").map(row => `130 за ${romans[row.quarter - 1]} квартал подан до обновления Ledger: строки вычетов зафиксированы при обновлении ${row.at ? row.at.slice(0, 10).split("-").reverse().join(".") : ""} по данным на ту дату, а не на дату подачи — сверьте с поданной формой.`);
  const total = (list: typeof after) => signed(list.reduce((sum, row) => sum + BigInt(row.differenceMinor), 0n));
  const known = after.filter(row => !row.unknown);
  const fixedAtUpdate = after.filter(row => row.unknown);
  const issues = [...view.issues,
    ...known.length ? [`После подачи 130: не вошло в декларацию — ${known.length}, разница ${total(known)}. Поправка следующим периодом или complementaria — решение владельца; Ledger ничего не применяет сам.`] : [],
    ...fixedAtUpdate.length ? [`После фиксации 130 при обновлении изменилось — ${fixedAtUpdate.length}, разница ${total(fixedAtUpdate)}: вошло ли это в поданную декларацию, Ledger не знает — сверьте с поданной формой.`] : [],
    ...migrated];
  return { ...view, rows, quarters, expensesMinor: expenses.toString(), totalMinor: (expenses + BigInt(view.depreciationMinor)).toString(), issues,
    afterFiling: after.sort((a, b) => a.quarter - b.quarter || a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) };
}

function signed(minor: bigint) {
  const value = minor < 0n ? -minor : minor;
  const whole = (value / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, " ");
  return `${minor < 0n ? "−" : "+"}${whole},${(value % 100n).toString().padStart(2, "0")} €`;
}
