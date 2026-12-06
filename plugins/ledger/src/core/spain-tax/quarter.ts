// IVA 303 of one quarter from what Ledger holds: sales by the client's type, autónomo purchases by the owner's word on
// the supplier (reverse charge for the EU and third countries), Spanish IVA of Ledger expenses, and the credit carried
// from the filed 303 before. The general result goes through `forecastTax` (`vat-general`); the rest are the form's
// boxes. An estimate waiting for the gestoría (PBA).
import { filingDeadline, periodFor } from "../tax-forecast/calendar.ts";
import { forecastTax, type VatEntry } from "../tax-forecast/index.ts";
import { clientTreatment, type VatClient } from "./clients.ts";
import { countryOfVatNumber } from "./places.ts";
import type { VatBox, VatQuarterView, VatRow } from "./contract.ts";
import { form349Of } from "./form349.ts";
import { invoiceHint, invoiceId, type InvoiceDecision, type InvoiceExpense, type InvoiceRegime, type KnownSupplier } from "./invoices.ts";
import { outsideExpenseKinds } from "./scope.ts";
import { residenceFor, type TaxResidence } from "./residence.ts";
import { dayText, euro, plural, romanQuarter } from "./text.ts";
import { supplierBrand, supplierKey, supplierTitle, type SupplierDecision } from "./suppliers.ts";

export type VatDebit = {
  account: string; id: string; date: string;
  /** Negative: a debit, in the account's currency. */
  minor: string; currency: string; description: string;
  /** Why it is autónomo: a Ledger expense, an autónomo subscription, the owner's (or his rule's) mark. */
  reason: "expense" | "subscription" | "business";
  /** A client reimburses it (a subscription with «Возмещает»). */
  reimbursed?: boolean;
};
/** A Ledger expense — the supplier's invoice — counted by its own date; `debit` is the bank debit that paid it (EUR). */
export type VatExpense = InvoiceExpense & {
  date: string; currency: string; minor: string; category: string;
  debit: { account: string; id: string; minor: string; currency: string } | null;
};
export type VatSale = {
  id: string; number: string; date: string; client: VatClient | null; currency: string; minor: string;
  /** A manual invoice's line regime when it is not «by the client»; absent — by the client's type in the registry. */
  treatment?: "domestic" | "eu_b2b" | "non_eu";
  /** The IVA the invoice itself charges on this base (fixed at issue); absent — 21 % counted here. */
  quotaMinor?: string;
  /** The Spanish rate of that IVA (K1 audit): 303 places base and quota in the boxes of the rate; absent — 21 %. */
  rate?: "21" | "10" | "4";
  /** A voided sale of a filed earlier quarter: the quarter it corrects and the base declared there. */
  rectifies?: { year: number; quarter: number; declaredMinor: string };
  /** Counts in this model only: a void placed apart for 303 and 349 when only one of them was filed. */
  form?: "303" | "349";
  /** Outside the filed 349 of that period: a complementaria there, no line of this quarter's sum. */
  late?: { year: number; quarter: number };
};
/** The result of a filed 303 (casilla 71) and the earlier credit still pending after it (casilla 87). */
export type FiledVat = { year: number; quarter: number; resultMinor: string; pendingMinor: string;
  /** What the filed form chose for a negative result: a compensar or a refund asked for; absent — not entered. */
  outcome?: "pay" | "compensate" | "refund" | "zero" };

type Input = {
  year: number; quarter: number; sales: readonly VatSale[];
  /** Ledger expenses with their debits already matched (`matchDebits`). */
  expenses: readonly VatExpense[];
  /** Autónomo debits no invoice stands behind. */
  debits: readonly VatDebit[];
  decisions: ReadonlyMap<string, SupplierDecision>;
  /** The owner's word on invoices by `invoiceId`. */
  invoices: ReadonlyMap<string, InvoiceDecision>;
  filed: readonly FiledVat[];
  /** Tax residence of the year (slice C); without it — the default. */
  residence?: readonly TaxResidence[];
  /** The start of the activity (alta): quarters before it carry nothing. */
  activityFrom?: string | null;
  /** Invoices the filed 303 took in (`claimedInvoices`): each stays in its filed quarter. */
  claimed?: ReadonlyMap<string, ClaimedQuarter>;
  /** Listed invoices whose id several expenses have: the others are counted, never silently (review 3, finding 1). */
  unidentified?: readonly UnknownClaim[];
};

/** What the purchase rows read: invoices, debits and the owner's word on them. */
type Purchases = Pick<Input, "expenses" | "debits" | "decisions" | "invoices">;
/** A filed quarter that an invoice entered (by `invoiceId`): its IVA is deducted there once and nowhere else. */
/** What one filed quarter claimed for an invoice: its deduction and the base of that deduction. */
export type ClaimedPart = { year: number; quarter: number; deductibleMinor: string; baseMinor: string };
export type ClaimedQuarter = { year: number; quarter: number;
  /** Filed with a deduction; `false` — taken in with none (a share of 0 %, no invoice, no rate). */
  deducted?: boolean;
  /** What each filed quarter claimed for it, its home quarter first; absent — not known (nothing is capped). */
  parts?: readonly ClaimedPart[];
  /** Where the rest of its deduction counts: the first quarter after its home not filed, within four years; `null` — the
   *  four years have passed (art. 99.Tres LIVA). */
  restIn?: { year: number; quarter: number } | null;
  /** The composition is the owner's record of the filed form; `false` — provisional, fixed at an update or differing from
   *  the result entered: what the form held is not known. */
  certain?: boolean };

/** How the note of an invoice pinned to a filed 303 begins (it is the row note's last sentence): the owner's record of the
 *  form, or a composition Ledger fixed (what the form held not known). */
export const filedMarks = ["В поданной 303 за ", "В зафиксированном составе 303 за "] as const;
/** Where the note of a pinned invoice begins in a row note; `-1` — none. */
export const filedNoteAt = (note: string | null) => note === null ? -1 : Math.max(...filedMarks.map(mark => note.indexOf(mark)));

/** A listed invoice of a filed 303 no expense identifies for sure (`several` — more than one has its id). */
export type UnknownClaim = { id: string; year: number; quarter: number; several: boolean };

/** A move of an expense to another project (`invoiceId` keys before and after) and when it happened. */
export type ExpenseMove = { from: string; to: string; at: string };

/**
 * The invoices each filed 303 took in, keyed by where each expense is now: a fixed quarter names its invoices by the key
 * they had when it was fixed (`at`), and the expense's moves after that carry the pin with it (review 2 of the second
 * queue, finding 1). The first filed quarter wins.
 */
export function claimedInvoices(filed: readonly (Pick<VatQuarterView, "year" | "quarter" | "rows"> & { at?: string; certain?: boolean })[],
  moves: readonly ExpenseMove[] = []): Map<string, ClaimedQuarter> {
  const ordered = [...moves].sort((a, b) => a.at.localeCompare(b.at));
  const now = (key: string, since: string) => ordered.reduce((current, move) => move.at >= since && move.from === current ? move.to : current, key);
  const index = (row: { year: number; quarter: number }) => row.year * 4 + row.quarter - 1;
  const filedAt = new Set(filed.map(index));
  const result = new Map<string, ClaimedQuarter & { parts: ClaimedPart[] }>();
  for (const view of [...filed].sort((a, b) => a.year - b.year || a.quarter - b.quarter)) {
    for (const row of view.rows) {
      if (row.kind !== "purchase" || !row.expense) continue;
      const key = now(invoiceId(row.expense), view.at ?? "");
      const part = { year: view.year, quarter: view.quarter, deductibleMinor: row.deductibleMinor, baseMinor: row.baseMinor };
      const own = result.get(key);
      if (own) {
        // A later filed quarter holding the rest of its deduction.
        if (!own.parts.some(item => index(item) === index(part))) own.parts.push(part);
        continue;
      }
      result.set(key, { year: view.year, quarter: view.quarter, deducted: BigInt(row.deductibleMinor) !== 0n, parts: [part], certain: view.certain ?? true });
    }
  }
  // Art. 99.Tres LIVA (https://www.boe.es/buscar/act.php?id=BOE-A-1992-28740, consolidated 25.11.2026): the right «solo
  // podrá ejercitarse en la declaración-liquidación relativa al período de liquidación en que su titular haya soportado las
  // cuotas deducibles o en las de los sucesivos, siempre que no hubiera transcurrido el plazo de cuatro años, contados a
  // partir del nacimiento del mencionado derecho». The rest of a deduction goes to the first quarter after the home one no
  // filing holds, if four years have not passed; which later period — the owner's choice with the accountant.
  for (const own of result.values()) {
    let at = index(own) + 1;
    while (filedAt.has(at)) at++;
    own.restIn = at - index(own) <= 16 ? { year: Math.floor(at / 4), quarter: at % 4 + 1 } : null;
  }
  return result;
}

const rate = 21n;
/** 21 % of a base in cents, half a cent away from zero (a refund's quota is negative). */
export const quotaOf = (base: bigint): bigint => base < 0n ? -quotaOf(-base) : (base * rate + 50n) / 100n;
const abs = (minor: string) => minor.startsWith("-") ? minor.slice(1) : minor;
const scenario = { kind: "scenario", id: "spain-tax-303" } as const;

export const vatAssumptions = [
  "Деловые операции — расходы Ledger, подписки autónomo и операции, размеченные владельцем как autónomo; личное и «под вопросом» не входят.",
  "Покупки у поставщиков ЕС и третьих стран — услуги; IVA 21 % начисляется и вычитается в том же квартале.",
  "База самоначисления — сумма счёта в EUR; для счёта в валюте — сумма списания в EUR по курсу банка, а не по курсу продажи Banco de España (ст. 79.Once LIVA) — ждёт PBA.",
  "Квота — по каждой строке (счёту), 21 % с округлением половины цента от нуля.",
  "Возмещаемые клиентом расходы — как обычные расходы по счёту на владельца; возмещение — отдельная операция (ждёт PBA).",
  "Счета MacTower датированы последним днём месяца периода; счета Ledger — датой выпуска.",
  "Номера casillas — модель 303, инструкции AEAT на 2026 год.",
];

/**
 * The 303 boxes of Spanish IVA by rate (base, cuota; the tipo between them): 4 % — 01/03, 10 % — 04/06, 21 % — 07/09.
 * AEAT, Modelo 303, instrucciones 2026, «(3) Liquidación – Régimen general»:
 * https://sede.agenciatributaria.gob.es/Sede/todas-gestiones/impuestos-tasas/iva/modelo-303-iva-autoliquidacion_/instrucciones-2026.html
 */
const rateBoxes = { "4": ["01", "03"], "10": ["04", "06"], "21": ["07", "09"] } as const satisfies Record<string, readonly string[]>;

function saleRow(sale: VatSale): VatRow {
  const base = { kind: "sale" as const, id: sale.id, account: null, date: sale.date, title: sale.client?.name ?? `Счёт № ${sale.number}`,
    key: sale.client?.id ?? null, basis: "none" as const, expense: null, reference: sale.number, baseMinor: sale.minor, outputMinor: "0", deductibleMinor: "0", boxes: [] as string[],
    country: sale.client?.country ?? null, vatNumber: sale.client?.taxId ?? null, note: null as string | null,
    ...sale.rectifies ? { rectifies: sale.rectifies } : {}, ...sale.form ? { form: sale.form } : {}, ...sale.late ? { late: sale.late } : {} };
  if (sale.currency !== "EUR") return { ...base, treatment: "foreign_currency", note: `Счёт в ${sale.currency}: нужна сумма в EUR.` };
  const treatment = sale.treatment ? { kind: sale.treatment, warning: null }
    : sale.client ? clientTreatment(sale.client) : { kind: "unknown" as const, warning: null };
  switch (treatment.kind) {
    case "domestic":
      return { ...base, treatment: "domestic", outputMinor: sale.quotaMinor ?? quotaOf(BigInt(sale.minor)).toString(),
        boxes: [...rateBoxes[sale.rate ?? "21"]], note: treatment.warning };
    case "eu_b2b":
      return { ...base, treatment: "eu_b2b", boxes: ["59"], country: sale.client?.country ?? countryOfVatNumber(sale.client?.taxId) };
    case "non_eu":
      return { ...base, treatment: "non_eu", boxes: ["120"], note: "No sujeta: ст. 69 LIVA." };
    case "unknown":
      return { ...base, treatment: "unknown_client", note: "У клиента нет страны и типа для налогов: заполните в «Клиентах»." };
  }
}

const noInvoice = "Нет фактуры с IVA: не вычитается.";
const chargedByEu = "IVA начислен поставщиком ЕС как частному лицу — к вычету нельзя; попросите исправленный счёт (ст. 94.Tres LIVA).";

type Draft = Omit<VatRow, "treatment">;

/** A part of an amount by whole percent, half a cent away from zero. */
const share = (minor: bigint, percent: number): bigint => minor < 0n ? -share(-minor, percent) : (minor * BigInt(percent) + 50n) / 100n;

/** The row of a regime: the base `amount` (EUR) for a reverse charge, the expense's own IVA for a Spanish invoice. The share of
 * business use (art. 95 LIVA) cuts the deductible part and its base; what is self-assessed stays whole. */
function regimeRow(row: Draft, regime: InvoiceRegime, amount: string, vat: InvoiceExpense["vat"]): VatRow {
  const quota = quotaOf(BigInt(amount)).toString();
  const percent = vat?.businessPercent;
  const used = (minor: string) => percent === undefined ? minor : share(BigInt(minor), percent).toString();
  const shareNote = percent === undefined ? null : `Доля делового использования ${percent} % (ст. 95 LIVA).`;
  const noted = (value: VatRow): VatRow => shareNote ? { ...value, note: [value.note, shareNote].filter(Boolean).join(" ") } : value;
  switch (regime) {
    case "es_vat":
      if (!vat || vat.vatMinor === "0") return { ...row, treatment: "missing_vat", note: "Счёт с IVA, но в расходе нет суммы IVA: внесите базу и IVA." };
      return noted({ ...row, treatment: "es_vat", baseMinor: used(vat.baseMinor), deductibleMinor: used(vat.vatMinor), boxes: ["28", "29"] });
    case "eu_reverse":
      return noted({ ...row, treatment: "eu_services", outputMinor: quota, deductibleMinor: used(quota), boxes: ["10", "11", "36", "37"] });
    case "eu_charged":
      return { ...row, treatment: "eu_charged", note: chargedByEu };
    case "foreign_reverse":
      return noted({ ...row, treatment: "isp", outputMinor: quota, deductibleMinor: used(quota), boxes: ["12", "13", "28", "29"] });
    case "no_invoice":
      return { ...row, treatment: "no_invoice", note: noInvoice };
  }
}

/** Without an invoice: by the owner's word on where the supplier is; not classified otherwise. */
function bySupplier(row: Draft, input: Purchases, amount: string, unclassified: string): VatRow {
  const decision = row.key ? input.decisions.get(row.key) : undefined;
  if (!decision || decision.place === "unknown") return { ...row, treatment: "unclassified", note: unclassified };
  const regime: InvoiceRegime = decision.place === "es" ? "no_invoice" : decision.place === "eu" ? "eu_reverse" : "foreign_reverse";
  const counted = regimeRow({ ...row, basis: "supplier", country: decision.country, vatNumber: decision.vatNumber }, regime, amount, null);
  // Art. 97 LIVA asks for the invoice, but for a reverse charge the CJEU does not refuse the deduction for its lack alone
  // (C-90/02 Bockemühl, C-95/07 Ecotrade): disputed, so the figure stays as before and the accountant is asked.
  if (counted.deductibleMinor === "0") return counted;
  return { ...counted, note: [counted.note, noInvoiceDeduction].filter(Boolean).join(" ") };
}
export const noInvoiceDeduction = "Счёта поставщика нет: право на вычет — вопрос бухгалтеру (ст. 97 LIVA; C-90/02 Bockemühl, C-95/07 Ecotrade). Ledger считает как раньше.";

const bankRate = "База в EUR по курсу банка из списания, не по курсу продажи Banco de España на дату devengo (ст. 79.Once LIVA) — ждёт PBA.";
const reimbursedNote = "Возмещает клиент: IVA учтён как обычный расход по счёту на владельца — ждёт PBA.";

const empty = { outputMinor: "0", deductibleMinor: "0", boxes: [] as string[], country: null, vatNumber: null, note: null, reference: null };

/** EUR of a foreign amount at the owner's devengo rate, half a cent up. */
function inEuro(minor: string, rate: string) {
  const [whole, fraction = ""] = rate.split(".");
  const scale = 10n ** BigInt(fraction.length);
  return ((BigInt(minor) * BigInt(whole + fraction) * 2n + scale) / (2n * scale)).toString();
}
const fxNote = (fx: NonNullable<VatExpense["fx"]>) => `База в EUR по курсу ${fx.rate} на ${dayText(fx.on)} (${fx.source}; ст. 79.Once LIVA).`;

function expenseRow(expense: VatExpense, input: Purchases, known: ReadonlyMap<string, KnownSupplier>): VatRow {
  // A foreign-currency invoice: the owner's devengo rate first, otherwise the bank debit as before.
  const amount = expense.currency === "EUR" ? expense.minor : expense.fx ? inEuro(expense.minor, expense.fx.rate)
    : expense.debit?.currency === "EUR" ? expense.debit.minor : null;
  const base: Draft = { ...empty, kind: "purchase", id: expense.expenseId, account: expense.debit?.account ?? null, date: expense.date,
    title: expense.supplier, key: supplierKey(expense.supplier), basis: "none",
    expense: { projectId: expense.projectId, expenseId: expense.expenseId }, baseMinor: amount ?? expense.minor };
  if (amount === null) {
    return { ...base, treatment: "foreign_currency", note: `Счёт в ${expense.currency}: курс неизвестен — свяжите его со списанием в EUR («Потрачено»).` };
  }
  const vat = expense.currency === "EUR" ? expense.vat
    : expense.vat?.businessPercent !== undefined ? { baseMinor: "0", rate: "0", vatMinor: "0", businessPercent: expense.vat.businessPercent } : null;
  const received = (row: VatRow): VatRow => vat?.receivedOn && row.treatment === "es_vat"
    ? { ...row, note: [row.note, `Счёт получен ${dayText(vat.receivedOn)}: вычет с квартала получения (ст. 99.Cuatro LIVA).`].filter(Boolean).join(" ") } : row;
  const converted = (row: VatRow): VatRow => received(expense.currency !== "EUR" && (row.treatment === "eu_services" || row.treatment === "isp")
    ? { ...row, note: [row.note, expense.fx ? fxNote(expense.fx) : bankRate].filter(Boolean).join(" ") } : row);
  const decision = input.invoices.get(invoiceId(expense));
  if (decision) {
    return converted(regimeRow({ ...base, basis: "invoice", title: decision.supplierName, reference: decision.reference,
      country: decision.country, vatNumber: decision.vatNumber }, decision.regime, amount, vat));
  }
  const brand = supplierBrand(expense.supplier);
  const hint = invoiceHint(expense, brand ? known.get(brand) : undefined);
  if (hint.regime) {
    const row = converted(regimeRow({ ...base, basis: "invoice_hint", country: hint.country }, hint.regime, amount, vat));
    return { ...row, note: [row.note, `Подсказка: ${hint.reason}`].filter(Boolean).join(" ") };
  }
  return converted(bySupplier(base, input, amount, "Режим IVA счёта не определён: укажите его."));
}

function debitRow(debit: VatDebit, input: Purchases): VatRow {
  // A debit is a purchase; a credit here is the supplier's refund and lowers the quarter.
  const amount = debit.minor.startsWith("-") ? debit.minor.slice(1) : `-${debit.minor}`;
  const base: Draft = { ...empty, kind: "purchase", id: debit.id, account: debit.account, date: debit.date, title: supplierTitle(debit.description),
    key: supplierKey(debit.description), basis: "none", expense: null, baseMinor: amount };
  if (debit.currency !== "EUR") return { ...base, treatment: "foreign_currency", note: `Списание в ${debit.currency}: нужна сумма в EUR.` };
  const row = bySupplier(base, input, amount, "Поставщик не классифицирован: укажите, где он.");
  return debit.reimbursed ? { ...row, note: [row.note, reimbursedNote].filter(Boolean).join(" ") } : row;
}

/** The legal entity and country of each supplier (by brand) from the invoices the owner decided. */
function knownSuppliers(input: Purchases) {
  const known = new Map<string, KnownSupplier>();
  for (const expense of input.expenses) {
    const decision = input.invoices.get(invoiceId(expense));
    if (!decision?.country) continue;
    for (const name of [expense.supplier, decision.supplierName]) {
      const brand = supplierBrand(name);
      if (brand && !known.has(brand)) known.set(brand, { supplierName: decision.supplierName, country: decision.country });
    }
  }
  return known;
}

/** The purchase rows of the days `inside` lets in: every Ledger invoice (not a tax) and every debit no invoice stands
 * behind, each by its regime. The IRPF deductions (slice B) read the same rows. */
export function purchaseRows(input: Purchases, inside: (date: string) => boolean, byReceipt = false,
  claimed: ReadonlyMap<string, ClaimedQuarter> = new Map()): VatRow[] {
  const known = knownSuppliers(input);
  // For IVA a Spanish invoice received after its date is deducted from the quarter it was received in (art. 99.Cuatro LIVA);
  // the IRPF deductions keep the invoice's own date.
  const receipt = (row: VatExpense) => row.vat?.receivedOn && row.vat.receivedOn > row.date ? row.vat.receivedOn : row.date;
  // An invoice a filed 303 took in stays in that quarter for IVA whatever its dates say now (art. 99.Tres–Cuatro LIVA: the
  // right is exercised once): a later date of receipt or of the invoice is a fact, a correction is the owner's complementaria.
  const pin = (row: VatExpense) => claimed.get(invoiceId(row));
  const day = (row: VatExpense) => {
    const quarter = byReceipt ? pin(row) : undefined;
    return quarter ? periodFor(quarter.year, quarter.quarter * 3, "quarterly").from : byReceipt ? receipt(row) : row.date;
  };
  const name = (row: { year: number; quarter: number }) => `${romanQuarter[row.quarter - 1]} квартал ${row.year}`;
  const deductionBoxes = (vat: VatRow) => vat.boxes.filter(box => ["28", "29", "36", "37"].includes(box));
  /** The deduction of a pinned invoice split over the filed quarters that claimed it and the rest. */
  const split = (vat: VatRow, claim: ClaimedQuarter) => {
    let left = BigInt(vat.deductibleMinor);
    const parts = (claim.parts ?? []).map(part => {
      const own = left < BigInt(part.deductibleMinor) ? left : BigInt(part.deductibleMinor);
      left -= own > 0n ? own : 0n;
      return { part, own: own > 0n ? own : 0n };
    });
    return { parts, rest: left };
  };
  // What the owner reads: the record of the form, or a composition Ledger fixed without knowing what the form held.
  const head = (claim: ClaimedQuarter, part: ClaimedPart) => claim.certain === false
    ? `${filedMarks[1]}${name(part)} вычет по этому счёту ${euro(part.deductibleMinor)} — сверьте с поданной формой`
    : `${filedMarks[0]}${name(part)} по этому счёту заявлено ${euro(part.deductibleMinor)}`;
  const correction = "поправка следующим периодом или complementaria — решение владельца";
  const restText = (claim: ClaimedQuarter, rest: bigint) => claim.restIn === null
    ? `остаток ${euro(rest.toString())} — четыре года (ст. 99.Tres LIVA) истекли, не учитывается`
    : `остаток ${euro(rest.toString())} учтён в ${romanQuarter[claim.restIn!.quarter - 1]} квартале ${claim.restIn!.year} (ст. 99.Tres LIVA: в последующих периодах в течение четырёх лет — период вправе выбрать владелец с бухгалтером)`;
  const pinned = (row: VatExpense, vat: VatRow): VatRow => {
    const claim = pin(row);
    if (!claim) return vat;
    const home = claim.parts?.[0];
    const period = periodFor(claim.year, claim.quarter * 3, "quarterly");
    const moved = receipt(row) < period.from || receipt(row) > period.through;
    // The note of the date of receipt says the deduction moved: not for this invoice.
    const own = vat.note?.replace(/Счёт получен \S+: вычет с квартала получения \(ст\. 99\.Cuatro LIVA\)\.\s?/u, "").trim() || null;
    if (!home) {
      if (!moved) return vat;
      return { ...vat, note: [own, `${filedMarks[0]}${name(claim)}: дата получения — сведение; ${correction}.`].filter(Boolean).join(" ") };
    }
    const live = BigInt(vat.deductibleMinor);
    const { parts, rest } = split(vat, claim);
    const kept = parts[0].own;
    const capped = live > BigInt(home.deductibleMinor);
    const counted: VatRow = capped ? { ...vat, deductibleMinor: kept.toString(),
      ...vat.treatment === "es_vat" ? { baseMinor: home.baseMinor } : {} } : vat;
    const fact = moved ? `${row.vat?.receivedOn ? `дата получения ${dayText(row.vat.receivedOn)}` : `дата ${dayText(receipt(row))}`} — сведение` : null;
    // Nothing to say where nothing changed and the date points nowhere else (no invoice, no rate, a share of 0 %): the row's
    // own reason stays (review 3 of the second queue, finding 2c).
    if (!moved && live === BigInt(home.deductibleMinor)) return vat;
    const tail = live < BigInt(home.deductibleMinor) ? `сейчас вычет ${euro(live.toString())}; ${correction}`
      : rest > 0n || capped ? restText(claim, rest) : `${fact}; ${correction}`;
    const note = `${head(claim, home)}${fact && tail !== `${fact}; ${correction}` ? `; ${fact}` : ""}; ${tail}.`;
    return { ...counted, note: [own, note].filter(Boolean).join(" ") };
  };
  /** The rows a pinned invoice gives in later quarters: the parts later filings claimed, and the rest where it counts. */
  const rests = (row: VatExpense): VatRow[] => {
    const claim = pin(row);
    if (!byReceipt || !claim?.parts?.length) return [];
    const vat = expenseRow(row, input, known);
    const { parts, rest } = split(vat, claim);
    const restRow = (amount: bigint, base: string, where: string): VatRow => ({ ...vat, outputMinor: "0", deductibleMinor: amount.toString(),
      baseMinor: vat.treatment === "es_vat" ? base : "0", boxes: deductionBoxes(vat),
      note: `Остаток вычета по счёту из состава 303 за ${name(claim)}: ${euro(amount.toString())}${where} (ст. 99.Tres LIVA).` });
    const later = parts.slice(1).filter(({ part }) => inside(periodFor(part.year, part.quarter * 3, "quarterly").from))
      .map(({ part, own }) => restRow(own, part.baseMinor, ""));
    const restBase = (BigInt(vat.baseMinor) - (claim.parts ?? []).reduce((sum, part) => sum + BigInt(part.baseMinor), 0n));
    const now = rest > 0n && claim.restIn && inside(periodFor(claim.restIn.year, claim.restIn.quarter * 3, "quarterly").from)
      ? [restRow(rest, (restBase > 0n ? restBase : 0n).toString(), " — в последующих периодах в течение четырёх лет; Ledger учитывает его в первом незафиксированном квартале, период вправе выбрать владелец с бухгалтером")] : [];
    return [...later, ...now];
  };
  return [
    ...input.expenses.filter(row => inside(day(row)) && !outsideExpenseKinds.has(row.category)).map(row => pinned(row, expenseRow(row, input, known))),
    ...input.expenses.filter(row => !outsideExpenseKinds.has(row.category)).flatMap(rests),
    ...input.debits.filter(row => inside(row.date)).map(row => debitRow(row, input)),
  ];
}

const sumOf = (rows: readonly VatRow[], field: "baseMinor" | "outputMinor" | "deductibleMinor", treatments: readonly VatRow["treatment"][]) =>
  rows.filter(row => treatments.includes(row.treatment)).reduce((sum, row) => sum + BigInt(row[field]), 0n);

/** The credit carried in from the filed 303 of the quarter before (the IV quarter of last year for the first). */
function carryIn(year: number, quarter: number, filed: Input["filed"], activityFrom: string | null) {
  const previous = quarter === 1 ? { year: year - 1, quarter: 4 } : { year, quarter: quarter - 1 };
  const name = `${romanQuarter[previous.quarter - 1]} квартал ${previous.year}`;
  if (activityFrom && periodFor(previous.year, previous.quarter * 3, "quarterly").through < activityFrom) {
    return { inMinor: 0n, known: true, note: `До начала деятельности (${dayText(activityFrom)}) переноса нет.`, issue: null };
  }
  const found = filed.find(row => row.year === previous.year && row.quarter === previous.quarter);
  if (!found) return { inMinor: 0n, known: false, note: `Перенос неизвестен: результат поданной 303 за ${name} не внесён.`, issue: null };
  const result = BigInt(found.resultMinor);
  const pending = BigInt(found.pendingMinor);
  // Art. 99.Cinco LIVA (BOE-A-1992-28740): a refund asked for is not compensated afterwards; only «a compensar» carries.
  const refund = result < 0n && found.outcome === "refund";
  const inMinor = (result < 0n && !refund ? -result : 0n) + pending;
  const parts = [refund ? `${euro(found.resultMinor)} — возврат запрошен — не переносится (ст. 99.Cinco LIVA)`
    : result < 0n ? `${euro(found.resultMinor)} a compensar` : `результат ${euro(found.resultMinor)}`,
    ...pending > 0n ? [`ещё не применено ${euro(found.pendingMinor)}`] : []];
  // A negative result without its kind: carried as before, but the owner is asked — a refund would not carry.
  const issue = result < 0n && found.outcome === undefined
    ? `Вид результата поданной 303 за ${name} не задан: перенос взят как «a compensar»; если запрошен возврат, переноса нет (ст. 99.Cinco LIVA) — укажите вид, ждёт бухгалтера.`
    : null;
  return { inMinor, known: true, note: `Из поданной 303 за ${name}: ${parts.join(", ")}.`, issue };
}

export function vatQuarter(input: Input): VatQuarterView {
  const { year, quarter } = input;
  const residence = residenceFor(input.residence ?? [], year);
  const period = periodFor(year, quarter * 3, "quarterly");
  const inside = (date: string) => period.from <= date && date <= period.through;
  const rows = [
    ...input.sales.filter(row => inside(row.date)).map(saleRow),
    ...purchaseRows(input, inside, true, input.claimed),
  ].sort((a, b) => a.kind.localeCompare(b.kind, "en") * -1 || a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  // A row placed for 349 only is not in 303, and the other way round.
  const vat303 = rows.filter(row => row.form !== "349");

  const entries: VatEntry[] = vat303.flatMap(row => [
    ...row.outputMinor !== "0" ? [{ side: "output" as const, recognizedOn: row.date, vatMinor: row.outputMinor }] : [],
    ...row.deductibleMinor !== "0" ? [{ side: "deductible" as const, recognizedOn: row.date, vatMinor: row.deductibleMinor }] : [],
  ]);
  const forecast = forecastTax({ rule: "vat-general", cadence: "quarterly", basis: scenario, territory: "common", date: period.through, entries });
  const general = forecast.estimate ? BigInt(forecast.estimate.amountMinor) : null;
  const carry = carryIn(year, quarter, input.filed, input.activityFrom ?? null);
  const applied = general !== null && general > 0n ? (general < carry.inMinor ? general : carry.inMinor) : 0n;

  const domestic = sumOf(vat303, "outputMinor", ["domestic"]);
  const euOut = sumOf(vat303, "outputMinor", ["eu_services"]);
  const ispOut = sumOf(vat303, "outputMinor", ["isp"]);
  const interiorDeductible = sumOf(vat303, "deductibleMinor", ["es_vat", "isp"]);
  const euDeductible = sumOf(vat303, "deductibleMinor", ["eu_services"]);
  const money = (box: string, label: string, minor: bigint | null): VatBox => ({ box, label, minor: minor === null ? null : minor.toString(), text: null });
  const text = (box: string, label: string, value: string): VatBox => ({ box, label, minor: null, text: value });
  const after = (value: (general: bigint) => bigint) => general === null ? null : value(general);
  // Spanish IVA by rate: each rate's base and quota in its own boxes; 4 % and 10 % shown only when used.
  const byBox = (box: string, field: "baseMinor" | "outputMinor") => vat303.filter(row => row.treatment === "domestic" && row.boxes.includes(box))
    .reduce((sum, row) => sum + BigInt(row[field]), 0n);
  const reduced = (["4", "10"] as const).filter(rate => vat303.some(row => row.treatment === "domestic" && row.boxes.includes(rateBoxes[rate][0])))
    .flatMap(rate => {
      const [baseBox, quotaBox] = rateBoxes[rate];
      const middle = String(Number(baseBox) + 1).padStart(2, "0");
      const name = rate === "4" ? "superreducido 4 %" : "reducido 10 %";
      return [money(baseBox, `Régimen general ${name} · base imponible`, byBox(baseBox, "baseMinor")), text(middle, "Tipo %", rate),
        money(quotaBox, `Régimen general ${name} · cuota`, byBox(quotaBox, "outputMinor"))];
    });
  const boxes: VatBox[] = [
    ...reduced,
    money("07", "Régimen general 21 % · base imponible", byBox("07", "baseMinor")),
    text("08", "Tipo %", "21"),
    money("09", "Régimen general 21 % · cuota", byBox("09", "outputMinor")),
    money("10", "Adquisiciones intracomunitarias de bienes y servicios · base", sumOf(vat303, "baseMinor", ["eu_services"])),
    money("11", "Adquisiciones intracomunitarias de bienes y servicios · cuota", euOut),
    money("12", "Otras operaciones con inversión del sujeto pasivo · base", sumOf(vat303, "baseMinor", ["isp"])),
    money("13", "Otras operaciones con inversión del sujeto pasivo · cuota", ispOut),
    money("27", "Total cuota devengada", domestic + euOut + ispOut),
    money("28", "Cuotas soportadas en operaciones interiores corrientes · base", sumOf(vat303.filter(row => row.boxes.includes("28")), "baseMinor", ["es_vat", "isp"])),
    money("29", "Cuotas soportadas en operaciones interiores corrientes · cuota", interiorDeductible),
    money("36", "Adquisiciones intracomunitarias de bienes y servicios corrientes · base", sumOf(vat303.filter(row => row.boxes.includes("36")), "baseMinor", ["eu_services"])),
    money("37", "Adquisiciones intracomunitarias de bienes y servicios corrientes · cuota", euDeductible),
    money("45", "Total a deducir", interiorDeductible + euDeductible),
    money("46", "Resultado régimen general", general),
    money("59", "Entregas intracomunitarias de bienes y servicios", sumOf(vat303, "baseMinor", ["eu_b2b"])),
    money("120", "Operaciones no sujetas por reglas de localización", sumOf(vat303, "baseMinor", ["non_eu"])),
    money("64", "Suma de resultados", general),
    text("65", "% atribuible a la Administración del Estado", "100"),
    money("66", "Atribuible a la Administración del Estado", general),
    money("110", "Cuotas a compensar pendientes de periodos anteriores", carry.inMinor),
    money("78", "Cuotas a compensar de periodos anteriores aplicadas en este periodo", applied),
    money("87", "Cuotas a compensar de periodos previos pendientes para periodos posteriores", carry.inMinor - applied),
    money("69", "Resultado", after(value => value - applied)),
    money("71", "Resultado de la liquidación", after(value => value - applied)),
  ];

  const unclassified = new Set(rows.filter(row => row.treatment === "unclassified").map(row => row.key ?? `\u0000${row.id}`)).size;
  const unknownClients = rows.filter(row => row.treatment === "unknown_client").length;
  const foreign = rows.filter(row => row.treatment === "foreign_currency").length;
  const hinted = rows.filter(row => row.basis === "invoice_hint").length;
  const bySupplier = rows.filter(row => row.basis === "supplier").length;
  const missingVat = rows.filter(row => row.treatment === "missing_vat").length;
  const charged = rows.filter(row => row.treatment === "eu_charged").length;
  const stateless = rows.filter(row => (row.treatment === "eu_b2b" || row.treatment === "eu_services") && !row.country).length;
  const converted = rows.filter(row => row.note?.includes(bankRate)).length;
  const reimbursed = rows.filter(row => row.note?.includes(reimbursedNote)).length;
  // Spanish invoices with IVA deducted: the facts the deduction depends on that the owner has not entered.
  const invoiceExpenses = new Map(input.expenses.map(row => [invoiceId(row), row]));
  const deducted = rows.filter(row => row.treatment === "es_vat" && row.expense && row.deductibleMinor !== "0")
    .map(row => invoiceExpenses.get(invoiceId(row.expense!))?.vat ?? null);
  const unreceived = deducted.filter(vat => vat && !vat.receivedOn).length;
  const unshared = deducted.filter(vat => vat && vat.businessPercent === undefined).length;
  // Invoices whose dates point to this quarter but a filed 303 took them in: said here, counted there.
  const elsewhere = [...input.claimed ?? []].flatMap(([key, quarterOf]) => {
    if (quarterOf.year === year && quarterOf.quarter === quarter) return [];
    const expense = input.expenses.find(row => invoiceId(row) === key);
    const day = expense && (expense.vat?.receivedOn && expense.vat.receivedOn > expense.date ? expense.vat.receivedOn : expense.date);
    if (!expense || !day || !inside(day)) return [];
    const name = `${romanQuarter[quarterOf.quarter - 1]} квартал ${quarterOf.year}`;
    if (quarterOf.deducted === false) return [];
    return [`${expense.supplier}: счёт ${dayText(expense.date)}${expense.vat?.receivedOn ? ` получен ${dayText(expense.vat.receivedOn)}` : ""} — в составе 303 за ${name}, вычет заявлен там; поправка следующим периодом или complementaria — решение владельца.`];
  });
  // An expense whose id a filed list holds, though nothing tells it is that one: counted here, and said.
  const twins = rows.flatMap(row => {
    const same = row.expense && input.unidentified?.find(item => item.id === row.expense!.expenseId && !(item.year === year && item.quarter === quarter));
    return same ? [{ row, same }] : [];
  });
  const twinText = (same: UnknownClaim) => `Номер ${same.id} совпадает со счётом из состава 303 за ${romanQuarter[same.quarter - 1]} квартал ${same.year} — сверьте вручную, не тот же ли это счёт.`;
  for (const { row, same } of twins) row.note = [row.note, twinText(same)].filter(Boolean).join(" ");
  const issues = [
    ...elsewhere,
    ...twins.map(({ row, same }) => `${row.title}: ${twinText(same)}`),
    ...unclassified ? [`Не классифицированы поставщики: ${unclassified}.`] : [],
    ...hinted ? [`Режим IVA счёта не подтверждён: ${hinted}.`] : [],
    ...bySupplier ? [`Без счёта, по классификации поставщика: ${bySupplier} — право на вычет без счёта — вопрос бухгалтеру.`] : [],
    ...missingVat ? [`Счета с IVA без суммы IVA в расходе: ${missingVat}.`] : [],
    ...charged ? [`IVA начислен поставщиком ЕС без вашего NIF-IVA: ${charged} — к вычету нельзя, попросите исправленный счёт.`] : [],
    ...stateless ? [`Контрагенты ЕС без страны для 349: ${stateless}.`] : [],
    ...converted ? [`База в валюте по курсу банка, не официальному (ст. 79.Once LIVA): ${converted} — ждёт PBA.`] : [],
    ...reimbursed ? [`Возмещаемые клиентом расходы: ${reimbursed} — IVA как обычный расход, ждёт PBA.`] : [],
    ...carry.known ? [] : ["Перенос из прошлого квартала неизвестен: внесите результат поданной 303."],
    ...carry.issue ? [carry.issue] : [],
    ...unreceived ? [`Дата получения счёта не задана: ${unreceived} — вычет взят по дате счёта; по закону — с квартала получения (ст. 99.Cuatro LIVA). Не задано — ждёт бухгалтера.`] : [],
    ...unshared ? [`Доля делового использования не задана: ${unshared} — вычет полный; при смешанном использовании закон ограничивает вычет долей, для легкового авто презумпция 50 % (ст. 95 LIVA). Не задано — ждёт бухгалтера.`] : [],
    ...unknownClients ? [`Клиенты без режима IVA: ${unknownClients}.`] : [],
    ...foreign ? [`Списания не в EUR без суммы в EUR: ${foreign}.`] : [],
    ...general === null ? [`Правила IVA ${year} года не заведены: итог не считается.`] : [],
  ];
  let dueOn: string | null = null;
  try {
    dueOn = filingDeadline(period, "quarterly").dueOn;
  } catch {
    dueOn = null;
  }
  return {
    year, quarter, from: period.from, through: period.through, dueOn, rows, boxes, form349: form349Of(rows.filter(row => row.form !== "303")),
    carry: { inMinor: carry.inMinor.toString(), note: carry.note }, resultMinor: general === null ? null : (general - applied).toString(),
    complete: !unclassified && !hinted && !bySupplier && !missingVat && !unknownClients && !foreign && !stateless && carry.known && general !== null, unclassified, issues, assumptions: vatAssumptions,
    review: "needs_review", residence: { country: residence.country, source: residence.source },
  };
}

/** The line of the «Налоги» envelope: the IVA due this quarter when every supplier is known; otherwise how many are not. */
export function envelopeVat(view: VatQuarterView): { minor: string | null; label: string } {
  const name = `IVA 303 · ${romanQuarter[view.quarter - 1]} квартал`;
  const hinted = view.rows.filter(row => row.basis === "invoice_hint").length;
  if (hinted) {
    const parts = [
      ...view.unclassified ? [`${view.unclassified} ${plural(view.unclassified, "поставщик", "поставщика", "поставщиков")}`] : [],
      `${hinted} ${plural(hinted, "счёт", "счёта", "счетов")}`,
    ];
    return { minor: null, label: `IVA: не классифицировано — ${parts.join(", ")}` };
  }
  if (view.unclassified) {
    return { minor: null, label: `IVA: ${view.unclassified} ${plural(view.unclassified, "поставщик не классифицирован",
      "поставщика не классифицированы", "поставщиков не классифицированы")}` };
  }
  if (view.resultMinor === null) return { minor: null, label: `${name}: правила года не заведены` };
  const due = BigInt(view.resultMinor);
  return { minor: (due > 0n ? due : 0n).toString(), label: view.complete ? name : `${name} · оценка неполная` };
}
