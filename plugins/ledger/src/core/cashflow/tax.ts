// «Налоговая цель года» (Spain): the year's IRPF advances by model 130 from what Ledger already holds. Ordinary IRPF,
// estimación directa normal, 20 % of the net income of the activity year to date, through `tax-forecast`. Every
// figure is an estimate waiting for the gestoría (PBA). The Russian contour (salary, НДФЛ) never enters.
import { isAeatTaxPayment } from "../personal/tax-payment.ts";
import { filingDeadline, periodFor } from "../tax-forecast/calendar.ts";
import { forecastTax, type VatEntry } from "../tax-forecast/index.ts";
import type { TaxTarget } from "./contract.ts";

export type CashOperation = {
  account: string; id: string; date: string; minor: string; currency: string; description: string; accountTitle: string;
  region: "ES" | "RU"; sphere: string; category: string | null;
  invoice: unknown | null; expense: unknown | null; subscription: { id: string; title: string } | null;
};
export type SubscriptionFact = {
  id: string; title: string; region: "ES" | "RU"; currency: string; sphere: "personal" | "business"; category: string | null;
  reimbursedBy: string | null;
};
/** A payment of the AEAT archive, by the model and year of its declaration. */
export type ArchivePayment = {
  id: string; model: string; year: number; paidOn: string; minor: string; bank: { account: string; operationId: string } | null;
};

const scenario = { kind: "scenario", id: "cashflow-owner-irpf-130" } as const;
/** No art. 110.3(c) reduction: the last year's net income is taken as above EUR 12,000 (an assumption for PBA). */
const previousAboveReduction = "1200001";
const sourceLimit = 50;
export const assumptions = [
  "Обычный IRPF, estimación directa normal: авансы 20 % по модели 130.",
  "Клиенты не удерживают IRPF: удержания 0.",
  "Уменьшение по ст. 110.3(c) не применяется: доход прошлого года считается выше 12 000 €.",
  "Вычеты — только расходы autónomo в Ledger и подписки autónomo; амортизация, Amazon Business и IVA поставщиков — в части «Налоги Испании».",
  "Российский контур (зарплата, НДФЛ у работодателя) не входит.",
];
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

export function yearTaxTarget(input: {
  today: string; operations: readonly CashOperation[]; subscriptions: ReadonlyMap<string, SubscriptionFact>;
  archivePayments: readonly ArchivePayment[];
}): TaxTarget {
  const { today } = input;
  const year = Number(today.slice(0, 4));
  const from = `${year}-01-01`;
  const matched = new Set(input.archivePayments.flatMap(row => row.bank ? [`${row.bank.account}\u0000${row.bank.operationId}`] : []));
  const income: TaxTarget["sources"]["income"]["rows"] = [];
  const expenses: TaxTarget["sources"]["expenses"]["rows"] = [];
  const payments: TaxTarget["sources"]["payments"]["rows"] = [];
  let incomeTotal = 0n;
  let expenseTotal = 0n;
  let foreignIncome = 0;
  for (const row of input.operations) {
    if (row.region !== "ES") continue;
    const debit = row.minor.startsWith("-");
    const taxPayment = debit && isAeatTaxPayment(row.description);
    if (taxPayment && !matched.has(`${row.account}\u0000${row.id}`)) {
      const deadline = aeatDeadline(row.date);
      if (deadline.year === year && row.date <= today) {
        payments.push({ kind: "bank", id: `${row.account}:${row.id}`, date: row.date, minor: abs(row.minor), label: row.description,
          deadline: deadline.dueOn });
      }
    }
    if (row.date < from || row.date > today) continue;
    const source = { account: row.account, accountTitle: row.accountTitle, id: row.id, date: row.date, description: row.description,
      minor: abs(row.minor) };
    if (!debit && row.minor !== "0" && row.invoice) {
      if (row.currency !== "EUR") foreignIncome++;
      else {
        income.push(source);
        incomeTotal += BigInt(row.minor);
      }
      continue;
    }
    if (!debit || row.currency !== "EUR" || taxPayment || row.category === "taxes" || row.sphere === "transfer" || row.sphere === "excluded") continue;
    const subscription = row.subscription ? input.subscriptions.get(row.subscription.id) : undefined;
    // A charge the client reimburses comes back: it does not lower the base.
    if (subscription?.reimbursedBy) continue;
    const reason = row.expense ? "expense" : subscription?.sphere === "business" ? "subscription" : row.sphere === "business" ? "business" : null;
    if (!reason) continue;
    expenses.push({ ...source, reason });
    expenseTotal += BigInt(source.minor);
  }
  for (const row of input.archivePayments) {
    if (row.model === "130" && row.year === year) {
      payments.push({ kind: "archive", id: row.id, date: row.paidOn, minor: row.minor, label: "Modelo 130", deadline: null });
    }
  }
  const net = incomeTotal - expenseTotal;
  const result = forecastTax({
    rule: "irpf-direct", basis: scenario, territory: "common", date: today, method: "normal", activity: "professional",
    withholdingShareBps: 0, netBeforeAllowanceMinor: net.toString(), withholdingYtdMinor: "0",
    priorAdvanceBeforeReductionMinor: "0", previousNetIncomeMinor: previousAboveReduction,
  });
  const advance = result.estimate ? BigInt(result.estimate.amountMinor) : null;
  const paid = payments.reduce((sum, row) => sum + BigInt(row.minor), 0n);
  const splitUnknown = payments.some(row => row.kind === "bank");
  const notes: string[] = [];
  if (!result.estimate) {
    notes.push(result.issues.includes("unsupported-year") ? `Правила IRPF ${year} года не заведены: аванс не считается.`
      : `Аванс не считается: не хватает данных (${result.issues.join(", ")}) — ждёт PBA.`);
  }
  if (!payments.length) notes.push("Нет данных об уплате авансов: внесено считается 0.");
  if (splitUnknown) notes.push("Распределение банковских платежей между 130 и 303 неизвестно без декларации — ждёт PBA.");
  if (foreignIncome) notes.push(`Оплаты клиентов не в EUR не учтены: ${foreignIncome}.`);
  const { period, deadline, form } = result;
  return {
    review: "needs_review", year, status: result.estimate ? "estimated" : "unsupported",
    incomeMinor: incomeTotal.toString(), expensesMinor: expenseTotal.toString(), netMinor: net.toString(),
    advanceMinor: advance?.toString() ?? null, paidMinor: paid.toString(), paidKnown: payments.length > 0, splitUnknown,
    dueMinor: advance === null ? null : positive(advance - paid).toString(),
    quarter: period && deadline && form ? { form, from: period.from, through: period.through, dueOn: deadline.dueOn, certainty: deadline.status } : null,
    assumptions, notes,
    sources: { income: latest(income), expenses: latest(expenses), payments: latest(payments) },
  };
}

/** IVA 303 of the current quarter from the classified quotas; `null` without data. Never below zero in the envelope. */
export function quarterVat(today: string, entries: readonly VatEntry[] | null) {
  if (!entries) return null;
  const result = forecastTax({ rule: "vat-general", cadence: "quarterly", basis: scenario, territory: "common", date: today, entries });
  if (!result.estimate || !result.period) return null;
  const quarter = Math.ceil(Number(result.period.through.slice(5, 7)) / 3);
  return { minor: positive(BigInt(result.estimate.amountMinor)).toString(), label: `IVA 303 · ${romanQuarter[quarter - 1]} квартал` };
}
