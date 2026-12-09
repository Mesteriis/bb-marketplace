// K3c-3 (spec §6.5): the composition a quarter closed without filing was closed with — its 303/349 rows, its IRPF deduction
// rows and its income, as a filing fixes them — and what differs from it now («изменено после закрытия»), both ways, by the
// code of «После подачи» (`applyFiledVat`, `deductionChanges`). Only a comparison: no calculation reads the snapshot, a
// quarter closed without filing is counted live. Pure: no host, no storage.
import type { DeductionsView } from "../irpf/contract.ts";
import { deductionChanges } from "../irpf/filed-period.ts";
import type { VatQuarterView, VatRow } from "../spain-tax/contract.ts";
import { applyFiledVat } from "../spain-tax/filed-period.ts";
import { dayText, euro, romanQuarter } from "../spain-tax/text.ts";

type DeductionRow = DeductionsView["rows"][number];
export type IncomeRow = { id: string; date: string; minor: string; description: string };
/** What a closing fixes: the quarter's view of 303 (with its 349 rows), its deduction rows, its income. */
export type CloseComposition = { vat: VatQuarterView; deductions: readonly DeductionRow[]; income: readonly IncomeRow[] };

const vatOf = (row: VatRow) => BigInt(row.kind === "sale" ? row.outputMinor : row.deductibleMinor);
const sum = (values: readonly bigint[]) => values.reduce((total, value) => total + value, 0n);
const counted = (row: DeductionRow) => row.irpfMinor !== null && row.assetId === null;
const signed = (value: bigint) => `${value < 0n ? "−" : "+"}${euro((value < 0n ? -value : value).toString())}`;

/** «Закрыть без подачи», what it will fix: said in the preview. */
export function compositionText(composition: CloseComposition): string[] {
  const rows = composition.vat.rows.filter(row => row.form !== "349");
  const part = (kind: VatRow["kind"], name: string) => {
    const own = rows.filter(row => row.kind === kind);
    return `${name} — ${own.length}, база ${euro(sum(own.map(row => BigInt(row.baseMinor))).toString())}, IVA ${euro(sum(own.map(vatOf)).toString())}`;
  };
  const only349 = composition.vat.rows.filter(row => row.form === "349");
  const deductions = composition.deductions.filter(counted);
  return [
    `Состав 303: ${part("sale", "продажи")}; ${part("purchase", "покупки")}`,
    ...only349.length ? [`Только 349: строк ${only349.length}, база ${euro(sum(only349.map(row => BigInt(row.baseMinor))).toString())}`] : [],
    `Вычеты IRPF: строк ${deductions.length} — ${euro(sum(deductions.map(row => BigInt(row.irpfMinor!))).toString())}`,
    `Доход квартала (IRPF): строк ${composition.income.length} — ${euro(sum(composition.income.map(row => BigInt(row.minor))).toString())}`,
  ];
}

type VatChange = { kind: string; id: string; date: string; title: string; baseMinor: string; vatMinor: string };

/** A row of form 349 — an intra-EU operation, as «Налоги Испании» place it (placed-sales `in349`). */
const in349 = (row: VatRow) => (row.treatment === "eu_b2b" || row.treatment === "eu_services") && row.form !== "303";

/** The 303 rows and the 349 rows now against the fixed view: appeared, changed, gone. */
function vatChanges(live: VatQuarterView, fixed: VatQuarterView, at: string): { of303: VatChange[]; of349: VatChange[] } {
  const of303 = applyFiledVat(live, { at, view: fixed, reason: "declaration", filedResultMinor: null }).afterFiling?.rows ?? [];
  const only = (view: VatQuarterView) => new Map(view.rows.filter(in349).map(row => [`${row.kind}:${row.id}`, row]));
  const [now, was] = [only(live), only(fixed)];
  const of349: VatChange[] = [];
  for (const [key, row] of now) {
    const base = BigInt(row.baseMinor) - BigInt(was.get(key)?.baseMinor ?? "0");
    if (base !== 0n) of349.push({ kind: row.kind, id: row.id, date: row.date, title: row.title, baseMinor: base.toString(), vatMinor: "0" });
  }
  for (const [key, row] of was) if (!now.has(key)) of349.push({ kind: row.kind, id: row.id, date: row.date, title: row.title, baseMinor: (-BigInt(row.baseMinor)).toString(), vatMinor: "0" });
  return { of303: [...of303], of349: of349.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)) };
}

/** «Изменено после закрытия» of a quarter: one line per row both ways, then the income's difference. */
export function afterClose(year: number, quarter: number, fixed: CloseComposition & { at: string }, live: CloseComposition,
  /** K3c-3.1: the parts a filing replaced since — compared with the filing («После подачи»), not with the closing. */
  replaced: { v303: boolean; v349: boolean; irpf: boolean } = { v303: false, v349: false, irpf: false }) {
  const head = `После закрытия ${romanQuarter[quarter - 1]} квартала ${year}`;
  const changes = vatChanges(live.vat, fixed.vat, fixed.at);
  const of303 = replaced.v303 ? [] : changes.of303;
  const of349 = replaced.v349 ? [] : changes.of349;
  const income = replaced.irpf ? 0n : sum(live.income.map(row => BigInt(row.minor))) - sum(fixed.income.map(row => BigInt(row.minor)));
  return [
    ...of303.map(row => ({ document: `${row.kind}:${row.id}`, text: `${head} — 303: ${row.title} — база ${euro(row.baseMinor)}, IVA ${euro(row.vatMinor)}` })),
    ...of349.map(row => ({ document: `${row.kind}:${row.id}`, text: `${head} — 349: ${row.title} — база ${euro(row.baseMinor)}` })),
    ...(replaced.irpf ? [] : deductionChanges(live.deductions, fixed.deductions, quarter))
      .map(row => ({ document: row.id, text: `${head} — IRPF: ${row.title} — ${euro(row.differenceMinor)}` })),
    ...income !== 0n ? [{ document: null, text: `${head}: доход ${signed(income)}` }] : [],
  ];
}

/** A snapshot fixed at the update (a quarter closed before K3c-3): said beside its quarter. */
export const migrationText = (year: number, quarter: number, day: string) =>
  `Состав ${romanQuarter[quarter - 1]} квартала ${year} зафиксирован при обновлении Ledger ${dayText(day)} по данным на ту дату, а не на дату закрытия — сверьте.`;

/**
 * A filing of the closed quarter supersedes its snapshot: what the filing holds against what the closing fixed, said in one
 * line of the journal — `null` when they agree. Each filed model is compared with its part (303: the view; 130: the
 * deduction rows and the income).
 */
export function supersedeReason(fixed: CloseComposition & { at: string }, filed: { vat?: VatQuarterView; form349?: VatQuarterView["form349"];
  deductions?: readonly DeductionRow[]; income?: readonly IncomeRow[] }, quarter: number): string | null {
  const parts: string[] = [];
  if (filed.vat) {
    const { of303 } = vatChanges(filed.vat, fixed.vat, fixed.at);
    if (of303.length) parts.push(`303 — строк ${of303.length}, база ${euro(sum(of303.map(row => BigInt(row.baseMinor))).toString())}, IVA ${euro(sum(of303.map(row => BigInt(row.vatMinor))).toString())}`);
  }
  // K3c-7: a filed 349 holds its form (by counterparty), not rows — its total base against the closing's intra-EU rows, said always.
  if (filed.form349) {
    const was = sum(fixed.vat.rows.filter(in349).map(row => BigInt(row.baseMinor)));
    const now = sum(filed.form349.rows.map(row => BigInt(row.baseMinor)));
    if (now === was) return parts.length ? `При подаче изменилось: ${parts.join("; ")}.` : `При подаче 349 база внутрисоюзных операций та же: ${euro(now.toString())}.`;
    parts.push(`349 — база ${signed(now - was)}`);
  }
  if (filed.deductions) {
    const changes = deductionChanges(filed.deductions, fixed.deductions, quarter);
    if (changes.length) parts.push(`вычеты IRPF — строк ${changes.length}, ${signed(sum(changes.map(row => BigInt(row.differenceMinor))))}`);
  }
  if (filed.income) {
    const income = sum(filed.income.map(row => BigInt(row.minor))) - sum(fixed.income.map(row => BigInt(row.minor)));
    if (income !== 0n) parts.push(`доход ${signed(income)}`);
  }
  return parts.length ? `При подаче изменилось: ${parts.join("; ")}.` : null;
}
