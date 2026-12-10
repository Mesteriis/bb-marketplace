// Words and small helpers of «IRPF»: quarter groups, asset groups, the result of model 100, forms to the wire.
import type { AnnualView, DeductionRow, DeductionsView } from "../../core/irpf/contract.ts";
import { assetGroups, type AssetGroup } from "../../core/irpf/assets.ts";
import type { IrpfYearDecisions } from "../../core/irpf/settings.ts";
import type { OpportunityLists } from "../../core/radar/opportunity-contract.ts";
import { amount } from "../kit/money.ts";
import { ledgerDay } from "../../core/settlements/ledger-day.ts";
import { parseEuro, treatmentLabels } from "../spain-tax/model.ts";

export const romanQuarter = ["I", "II", "III", "IV"] as const;

export const reasonLabels: Record<DeductionRow["reason"], string> = {
  expense: "расход Ledger", subscription: "подписка autónomo", business: "размечено владельцем",
};

export function rowTreatment(row: DeductionRow) {
  return row.treatment === "outside_vat" ? "Вне IVA (RETA, банк)" : treatmentLabels[row.treatment];
}

/** Short names for the select (a narrow pane cuts long options); the table's own name goes under it. */
const groupShort: Record<AssetGroup, string> = {
  buildings: "Здания", furniture: "Мебель, установки, прочее", machinery: "Машины", transport: "Транспорт",
  information: "Компьютеры и программы", tools: "Инструменты",
};
export const groupOptions = (Object.entries(assetGroups) as [AssetGroup, (typeof assetGroups)[AssetGroup]][])
  .map(([id, group]) => ({ id, label: `${group.number} · ${groupShort[id]} — ${group.ratePercent} %` }));
/** «Equipos para … — 26 %, до 10 лет» under the select. */
export const groupHint = (id: AssetGroup) => `${assetGroups[id].label} — ${assetGroups[id].ratePercent} %, до ${assetGroups[id].maxYears} лет`;

/** The quarter groups of the deductions, with their sums for the heading. */
export function quarterGroups(view: DeductionsView) {
  return view.quarters.map(quarter => ({
    quarter: quarter.quarter,
    label: `${romanQuarter[quarter.quarter - 1]} квартал · расходы ${amount(quarter.expensesMinor, "EUR")} · амортизация ${
      amount(quarter.depreciationMinor, "EUR")}`,
    rows: view.rows.filter(row => row.quarter === quarter.quarter),
  })).filter(group => group.rows.length > 0);
}

/** «К доплате», «К возврату» or why it is not counted. */
export function annualResult(view: AnnualView) {
  if (view.resultMinor === null) {
    return { value: "не считается", note: view.status === "non_resident" ? "не резидент Испании" : "шкалы года не заведены", tone: "warning" as const };
  }
  const minor = BigInt(view.resultMinor);
  if (minor > 0n) return { value: amount(view.resultMinor, "EUR"), note: "к доплате", tone: "warning" as const };
  if (minor < 0n) return { value: amount(view.resultMinor.slice(1), "EUR"), note: "к возврату", tone: "success" as const };
  return { value: amount("0", "EUR"), note: "к доплате нет", tone: undefined };
}

/** «1 234,56» → cents; empty → "0"; `null` — not a sum (negative is not a sum here). */
export function euroField(text: string): string | null {
  if (!text.trim()) return "0";
  const parsed = parseEuro(text);
  return parsed === null || parsed.startsWith("-") ? null : parsed;
}

export type SettingsDraft = { rate: string; withholding: string; income: string; tax: string; source: string;
  /** The criterion of imputation: "" — not set, "accrual" (devengo) or "cash" (cobros y pagos). */
  criterion: "" | "accrual" | "cash";
  /** Model 130, casilla 06: the withholdings of each quarter; all empty — not entered. */
  quarters: [string, string, string, string];
  /** Model 130, casilla 13: last year's net income — "" not entered, "none" no activity, "amount" the figure below. */
  previous: "" | "none" | "amount"; previousAmount: string;
  /** Art. 109.1 RIRPF: the share of last year's income with a withholding, percent («75,5»); "" — not entered. */
  share: string;
  /** Art. 58 and art. 32.3 LIRPF: "" — not set, "yes", "no". */
  children: "" | "yes" | "no"; start: "" | "yes" | "no";
  /** Art. 62.2 RIRPF: "" — not set (60/40), "whole", "split". */
  payment: "" | "whole" | "split" };

export const settingsDraft = (settings: IrpfYearDecisions): SettingsDraft => ({
  rate: settings.advanceRatePercent ? String(settings.advanceRatePercent) : "",
  withholding: settings.withholdingMinor === "0" ? "" : euroText(settings.withholdingMinor),
  income: settings.foreign ? euroText(settings.foreign.incomeMinor) : "",
  tax: settings.foreign ? euroText(settings.foreign.taxMinor) : "",
  source: settings.foreign?.source ?? "",
  criterion: settings.incomeCriterion ?? "",
  quarters: (settings.withholdingQuartersMinor?.map(minor => minor === "0" ? "" : euroText(minor)) ?? ["", "", "", ""]) as SettingsDraft["quarters"],
  previous: settings.previousNet?.kind ?? "",
  previousAmount: settings.previousNet?.kind === "amount" ? euroText(settings.previousNet.minor) : "",
  share: settings.previousWithholdingShareBps === undefined ? "" : euroText(String(settings.previousWithholdingShareBps)),
  children: settings.childrenMinimum ?? "", start: settings.startReduction ?? "", payment: settings.annualPayment ?? "",
});

/** The draft to the wire; a message when a field does not read. Russia's figures go together or not at all. */
export function settingsOf(year: number, draft: SettingsDraft, review: IrpfYearDecisions["review"], closed?: boolean): IrpfYearDecisions | string {
  const withholding = euroField(draft.withholding);
  if (withholding === null) return "Удержания: введите сумму, например 1 234,56.";
  const foreignGiven = [draft.income, draft.tax, draft.source].some(value => value.trim());
  let foreign: IrpfYearDecisions["foreign"] = null;
  if (foreignGiven) {
    const income = euroField(draft.income);
    const tax = euroField(draft.tax);
    if (!draft.income.trim() || !draft.tax.trim() || income === null || tax === null || income === "0") {
      return "Доход из России: укажите доход и налог в EUR.";
    }
    if (!draft.source.trim()) return "Доход из России: укажите источник сумм.";
    foreign = { incomeMinor: income, taxMinor: tax, source: draft.source.trim() };
  }
  const rate = draft.rate === "19" ? 19 : draft.rate === "20" ? 20 : null;
  const quarters = draft.quarters.map(euroField);
  const wrong = quarters.indexOf(null);
  if (wrong >= 0) return `Удержания ${["I", "II", "III", "IV"][wrong]} квартала: введите сумму, например 150,00.`;
  let previousNet: IrpfYearDecisions["previousNet"];
  if (draft.previous === "none") previousNet = { kind: "none" };
  if (draft.previous === "amount") {
    const minor = draft.previousAmount.trim() ? euroField(draft.previousAmount) : null;
    if (minor === null) return "Доход прошлого года: введите сумму, например 9 500,00.";
    previousNet = { kind: "amount", minor };
  }
  const share = draft.share.trim() ? euroField(draft.share) : undefined;
  if (share === null || (share !== undefined && BigInt(share) > 10_000n)) return "Доля дохода с удержанием: введите процент от 0 до 100, например 75,5.";
  return { year, advanceRatePercent: rate, withholdingMinor: withholding, foreign, review, ...closed ? { closed } : {},
    ...draft.criterion ? { incomeCriterion: draft.criterion } : {},
    ...draft.quarters.some(value => value.trim()) ? { withholdingQuartersMinor: quarters as [string, string, string, string] } : {},
    ...previousNet ? { previousNet } : {}, ...share === undefined ? {} : { previousWithholdingShareBps: Number(share) }, ...draft.children ? { childrenMinimum: draft.children } : {},
    ...draft.start ? { startReduction: draft.start } : {}, ...draft.payment ? { annualPayment: draft.payment } : {} };
}

/** «1 234,56» for a form field. */
export function euroText(minor: string) {
  const digits = minor.padStart(3, "0");
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${digits.slice(-2)}`;
}

/** «Общая выгоднее на 1 054,00 €» and the like. */
export function differenceText(minor: string | null) {
  if (minor === null) return null;
  const value = BigInt(minor);
  if (value === 0n) return "Итог одинаковый.";
  return value < 0n ? `Общая подача выгоднее на ${amount((-value).toString(), "EUR")}.` : `Индивидуальная подача выгоднее на ${amount(minor, "EUR")}.`;
}

/** A deduction the radar found that the estimate of model 100 does not count: shown, never applied. */
export type RadarDeductionLine = { id: string; title: string; state: "в работе" | "ожидает решения"; period: string;
  /** The verifier said the conditions are not all listed. */
  incomplete: boolean; estimate: string };

/** The radar's deductions taken in work and waiting in the queue, in work first; subsidies, missed and decided ones stay out. */
export function radarDeductionLines(lists: OpportunityLists): RadarDeductionLine[] {
  const deduction = (row: OpportunityLists["queue"][number]) => row.opportunity.kind === "deduction_state" || row.opportunity.kind === "deduction_regional";
  const line = (state: RadarDeductionLine["state"]) => (row: OpportunityLists["queue"][number]): RadarDeductionLine => ({
    id: row.opportunity.id, title: row.opportunity.title, state, period: row.opportunity.period, incomplete: row.opportunity.missingConditions.length > 0,
    estimate: row.opportunity.benefit.minor === null ? "оценка агента: не оценено, Ledger не проверял" : `${amount(row.opportunity.benefit.minor, "EUR")} — оценка агента, Ledger не проверял`,
  });
  return [...lists.inProgress.filter(deduction).map(line("в работе")), ...lists.queue.filter(deduction).map(line("ожидает решения"))];
}

/** The stored Bank of Russia rates as «Россия и резидентство» says them (small slice 10). */
export function cbrRatesText(view: { stored: number; last: { startedAt: string; finishedAt?: string; received: number; left: number; error: string | null } | null }) {
  if (!view.stored && !view.last) return "Курсы евро ЦБ РФ в Ledger: пока нет. Их запрашивает фоновый шаг при старте и раз в час.";
  const head = `Курсы евро ЦБ РФ в Ledger: ${view.stored ? `${view.stored} дн.` : "пока нет."}`;
  if (!view.last) return head;
  // By Ledger's day (Madrid), as the other dates of the screen (review 1 of small slice 10, finding 4).
  const day = ledgerDay(view.last.startedAt).split("-").reverse().join(".");
  return `${head} Последний запуск ${day}: получено ${view.last.received}, осталось ${view.last.left}.${view.last.error ? ` ${view.last.error}` : ""}`;
}

type CbrRatesData = { status: "loading" } | { status: "error"; message: string }
  | { status: "ready"; value: Parameters<typeof cbrRatesText>[0] };
/**
 * What the block of the rates shows (review 1 of small slice 10, finding 3): the stored rates' line, a run going on (it may
 * take up to a minute without the network), a refused call in words, a state that did not read.
 */
export function cbrRatesBlock(data: CbrRatesData, run: { busy: boolean; failure: string | null }) {
  const line = data.status === "ready" ? cbrRatesText(data.value) : data.status === "loading" ? "Загрузка курсов ЦБ…" : null;
  const error = run.failure !== null ? `Курсы ЦБ не обновлены: ${run.failure}`
    : data.status === "error" ? `Состояние курсов ЦБ не прочитано: ${data.message}` : null;
  return { line, progress: run.busy ? "Идёт обновление курсов ЦБ: дни запрашиваются по одному; после отказа банка — с паузой." : null, error,
    button: run.busy ? "Обновление…" : "Обновить курсы ЦБ", disabled: run.busy || data.status === "loading" };
}
