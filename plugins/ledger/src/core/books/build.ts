// The lines the books hold now (K2a, review 1), built from the source documents by the books' own functions: the IVA part
// of each sale and purchase (amounts.ts), the IRPF part — income by devengo or by collection (income.ts), costs after 303,
// depreciation of closed quarters (depreciation.ts) — and the suplidos. The period of an IVA part is where placement put
// the document (shared with 303 and 349, the only shared rule); an IRPF-only line stands in the quarter of its own day.
import { purchaseAmounts, purchaseEuro, saleAmounts } from "./amounts.ts";
import { deductionDay } from "../spain-tax/placement.ts";
import { saleEuro, type RateDirection } from "../spain-tax/sale-rate.ts";
import { periodOfDay, quarterQuotas, type QuarterQuota } from "./depreciation.ts";
import type { BookSources, Placed, PurchaseDocument, SaleDocument } from "./documents.ts";
import { collections, invoiceTotals, type Collection } from "./income.ts";
import type { BookLine, BookPeriod, VatPart } from "./model.ts";

const neg = (value: string) => value === "0" ? "0" : value.startsWith("-") ? value.slice(1) : `-${value}`;

/** 349 of an intra-EU document as placement gives it. */
function form349(placed: Placed, key: "S" | "I", country: string | null, vatNumber: string | null): VatPart["form349"] {
  if (!placed.in349) return undefined;
  return { key, country: country ?? "", vatNumber, period: placed.in349.period, rectifies: placed.in349.rectifies, complementary: placed.in349.complementary };
}

/** Where the line stands and what its IVA part says of the filings: the 303 period, the 349 one when 303 holds it, or — no
 * IVA period — the quarter of its own day. */
function where(placed: Placed, own: string, eu: boolean): { period: BookPeriod; held303: boolean; held: boolean } {
  if (placed.period303) return { period: placed.period303, held303: false, held: false };
  if (eu && placed.in349) return { period: placed.in349.period, held303: true, held: false };
  return { period: periodOfDay(own), held303: false, held: true };
}

/**
 * A sale in another currency the books count in EUR (fx income, slice 3): outside the EU, with the owner's rate at its
 * devengo day — its base in EUR at that rate. `null` — any other: outside the books, as before.
 */
function euroSale(sale: SaleDocument): SaleDocument | null {
  if (sale.currency === "EUR") return sale;
  if (!sale.fx) return null;
  const converted = { ...sale, baseMinor: saleEuro(sale.baseMinor, sale.fx), quotaMinor: null };
  return saleAmounts(converted).treatment === "non_eu" ? converted : null;
}

function saleLine(sale: SaleDocument, irpf: BookLine["irpf"]): BookLine {
  const party = sale.client ? { name: sale.client.name, taxId: sale.client.taxId } : null;
  const head = { book: "issued" as const, document: sale.key, number: sale.number, title: sale.client?.name ?? `Счёт № ${sale.number}`, counterparty: party,
    operationOn: sale.date, ...sale.issuedOn !== sale.date ? { issuedOn: sale.issuedOn } : {}, currency: sale.currency, invoice: sale.number };
  const counted = euroSale(sale);
  if (!counted) {
    return { ...head, period: periodOfDay(sale.date), vat: null, irpf: null, outside: "no_rate", foreign: { currency: sale.currency, minor: sale.baseMinor } };
  }
  const amounts = saleAmounts(counted);
  const eu = amounts.treatment === "eu_b2b";
  const at = where(sale.placed, sale.date, eu);
  const vat: VatPart | null = at.held ? null : { treatment: amounts.treatment, baseMinor: amounts.baseMinor, rate: amounts.rate, quotaMinor: amounts.quotaMinor,
    deductibleMinor: "0", boxes: amounts.boxes,
    ...eu ? { form349: form349(sale.placed, "S", sale.client?.country ?? null, sale.client?.taxId ?? null) } : {},
    ...sale.placed.late303 ? { amends: sale.placed.late303 } : {}, ...at.held303 ? { held303: true as const } : {} };
  if (vat && !vat.form349) delete vat.form349;
  return { ...head, period: at.period, vat, irpf, ...at.held ? { held: true as const } : {}, ...sale.placed.filed303 ? { filed: true as const } : {},
    ...sale.fx && counted !== sale ? { fx: { currency: sale.currency, minor: sale.baseMinor, ...sale.fx } } : {} };
}

/**
 * By cash («cobros y pagos», RIRPF art. 7.2; tax audit item 3) a Ledger expense is a cost of the day its linked bank debit
 * paid it, in the share that debit paid (never more than the expense); the rest, and an expense with no debit linked, stays
 * on the invoice's day — the owner marks every expense spent, so it is never dropped; the target says how much waits for a
 * statement. By devengo — the invoice's day, as before. `null` — the invoice's day for the whole cost.
 */
function paidShare(purchase: PurchaseDocument, amount: string, cost: bigint, criterion: (date: string) => string) {
  const paid = purchase.paid;
  if (purchase.kind !== "expense" || !paid || criterion(purchase.date) !== "cash" || criterion(paid.date) !== "cash" || cost <= 0n) return null;
  const gross = BigInt(amount);
  // A debit in another currency gives no share in EUR: the whole expense on its day.
  if (paid.currency !== "EUR" || gross <= 0n || BigInt(paid.minor) >= gross) return { date: paid.date, minor: cost, rest: 0n };
  const part = (cost * BigInt(paid.minor) * 2n + gross) / (2n * gross);
  return { date: paid.date, minor: part, rest: cost - part };
}

function purchaseLine(purchase: PurchaseDocument, activityFrom: string | null, criterion: (date: string) => string = () => "accrual"): BookLine[] {
  const head = { book: "received" as const, document: purchase.key, number: purchase.number, title: purchase.title,
    counterparty: purchase.supplier ? { name: purchase.supplier.name, taxId: purchase.supplier.taxId } : null, operationOn: purchase.date,
    ...purchase.vat?.receivedOn && purchase.vat.receivedOn !== purchase.date ? { issuedOn: purchase.vat.receivedOn } : {} };
  const amount = purchaseEuro(purchase);
  if (amount === null) {
    const own = purchase.kind === "debit" ? neg(purchase.minor) : purchase.minor;
    return [{ ...head, period: periodOfDay(purchase.date), currency: purchase.currency, vat: null, irpf: null, outside: "no_rate",
      foreign: { currency: purchase.currency, minor: own } }];
  }
  const amounts = purchaseAmounts(purchase, amount);
  const eu = amounts.treatment === "eu_services";
  // IVA: the day its IVA is borne (art. 99.Cuatro LIVA); the IRPF expense below keeps the invoice's day.
  const at = where(purchase.placed, deductionDay(purchase), eu);
  const vat: VatPart | null = at.held ? null : { treatment: amounts.treatment, baseMinor: amounts.baseMinor, rate: amounts.rate, quotaMinor: amounts.quotaMinor,
    deductibleMinor: amounts.deductibleMinor, boxes: amounts.boxes,
    ...eu ? { form349: form349(purchase.placed, "I", purchase.supplier?.country ?? null, purchase.supplier?.taxId ?? null) } : {},
    ...at.held303 ? { held303: true as const } : {} };
  if (vat && !vat.form349) delete vat.form349;
  // IRPF of an expense in another currency: the euros its debit paid, none without one (the owner's rate is for 303 only).
  const paid = purchase.kind === "expense" && purchase.currency !== "EUR" ? purchase.paidEuro ?? null : amount;
  const cost = paid === null ? null : paid === amount ? amounts.costMinor : purchaseAmounts(purchase, paid).costMinor;
  // A cost before the activity began, or one turned into a fixed asset, is no IRPF expense (the asset is depreciated).
  const counted = cost !== null && !purchase.asset && (!activityFrom || purchase.date >= activityFrom);
  const share = counted ? paidShare(purchase, paid!, BigInt(cost), criterion) : null;
  const line: BookLine = { ...head, period: at.period, currency: "EUR", vat,
    irpf: !counted ? null : share ? { minor: share.minor.toString(), date: share.date } : { minor: cost, date: purchase.date },
    ...at.held ? { held: true as const } : {}, ...purchase.placed.filed303 ? { filed: true as const } : {} };
  if (!share || share.rest === 0n) return [line];
  // The part no debit paid: on the invoice's day, as an expense without a statement.
  return [line, { book: "received", document: `unpaid:${purchase.key}`, number: purchase.number, title: purchase.title, counterparty: head.counterparty,
    operationOn: purchase.date, period: periodOfDay(purchase.date), currency: "EUR", vat: null, irpf: { minor: share.rest.toString(), date: purchase.date } }];
}

/** A depreciation quota of a closed quarter: one entry of the book of investment goods. */
const quotaLine = (quota: QuarterQuota): BookLine => ({ book: "assets", document: `asset:${quota.asset.id}:${quota.period.year}Q${quota.period.quarter}`,
  number: null, title: quota.asset.title, counterparty: null, operationOn: quota.asset.inServiceOn, period: quota.period, currency: "EUR", vat: null,
  irpf: { minor: quota.minor, date: `${quota.period.year}-${String(quota.period.quarter * 3).padStart(2, "0")}-${quota.period.quarter === 1 || quota.period.quarter === 4 ? "31" : "30"}` } });

const bankRateSource = "курс банка";
/** EUR for one unit, four places, half up: `euro` paid for `minor` of the other currency. */
function rateOf(euro: string, minor: string) {
  const scaled = (BigInt(euro) * 100_000n / BigInt(minor) + 5n) / 10n;
  const digits = scaled.toString().padStart(5, "0");
  return `${digits.slice(0, -4)}.${digits.slice(-4)}`;
}

/**
 * A payment in EUR of an invoice in another currency (fx income, slice 3; the owner's decisions of 08.12.2026, the
 * accountant not asked yet — questions 76–78). The bank's fee is a cost of its day, whole. By cash the income is the euros the
 * client's money came to — received plus the fee — in the share of the invoice's base. By devengo the income was the
 * invoice in EUR at its rate; the payment adds the difference of its euros against them, «Курсовая разница» of its day
 * (an income above, a cost below; none without the invoice's rate — the sale is outside then too).
 */
function convertedCollection(row: Collection, euro: { netMinor: string; feeMinor: string }, head: Omit<BookLine, "currency" | "irpf">,
  rate: { rate: string; on: string; source: string; direction?: RateDirection } | null, criterion: string): BookLine[] {
  const { payment, invoice } = row;
  const paid = BigInt(payment.netMinor) + BigInt(payment.feeMinor);
  const gross = BigInt(euro.netMinor) + BigInt(euro.feeMinor);
  const fx = { currency: payment.currency, minor: paid.toString(), rate: rateOf(gross.toString(), paid.toString()), on: payment.date, source: bankRateSource };
  const result: BookLine[] = [];
  if (euro.feeMinor !== "0") result.push({ book: "received", document: `fee:${payment.key}`, number: invoice.number, title: `Комиссия банка: ${invoice.number}`,
    counterparty: null, operationOn: payment.date, period: periodOfDay(payment.date), currency: "EUR", vat: null, irpf: { minor: euro.feeMinor, date: payment.date } });
  if (criterion === "cash") {
    const income = paid === 0n ? 0n : (gross * BigInt(row.incomeMinor) * 2n + paid) / (2n * paid);
    result.push({ ...head, currency: "EUR", amountMinor: gross.toString(), irpf: { minor: income.toString(), date: payment.date }, fx });
    return result;
  }
  if (!rate) return result;
  const difference = gross - BigInt(saleEuro(paid.toString(), rate));
  if (difference !== 0n) {
    const income = difference > 0n;
    result.push({ book: income ? "issued" : "received", document: `fxdiff:${payment.key}`, number: invoice.number, title: `Курсовая разница: ${invoice.number}`,
      counterparty: head.counterparty, operationOn: payment.date, period: periodOfDay(payment.date), currency: "EUR", vat: null,
      irpf: { minor: (income ? difference : -difference).toString(), date: payment.date }, invoice: invoice.number, fx });
  }
  return result;
}

export function buildBooks(sources: BookSources) {
  const criterion = (date: string) => sources.criteria.get(Number(date.slice(0, 4))) ?? "cash";
  const lines: BookLine[] = [];
  // Sales: the IVA part; by devengo also the IRPF income with the invoice's retention — on the part's own day; a correction
  // where its 303 row stands (the calculation's rule of devengo, small slice 5 item 4: the year of a correction made a year
  // later is the accountant's question, counted where 303 places it and said), at its own day while a list holds it (K2b, stage 3).
  for (const sale of sources.sales) {
    const day = sale.origin ? sale.placed.date303 ?? sale.date : sale.date;
    // By devengo the income is the sale's base in EUR — at the owner's rate of its day for another currency (fx income,
    // slice 3, the owner's decision of 08.12.2026); without one it stays outside, as before.
    const counted = euroSale(sale);
    const accrual = counted !== null && criterion(day) === "accrual";
    lines.push(saleLine(sale, accrual ? { minor: counted.baseMinor, date: day,
      ...sale.retention ? { withheldMinor: sale.retention.minor, retentionRate: sale.retention.rate } : {} } : null));
  }
  // Collections: the IRPF income of a year counted by cobros, with the retention's share.
  const totals = invoiceTotals(sources.sales, sources.suplidos);
  const parties = new Map(sources.sales.map(sale => [sale.invoice, sale.client]));
  const rates = new Map(sources.sales.flatMap(sale => sale.fx ? [[sale.invoice, sale.fx] as const] : []));
  // Art. 7.4 RIRPF (old tails of the tax audit, move 3): an invoice counted by devengo in the year it was issued is no income
  // again when a later year by cash collects it — the collection reads as by devengo (no income; an exchange difference stays).
  const issued = new Map<string, string>();
  for (const sale of sources.sales) if (!sale.origin && (!issued.has(sale.invoice) || sale.date < issued.get(sale.invoice)!)) issued.set(sale.invoice, sale.date);
  const collected = (invoice: string, day: string) => {
    const on = issued.get(invoice);
    return on && on.slice(0, 4) !== day.slice(0, 4) && criterion(on) === "accrual" ? "accrual" : criterion(day);
  };
  /** The EUR collections no longer income by art. 7.4 (the calculation's former selection counted them): day and sum. */
  const countedOnce: { date: string; minor: string }[] = [];
  for (const row of collections(sources.payments, totals)) {
    const { payment, invoice } = row;
    const client = parties.get(invoice.invoice) ?? null;
    const head = { book: "issued" as const, document: `income:${payment.key}`, number: invoice.number, title: `Cobro · ${client?.name ?? invoice.number}`,
      counterparty: client ? { name: client.name, taxId: client.taxId } : null, operationOn: payment.date, period: periodOfDay(payment.date), vat: null,
      invoice: invoice.number };
    if (payment.euro && payment.currency === invoice.currency && payment.currency !== "EUR") {
      lines.push(...convertedCollection(row, payment.euro, head, rates.get(invoice.invoice) ?? null, collected(invoice.invoice, payment.date)));
      continue;
    }
    if (payment.currency !== "EUR" || invoice.currency !== "EUR") {
      lines.push({ ...head, currency: payment.currency, irpf: null, outside: "no_rate", foreign: { currency: payment.currency, minor: payment.netMinor } });
      continue;
    }
    // The bank's fee kept from the payment is the owner's cost, whole, on its day (outside IVA: a financial service).
    if (payment.feeMinor !== "0") lines.push({ book: "received", document: `fee:${payment.key}`, number: invoice.number, title: `Комиссия банка: ${invoice.number}`,
      counterparty: null, operationOn: payment.date, period: periodOfDay(payment.date), currency: "EUR", vat: null,
      irpf: { minor: payment.feeMinor, date: payment.date } });
    if (collected(invoice.invoice, payment.date) !== "cash") {
      if (criterion(payment.date) === "cash" && row.incomeMinor !== "0") countedOnce.push({ date: payment.date, minor: row.incomeMinor });
      continue;
    }
    lines.push({ ...head, currency: "EUR", amountMinor: (BigInt(payment.netMinor) + BigInt(payment.feeMinor)).toString(),
      irpf: { minor: row.incomeMinor, date: payment.date,
        ...row.withheldMinor !== "0" ? { withheldMinor: row.withheldMinor, ...invoice.retentionRate ? { retentionRate: invoice.retentionRate } : {} } : {} } });
  }
  // The client's advance (money above the invoices) by cash: income of the receipt's day, whole — the calculation's
  // behaviour, the accountant's question (spec «Аванс клиента: норма»); a fee it carried is a cost of that day.
  const clients = new Map(sources.sales.flatMap(sale => sale.client ? [[sale.client.id, sale.client] as const] : []));
  for (const advance of sources.advances) {
    if (criterion(advance.date) !== "cash") continue;
    const client = clients.get(advance.clientId) ?? null;
    const head = { book: "issued" as const, document: `advance:${advance.key}`, number: advance.receipt?.number ?? null,
      title: advance.receipt ? `Поступление · ${advance.receipt.description}` : `Аванс клиента · ${client?.name ?? advance.clientId}`,
      counterparty: client ? { name: client.name, taxId: client.taxId } : null, operationOn: advance.date, period: periodOfDay(advance.date), vat: null };
    if (advance.currency !== "EUR" && advance.euro) {
      // The advance of a receipt in EUR against another currency: income of its day in the bank's euros (fx income, slice 3).
      const gross = (BigInt(advance.euro.netMinor) + BigInt(advance.euro.feeMinor)).toString();
      const fx = { currency: advance.currency, minor: advance.minor, rate: rateOf(gross, advance.minor), on: advance.date, source: bankRateSource };
      lines.push({ ...head, currency: "EUR", amountMinor: gross, irpf: { minor: gross, date: advance.date }, fx });
      if (advance.euro.feeMinor !== "0") lines.push({ book: "received", document: `fee:advance:${advance.key}`, number: null, title: `Комиссия банка: аванс клиента`,
        counterparty: null, operationOn: advance.date, period: periodOfDay(advance.date), currency: "EUR", vat: null, irpf: { minor: advance.euro.feeMinor, date: advance.date } });
      continue;
    }
    if (advance.currency !== "EUR") {
      lines.push({ ...head, currency: advance.currency, irpf: null, outside: "no_rate", foreign: { currency: advance.currency, minor: advance.minor } });
      continue;
    }
    if (advance.minor !== "0") lines.push({ ...head, currency: "EUR", amountMinor: advance.minor, irpf: { minor: advance.minor, date: advance.date } });
    if (advance.feeMinor !== "0") lines.push({ book: "received", document: `fee:advance:${advance.key}`, number: null, title: `Комиссия банка: аванс клиента`,
      counterparty: null, operationOn: advance.date, period: periodOfDay(advance.date), currency: "EUR", vat: null, irpf: { minor: advance.feeMinor, date: advance.date } });
  }
  for (const suplido of sources.suplidos) {
    lines.push({ book: "provisions", document: `suplido:${suplido.key}`, number: suplido.number, title: suplido.description,
      counterparty: suplido.client ? { name: suplido.client.name, taxId: suplido.client.taxId } : null, operationOn: suplido.date, period: periodOfDay(suplido.date),
      currency: suplido.currency, vat: null, irpf: null, invoice: suplido.number, amountMinor: suplido.minor });
  }
  for (const purchase of sources.purchases) {
    lines.push(...purchaseLine(purchase, sources.activityFrom, criterion));
    // Reimbursed by the client outside an invoice: the recovery lowers the costs on its day (art. 28.1 LIRPF).
    const amount = purchaseEuro(purchase);
    if (purchase.compensation?.state === "settled" && amount !== null && !purchase.asset && (!sources.activityFrom || purchase.date >= sources.activityFrom)) {
      const cost = BigInt(purchaseAmounts(purchase, amount).costMinor);
      if (cost > 0n) lines.push({ book: "received", document: `compensation:${purchase.key}`, number: purchase.number, title: `Возмещение клиентом: ${purchase.title}`,
        counterparty: null, operationOn: purchase.compensation.on, period: periodOfDay(purchase.compensation.on), currency: "EUR", vat: null,
        irpf: { minor: (-cost).toString(), date: purchase.compensation.on } });
    }
  }
  for (const cost of sources.costs) {
    if (sources.activityFrom && cost.date < sources.activityFrom) continue;
    const head = { book: "received" as const, document: `cost:${cost.key}`, number: null, title: cost.title, counterparty: null, operationOn: cost.date,
      period: periodOfDay(cost.date), vat: null };
    lines.push(cost.currency === "EUR" ? { ...head, currency: "EUR", irpf: { minor: cost.minor, date: cost.date } }
      : { ...head, currency: cost.currency, irpf: null, outside: "no_rate", foreign: { currency: cost.currency, minor: cost.minor } });
  }
  const quotas = quarterQuotas(sources.assets, sources.rules, sources.today, sources.activityFrom);
  for (const quota of quotas) if (!quota.running) lines.push(quotaLine(quota));
  return { lines, running: quotas.filter(quota => quota.running), criteria: sources.criteria, countedOnce };
}
