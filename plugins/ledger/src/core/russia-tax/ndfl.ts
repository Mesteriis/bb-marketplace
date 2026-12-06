// НДФЛ of a year from the payslips of the employment contract: the tax by the rule of the owner's status against what
// the employer withheld — to pay or to get back. Rubles only; for reference, waiting for the lawyers.
import { ndflRules, progressiveTax, wholeRubles } from "./rules.ts";

export type NdflMonth = {
  month: string;
  /** `null` — the payslip of the month is not read. */
  accruedMinor: string | null; ndflMinor: string | null; document: string | null;
  /** «Общий облагаемый доход» of the year to date, as the payslip states it; absent or `null` — not stated. */
  taxableYtdMinor?: string | null;
};
export type NdflInput = {
  year: number; today: string; status: "resident" | "nonresident";
  /** Remote work under an employment contract with a Russian organisation (ЭКОС). */
  remote: boolean; months: readonly NdflMonth[];
  /** The first month of the employment when known (`2026-03`): months before it are not «нет данных». */
  startMonth?: string | null;
};

export type NdflView = {
  year: number; currency: "RUB"; review: "needs_review"; status: "resident" | "nonresident"; rule: string | null;
  months: { month: string; state: "ok" | "missing" | "unrecognized"; accruedMinor: string | null; ndflMinor: string | null; document: string | null;
    /** The month's taxable base: the difference of «Общий облагаемый доход» (`taxable`), else «Начислено» (`accrued`). */
    baseMinor: string | null; baseFrom: "taxable" | "accrued" | null;
    /** Withholding by the rule, cumulative (ст. 226 п. 3): the tax on the base to date minus the tax to the month before. */
    expectedMinor: string | null;
    /** By the rule − withheld: positive — withheld too little. */
    differenceMinor: string | null }[];
  baseMinor: string; taxMinor: string | null; withheldMinor: string;
  /** Tax − withheld: positive — to pay, negative — to get back; `null` when not counted. */
  differenceMinor: string | null; result: "доплата" | "возврат" | "нет разницы" | null;
  complete: boolean; deductionsAvailable: boolean; issues: string[]; sources: string[];
};

const monthText = (month: string) => `${month.slice(5, 7)}.${month.slice(0, 4)}`;

const rubText = (minor: bigint) => {
  const whole = (minor / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, " ");
  return `${whole},${(minor % 100n).toString().padStart(2, "0")} ₽`;
};

/** The months to look at: from January (or the employment's first month) through the last closed month. */
function span(year: number, today: string, months: readonly NdflMonth[], startMonth: string | null) {
  const own = months.filter(row => row.month.startsWith(`${year}-`)).map(row => row.month).sort();
  if (!own.length) return [];
  const lastClosed = today.slice(0, 4) === String(year) ? Number(today.slice(5, 7)) - 1 : Number(today.slice(0, 4)) > year ? 12 : 0;
  const started = startMonth && startMonth.startsWith(`${year}-`) ? Number(startMonth.slice(5, 7)) : 1;
  const first = Math.min(started, Number(own[0].slice(5, 7)));
  const last = Math.max(lastClosed, Number(own.at(-1)!.slice(5, 7)));
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, index) => `${year}-${String(first + index).padStart(2, "0")}`);
}

export function ndflYear(input: NdflInput): NdflView {
  const rules = ndflRules(input.year);
  const byMonth = new Map(input.months.map(row => [row.month, row]));
  const [taxOn, rule] = !rules ? [null, null] : input.status === "resident"
    ? [(base: bigint) => progressiveTax(rules.resident, base), "Резидент: шкала ст. 224 п. 1 НК РФ (13–22 %)."]
    : input.remote
      ? [(base: bigint) => progressiveTax(rules.remoteNonresident, base),
        "Нерезидент, дистанционная работа по трудовому договору с российской организацией: шкала ст. 224 п. 3.1 НК РФ (13–22 %)."]
      : [(base: bigint) => wholeRubles(base * rules.otherNonresidentBps),
        "Нерезидент, доход не от дистанционной работы на российскую организацию: 30 % (ст. 224 п. 3 НК РФ)."];
  // The base to date: «Общий облагаемый доход» when the payslip states it, else the previous one plus «Начислено».
  let cumulative = 0n;
  const corrections: { month: string; from: bigint; to: bigint }[] = [];
  const months = span(input.year, input.today, input.months, input.startMonth ?? null).map(month => {
    const row = byMonth.get(month);
    const state = !row ? "missing" as const : row.accruedMinor === null || row.ndflMinor === null ? "unrecognized" as const : "ok" as const;
    // The payslip's taxable income to date is the base to date — a lower one too (a correction): read, and said to reconcile.
    const ytd = row?.taxableYtdMinor ?? null;
    if (ytd !== null && BigInt(ytd) < cumulative) corrections.push({ month, from: cumulative, to: BigInt(ytd) });
    const baseFrom = ytd !== null ? "taxable" as const : row?.accruedMinor != null ? "accrued" as const : null;
    const before = cumulative;
    if (baseFrom === "taxable") cumulative = BigInt(ytd!);
    else if (baseFrom === "accrued") cumulative += BigInt(row!.accruedMinor!);
    const expected = baseFrom && taxOn ? taxOn(cumulative) - taxOn(before) : null;
    const difference = expected !== null && row?.ndflMinor != null ? expected - BigInt(row.ndflMinor) : null;
    return { month, state, accruedMinor: row?.accruedMinor ?? null, ndflMinor: row?.ndflMinor ?? null, document: row?.document ?? null,
      baseMinor: baseFrom ? (cumulative - before).toString() : null, baseFrom, expectedMinor: expected?.toString() ?? null,
      differenceMinor: difference?.toString() ?? null };
  });
  const withheld = months.reduce((sum, row) => sum + BigInt(row.ndflMinor ?? "0"), 0n);
  const gaps = months.filter(row => row.state !== "ok");
  const issues = gaps.length ? [`Нет данных за месяцы: ${gaps.map(row => monthText(row.month)).join(", ")} — итог неполный.`] : [];
  const accrued = months.filter(row => row.baseFrom === "accrued");
  if (accrued.length) issues.push(`База за ${accrued.map(row => monthText(row.month)).join(", ")} — «Начислено»: «Общий облагаемый доход» в листке не указан; необлагаемые выплаты (ст. 217 НК РФ) завысят базу.`);
  for (const row of corrections) {
    issues.push(`Нужна сверка: «Общий облагаемый доход» в листке ${monthText(row.month)} меньше прежнего (${rubText(row.from)} → ${rubText(row.to)}) — корректировка базы; проверьте документ работодателя, возврат по ней не доказан.`);
  }
  const off = months.filter(row => row.differenceMinor !== null && row.differenceMinor !== "0");
  if (off.length) issues.push(`Удержание расходится с правилом по месяцам: ${off.map(row => {
    const difference = BigInt(row.differenceMinor!);
    return `${monthText(row.month)} — ${difference > 0n ? `недоудержано ${rubText(difference)}` : `удержано больше на ${rubText(-difference)}`}`;
  }).join("; ")}.`);
  const common = { year: input.year, currency: "RUB" as const, review: "needs_review" as const, status: input.status, months,
    baseMinor: cumulative.toString(), withheldMinor: withheld.toString(), deductionsAvailable: input.status === "resident" };
  if (!taxOn) {
    return { ...common, rule: null, taxMinor: null, differenceMinor: null, result: null, complete: false, sources: [],
      issues: [`Правила НДФЛ ${input.year} года не заведены: налог не считается.`] };
  }
  const tax = taxOn(cumulative);
  const difference = tax - withheld;
  return { ...common, rule, taxMinor: tax.toString(), differenceMinor: difference.toString(),
    result: difference > 0n ? "доплата" : difference < 0n ? "возврат" : "нет разницы", complete: gaps.length === 0 && months.length > 0 && !corrections.length,
    issues: months.length ? issues : ["Расчётных листков за год нет."], sources: [...rules!.sources] };
}
