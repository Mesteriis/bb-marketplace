// «Налоговая цель года» (Spain): the year's IRPF advances by model 130 from what Ledger already holds. Ordinary IRPF,
// estimación directa normal, 20 % of the net income of the activity year to date, through `tax-forecast`. Every
// figure is an estimate waiting for the gestoría (PBA). The Russian contour (salary, НДФЛ) never enters.
import { isAeatTaxPayment } from "../personal/tax-payment.ts";
import { addDays, daysBetween } from "../subscriptions/dates.ts";
import { filingDeadline, periodFor } from "../tax-forecast/calendar.ts";
import { forecastTax, type VatEntry } from "../tax-forecast/index.ts";
import { simplifiedAllowance } from "../tax-forecast/irpf.ts";
import type { TaxTarget } from "./contract.ts";

export type CashOperation = {
  account: string; id: string; date: string; minor: string; currency: string; description: string; accountTitle: string;
  region: "ES" | "RU"; sphere: string; category: string | null;
  /** Who set the sphere: `owner` or `rule` are the owner's word; `default` follows the account. */
  source: string;
  invoice: unknown | null; expense: unknown | null; subscription: { id: string; title: string } | null;
};
export type SubscriptionFact = {
  id: string; title: string; region: "ES" | "RU"; currency: string; sphere: "personal" | "business"; category: string | null;
  reimbursedBy: string | null;
};
/** A payment of the AEAT archive, by the model and year of its declaration. */
export type ArchivePayment = {
  id: string; model: string; year: number;
  /** The quarter of the declaration's period (1T–4T); `null` when the period is not a quarter. */
  quarter: number | null; paidOn: string; minor: string; bank: { account: string; operationId: string } | null;
};

/** The IRPF regime of the activity: from a tax planning profile when there is one. */
export type TaxRegime = {
  method: "normal" | "simplified"; activity: "business" | "professional"; startsOn: string | null; source: string; confirmed: boolean;
};

const scenario = { kind: "scenario", id: "cashflow-owner-irpf-130" } as const;
/** No art. 110.3(c) reduction: the last year's net income is taken as above EUR 12,000 (an assumption for PBA). */
const previousAboveReduction = "1200001";
const sourceLimit = 50;
export function assumptionsFor(regime: TaxRegime, year: number) {
  return [
    `Авансы 20 % по модели 130 с начала года${regime.startsOn && regime.startsOn > `${year}-01-01` ? ` деятельности (${regime.startsOn.split("-").reverse().join(".")})` : ""}.`,
    ...regime.method === "simplified" ? [
      "Gastos de difícil justificación (estimación directa simplificada): 5 % чистого дохода до 2 000 € в год (ст. 30.2.4 RIRPF); на 2026 год +5 п. п. до 3 000 € (DA 67 LIRPF, RDL 43/2026), в авансе IV квартала 2026.",
    ] : [],
    "Клиенты не удерживают IRPF: удержания 0.",
    "Уменьшение по ст. 110.3(c) не применяется: доход прошлого года считается выше 12 000 €.",
    "Вычеты — расходы Ledger, подписки autónomo и операции, размеченные владельцем как autónomo; амортизация, Amazon Business и IVA поставщиков — в части «Налоги Испании».",
    "Авансом 130 считается списание «Pago de impuestos» на сумму начисленного за квартал в окне его срока или платёж 130 архива AEAT.",
    "Российский контур (зарплата, НДФЛ у работодателя) не входит.",
  ];
}
export const romanQuarter = ["I", "II", "III", "IV"] as const;

/** The nearest quarterly AEAT deadline on or after a payment's day: the period it most likely paid. */
export function aeatDeadline(date: string) {
  const year = Number(date.slice(0, 4));
  for (const [periodYear, month] of [[year - 1, 12], [year, 3], [year, 6], [year, 9], [year, 12]] as const) {
    const period = periodFor(periodYear, month, "quarterly");
    const deadline = filingDeadline(period, "quarterly");
    if (deadline.dueOn >= date) return { year: periodYear, dueOn: deadline.dueOn };
  }
  throw new Error("Срок AEAT не найден.");
}

const latest = <T extends { date: string }>(rows: T[]) => ({
  count: rows.length, rows: rows.sort((a, b) => a.date.localeCompare(b.date)).slice(-sourceLimit),
});
const positive = (value: bigint) => value > 0n ? value : 0n;
const abs = (minor: string) => minor.startsWith("-") ? minor.slice(1) : minor;
/** A bank payment and an archive one this close are one payment. */
const sameDays = 10;

/** Model 130 of one quarter: its period and the filing window from the AEAT calendar of `tax-forecast`. */
export function quarterOf(year: number, quarter: number) {
  const period = periodFor(year, quarter * 3, "quarterly");
  const deadline = filingDeadline(period, "quarterly");
  return { quarter, from: period.from, through: period.through, opensOn: deadline.opensOn!, dueOn: deadline.dueOn, certainty: deadline.status };
}

/** The year whose advances are in play: until the deadline of its fourth quarter (30 January) it is the last one. */
export function targetYear(today: string) {
  const year = Number(today.slice(0, 4));
  return today <= quarterOf(year - 1, 4).dueOn ? year - 1 : year;
}

export function yearTaxTarget(input: {
  today: string; operations: readonly CashOperation[]; subscriptions: ReadonlyMap<string, SubscriptionFact>;
  archivePayments: readonly ArchivePayment[]; regime: TaxRegime;
}): TaxTarget {
  const { today, regime } = input;
  const year = targetYear(today);
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const until = today < yearEnd ? today : yearEnd;
  // Before the activity began there is nothing of it to count (the empty quarters before the alta).
  const from = regime.startsOn && regime.startsOn > yearStart ? regime.startsOn : yearStart;
  const linked = new Set(input.archivePayments.flatMap(row => row.bank ? [`${row.bank.account}\u0000${row.bank.operationId}`] : []));
  const income: TaxTarget["sources"]["income"]["rows"] = [];
  const expenses: TaxTarget["sources"]["expenses"]["rows"] = [];
  const bankTaxes: CashOperation[] = [];
  let foreignIncome = 0;
  for (const row of input.operations) {
    if (row.region !== "ES") continue;
    const debit = row.minor.startsWith("-");
    const taxPayment = debit && isAeatTaxPayment(row.description);
    // «Не учитывать» is the owner's word: such a payment counts nowhere.
    if (taxPayment) {
      if (row.sphere !== "excluded" && row.currency === "EUR" && row.date >= yearStart && row.date <= today
        && !linked.has(`${row.account}\u0000${row.id}`)) bankTaxes.push(row);
      continue;
    }
    if (row.date < from || row.date > until) continue;
    const source = { account: row.account, accountTitle: row.accountTitle, id: row.id, date: row.date, description: row.description,
      minor: abs(row.minor) };
    if (!debit && row.minor !== "0" && row.invoice) {
      if (row.currency !== "EUR") foreignIncome++;
      else income.push(source);
      continue;
    }
    if (!debit || row.currency !== "EUR" || row.category === "taxes" || row.sphere === "transfer" || row.sphere === "excluded") continue;
    const subscription = row.subscription ? input.subscriptions.get(row.subscription.id) : undefined;
    // A charge the client reimburses comes back: it does not lower the base.
    if (subscription?.reimbursedBy) continue;
    // Deductions: Ledger expenses, autónomo subscriptions and what the owner (or his rule) marked autónomo — not the
    // default sphere of the autónomo account, which takes every coffee paid from it.
    const marked = row.sphere === "business" && (row.source === "owner" || row.source === "rule");
    const reason = row.expense ? "expense" : subscription?.sphere === "business" ? "subscription" : marked ? "business" : null;
    if (reason) expenses.push({ ...source, reason });
  }
  const total = (rows: readonly { minor: string }[]) => rows.reduce((sum, row) => sum + BigInt(row.minor), 0n);
  const netThrough = (date: string) => total(income.filter(row => row.date <= date)) - total(expenses.filter(row => row.date <= date));

  // Cumulative 20 % to the end of each quarter (or today), less the earlier quarters' own advances.
  const currentQuarter = today <= yearEnd ? Math.ceil(Number(today.slice(5, 7)) / 3) : 4;
  const issues = new Set<string>();
  let accruedBefore = 0n;
  let cumulative: bigint | null = 0n;
  const accrued: (bigint | null)[] = [];
  for (let quarter = 1; quarter <= currentQuarter; quarter++) {
    const period = quarterOf(year, quarter);
    if (regime.startsOn && period.through < regime.startsOn) {
      accrued.push(0n);
      continue;
    }
    const on = quarter === currentQuarter && until < period.through ? until : period.through;
    const result = forecastTax({
      rule: "irpf-direct", basis: scenario, territory: "common", date: on, method: regime.method, activity: regime.activity,
      withholdingShareBps: 0, netBeforeAllowanceMinor: netThrough(on).toString(), withholdingYtdMinor: "0",
      ...regime.method === "simplified" ? { excludeSimplifiedAllowance: false } : {},
      priorAdvanceBeforeReductionMinor: "0", previousNetIncomeMinor: previousAboveReduction,
    });
    if (!result.estimate || cumulative === null) {
      for (const issue of result.issues) issues.add(issue);
      cumulative = null;
      accrued.push(null);
      continue;
    }
    cumulative = BigInt(result.estimate.amountMinor);
    const own = positive(cumulative - accruedBefore);
    accrued.push(own);
    accruedBefore += own;
  }

  // Payments: the archive's 130 is the payment; a bank «Pago de impuestos» is an advance only when it pays the
  // accrued sum of a quarter in its filing window and is not that same archive payment again.
  const payments: TaxTarget["sources"]["payments"]["rows"] = [];
  const paid = new Array<bigint>(5).fill(0n);
  const archive = input.archivePayments.filter(row => row.model === "130" && row.year === year).map(row => ({
    ...row, quarter: row.quarter ?? quarterOfPayment(year, row.paidOn),
  }));
  for (const row of archive) {
    payments.push({ kind: "archive", id: row.id, date: row.paidOn, minor: row.minor, label: "Modelo 130", quarter: row.quarter,
      deadline: row.quarter ? quarterOf(year, row.quarter).dueOn : null });
    if (row.quarter) paid[row.quarter] += BigInt(row.minor);
  }
  const usedArchive = new Set<string>();
  const matchedBank = new Set<number>();
  for (const row of bankTaxes.sort((a, b) => a.date.localeCompare(b.date))) {
    const minor = abs(row.minor);
    const twin = archive.find(item => !usedArchive.has(item.id) && item.minor === minor
      && Math.abs(daysBetween(item.paidOn, row.date)) <= sameDays);
    if (twin) {
      usedArchive.add(twin.id);
      continue;
    }
    const quarter = [1, 2, 3, 4].find(index => {
      if (index > accrued.length || matchedBank.has(index)) return false;
      const own = quarterOf(year, index);
      return row.date >= own.opensOn && row.date <= addDays(own.dueOn, sameDays) && accrued[index - 1] !== null
        && accrued[index - 1]! > 0n && accrued[index - 1]!.toString() === minor && paid[index] === 0n;
    });
    const base = { id: `${row.account}:${row.id}`, date: row.date, minor, label: row.description };
    if (quarter) {
      matchedBank.add(quarter);
      paid[quarter] += BigInt(minor);
      payments.push({ ...base, kind: "bank", quarter, deadline: quarterOf(year, quarter).dueOn });
    } else payments.push({ ...base, kind: "other", quarter: null, deadline: null });
  }

  // What was paid covers the quarters in order: an overpaid quarter covers the next one, as the cumulative 130 does.
  let left = paid.reduce((sum, value) => sum + value, 0n);
  const quarters: TaxTarget["quarters"] = [1, 2, 3, 4].map(index => {
    const { certainty: _, ...own } = quarterOf(year, index);
    const owed = index > accrued.length ? 0n : accrued[index - 1];
    let unpaid: bigint | null = null;
    if (owed !== null) {
      const covered = owed < left ? owed : left;
      left -= covered;
      unpaid = owed - covered;
    }
    const state: TaxTarget["quarters"][number]["state"] = regime.startsOn && own.through < regime.startsOn ? "before_start"
      : index > accrued.length ? "upcoming"
      : index === currentQuarter && today <= own.through ? "accruing"
      : owed === null ? "accruing"
      : owed === 0n ? "nothing"
      : unpaid === 0n ? "paid"
      : today > own.dueOn ? "overdue" : "due";
    return { ...own, accruedMinor: owed === null ? null : owed.toString(), paidMinor: paid[index].toString(),
      unpaidMinor: unpaid === null ? null : unpaid.toString(), state };
  });

  const incomeTotal = total(income);
  const expenseTotal = total(expenses);
  const net = incomeTotal - expenseTotal;
  // Model 130 returns nothing: the year's advances are the quarters' own ones, even when a later quarter turns lower.
  const advance = accrued.some(value => value === null) ? null : accrued.reduce((sum: bigint, value) => sum + value!, 0n);
  const paidTotal = paid.reduce((sum, value) => sum + value, 0n);
  const other = total(payments.filter(row => row.kind === "other"));
  const allowance = regime.method === "simplified" ? simplifiedAllowance(net, year, currentQuarter) : null;
  const status = advance !== null ? "estimated" : issues.has("unsupported-year") ? "unsupported" : "needs_data";
  const notes: string[] = [];
  if (regime.startsOn && regime.startsOn > today) notes.push("Деятельность ещё не началась: авансов нет.");
  if (status === "unsupported") notes.push(`Правила IRPF ${year} года не заведены: аванс не считается.`);
  else if (issues.has("comparison")) {
    notes.push(`Авансы ${year}: ставка 19 или 20 % зависит от оборота ${year - 2} года (ст. 101.11 LIRPF) — ждёт PBA.`);
  } else if (status === "needs_data") notes.push(`Аванс не считается: не хватает данных (${[...issues].join(", ")}) — ждёт PBA.`);
  if (!payments.some(row => row.kind !== "other")) notes.push("Нет данных об уплате авансов: внесено считается 0.");
  if (other > 0n) notes.push("Другие налоговые платежи не отнесены к авансам 130: renta, 303 или иное — ждёт PBA.");
  if (foreignIncome) notes.push(`Оплаты клиентов не в EUR не учтены: ${foreignIncome}.`);
  notes.push(`Годовая декларация ${year}: возможен учёт дохода из России — уточняется с PBA.`);

  // The quarter to pay next: one due now in its window (or overdue), otherwise the current one.
  const next = quarters.find(row => row.state === "due") ?? quarters.find(row => row.state === "accruing")
    ?? quarters.find(row => row.state === "upcoming");
  const nextFull = next && quarterOf(year, next.quarter);
  return {
    review: "needs_review", year, status,
    regime: { method: regime.method, startsOn: regime.startsOn, source: regime.source, confirmed: regime.confirmed },
    allowanceMinor: allowance?.toString() ?? null,
    incomeMinor: incomeTotal.toString(), expensesMinor: expenseTotal.toString(), netMinor: net.toString(),
    advanceMinor: advance?.toString() ?? null, paidMinor: paidTotal.toString(), paidKnown: payments.some(row => row.kind !== "other"),
    otherPaidMinor: other.toString(),
    dueMinor: advance === null ? null : positive(advance - paidTotal).toString(),
    quarter: next && nextFull ? { form: "130", quarter: next.quarter, year, from: next.from, through: next.through, dueOn: next.dueOn,
      certainty: nextFull.certainty } : null,
    quarters, assumptions: assumptionsFor(regime, year), notes,
    sources: { income: latest(income), expenses: latest(expenses), payments: latest(payments) },
  };
}

/** The quarter an archive payment without its period paid: the nearest deadline on or after it in that year. */
function quarterOfPayment(year: number, date: string) {
  const deadline = aeatDeadline(date);
  if (deadline.year !== year) return null;
  return [1, 2, 3, 4].find(index => quarterOf(year, index).dueOn === deadline.dueOn) ?? null;
}

/** IVA 303 of the current quarter from the classified quotas; `null` without data. Never below zero in the envelope. */
export function quarterVat(today: string, entries: readonly VatEntry[] | null) {
  if (!entries) return null;
  const result = forecastTax({ rule: "vat-general", cadence: "quarterly", basis: scenario, territory: "common", date: today, entries });
  if (!result.estimate || !result.period) return null;
  const quarter = Math.ceil(Number(result.period.through.slice(5, 7)) / 3);
  return { minor: positive(BigInt(result.estimate.amountMinor)).toString(), label: `IVA 303 · ${romanQuarter[quarter - 1]} квартал` };
}
