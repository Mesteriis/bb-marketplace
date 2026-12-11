// «Налоговая цель года» (Spain): the year's IRPF advances by model 130 from what Ledger already holds. Ordinary IRPF,
// estimación directa normal, 20 % of the net income of the activity year to date, through `tax-forecast`. Every
// figure is an estimate waiting for the gestoría. The Russian contour (salary, НДФЛ) never enters.
import type { BooksIrpf } from "../books/irpf.ts";
import { neutralSpheres } from "../personal/label.ts";
import { isAeatTaxPayment } from "../personal/tax-payment.ts";
import { autonomoReason } from "./autonomo.ts";
import { addDays, daysBetween } from "../subscriptions/dates.ts";
import { filingDeadline, periodFor } from "../tax-forecast/calendar.ts";
import { forecastTax, type VatEntry } from "../tax-forecast/index.ts";
import { simplifiedAllowance } from "../tax-forecast/irpf.ts";
import type { TaxTarget } from "./contract.ts";
import { settleTaxObligations, type ArchiveTaxPayment, type BankTaxDebit, type TaxLink, type TaxObligation, type TaxSettlement } from "../taxes/settlement.ts";
import { russiaIncomeDecision } from "../russia-tax/decision.ts";
import { euro } from "../spain-tax/text.ts";
import { percentText, type WithholdingShare } from "../irpf/withholding-share.ts";

export type CashOperation = {
  account: string; id: string; date: string; minor: string; currency: string; description: string; accountTitle: string;
  region: "ES" | "RU"; sphere: string; category: string | null;
  /** Who set the sphere: `owner` or `rule` are the owner's word; `default` follows the account. */
  source: string;
  invoice: unknown | null; expense: unknown | null; subscription: { id: string; title: string } | null;
  /** A client's receipt of an invoice with Spanish IVA: the activity's income without the IVA (K1); absent — all of it. */
  incomeMinor?: string;
  /** The bank fee kept out of this receipt (marked in its payment): an expense of the activity, whole (small slice 5). */
  feeMinor?: string;
};
export type SubscriptionFact = {
  id: string; title: string; region: "ES" | "RU"; currency: string; sphere: "personal" | "business"; category: string | null;
  reimbursedBy: string | null;
};
/** A payment of the AEAT archive, by the model and year of its declaration. */
export type ArchivePayment = {
  id: string; model: string; year: number;
  /** The declaration it pays (its period and model); absent in older callers. */
  declarationId?: string;
  /** The quarter of the declaration's period (1T–4T); `null` when the period is not a quarter. */
  quarter: number | null; paidOn: string; minor: string; bank: { account: string; operationId: string } | null;
};

/** The IRPF regime of the activity: from a tax planning profile when there is one. */
export type TaxRegime = {
  method: "normal" | "simplified"; activity: "business" | "professional"; startsOn: string | null; source: string; confirmed: boolean;
};

/** A declaration of the AEAT archive by model and quarter: a filed 130 is the quarter's advance, whatever Ledger estimates. */
export type ArchiveDeclaration = { id: string; model: string; year: number; quarter: number | null;
  /** The filed result the owner entered (signed); absent — only the payments tell the filed sum. */
  resultMinor?: string };

const scenario = { kind: "scenario", id: "cashflow-owner-irpf-130" } as const;
/** No art. 110.3(c) reduction: the last year's net income is taken as above EUR 12,000 (an assumption for the accountant). */
const previousAboveReduction = "1200001";
const sourceLimit = 50;
export function assumptionsFor(regime: TaxRegime, year: number, deductions = false, rate: number | null = null) {
  return [
    `Авансы ${rate ?? 20} % по модели 130 с начала года${regime.startsOn && regime.startsOn > `${year}-01-01` ? ` деятельности (${regime.startsOn.split("-").reverse().join(".")})` : ""}.`,
    ...regime.method === "simplified" ? [
      "Gastos de difícil justificación (estimación directa simplificada): 5 % чистого дохода до 2 000 € в год (ст. 30.2.4 RIRPF); на 2026 год +5 п. п. до 3 000 € (DA 67 LIRPF, RDL 43/2026), в авансе IV квартала 2026.",
    ] : [],
    "Удержания клиентов (графа 06) — внесённые владельцем по кварталам в «Решениях года»; не внесены — 0.",
    "Уменьшение по ст. 110.3.c RIRPF (графа 13) — по чистому доходу прошлого года из «Решений года»; не внесён — не применяется.",
    deductions
      ? "Вычеты — модель вычетов IRPF («IRPF»): расходы без IVA, вычтенного в 303, по дате счёта; RETA и комиссии банка; амортизация основных средств по дням; возмещаемые клиентом — брутто."
      : "Вычеты — расходы Ledger, подписки autónomo и операции, размеченные владельцем как autónomo; амортизация, Amazon Business и IVA поставщиков — в части «Налоги Испании».",
    "Поданная 130 из архива AEAT главнее оценки Ledger: аванс квартала — сумма её платежей (negativa — 0).",
    "Без архива «Pago de impuestos» на сумму оценки в окне срока — аванс 130, когда оно единственное и для квартала, и для списания; иначе квартал «требует сверки», пока владелец не укажет платёж.",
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

/** The IRPF deductions of «IRPF» (slice B): dated expense rows of every year and depreciation on any day. Without them the
 * target counts the autónomo's EUR debits as they are (the old simplification). */
export type TaxDeductions = {
  rows: readonly { date: string; minor: string; account: string; accountTitle: string; id: string; description: string;
    reason: "expense" | "subscription" | "business" | "asset" }[];
  depreciationThrough(date: string): { minor: bigint; rows: readonly { id: string; title: string; minor: bigint }[] };
  /** K2b, check 2: the calculation's live rows — before a filed 130 froze its quarter — keyed by the books' document; a
   *  book line of a filed quarter or of an unconfirmed purchase is checked against them. `hintVatMinor` — the IVA 303
   *  deducts by the hint (an unconfirmed regime). */
  live?: readonly { document: string; date: string; minor: string; title: string; hintVatMinor: string | null }[];
  /** What makes the year's deductions incomplete (a conflict of escaso valor versions): shown with the target. */
  issuesFor?(year: number): readonly string[];
  /** The rows as they are now, before a filed 130 froze its quarter, and the days so frozen (an open year only): the
   *  cumulative 130 of an open quarter counts them (RIRPF 110.1.a). Absent — the rows above for every quarter. */
  whole?: { rows: TaxDeductions["rows"]; frozen(date: string): boolean };
};

type TargetInput = {
  today: string; operations: readonly CashOperation[]; subscriptions: ReadonlyMap<string, SubscriptionFact>;
  archivePayments: readonly ArchivePayment[]; archiveDeclarations?: readonly ArchiveDeclaration[]; regime: TaxRegime;
  deductions?: TaxDeductions;
  /** K3b, discrepancy 9: the income each filed 130 quarter was filed with (`year:quarter`), with why it was fixed then. */
  filedIncome?: ReadonlyMap<string, { rows: readonly { id: string; date: string; minor: string; description: string }[]; reason: "declaration" | "migration"; at: string }>;
  /** The owner's advance rate of a year that depends on an earlier one's turnover (2027), waiting for the accountant. */
  advanceRates?: ReadonlyMap<number, 19 | 20>;
  /** What paid the taxes: the one distribution over every obligation (`settleTaxObligations`); absent — over model 130 alone. */
  settlement?: TaxSettlement;
  incomeRecognition?: IncomeRecognition;
  /** The owner's facts of model 130 per year (casillas 06 and 13); absent — none entered (0 and no reduction, as before). */
  advanceFacts?: ReadonlyMap<number, AdvanceFacts>;
  /** K2b: the record books' IRPF by cash; a year they cover takes income, costs and depreciation from them. Absent — the
   * calculation's own selection, as before (what the transition is compared with). */
  books?: BooksIrpf;
};
/**
 * Model 130 facts of a year the owner enters from documents (AEAT instructions of model 130, casillas 06 and 13):
 * `withholdingQuartersMinor` — the clients' IRPF withholdings of each quarter (casilla 06 sums them from 1 January);
 * `previousNet` — the activity's net income of the year before (art. 110.3.c RIRPF; no activity — counted as zero).
 */
export type AdvanceFacts = {
  withholdingQuartersMinor?: readonly [string, string, string, string] | readonly string[];
  previousNet?: { kind: "none" } | { kind: "amount"; minor: string };
  /** Art. 109.1 RIRPF: the share of the income with a withholding (`withholding-share.ts`); absent — unknown, 0 % as before. */
  withholdingShare?: WithholdingShare;
};

/** Casilla 13 (art. 110.3.c RIRPF): EUR 100/75/50/25 a quarter by last year's net income up to 9/10/11/12 thousand. */
export function smallIncomeReduction(previous: AdvanceFacts["previousNet"]): bigint {
  if (!previous) return 0n;
  const net = previous.kind === "none" ? 0n : BigInt(previous.minor);
  return net <= 900_000n ? 10_000n : net <= 1_000_000n ? 7_500n : net <= 1_100_000n ? 5_000n : net <= 1_200_000n ? 2_500n : 0n;
}

/**
 * The year's criterion of imputation (the owner's word, waiting for the accountant): devengo — income by the invoice's
 * date (art. 14.1.b LIRPF); cobros y pagos — by payment (art. 7.2 RIRPF: an option of the return, three years at least,
 * for income and expenses alike); absent — not set: income by payment as before, with a warning. `accrual` — the
 * invoices to clients in EUR, their base by issue date.
 */
export type IncomeRecognition = { criteria: ReadonlyMap<number, "accrual" | "cash">;
  accrual: readonly { id: string; date: string; minor: string; description: string }[];
  /** What devengo leaves to the accountant, by the year it is counted in (small slice 5: a correction made a year later). */
  notes?: readonly { year: number; text: string }[];
  /** By devengo, costs of the year that are no expense rows (fx income: «Курсовая разница» below zero), positive. */
  costs?: readonly { id: string; date: string; minor: string; description: string }[];
  /** The rule of income in another currency a year counted (fx income), by year — whichever its criterion. */
  fxNotes?: readonly { year: number; text: string }[] };



const noSettlement: TaxSettlement = { obligations: [], overpaid: [], debits: [] };
const advanceKey = (year: number, quarter: number) => `130:${year}:${quarter}`;
/** How many years before the target one are looked at: an unpaid advance does not leave by its age (art. 66 LGT, 4 years). */
export const advanceLookbackYears = 5;
/** The earlier years whose quarters may still be unpaid, oldest first: not before the activity, at most five. */
const earlierYears = (input: TargetInput, year: number) => {
  const start = input.regime.startsOn ? Number(input.regime.startsOn.slice(0, 4)) : year - advanceLookbackYears;
  const from = Math.max(start, year - advanceLookbackYears);
  return Array.from({ length: Math.max(0, year - from) }, (_, index) => from + index);
};

/** The bank's «Pago de impuestos» in EUR of Spain the owner did not exclude: what may have paid a tax. */
export function taxDebits(operations: readonly CashOperation[]): BankTaxDebit[] {
  return operations.filter(row => row.region === "ES" && row.currency === "EUR" && row.minor.startsWith("-") && row.sphere !== "excluded"
    && row.sphere !== "exchange" && isAeatTaxPayment(row.description)).map(row => ({ account: row.account, id: row.id, date: row.date, minor: abs(row.minor) }));
}
/** The AEAT archive's payments for the distribution; a 130 payment of no quarter goes to the quarter of its day. */
export function archiveTaxPayments(rows: readonly ArchivePayment[]): ArchiveTaxPayment[] {
  return rows.map(row => ({ id: row.id, model: row.model, year: row.year, paidOn: row.paidOn, minor: row.minor, bank: row.bank,
    quarter: row.quarter ?? (row.model === "130" ? quarterOfPayment(row.year, row.paidOn) : null) }));
}

/** The quarters of model 130 to pay (accrued above zero) of the target year and of the year before: obligations. */
export function advanceObligations(input: TargetInput): TaxObligation[] {
  const year = targetYear(input.today);
  const plain = { ...input, settlement: noSettlement };
  return [...earlierYears(input, year), year].flatMap(own => computeYear(plain, own).quarters
    .filter(row => row.accruedMinor !== null && row.accruedMinor !== "0" && row.state !== "before_start" && row.state !== "upcoming")
    .map(row => ({ key: advanceKey(own, row.quarter), model: "130" as const, year: own, quarter: row.quarter, filed: row.filedMinor !== null,
      instalments: [{ opensOn: row.opensOn, dueOn: row.dueOn, minor: row.accruedMinor! }] })));
}

/**
 * The one distribution of every tax payment (the AEAT archive, the bank's tax debits, the owner's word) over model 130 of
 * the years in view and the other obligations given (303, 100): `cashflowState` counts it once for every reader.
 */
export function distributeTaxes(input: TargetInput, more: { obligations?: readonly TaxObligation[]; links?: readonly TaxLink[] } = {}): TaxSettlement {
  return settleTaxObligations({ obligations: [...advanceObligations(input), ...more.obligations ?? []], archive: archiveTaxPayments(input.archivePayments),
    bank: taxDebits(input.operations), links: more.links ?? [] });
}

/**
 * The year in play, and the quarters of the year before still not paid after their deadline: a debt does not vanish
 * with the turn of the year. What paid them is `input.settlement` — the one distribution of every tax payment over every
 * obligation; without it, the AEAT archive alone (readers that show the payment state take the target from `cashflowState`).
 */
export function yearTaxTarget(input: TargetInput): TaxTarget {
  // No second distribution: without the one of every tax payment (`cashflowState`) only the AEAT archive is known — the
  // accrual is the same, a bank payment is not matched here.
  const own: TargetInput = input.settlement ? input : { ...input, settlement: noSettlement };
  const year = targetYear(input.today);
  const target = computeYear(own, year);
  const carryover = earlierYears(input, year).flatMap(earlier => computeYear(own, earlier).quarters
    .filter(row => (row.state === "overdue" || row.state === "review") && row.unpaidMinor !== null && row.unpaidMinor !== "0")
    .map(row => ({ year: earlier, quarter: row.quarter, dueOn: row.dueOn, unpaidMinor: row.unpaidMinor!, ...row.state === "review" ? { review: true as const } : {} })));
  if (!carryover.length) return target;
  return { ...target, carryover,
    notes: [...carryover.map(row => row.review
      ? `Аванс 130 за ${romanQuarter[row.quarter - 1]} квартал ${row.year} требует сверки — выберите платёж в «Бюджете».`
      : `Не внесён аванс 130 за ${romanQuarter[row.quarter - 1]} квартал ${row.year} — внесите сразу.`), ...target.notes] };
}

/** The year's IRPF totals as its target counts them (to today): what the record books are reconciled with (K2a). */
/**
 * A cost row the target took from the calculation, not from the books (K2b, check 1): a quarter whose 130 is filed keeps
 * the rows it was filed with; a purchase whose IVA regime is not confirmed keeps the calculation's row (303 deducts by the
 * hint). `deltaMinor` — the books' sum minus the target's: what a reconciliation of the books names as explained.
 */
export type HeldRow = { reason: "filed130"; year: number; quarter: number; deltaMinor: string } | { reason: "unconfirmed"; deltaMinor: string };

export function yearTotals(input: TargetInput, year: number) {
  const { target, held, mismatches, income, expensesMinor } = countYear(input.settlement ? input : { ...input, settlement: noSettlement }, year);
  // `income` — every income row of the year (by devengo an invoice's, `id` its sale): the books' reconciliation names a
  // document by it (K2b, stage 3).
  // `shownExpensesMinor` — the target's costs as «Кешфлоу» shows them (a filed document moved to an open quarter once): the
  // books name it beside the calculation's sum (small slice 9, item 4).
  return { incomeMinor: target.incomeMinor, expensesMinor, shownExpensesMinor: target.expensesMinor, held, mismatches,
    income: income.map(row => ({ id: row.id, date: row.date, minor: row.minor, description: row.description })) };
}

/** A book line of a filed 130 quarter or of an unconfirmed purchase that differs from the calculation's live row of its
 *  document (K2b, check 2): a defect of the book or of the calculation, named — never explained. */
export type CostMismatch = { document: string; title: string; bookMinor: string; calcMinor: string };

/**
 * What the calculation keeps apart from the books between two days, from the CALCULATION alone (K2b, check 2): per filed
 * 130 quarter, its live rows minus the rows it was filed with; for an unconfirmed IVA regime, the IVA 303 deducts by the
 * hint. Each book line of such a quarter or purchase is checked against the live row of its document (plus that IVA):
 * where they differ, a mismatch.
 */
function heldCosts(books: BooksIrpf, model: TaxDeductions, from: string, until: string): { held: HeldRow[]; mismatches: CostMismatch[] } {
  const quarterKey = (date: string) => `${date.slice(0, 4)}:${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
  const inRange = (date: string) => date >= from && date <= until;
  const frozen = new Map<string, bigint>();
  const shift = (date: string, minor: bigint) => frozen.set(quarterKey(date), (frozen.get(quarterKey(date)) ?? 0n) + minor);
  const live = new Map<string, { date: string; minor: bigint; title: string; hintVat: bigint }>();
  for (const row of model.live ?? []) {
    if (!inRange(row.date)) continue;
    const own = live.get(row.document) ?? { date: row.date, minor: 0n, title: row.title, hintVat: 0n };
    own.minor += BigInt(row.minor);
    own.hintVat += BigInt(row.hintVatMinor ?? "0");
    live.set(row.document, own);
  }
  for (const row of model.rows) if (inRange(row.date) && books.frozen(row.date)) shift(row.date, -BigInt(row.minor));
  for (const row of live.values()) if (books.frozen(row.date)) shift(row.date, row.minor);
  // The book's lines that the target does not take as they are, summed per document.
  const book = new Map<string, { title: string; minor: bigint; unconfirmed: boolean; filed: boolean }>();
  for (const row of books.expenses) {
    if (!inRange(row.date) || row.reason === "bank_fee") continue;
    const filed = books.frozen(row.date);
    if (!filed && !row.unconfirmed) continue;
    const own = book.get(row.id) ?? { title: row.description, minor: 0n, unconfirmed: false, filed: false };
    own.minor += BigInt(row.minor);
    own.unconfirmed ||= Boolean(row.unconfirmed);
    own.filed ||= filed;
    book.set(row.id, own);
  }
  let unconfirmed = 0n;
  const mismatches: CostMismatch[] = [];
  for (const [document, row] of book) {
    const calc = live.get(document);
    const vat = row.unconfirmed ? calc?.hintVat ?? 0n : 0n;
    unconfirmed += vat;
    const expected = (calc?.minor ?? 0n) + vat;
    if (row.minor !== expected) mismatches.push({ document, title: calc?.title ?? row.title, bookMinor: row.minor.toString(), calcMinor: expected.toString() });
  }
  for (const [document, row] of live) if (books.frozen(row.date) && !book.has(document) && row.minor !== 0n) {
    mismatches.push({ document, title: row.title, bookMinor: "0", calcMinor: row.minor.toString() });
  }
  const held: HeldRow[] = [...frozen].filter(([, delta]) => delta !== 0n).sort(([a], [b]) => a.localeCompare(b)).map(([key, delta]) => {
    const [year, quarter] = key.split(":").map(Number);
    return { reason: "filed130" as const, year, quarter, deltaMinor: delta.toString() };
  });
  if (unconfirmed !== 0n) held.push({ reason: "unconfirmed", deltaMinor: unconfirmed.toString() });
  return { held, mismatches: mismatches.sort((a, b) => a.document.localeCompare(b.document)) };
}

function computeYear(input: TargetInput, year: number): TaxTarget {
  return countYear(input, year).target;
}

function countYear(input: TargetInput, year: number): { target: TaxTarget; held: HeldRow[]; mismatches: CostMismatch[];
  income: readonly { id: string; date: string; minor: string; description: string }[]; expensesMinor: string } {
  const { today, regime } = input;
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const until = today < yearEnd ? today : yearEnd;
  // Before the activity began there is nothing of it to count (the empty quarters before the alta).
  const from = regime.startsOn && regime.startsOn > yearStart ? regime.startsOn : yearStart;
  // Tax payments of a year: after the window of the last year's fourth quarter, up to the end of its own (30 January + 10).
  const paymentsFrom = addDays(quarterOf(year - 1, 4).dueOn, sameDays);
  const ownEnd = addDays(quarterOf(year, 4).dueOn, sameDays);
  const paymentsUntil = today < ownEnd ? today : ownEnd;
  const linked = new Set(input.archivePayments.flatMap(row => row.bank ? [`${row.bank.account}\u0000${row.bank.operationId}`] : []));
  const income: TaxTarget["sources"]["income"]["rows"] = [];
  const expenses: TaxTarget["sources"]["expenses"]["rows"] = [];
  const model = input.deductions;
  const criterion = input.incomeRecognition?.criteria.get(year) ?? null;
  // K2b: by cash, an open year reads the record books — the derivation that posts them; costs of a quarter whose 130 is
  // filed stay as filed (the model's frozen rows).
  // K2b, stage 3: by devengo too — the books hold the sale's income on its day of devengo.
  const reading = input.books ?? null;
  const books = reading?.covers(year) ? reading : null;
  // A closed year counts by the calculation whole; it holds the same rows apart from the books (named, check 1).
  const { held, mismatches } = reading && model ? heldCosts(reading, model, from, until) : { held: [], mismatches: [] };
  // A day whose 130 is filed: its quarter keeps the filed rows; an open quarter counts them as they are now.
  const frozenAt = (date: string) => books ? books.frozen(date) : model?.whole?.frozen(date) ?? false;
  const frozenRows = new Set<{ id: string; date: string; minor: string }>();
  if (model) for (const row of model.rows) if (row.date >= from && row.date <= until && (!books || books.frozen(row.date))) {
    const own = { ...row };
    if (frozenAt(row.date)) frozenRows.add(own);
    expenses.push(own);
  }
  if (books) {
    for (const row of books.income) if (row.date >= from && row.date <= until) income.push({ ...row });
    // A bank fee is no deduction row of «IRPF» (the calculation took it from the receipt): a filed quarter never froze it.
    // A purchase whose IVA regime the owner did not confirm: 303 (not yet reading the books) deducts its IVA by the hint, so
    // the IRPF cost stays the calculation's row — never the IVA in both.
    const byId = new Map((model?.rows ?? []).map(row => [row.id, row]));
    for (const row of books.expenses) {
      if (row.date < from || row.date > until || (row.reason !== "bank_fee" && books.frozen(row.date))) continue;
      const { unconfirmed, ...own } = row;
      const calculated = unconfirmed ? byId.get(row.id.replace(/^purchase:/u, "")) : undefined;
      expenses.push(calculated ? { ...calculated } : own);
    }
  }
  const bankTaxes: CashOperation[] = [];
  let foreignIncome = 0;
  for (const row of input.operations) {
    if (row.region !== "ES") continue;
    const debit = row.minor.startsWith("-");
    const taxPayment = debit && isAeatTaxPayment(row.description);
    // «Не учитывать» is the owner's word: such a payment counts nowhere.
    if (taxPayment) {
      if (row.sphere !== "excluded" && row.sphere !== "exchange" && row.currency === "EUR" && row.date > paymentsFrom && row.date <= paymentsUntil
        && !linked.has(`${row.account}\u0000${row.id}`)) bankTaxes.push(row);
      continue;
    }
    if (row.date < from || row.date > until) continue;
    const source = { account: row.account, accountTitle: row.accountTitle, id: row.id, date: row.date, description: row.description,
      minor: abs(row.minor) };
    if (!debit && row.minor !== "0" && row.invoice) {
      if (books) continue;
      if (row.currency !== "EUR") foreignIncome++;
      else {
        income.push(row.incomeMinor === undefined ? source : { ...source, minor: row.incomeMinor });
        // The fee is no IVA (art. 20.Uno.18º LIVA): the whole of it, on the receipt's day — by cobros and by devengo alike.
        if (row.feeMinor) expenses.push({ ...source, minor: row.feeMinor, reason: "bank_fee" });
      }
      continue;
    }
    if (!debit || row.currency !== "EUR" || row.category === "taxes" || neutralSpheres.has(row.sphere)) continue;
    if (model) continue;
    const subscription = row.subscription ? input.subscriptions.get(row.subscription.id) : undefined;
    // A charge the client reimburses comes back: it does not lower the base.
    if (subscription?.reimbursedBy) continue;
    // Deductions: Ledger expenses, autónomo subscriptions and what the owner (or his rule) marked autónomo.
    const reason = autonomoReason(row, subscription);
    if (reason) expenses.push({ ...source, reason });
  }
  if (books) foreignIncome = books.foreignIncome(from, until);
  // RIRPF 110.1.a: casilla 04 of a quarter is the net «desde el primer día del año hasta el último día del trimestre» — the
  // costs of the filed quarters as they are now (a purchase entered after a filing too); the filed quarters keep their sums
  // and rows, the payments made are deducted as made (review of small slice 7, finding 2).
  const thawed: typeof expenses = [];
  if (books) {
    const wholeById = new Map((model?.whole?.rows ?? model?.rows ?? []).map(row => [row.id, row]));
    for (const row of books.expenses) {
      if (row.date < from || row.date > until || row.reason === "bank_fee" || !books.frozen(row.date)) continue;
      const { unconfirmed, ...own } = row;
      const calculated = unconfirmed ? wholeById.get(row.id.replace(/^purchase:/u, "")) : undefined;
      thawed.push(calculated ? { ...calculated } : own);
    }
  } else if (model?.whole) {
    for (const row of model.whole.rows) if (row.date >= from && row.date <= until && model.whole.frozen(row.date)) thawed.push({ ...row });
  }
  // Devengo (fx income): «Курсовая разница» below zero is a cost of the payment's day, as the books post it (review 1).
  if (criterion === "accrual" && input.incomeRecognition && !books) {
    for (const row of input.incomeRecognition.costs ?? []) {
      if (row.date >= from && row.date <= until) expenses.push({ account: "", accountTitle: "Курсовая разница", id: row.id, date: row.date,
        description: row.description, minor: row.minor, reason: "expense" });
    }
  }
  const yearCosts = frozenRows.size || thawed.length ? [...expenses.filter(row => !frozenRows.has(row)), ...thawed] : expenses;
  const accrualNotes = criterion === "accrual" ? (input.incomeRecognition?.notes ?? []).filter(row => row.year === year).map(row => row.text) : [];
  if (criterion === "accrual" && input.incomeRecognition && !books) {
    // Devengo: the invoices of the year by their date; a payment of an invoice is not income a second time.
    income.length = 0;
    for (const row of input.incomeRecognition.accrual) {
      if (row.date >= from && row.date <= until) income.push({ account: "", accountTitle: "Счета клиентам", id: row.id, date: row.date,
        description: row.description, minor: row.minor });
    }
  }
  const total = (rows: readonly { minor: string }[]) => rows.reduce((sum, row) => sum + BigInt(row.minor), 0n);
  // Depreciation of the year to a day (the activity's days only): the model gives it; the old way has none.
  const depreciation = (date: string) => books ? (date >= from ? books.depreciationThrough(date) : 0n)
    : model && date >= from ? model.depreciationThrough(date).minor : 0n;
  const netThrough = (date: string, costs: readonly { date: string; minor: string }[] = expenses, gains: readonly { date: string; minor: string }[] = income) =>
    total(gains.filter(row => row.date <= date)) - total(costs.filter(row => row.date <= date)) - depreciation(date);
  // K3b, discrepancy 9: a filed quarter's estimate counts the income its filing was fixed with, as its costs; the open
  // quarter's cumulative 130 counts the income as it is now (art. 110.1.a RIRPF), as before.
  const quarterKeyOf = (date: string) => `${date.slice(0, 4)}:${Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1}`;
  const snapshots = new Map([...input.filedIncome ?? []].filter(([key]) => key.startsWith(`${year}:`)));
  const filedGains = snapshots.size ? [...income.filter(row => !snapshots.has(quarterKeyOf(row.date))), ...[...snapshots.values()].flatMap(row => row.rows)] : income;

  // A filed 130 outranks the estimate: the quarter's advance is what its payments carry (a negative or zero result has
  // none). Later quarters take the filed sums as the earlier advances.
  const archive = input.archivePayments.filter(row => row.model === "130" && row.year === year).map(row => ({
    ...row, quarter: row.quarter ?? quarterOfPayment(year, row.paidOn),
  }));
  // Only a payment tells the filed sum: a declaration without one is counted as not filed and asks for its payment
  // (a payment of 0 marks a negativa).
  const filed = new Map<number, bigint>();
  /** The entered result of a filed quarter with its sign (casilla 19): a negative one still had its positive 07 (audit, 4). */
  const filedResult = new Map<number, bigint>();
  const unpaidDeclarations = new Set<number>();
  /** Quarters whose filed sum is only what their payments carry: the result of the form is not entered. */
  const byPayments = new Set<number>();
  for (const declaration of input.archiveDeclarations ?? []) {
    if (declaration.model !== "130" || declaration.year !== year || !declaration.quarter) continue;
    // The entered result is the filed sum; the payments then only pay it (a part payment leaves the rest to pay).
    if (declaration.resultMinor !== undefined) {
      const result = BigInt(declaration.resultMinor);
      filed.set(declaration.quarter, (filed.get(declaration.quarter) ?? 0n) + (result > 0n ? result : 0n));
      filedResult.set(declaration.quarter, (filedResult.get(declaration.quarter) ?? 0n) + result);
      continue;
    }
    const own = archive.filter(row => row.declarationId === declaration.id);
    if (!own.length) {
      unpaidDeclarations.add(declaration.quarter);
      continue;
    }
    filed.set(declaration.quarter, (filed.get(declaration.quarter) ?? 0n) + own.reduce((sum, row) => sum + BigInt(row.minor), 0n));
    byPayments.add(declaration.quarter);
  }
  for (const quarter of filed.keys()) unpaidDeclarations.delete(quarter);

  // The casillas of model 130 (AEAT instructions), all from 1 January: 04 — 20 % of the net to the quarter's end (or
  // today); 05 — the positive 07 of the earlier quarters (a filed one: its result plus the 13 and 15 it took, art. 110.1.a:
  // the earlier payments as if 110.3.c had not applied); 06 — the withholdings; 07 = 04 − 05 − 06; 12 = 07 or 0;
  // 14 = 12 − 13; 15 — the earlier negative 19 not yet deducted (up to 14); 19 = 14 − 15, negative — to deduct later.
  const currentQuarter = today <= yearEnd ? Math.ceil(Number(today.slice(5, 7)) / 3) : 4;
  const issues = new Set<string>();
  const facts = input.advanceFacts?.get(year);
  const share = regime.activity === "professional" ? facts?.withholdingShare : undefined;
  const shareOf = (quarter: number) => !share ? 0 : share.source === "start" ? share.quarters[quarter - 1] ?? 0 : share.bps;
  const exemptQuarters: number[] = [];
  const reduction = smallIncomeReduction(facts?.previousNet);
  // Art. 110.3.a RIRPF: the withholdings are deducted by professional activities. A business activity (confirmed) does not;
  // not confirmed — as the owner entered them, and the accountant is asked (review 1 of the second queue, finding 8).
  const entered = (facts?.withholdingQuartersMinor ?? []).some(minor => BigInt(minor) !== 0n);
  const withholds = !(regime.confirmed && regime.activity !== "professional");
  const withheldThrough = (quarter: number) => withholds ? (facts?.withholdingQuartersMinor ?? []).slice(0, quarter)
    .reduce((sum, minor) => sum + BigInt(minor), 0n) : 0n;
  let accruedBefore = 0n;
  let negativeLeft = 0n;
  let cumulative: bigint | null = 0n;
  const accrued: (bigint | null)[] = [];
  const estimates: (bigint | null)[] = [];
  for (let quarter = 1; quarter <= currentQuarter; quarter++) {
    const period = quarterOf(year, quarter);
    if (regime.startsOn && period.through < regime.startsOn) {
      accrued.push(0n);
      estimates.push(null);
      continue;
    }
    const on = quarter === currentQuarter && until < period.through ? until : period.through;
    const ownerRate = input.advanceRates?.get(year);
    const result = forecastTax({
      rule: "irpf-direct", basis: scenario, territory: "common", date: on, method: regime.method, activity: regime.activity,
      ...ownerRate ? { ownerRatePercent: ownerRate } : {},
      withholdingShareBps: shareOf(quarter), netBeforeAllowanceMinor: (frozenAt(period.through) ? netThrough(on, expenses, filedGains) : netThrough(on, yearCosts)).toString(), withholdingYtdMinor: "0",
      ...regime.method === "simplified" ? { excludeSimplifiedAllowance: false } : {},
      priorAdvanceBeforeReductionMinor: "0", previousNetIncomeMinor: previousAboveReduction,
    });
    let estimate: bigint | null = null;
    let box07: bigint | null = null;
    let taken = 0n;
    if (result.applicability === "not-applicable" && cumulative !== null) {
      // Art. 109.1 RIRPF: no obligation this quarter — nothing accrues, nothing goes to casilla 05 of the later ones.
      exemptQuarters.push(quarter);
      estimate = 0n;
    } else if (!result.estimate || cumulative === null) {
      for (const issue of result.issues) issues.add(issue);
      cumulative = null;
    } else {
      cumulative = BigInt(result.estimate.amountMinor);
      box07 = cumulative - accruedBefore - withheldThrough(quarter);
      const box14 = positive(box07) - reduction;
      taken = box14 > 0n ? (negativeLeft < box14 ? negativeLeft : box14) : 0n;
      const box19 = box14 - taken;
      estimate = positive(box19);
      // A negative 19 of the fourth quarter is «negativa»: nothing carries into the next year.
      negativeLeft = negativeLeft - taken + (box19 < 0n && quarter < 4 ? -box19 : 0n);
    }
    estimates.push(estimate);
    const filedSum = filed.get(quarter);
    const own = filedSum ?? estimate;
    accrued.push(own);
    // Casilla 05 of the later quarters: this quarter's positive 07. A filed sum stands for it with what 13 and 15 took.
    // An entered result (19 = 07 − 13 − 15, signed) gives back its 07 — a negative one too (AEAT, casilla 05: the positive 07
    // of earlier quarters; tax audit of 10.12.2026, item 4).
    const signed = filedResult.get(quarter);
    if (signed !== undefined) accruedBefore += positive(signed + reduction + taken);
    else if (filedSum !== undefined) accruedBefore += filedSum > 0n ? filedSum + reduction + taken : 0n;
    else if (box07 !== null) accruedBefore += positive(box07);
  }

  // Payments: one distribution of every tax payment over every obligation (`settleTaxObligations`) says what paid each
  // quarter; the archive's 130 payments of the year are listed as they are, the bank's other tax payments apart.
  const settlement = input.settlement ?? noSettlement;
  const settledOf = (index: number) => settlement.obligations.find(row => row.key === advanceKey(year, index));
  const payments: TaxTarget["sources"]["payments"]["rows"] = [];
  const paid = new Array<bigint>(5).fill(0n);
  for (const row of archive) {
    payments.push({ kind: "archive", id: row.id, date: row.paidOn, minor: row.minor, label: "Modelo 130", quarter: row.quarter,
      deadline: row.quarter ? quarterOf(year, row.quarter).dueOn : null });
    // A quarter that is no obligation (nothing accrued, an estimate not counted): its archive payments as they are.
    if (row.quarter && !settledOf(row.quarter)) paid[row.quarter] += BigInt(row.minor);
  }
  const described = new Map(bankTaxes.map(row => [`${row.account}:${row.id}`, row.description]));
  const review = new Map<number, string>();
  for (let index = 1; index <= 4; index++) {
    const own = settledOf(index);
    if (!own) continue;
    paid[index] = BigInt(own.paidMinor);
    if (own.status === "review") review.set(index, own.reason ?? "");
    for (const source of own.sources) {
      if ((source.kind === "auto" || source.kind === "owner") && source.date) {
        payments.push({ kind: "bank", id: source.id, date: source.date, minor: source.minor, label: described.get(source.id) ?? "Pago de impuestos",
          quarter: index, deadline: quarterOf(year, index).dueOn });
      }
    }
  }
  for (const row of bankTaxes) {
    const ref = settlement.debits.find(item => item.account === row.account && item.id === row.id);
    if (ref?.twin || ref?.obligation?.startsWith(`130:${year}:`)) continue;
    payments.push({ id: `${row.account}:${row.id}`, date: row.date, minor: abs(row.minor), label: row.description, kind: "other", quarter: null, deadline: null });
  }

  const quarters: TaxTarget["quarters"] = [1, 2, 3, 4].map(index => {
    const { certainty: _, ...own } = quarterOf(year, index);
    const owed = index > accrued.length ? 0n : accrued[index - 1];
    const unpaid = owed === null ? null : owed > paid[index] ? owed - paid[index] : 0n;
    const state: TaxTarget["quarters"][number]["state"] = regime.startsOn && own.through < regime.startsOn ? "before_start"
      : index > accrued.length ? "upcoming"
      : index === currentQuarter && today <= own.through ? "accruing"
      : owed === null ? "accruing"
      : owed === 0n ? "nothing"
      : unpaid === 0n ? "paid"
      : review.has(index) ? "review"
      : today > own.dueOn ? "overdue" : "due";
    const estimate = index > estimates.length ? null : estimates[index - 1];
    return { ...own, estimateMinor: estimate === null ? null : estimate.toString(),
      filedMinor: filed.has(index) ? filed.get(index)!.toString() : null,
      accruedMinor: owed === null ? null : owed.toString(), paidMinor: paid[index].toString(),
      unpaidMinor: unpaid === null ? null : unpaid.toString(), state };
  });

  if ((books || model) && until >= from) {
    for (const row of books ? books.depreciationRows(until) : model!.depreciationThrough(until).rows) {
      expenses.push({ account: "", accountTitle: "Основные средства", id: row.id, date: until, description: `Амортизация: ${row.title}`,
        minor: row.minor.toString(), reason: "asset" });
    }
  }
  // The list shows a filed quarter's composition as filed; a document of it moved to an open quarter is not shown a second
  // time there (small slice 8, item 6) — the open quarter's estimate counts it once, live (`yearCosts`).
  const filedIds = new Set([...frozenRows].map(row => row.id.replace(/^purchase:/u, "")));
  const shown = filedIds.size ? expenses.filter(row => frozenRows.has(row) || !filedIds.has(row.id.replace(/^purchase:/u, ""))) : expenses;
  const incomeTotal = total(income);
  const expenseTotal = total(shown);
  const net = incomeTotal - expenseTotal;
  // Model 130 returns nothing: the year's advances are the quarters' own ones, even when a later quarter turns lower.
  const advance = accrued.some(value => value === null) ? null : accrued.reduce((sum: bigint, value) => sum + value!, 0n);
  const paidTotal = paid.reduce((sum, value) => sum + value, 0n);
  const other = total(payments.filter(row => row.kind === "other"));
  const allowance = regime.method === "simplified" ? simplifiedAllowance(net, year, currentQuarter) : null;
  const status = advance !== null ? "estimated" : issues.has("unsupported-year") ? "unsupported" : "needs_data";
  const notes: string[] = [];
  if (entered && !withholds) notes.push("Удержания клиентов (графа 06) не вычтены: деятельность — предпринимательская, а по ст. 110.3.a RIRPF их вычитают профессионалы — ждёт бухгалтера.");
  if (entered && withholds && !regime.confirmed) notes.push("Удержания клиентов (графа 06) вычтены, но вид деятельности не подтверждён: по ст. 110.3.a RIRPF их вычитают только профессионалы — ждёт бухгалтера.");
  if (regime.startsOn && regime.startsOn > today) notes.push("Деятельность ещё не началась: авансов нет.");
  if (status === "unsupported") notes.push(`Правила IRPF ${year} года не заведены: аванс не считается.`);
  else if (status === "needs_data" && issues.has("comparison")) {
    notes.push(`Ставка аванса ${year} — 19 или 20 %: зависит от оборота ${year - 2} года (ст. 101.11 LIRPF), Ledger его не знает — ждёт бухгалтера. Когда gestoría подтвердит, укажите её в «IRPF» → «Решения года»; до того аванс не считается.`);
  } else if (status === "needs_data") notes.push(`Аванс не считается: не хватает данных (${[...issues].join(", ")}) — ждёт бухгалтера.`);
  if (!payments.some(row => row.kind === "archive" || row.kind === "bank")) notes.push("Нет данных об уплате авансов: внесено считается 0.");
  if (other > 0n) notes.push("Другие налоговые платежи не отнесены к авансам 130: renta, 303 или иное — ждёт бухгалтера.");
  for (const [index, reason] of review) {
    if (quarters[index - 1].state !== "review") continue;
    notes.push(`Аванс 130 за ${romanQuarter[index - 1]} квартал требует сверки${reason ? `: ${reason}` : ""} — выберите платёж в «Бюджете» или внесите декларацию в архив AEAT.`);
  }
  for (const index of byPayments) {
    notes.push(`130 за ${romanQuarter[index - 1]} квартал: подано = сумма платежей архива, результат подачи не внесён — при частичной оплате остаток не виден; внесите результат (casilla 19) в «Налогах Испании».`);
  }
  for (const index of unpaidDeclarations) {
    notes.push(`Декларация 130 за ${romanQuarter[index - 1]} квартал в архиве, платёж не внесён — добавьте платёж (для negativa — платёж 0,00 €).`);
  }
  if (foreignIncome) notes.push(`Оплаты клиентов не в EUR не учтены: ${foreignIncome}.`);
  notes.push(...accrualNotes);
  notes.push(...(input.incomeRecognition?.fxNotes ?? []).filter(row => row.year === year).map(row => row.text));
  // Art. 7.4 RIRPF: an invoice the change of criterion leaves uncounted or counts twice — said, not changed (K2b, stage 3).
  if (reading) notes.push(...reading.criterionNotes(year));
  if (model?.issuesFor) notes.push(...model.issuesFor(year).filter(issue => issue.startsWith("Конфликт версий порога")));
  notes.push(criterion === "accrual"
    ? `Критерий ${year}: начисление (devengo, ст. 14.1.b LIRPF) — доход по дате счёта, расходы по дате счёта.`
    : criterion === "cash"
      ? `Критерий ${year}: кассовый (cobros y pagos, ст. 7.2 RIRPF) — выбор в декларации, для доходов и расходов, не меньше трёх лет; расход Ledger — по дате привязанного списания из выписки, без него — по дате счёта, ждёт бухгалтера.`
      : `Критерий признания доходов ${year} не задан: доход 130 и 100 — по дате оплаты. При начислении (devengo, ст. 14.1.b LIRPF) счёт декабря, оплаченный в январе, — доход декабря; кассовый критерий — выбор в декларации на три года (ст. 7.2 RIRPF). Укажите в «IRPF» → «Решения года» — ждёт бухгалтера.`);
  if (share && share.source !== "start" && exemptQuarters.length) {
    notes.push(`Обязательного аванса 130 нет: ${percentText(share.bps)} дохода деятельности ${year - 1} — с удержанием IRPF (не меньше 70 %, ст. 109.1 RIRPF; `
      + `${share.source === "books" ? `доля по книге выданных счетов ${year - 1}` : "доля из «Решений года»"}). Платить аванс можно по желанию; налог года остаётся в годовой декларации.`);
  } else if (share?.source === "start") {
    for (const quarter of exemptQuarters) notes.push(`Обязательного аванса 130 за ${romanQuarter[quarter - 1]} квартал нет: начало деятельности в ${year} — `
      + `${percentText(share.quarters[quarter - 1]!)} дохода квартала с удержанием IRPF (не меньше 70 %, ст. 109.1 RIRPF). Платить аванс можно по желанию; налог года остаётся в годовой декларации.`);
  } else if (!share && regime.activity === "professional") {
    notes.push(`Доля дохода с удержанием IRPF за ${year - 1} неизвестна: в Ledger нет выданных счетов ${year - 1} — считается 0 %, аванс 130 обязателен. `
      + `При доле не меньше 70 % (ст. 109.1 RIRPF) аванса нет — укажите долю в «IRPF» → «Решения года».`);
  }
  if (!facts?.previousNet) {
    notes.push(`Уменьшение аванса (графа 13, ст. 110.3.c RIRPF) не применяется: чистый доход деятельности ${year - 1} не внесён. При доходе до 12 000 € — от 25 до 100 € в квартал; если деятельности в ${year - 1} не было, доход считается 0 — 100 €. Внесите в «IRPF» → «Решения года» — ждёт бухгалтера.`);
  } else if (reduction > 0n) notes.push(`Графа 13: уменьшение ${reduction / 100n} € в квартал (ст. 110.3.c RIRPF) по доходу ${year - 1} из «Решений года».`);
  notes.push(`Годовая декларация ${year}: ${russiaIncomeDecision.charAt(0).toLowerCase()}${russiaIncomeDecision.slice(1)}`);
  // Small slice 6: a negative income of the activity is a normal case (rendimiento negativo) — shown as it is, said.
  if (incomeTotal < 0n) notes.push(`Доход деятельности за ${year} год отрицательный: ${euro(incomeTotal.toString())} (rendimiento negativo — так бывает, `
    + "когда в году есть только исправления прежних счетов). Показан как есть.");

  // The quarter to pay next: one due now in its window (or overdue), otherwise the current one.
  const next = quarters.find(row => row.state === "due") ?? quarters.find(row => row.state === "accruing")
    ?? quarters.find(row => row.state === "upcoming");
  const nextFull = next && quarterOf(year, next.quarter);
  // What the open quarter counts beyond the filed composition, per filed quarter (said beside the list of sources).
  const quarterOfDate = (date: string) => Math.floor((Number(date.slice(5, 7)) - 1) / 3) + 1;
  const shifted = new Map<number, bigint>();
  if (!frozenAt(quarterOf(year, currentQuarter).through)) {
    for (const row of thawed) shifted.set(quarterOfDate(row.date), (shifted.get(quarterOfDate(row.date)) ?? 0n) + BigInt(row.minor));
    for (const row of frozenRows) shifted.set(quarterOfDate(row.date), (shifted.get(quarterOfDate(row.date)) ?? 0n) - BigInt(row.minor));
  }
  const afterFiling: { quarter: number; minor: string; kind?: "income" }[] = [...shifted].filter(([quarter, minor]) => minor !== 0n && quarter < currentQuarter)
    .sort(([a], [b]) => a - b).map(([quarter, minor]) => ({ quarter, minor: minor.toString() }));
  // K3b: the income of a filed quarter now against its snapshot, both ways — a line «доход» (the filed sum never changes).
  for (const [key, snapshot] of [...snapshots].sort(([a], [b]) => a.localeCompare(b))) {
    const quarter = Number(key.split(":")[1]);
    const difference = total(income.filter(row => quarterKeyOf(row.date) === key)) - total(snapshot.rows);
    if (difference !== 0n) afterFiling.push({ quarter, minor: difference.toString(), kind: "income" });
    // An empty snapshot (a zero quarter) has nothing to check against the form: no mark (K3 tails).
    if (snapshot.reason === "migration" && snapshot.rows.length) notes.push(`Доход 130 за ${romanQuarter[quarter - 1]} квартал зафиксирован при обновлении Ledger ${snapshot.at.slice(0, 10).split("-").reverse().join(".")} по данным на ту дату, а не на дату подачи — сверьте с поданной формой.`);
  }
  // What the books' reconciliation reads (small slice 8, review 1): the calculation's own sum, every row it counts — its
  // explanation «поданная 130…» is counted from the same rows; the screen shows a moved document once (`shown`).
  return { held, mismatches, income, expensesMinor: total(expenses).toString(), target: {
    review: "needs_review", year, status, source: books ? "books" as const : "calculation" as const,
    sourceReason: books ? null : criterion === "accrual" ? "accrual" as const : reading ? "closed" as const : "outside" as const,
    regime: { method: regime.method, startsOn: regime.startsOn, source: regime.source, confirmed: regime.confirmed },
    allowanceMinor: allowance?.toString() ?? null,
    incomeMinor: incomeTotal.toString(), expensesMinor: expenseTotal.toString(), netMinor: net.toString(),
    advanceMinor: advance?.toString() ?? null, paidMinor: paidTotal.toString(), paidKnown: payments.some(row => row.kind === "archive" || row.kind === "bank"),
    otherPaidMinor: other.toString(),
    dueMinor: quarters.some(row => row.unpaidMinor === null) ? null
      : quarters.reduce((sum, row) => sum + BigInt(row.unpaidMinor!), 0n).toString(),
    quarter: next && nextFull ? { form: "130", quarter: next.quarter, year, from: next.from, through: next.through, dueOn: next.dueOn,
      certainty: nextFull.certainty } : null,
    quarters, carryover: [], assumptions: assumptionsFor(regime, year, Boolean(model), input.advanceRates?.get(year) ?? null), notes,
    ...afterFiling.length ? { afterFiling } : {},
    sources: { income: latest(income), expenses: latest(shown), payments: latest(payments) },
  } };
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
