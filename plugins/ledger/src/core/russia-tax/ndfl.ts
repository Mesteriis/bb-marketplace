// НДФЛ of a year from the payslips of the employment contract: the tax by the rule of the owner's status against what
// the employer withheld — to pay or to get back. Rubles only; for reference, waiting for the lawyers.
import { ndflRules, progressiveTax, wholeRubles } from "./rules.ts";

export type NdflMonth = {
  month: string;
  /** `null` — the payslip of the month is not read. */
  accruedMinor: string | null; ndflMinor: string | null; document: string | null;
};
export type NdflInput = {
  year: number; today: string; status: "resident" | "nonresident";
  /** Remote work under an employment contract with a Russian organisation (ЭКОС). */
  remote: boolean; months: readonly NdflMonth[];
};

export type NdflView = {
  year: number; currency: "RUB"; review: "needs_review"; status: "resident" | "nonresident"; rule: string | null;
  months: { month: string; state: "ok" | "missing" | "unrecognized"; accruedMinor: string | null; ndflMinor: string | null; document: string | null }[];
  baseMinor: string; taxMinor: string | null; withheldMinor: string;
  /** Tax − withheld: positive — to pay, negative — to get back; `null` when not counted. */
  differenceMinor: string | null; result: "доплата" | "возврат" | "нет разницы" | null;
  complete: boolean; deductionsAvailable: boolean; issues: string[]; sources: readonly string[];
};

const monthText = (month: string) => `${month.slice(5, 7)}.${month.slice(0, 4)}`;

/** The months to look at: from the first payslip of the year through the last closed month. */
function span(year: number, today: string, months: readonly NdflMonth[]) {
  const own = months.filter(row => row.month.startsWith(`${year}-`)).map(row => row.month).sort();
  if (!own.length) return [];
  const lastClosed = today.slice(0, 4) === String(year) ? Number(today.slice(5, 7)) - 1 : Number(today.slice(0, 4)) > year ? 12 : 0;
  const first = Number(own[0].slice(5, 7));
  const last = Math.max(lastClosed, Number(own.at(-1)!.slice(5, 7)));
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => `${year}-${String(first + index).padStart(2, "0")}`);
}

export function ndflYear(input: NdflInput): NdflView {
  const rules = ndflRules(input.year);
  const byMonth = new Map(input.months.map(row => [row.month, row]));
  const months = span(input.year, input.today, input.months).map(month => {
    const row = byMonth.get(month);
    const state = !row ? "missing" as const : row.accruedMinor === null || row.ndflMinor === null ? "unrecognized" as const : "ok" as const;
    return { month, state, accruedMinor: row?.accruedMinor ?? null, ndflMinor: row?.ndflMinor ?? null, document: row?.document ?? null };
  });
  const base = months.reduce((sum, row) => sum + BigInt(row.accruedMinor ?? "0"), 0n);
  const withheld = months.reduce((sum, row) => sum + BigInt(row.ndflMinor ?? "0"), 0n);
  const gaps = months.filter(row => row.state !== "ok");
  const issues = gaps.length ? [`Нет данных за месяцы: ${gaps.map(row => monthText(row.month)).join(", ")} — итог неполный.`] : [];
  const common = { year: input.year, currency: "RUB" as const, review: "needs_review" as const, status: input.status, months,
    baseMinor: base.toString(), withheldMinor: withheld.toString(), deductionsAvailable: input.status === "resident" };
  if (!rules) {
    return { ...common, rule: null, taxMinor: null, differenceMinor: null, result: null, complete: false, sources: [],
      issues: [`Правила НДФЛ ${input.year} года не заведены: налог не считается.`] };
  }
  const [tax, rule] = input.status === "resident"
    ? [progressiveTax(rules.resident, base), "Резидент: шкала ст. 224 п. 1 НК РФ (13–22 %)."]
    : input.remote
      ? [progressiveTax(rules.remoteNonresident, base), "Нерезидент, дистанционная работа по трудовому договору с российской организацией: шкала ст. 224 п. 3.1 НК РФ (13–22 %)."]
      : [wholeRubles(base * rules.otherNonresidentBps), "Нерезидент, доход не от дистанционной работы на российскую организацию: 30 % (ст. 224 п. 3 НК РФ)."];
  const difference = tax - withheld;
  return { ...common, rule, taxMinor: tax.toString(), differenceMinor: difference.toString(),
    result: difference > 0n ? "доплата" : difference < 0n ? "возврат" : "нет разницы", complete: gaps.length === 0 && months.length > 0,
    issues: months.length ? issues : ["Расчётных листков за год нет."], sources: rules.sources };
}
