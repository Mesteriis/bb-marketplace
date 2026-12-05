// Mandatory payments of a month: recurring payments the owner must make (rent, utilities, phone, social security),
// the tax deadlines of the month and the credit card. Spain and Russia apart; nothing is converted.
import { sumInCurrency } from "../money.ts";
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
export type TaxDue = { key: string; label: string; dueOn: string; minor: string; status: Exclude<MandatoryStatus, "decision">; note: string | null;
  model: "130" | "303" | "100"; year: number; quarter: number | null;
  /** The sum is the filed result (not Ledger's estimate): an archive payment below it leaves the rest to pay. */
  filed?: boolean };
export type CreditDebt = { account: string; title: string; region: Region; currency: string; debtMinor: string };

export type MandatoryRow = {
  key: string; kind: "recurring" | "tax" | "credit"; title: string; date: string | null; minor: string | null;
  minMinor: string | null; maxMinor: string | null; currency: string; status: MandatoryStatus;
  /** Why it is mandatory: the owner's word or its category. */
  source: "owner" | "category" | null; subscriptionId: string | null; category: string | null;
  review: "needs_review" | null; note: string | null;
};
/** Totals of one currency. */
export type MandatoryTotals = { totalMinor: string; paidMinor: string; leftMinor: string };
/**
 * The region's rows (each in its own currency); the totals count only the rows in the region's currency (EUR in Spain,
 * RUB in Russia). A row in another currency stays a row of its own and is totalled apart in `foreign`, never added in.
 */
export type MandatoryRegion = { rows: MandatoryRow[]; foreign: ({ currency: string } & MandatoryTotals)[] } & MandatoryTotals;
export type MandatoryMonth = Record<Region, MandatoryRegion>;
/** The currency every total of a region is in: nothing is converted. */
export const regionCurrency: Record<Region, string> = { ES: "EUR", RU: "RUB" };
/** Rows that count in the region's totals: those in the region's own currency. */
export const inRegionCurrency = (region: Region) => (row: { currency: string }) => row.currency === regionCurrency[region];

const romans = ["I", "II", "III", "IV"];
const lastDayOf = (month: string) => {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index, 0)).toISOString().slice(0, 10);
};

/** A deadline partly paid: the paid part apart (`<key>:paid`), the rest keeps the key, the deadline and the state. */
function splitPaid(row: TaxDue, paidMinor: bigint, note: string): TaxDue[] {
  const total = BigInt(row.minor);
  if (paidMinor <= 0n) return [row];
  if (paidMinor >= total) return [{ ...row, status: "paid", note }];
  return [{ ...row, key: `${row.key}:paid`, minor: paidMinor.toString(), status: "paid", note },
    { ...row, minor: (total - paidMinor).toString(), note: [`Оплачено ${euroText(paidMinor)} из ${euroText(total)}: остаток к уплате.`, row.note].filter(Boolean).join(" ") }];
}
const euroText = (minor: bigint) => `${(minor / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${(minor % 100n).toString().padStart(2, "0")} €`;

/** Quarters of model 130 put by their deadline (not by their period): the IV quarter, due 30 January, is January's. A quarter
 * paid in part shows its paid part and the rest apart. */
export function quarterTaxRows(year: number, quarters: readonly { quarter: number; dueOn: string; accruedMinor: string | null; estimateMinor: string | null;
  state: string; paidMinor?: string; unpaidMinor?: string | null }[]): TaxDue[] {
  return quarters.flatMap(row => {
    const minor = row.accruedMinor ?? row.estimateMinor;
    if (minor === null || minor === "0" || row.state === "before_start" || row.state === "nothing") return [];
    const status = row.state === "paid" || row.state === "probable" ? "paid" : row.state === "overdue" ? "overdue" : "expected";
    const due: TaxDue = { key: `130:${row.dueOn}`, label: `Модель 130 · ${romans[row.quarter - 1]} квартал`, dueOn: row.dueOn, minor, status,
      note: row.state === "probable" ? "Вероятно, уплачен: внесите декларацию в архив AEAT." : null, model: "130" as const, year,
      quarter: row.quarter };
    // Due or overdue with a part paid: only the rest is still to pay.
    if (status !== "paid" && row.unpaidMinor != null && BigInt(row.unpaidMinor) < BigInt(minor)) {
      return splitPaid(due, BigInt(minor) - BigInt(row.unpaidMinor), "Оплачено по архиву AEAT.");
    }
    return [due];
  });
}

/** Model 130 quarters of last year not paid after their deadline (the tax target's carry-over): overdue until paid. */
export function carryoverTaxRows(carryover: readonly { year: number; quarter: number; dueOn: string; unpaidMinor: string }[]): TaxDue[] {
  return carryover.filter(row => row.unpaidMinor !== "0").map(row => ({ key: `130:${row.dueOn}`,
    label: `Модель 130 · ${romans[row.quarter - 1]} квартал ${row.year}`, dueOn: row.dueOn, minor: row.unpaidMinor, status: "overdue" as const,
    note: null, model: "130" as const, year: row.year, quarter: row.quarter }));
}

/** Model 100 of `year` to pay: 60 % by 30 June and 40 % by 5 November of the next year; nothing when not to pay. */
export function annualTaxRows(year: number, resultMinor: string | null): TaxDue[] {
  if (resultMinor === null || resultMinor.startsWith("-") || resultMinor === "0") return [];
  const total = BigInt(resultMinor);
  const first = total * 60n / 100n;
  return [
    { key: `100:${year}:1`, label: `Модель 100 за ${year} · первый платёж (60 %)`, dueOn: `${year + 1}-06-30`, minor: first.toString(),
      status: "expected", note: null, model: "100", year, quarter: null },
    { key: `100:${year}:2`, label: `Модель 100 за ${year} · второй платёж (40 %)`, dueOn: `${year + 1}-11-05`, minor: (total - first).toString(),
      status: "expected", note: null, model: "100", year, quarter: null },
  ];
}

/**
 * Models 303 and 100 paid: by the payments of the AEAT archive (303 — its year and quarter; 100 — the year's payments cover
 * the instalments in order), otherwise by one «Pago de impuestos» not used elsewhere from 30 days before the deadline to
 * 10 days after it. A payment closes only its own amount: a deadline paid in part shows the paid part and the rest, which
 * keeps its deadline. Model 130 keeps the state of the tax target.
 */
export function settleTaxes(rows: readonly TaxDue[], paid: {
  archive: readonly { model: string; year: number; quarter: number | null; paidOn: string; minor: string }[];
  bank: readonly { date: string; minor: string }[];
}): TaxDue[] {
  const used = new Set<number>();
  // What of each archive group (303: year and quarter; 100: year) the earlier deadlines took already.
  const taken = new Map<string, bigint>();
  const order = (a: TaxDue, b: TaxDue) => a.dueOn.localeCompare(b.dueOn) || a["key"].localeCompare(b["key"]);
  const settled = new Map<TaxDue, TaxDue[]>();
  // Deadlines in their order take the payments; the rows come back in the order given.
  for (const row of [...rows].sort(order)) settled.set(row, settle(row));
  return rows.flatMap(row => settled.get(row)!);
  function settle(row: TaxDue): TaxDue[] {
    if (row.model === "130" || row.status === "paid") return [row];
    const archived = paid.archive.filter(item => item.model === row.model && item.year === row.year && (row.model === "100" || item.quarter === row.quarter));
    // A 303 the archive paid without its filed result entered: the payment is all that is known of the declaration, it
    // closes Ledger's estimate whatever its amount.
    if (archived.length && row.model === "303" && !row.filed) return [{ ...row, status: "paid" as const, note: "Оплачено по архиву AEAT." }];
    if (archived.length) {
      const group = `${row.model}:${row.year}:${row.model === "100" ? "" : row.quarter}`;
      const available = archived.reduce((sum, item) => sum + BigInt(item.minor), 0n) - (taken.get(group) ?? 0n);
      const part = available <= 0n ? 0n : available < BigInt(row.minor) ? available : BigInt(row.minor);
      taken.set(group, (taken.get(group) ?? 0n) + part);
      return splitPaid(row, part, "Оплачено по архиву AEAT.");
    }
    const index = paid.bank.findIndex((item, at) => !used.has(at) && daysBetween(row.dueOn, item.date) >= -30 && daysBetween(row.dueOn, item.date) <= 10);
    if (index < 0) return [row];
    used.add(index);
    const minor = BigInt(paid.bank[index].minor);
    return splitPaid(row, minor < BigInt(row.minor) ? minor : BigInt(row.minor),
      `Списание «Pago de impuestos» ${dayText(paid.bank[index].date)} — подтвердите в архиве AEAT.`);
  }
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

const dayText = (date: string) => date.split("-").reverse().join(".");
/** A charge closes one deadline: the nearest unpaid one from 10 days after it to 20 days before it. */
export const matchWindow = { early: 10, late: 20 } as const;
const periodLength: Record<Period, number> = { week: 7, month: 31, quarter: 92, year: 366 };

/**
 * Charges against the schedule's deadlines one to one, in the order of the charges: each takes the nearest deadline not
 * yet closed with charge − deadline within −10…+20 days (the earlier on a tie). An early payment (28.11 for 01.12)
 * closes December's deadline, a late one (15.12 for 01.12) its own overdue one.
 */
function matchCharges(payment: RecurringPayment, from: string, through: string) {
  const charges = payment.operations.filter(charge => charge.minor.startsWith("-")).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const first = charges[0]?.date ?? from;
  const start = addPeriods(first < from ? first : from, payment.period, -1);
  const deadlines = scheduleIn(payment, start, addPeriods(through, payment.period, 1));
  const matched = new Map<string, RecurringPayment["operations"][number]>();
  const loose: RecurringPayment["operations"][number][] = [];
  for (const charge of charges) {
    let best: string | null = null;
    for (const date of deadlines) {
      const offset = daysBetween(date, charge.date);
      if (matched.has(date) || offset < -matchWindow.early || offset > matchWindow.late) continue;
      if (best === null || Math.abs(offset) < Math.abs(daysBetween(best, charge.date))) best = date;
    }
    // Late beyond the window: the charge closes its own overdue deadline (the earliest unpaid one before it, not older than
    // a period and the window) rather than the next one it is early for.
    if (best === null || daysBetween(best, charge.date) < 0) {
      const overdue = deadlines.find(date => !matched.has(date) && daysBetween(date, charge.date) >= 0
        && daysBetween(date, charge.date) <= periodLength[payment.period] + matchWindow.late);
      if (overdue) best = overdue;
    }
    if (best === null) loose.push(charge);
    else matched.set(best, charge);
  }
  return { matched, loose };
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
    const { matched, loose } = matchCharges(payment, from, through);
    for (const date of scheduleIn(payment, from, through)) {
      const charge = matched.get(date);
      if (charge) {
        rows[payment.region].push({ ...base, key: `${payment.id}:due:${date}`, date, minor: charge.minor.slice(1), minMinor: null, maxMinor: null,
          status: "paid", note: charge.date === date ? null : `Оплачено ${dayText(charge.date)}.` });
        continue;
      }
      const late = daysBetween(date, input.today) > tolerance;
      rows[payment.region].push({ ...base, key: `${payment.id}:due:${date}`, date, minor: payment.expectedMinor,
        minMinor: payment.minMinor ?? null, maxMinor: payment.maxMinor ?? null, status: late ? "overdue" : "expected" });
    }
    // A charge that closes no deadline (an extra payment) stands in the month of its own date.
    for (const charge of loose) {
      if (charge.date < from || charge.date > through) continue;
      rows[payment.region].push({ ...base, key: `${payment.id}:paid:${charge.account}:${charge.id}`, date: charge.date, minor: charge.minor.slice(1),
        minMinor: null, maxMinor: null, status: "paid" });
    }
  }
  // A tax deadline stands in its own month; one past and still unpaid also stands in the month of today, overdue, until it is
  // paid: an open obligation does not vanish with the turn of the month, the quarter or the year.
  const current = input.today.slice(0, 7) === input.month;
  const seen = new Set<string>();
  for (const tax of input.taxes) {
    const own = tax.dueOn >= from && tax.dueOn <= through;
    const carried = !own && current && tax.dueOn < from && tax.status !== "paid";
    if ((!own && !carried) || seen.has(tax.key)) continue;
    seen.add(tax.key);
    rows.ES.push({ key: tax.key, kind: "tax", title: tax.label, date: tax.dueOn, minor: tax.minor, minMinor: null, maxMinor: null, currency: "EUR",
      status: tax.status === "expected" && tax.dueOn < input.today ? "overdue" : tax.status, source: null, subscriptionId: null,
      category: "taxes", review: "needs_review", note: carried ? [`Просрочено: срок ${dayText(tax.dueOn)}.`, tax.note].filter(Boolean).join(" ") : tax.note });
  }
  for (const credit of input.credits) {
    if (credit.debtMinor === "0") continue;
    rows[credit.region].push({ key: `credit:${credit.account}:${credit.currency}`, kind: "credit", title: credit.title, date: null, minor: null,
      minMinor: null, maxMinor: null, currency: credit.currency, status: "decision", source: null, subscriptionId: null, category: null,
      review: null, note: "Погашение по решению владельца: минимальный платёж неизвестен." });
  }
  const totals = (list: readonly MandatoryRow[], currency: string): MandatoryTotals => {
    const paid = sumInCurrency(list.filter(row => row.status === "paid"), currency);
    const left = sumInCurrency(list.filter(row => row.status !== "paid"), currency);
    return { totalMinor: (paid + left).toString(), paidMinor: paid.toString(), leftMinor: left.toString() };
  };
  const region = (name: Region, list: MandatoryRow[]): MandatoryRegion => {
    list.sort((a, b) => (a.date === null ? 1 : 0) - (b.date === null ? 1 : 0) || String(a.date).localeCompare(String(b.date))
      || a.title.localeCompare(b.title, "ru") || a.key.localeCompare(b.key));
    const own = regionCurrency[name];
    const others = [...new Set(list.map(row => row.currency).filter(currency => currency !== own))].sort();
    return { rows: list, ...totals(list.filter(inRegionCurrency(name)), own),
      foreign: others.map(currency => ({ currency, ...totals(list.filter(row => row.currency === currency), currency) })) };
  };
  return { ES: region("ES", rows.ES), RU: region("RU", rows.RU) };
}

/** Operations of mandatory payments: they stand in the mandatory block, not in the categories of the budget. */
export function mandatoryRefs(recurring: readonly RecurringPayment[], categories: readonly Category[]) {
  return new Set(recurring.filter(row => row.owner ?? mandatoryByDefault(row.category, categories))
    .flatMap(row => row.operations.map(charge => JSON.stringify([charge.account, charge.id]))));
}
