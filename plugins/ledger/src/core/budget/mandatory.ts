// Mandatory payments of a month: recurring payments the owner must make (rent, utilities, phone, social security),
// the tax deadlines of the month and the credit card. Spain and Russia apart; nothing is converted.
import { sumInCurrency } from "../money.ts";
import type { Category } from "../personal/categories.ts";
import type { Region } from "../personal/summary.ts";
import { addPeriods, daysBetween, periods } from "../subscriptions/dates.ts";
import type { BankTaxDebit, TaxObligation, TaxSettlement } from "../taxes/settlement.ts";
import { nextWorkingDay } from "../tax-forecast/calendar.ts";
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
/** `review` — «требует сверки»: what paid it cannot be told for sure (an amount kept, never a debt said for sure). */
export type MandatoryStatus = "paid" | "expected" | "overdue" | "decision" | "review";
export type TaxDue = { key: string; label: string; dueOn: string; minor: string; status: Exclude<MandatoryStatus, "decision">; note: string | null;
  model: "130" | "303" | "100"; year: number; quarter: number | null;
  /** The sum is the filed result (not Ledger's estimate): an archive payment below it leaves the rest to pay. */
  filed?: boolean;
  /** The obligation of the distribution the row belongs to (`settleTaxObligations`). */
  obligation?: string;
  /** Paid, but the owner should check it (review 2 of the second queue, finding 6). */
  warning?: string;
  /** For the owner's word: the candidates of an obligation that «требует сверки», or what he already said. */
  reconcile?: { obligation: string; candidates: BankTaxDebit[]; owner: TaxSettlement["obligations"][number]["owner"] } };
export type CreditDebt = { account: string; title: string; region: Region; currency: string; debtMinor: string };

export type MandatoryRow = {
  key: string; kind: "recurring" | "tax" | "credit"; title: string; date: string | null; minor: string | null;
  minMinor: string | null; maxMinor: string | null; currency: string; status: MandatoryStatus;
  /** Why it is mandatory: the owner's word or its category. */
  source: "owner" | "category" | null; subscriptionId: string | null; category: string | null;
  review: "needs_review" | null; note: string | null;
  /** A tax the owner may settle by his word (see `TaxDue.reconcile`). */
  reconcile?: { obligation: string; candidates: BankTaxDebit[]; owner: "debits" | "paid_elsewhere" | "unpaid" | null };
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

const euroText = (minor: bigint) => `${(minor / 100n).toString().replace(/\B(?=(\d{3})+(?!\d))/gu, " ")},${(minor % 100n).toString().padStart(2, "0")} €`;

/** A tax obligation as the budget shows it: its row titles (one per instalment) and what it says on its own. */
export type TaxObligationView = TaxObligation & { labels: readonly string[]; note: string | null };

const sourceText = (source: TaxSettlement["obligations"][number]["sources"][number]) =>
  source.kind === "archive" ? "по архиву AEAT" : source.kind === "elsewhere" ? "иначе — по слову владельца"
    : source.kind === "owner" ? `списанием ${dayText(source.date!)} — по слову владельца` : `списанием «Pago de impuestos» ${dayText(source.date!)}`;
// A rectificativa's row is keyed by its obligation (review 7 of the K1 audit): two of one day are two rows. The other models
// keep their keys — one obligation per model and deadline.
const keyOf = (row: TaxObligation, index: number) => row.key.startsWith("303r:") ? row.key
  : row.model === "100" ? `${row.model}:${row.year}:${index + 1}` : `${row.model}:${row.instalments[index].dueOn}`;

/**
 * The budget's tax rows from the one distribution of tax payments (`settleTaxObligations`): every reader takes these and
 * only picks the month's. A row per instalment; what was paid covers the instalments in order — a part paid stands apart
 * (`<key>:paid`) beside what is left. What is left «требует сверки» when the distribution says so, else it is to pay.
 */
export function taxDues(obligations: readonly TaxObligationView[], settlement: TaxSettlement): TaxDue[] {
  return obligations.flatMap(row => {
    const own = settlement.obligations.find(item => item.key === row.key);
    let paid = own ? BigInt(own.paidMinor) : 0n;
    const sources = own?.sources ?? [];
    // A paid term the owner should still check (a debit like an archive payment without its line): a visible line of its own.
    const warning = own?.status === "paid" && own.reason ? `${own.reason[0].toUpperCase()}${own.reason.slice(1)}.` : undefined;
    const paidNote = sources.length ? `Оплачено ${sources.map(sourceText).join(", ")}${sources.some(item => item.kind === "auto") ? " — подтвердите в архиве AEAT" : ""}.` : null;
    const review = own?.status === "review";
    const candidates = own?.candidates.map(item => `${euroText(BigInt(item.minor))} от ${dayText(item.date)}`) ?? [];
    const waiting = review ? [`Требует сверки: ${own!.reason}.`, candidates.length ? `Возможные списания: ${candidates.join(", ")}.` : null].filter(Boolean).join(" ")
      : own?.owner === "unpaid" ? "Не оплачено — по слову владельца." : null;
    const reconcile = own && (review || own.owner) ? { obligation: row.key, candidates: own.candidates, owner: own.owner } : undefined;
    return row.instalments.flatMap((item, index): TaxDue[] => {
      const minor = BigInt(item.minor);
      const covered = paid < minor ? paid : minor;
      paid -= covered;
      const base: TaxDue = { key: keyOf(row, index), label: row.labels[index] ?? row.labels[0], dueOn: item.dueOn, minor: item.minor, status: "expected",
        ...warning ? { warning } : {},
        note: row.note, model: row.model, year: row.year, quarter: row.quarter, ...row.filed ? { filed: true } : {}, obligation: row.key,
        ...reconcile ? { reconcile } : {} };
      if (covered === minor) return [{ ...base, status: "paid", note: [paidNote, row.note].filter(Boolean).join(" ") || null }];
      const rest: TaxDue = { ...base, minor: (minor - covered).toString(), status: review ? "review" : "expected",
        note: [covered ? `Оплачено ${euroText(covered)} из ${euroText(minor)}: остаток ${review ? "требует сверки" : "к уплате"}.` : null, waiting, row.note]
          .filter(Boolean).join(" ") || null };
      return covered ? [{ ...base, key: `${base.key}:paid`, minor: covered.toString(), status: "paid", note: paidNote }, rest] : [rest];
    });
  });
}

/**
 * Model 100 of `year` to pay as one obligation: by the campaign's end (30 June of the next year) or, split without interest,
 * 60 % then and 40 % by 5 November (art. 62.2 RIRPF — the taxpayer's choice on filing in time). `payment` — the owner's word;
 * not set — split as before, and the obligation says so. Deadlines on a non-working day move to the next one.
 */
export function annualObligation(year: number, resultMinor: string | null, payment: "whole" | "split" | null = null): TaxObligationView | null {
  if (resultMinor === null || resultMinor.startsWith("-") || resultMinor === "0") return null;
  const total = BigInt(resultMinor);
  const first = total * 60n / 100n;
  const june = nextWorkingDay(`${year + 1}-06-30`);
  const base = { key: `100:${year}`, model: "100" as const, year, quarter: null, filed: false };
  if (payment === "whole") {
    return { ...base, note: null, labels: [`Модель 100 за ${year} · целиком`],
      instalments: [{ earliest: `${year + 1}-04-01`, opensOn: `${year + 1}-05-31`, dueOn: june, minor: total.toString() }] };
  }
  return { ...base, note: payment === "split" ? null
      : "60/40 по умолчанию: ст. 62.2 RIRPF — выбор при подаче в срок (целиком до 30.06 или 60 % и 40 % до 05.11); укажите в «IRPF» → «Решения года».",
    labels: [`Модель 100 за ${year} · первый платёж (60 %)`, `Модель 100 за ${year} · второй платёж (40 %)`],
    instalments: [{ earliest: `${year + 1}-04-01`, opensOn: `${year + 1}-05-31`, dueOn: june, minor: first.toString() },
      { earliest: `${year + 1}-07-01`, opensOn: `${year + 1}-10-06`, dueOn: nextWorkingDay(`${year + 1}-11-05`), minor: (total - first).toString() }] };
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
      status: tax.status === "expected" && tax.dueOn < input.today ? "overdue" : tax.status as MandatoryStatus, source: null, subscriptionId: null,
      category: "taxes", review: "needs_review", note: carried ? [tax.status === "review" ? `Срок ${dayText(tax.dueOn)} прошёл.` : `Просрочено: срок ${dayText(tax.dueOn)}.`,
        daysBetween(tax.dueOn, input.today) > 365 ? "Срок прошёл больше года назад — проверьте оплату или отметьте решение." : null, tax.note]
        .filter(Boolean).join(" ") : tax.note,
      ...tax.reconcile && (tax.status !== "paid" || tax.reconcile.owner) ? { reconcile: tax.reconcile } : {}, ...tax.warning ? { warning: tax.warning } : {} });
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
