// Mandatory payments of a month: recurring payments the owner must make (rent, utilities, phone, social security),
// the tax deadlines of the month and the credit card. Spain and Russia apart; nothing is converted.
import type { Category } from "../personal/categories.ts";
import type { Region } from "../personal/summary.ts";
import { addPeriods, daysBetween, periods } from "../subscriptions/dates.ts";
import type { Period } from "../subscriptions/model.ts";

/** Categories whose regular payments are mandatory unless the owner says otherwise. */
export const mandatoryCategories = new Set(["housing", "telecom", "social-security", "taxes"]);

/** The owner's word first; otherwise the category (built-in ones above, or the owner's own «Аренда …»). */
export function mandatoryByDefault(category: string | null, categories: readonly Category[]) {
  if (!category) return false;
  if (mandatoryCategories.has(category)) return true;
  const own = categories.find(row => row.id === category);
  return Boolean(own && own.type === "expense" && /аренд/iu.test(own.name));
}

export type RecurringPayment = {
  id: string; title: string; region: Region; currency: string; period: Period; nextDate: string; expectedMinor: string;
  /** Bounds of a manual subscription: shown as a range. */
  minMinor?: string; maxMinor?: string;
  category: string | null;
  /** The owner's word: mandatory or not; `null` — by category. */
  owner: boolean | null;
  /** Its charges (debits, minus). */
  operations: readonly { account: string; id: string; date: string; minor: string }[];
};
export type MandatoryStatus = "paid" | "expected" | "overdue" | "decision";
export type TaxDue = { key: string; label: string; dueOn: string; minor: string; status: Exclude<MandatoryStatus, "decision">; note: string | null };
export type CreditDebt = { account: string; title: string; region: Region; currency: string; debtMinor: string };

export type MandatoryRow = {
  key: string; kind: "recurring" | "tax" | "credit"; title: string; date: string | null; minor: string | null;
  minMinor: string | null; maxMinor: string | null; currency: string; status: MandatoryStatus;
  /** Why it is mandatory: the owner's word or its category. */
  source: "owner" | "category" | null; subscriptionId: string | null; category: string | null;
  review: "needs_review" | null; note: string | null;
};
export type MandatoryRegion = { rows: MandatoryRow[]; totalMinor: string; paidMinor: string; leftMinor: string };
export type MandatoryMonth = Record<Region, MandatoryRegion>;

const romans = ["I", "II", "III", "IV"];
const lastDayOf = (month: string) => {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index, 0)).toISOString().slice(0, 10);
};

/** Quarters of model 130 put by their deadline (not by their period): the IV quarter, due 30 January, is January's. */
export function quarterTaxRows(quarters: readonly { quarter: number; dueOn: string; accruedMinor: string | null; estimateMinor: string | null;
  state: string }[]): TaxDue[] {
  return quarters.flatMap(row => {
    const minor = row.accruedMinor ?? row.estimateMinor;
    if (minor === null || minor === "0" || row.state === "before_start" || row.state === "nothing") return [];
    const status = row.state === "paid" || row.state === "probable" ? "paid" : row.state === "overdue" ? "overdue" : "expected";
    return [{ key: `130:${row.dueOn}`, label: `Модель 130 · ${romans[row.quarter - 1]} квартал`, dueOn: row.dueOn, minor, status,
      note: row.state === "probable" ? "Вероятно, уплачен: внесите декларацию в архив AEAT." : null }];
  });
}

/** Model 100 of `year` to pay: 60 % by 30 June and 40 % by 5 November of the next year; nothing when not to pay. */
export function annualTaxRows(year: number, resultMinor: string | null): TaxDue[] {
  if (resultMinor === null || resultMinor.startsWith("-") || resultMinor === "0") return [];
  const total = BigInt(resultMinor);
  const first = total * 60n / 100n;
  return [
    { key: `100:${year}:1`, label: `Модель 100 за ${year} · первый платёж (60 %)`, dueOn: `${year + 1}-06-30`, minor: first.toString(),
      status: "expected", note: null },
    { key: `100:${year}:2`, label: `Модель 100 за ${year} · второй платёж (40 %)`, dueOn: `${year + 1}-11-05`, minor: (total - first).toString(),
      status: "expected", note: null },
  ];
}

/** Dates of the payment's schedule inside the month, stepping by its period both ways from its next date. */
function scheduleIn(row: RecurringPayment, from: string, through: string) {
  const dates: string[] = [];
  for (let step = 0; step > -5000; step--) {
    const date = addPeriods(row.nextDate, row.period, step);
    if (date < from) break;
    if (date <= through) dates.push(date);
  }
  for (let step = 1; step < 5000; step++) {
    const date = addPeriods(row.nextDate, row.period, step);
    if (date > through) break;
    if (date >= from) dates.push(date);
  }
  return dates.sort();
}

export function mandatoryMonth(input: {
  month: string; today: string; categories: readonly Category[]; recurring: readonly RecurringPayment[];
  /** Spain's tax deadlines (model 130 quarters, 303, 100); filtered to the month by their deadline. */
  taxes: readonly TaxDue[]; credits: readonly CreditDebt[];
}): MandatoryMonth {
  const from = `${input.month}-01`;
  const through = lastDayOf(input.month);
  const rows: Record<Region, MandatoryRow[]> = { ES: [], RU: [] };
  for (const payment of input.recurring) {
    const mandatory = payment.owner ?? mandatoryByDefault(payment.category, input.categories);
    if (!mandatory) continue;
    const base = { kind: "recurring" as const, title: payment.title, currency: payment.currency, source: payment.owner === null ? "category" as const : "owner" as const,
      subscriptionId: payment.id, category: payment.category, review: null, note: null };
    const tolerance = periods[payment.period].tolerance;
    for (const charge of payment.operations) {
      if (charge.date < from || charge.date > through || !charge.minor.startsWith("-")) continue;
      rows[payment.region].push({ ...base, key: `${payment.id}:paid:${charge.account}:${charge.id}`, date: charge.date, minor: charge.minor.slice(1),
        minMinor: null, maxMinor: null, status: "paid" });
    }
    for (const date of scheduleIn(payment, from, through)) {
      if (payment.operations.some(charge => Math.abs(daysBetween(date, charge.date)) <= tolerance)) continue;
      const late = daysBetween(date, input.today) > tolerance;
      rows[payment.region].push({ ...base, key: `${payment.id}:due:${date}`, date, minor: payment.expectedMinor,
        minMinor: payment.minMinor ?? null, maxMinor: payment.maxMinor ?? null, status: late ? "overdue" : "expected" });
    }
  }
  for (const tax of input.taxes) {
    if (tax.dueOn < from || tax.dueOn > through) continue;
    rows.ES.push({ key: tax.key, kind: "tax", title: tax.label, date: tax.dueOn, minor: tax.minor, minMinor: null, maxMinor: null, currency: "EUR",
      status: tax.status === "expected" && tax.dueOn < input.today ? "overdue" : tax.status, source: null, subscriptionId: null,
      category: "taxes", review: "needs_review", note: tax.note });
  }
  for (const credit of input.credits) {
    if (credit.debtMinor === "0") continue;
    rows[credit.region].push({ key: `credit:${credit.account}:${credit.currency}`, kind: "credit", title: credit.title, date: null, minor: null,
      minMinor: null, maxMinor: null, currency: credit.currency, status: "decision", source: null, subscriptionId: null, category: null,
      review: null, note: "Погашение по решению владельца: минимальный платёж неизвестен." });
  }
  const region = (list: MandatoryRow[]): MandatoryRegion => {
    list.sort((a, b) => (a.date === null ? 1 : 0) - (b.date === null ? 1 : 0) || String(a.date).localeCompare(String(b.date))
      || a.title.localeCompare(b.title, "ru") || a.key.localeCompare(b.key));
    let paid = 0n;
    let left = 0n;
    for (const row of list) {
      if (row.minor === null) continue;
      if (row.status === "paid") paid += BigInt(row.minor);
      else left += BigInt(row.minor);
    }
    return { rows: list, totalMinor: (paid + left).toString(), paidMinor: paid.toString(), leftMinor: left.toString() };
  };
  return { ES: region(rows.ES), RU: region(rows.RU) };
}

/** Operations of mandatory payments: they stand in the mandatory block, not in the categories of the budget. */
export function mandatoryRefs(recurring: readonly RecurringPayment[], categories: readonly Category[]) {
  return new Set(recurring.filter(row => row.owner ?? mandatoryByDefault(row.category, categories))
    .flatMap(row => row.operations.map(charge => JSON.stringify([charge.account, charge.id]))));
}
