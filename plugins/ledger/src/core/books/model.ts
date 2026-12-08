// The record books of the autónomo (K2a): three books kept jointly for IVA and IRPF, as the AEAT format has them
// (Orden HAC/773/2019 art. 12; RIVA art. 62.3; AEAT LSI.xlsx): issued invoices and income (U), received invoices and
// expenses (V), investment goods (W). An entry is a document of the source as Ledger counts it — its period from the one
// placement rule of K1 — with its IVA part and its IRPF part. Entries are only added: a changed document is a reversing
// entry and a new one («por sustitución»). Spanish books are in EUR; a document in another currency without its sum in
// EUR is an entry «вне книги: нет курса», never a zero.
import { z } from "zod";

export const bookKind = z.enum(["issued", "received", "assets", "provisions"]);
export type BookKind = z.output<typeof bookKind>;
/** `provisions` — provisiones de fondos y suplidos, kept by a professional (HAC/773/2019 art. 6.1.d, 6.3). */
export const bookTitles: Record<BookKind, string> = {
  issued: "Счета выставленные и доходы", received: "Счета полученные и расходы", assets: "Основные средства", provisions: "Провизии и суплидо",
};

const minor = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/u);
const day = z.iso.date();
export const bookPeriod = z.strictObject({ year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4) });
export type BookPeriod = z.output<typeof bookPeriod>;

/** The IVA part: how 303 counts the document in its period, and 349 when it is an intra-EU operation. */
export const vatPart = z.strictObject({
  treatment: z.string().min(1).max(40), baseMinor: minor, rate: z.string().max(8).nullable(), quotaMinor: minor, deductibleMinor: minor,
  boxes: z.string().max(4).array().max(10),
  /** The 349 line: key S (services sold) or I (bought) and its own period when its filing places it apart. */
  form349: z.strictObject({ key: z.enum(["S", "I"]), country: z.string().max(3), vatNumber: z.string().max(40).nullable(), period: bookPeriod,
    rectifies: bookPeriod.nullable(), complementary: bookPeriod.nullable() }).optional(),
  /** A sale its filed 303 did not hold: declared by the rectificativa of this period (the entry's period). */
  amends: bookPeriod.optional(),
  /**
   * Held for 303 by a provisional list (the filing of its period not recorded) while 349 counts it: the entry stands in
   * the period of 349 and is no part of 303 until the filing is recorded (then it is reversed and posted where 303 puts it).
   */
  held303: z.literal(true).optional(),
});
export type VatPart = z.output<typeof vatPart>;
/** The IRPF part: the amount counted for IRPF (income or deductible expense) and its own day. */
export const irpfPart = z.strictObject({ minor, date: day, withheldMinor: minor.optional(),
  /** The retention's rate (HAC/773/2019 art. 2.1.f: «el tipo de retención aplicado»). */
  retentionRate: z.string().max(8).optional() });
export type IrpfPart = z.output<typeof irpfPart>;

export const bookLine = z.strictObject({
  book: bookKind,
  /** The source document: `sale:…`, `purchase:…` (as the filings' lists), `income:…`, `expense:…`, `asset:…:<year>`. */
  document: z.string().min(1).max(500),
  number: z.string().max(200).nullable(), title: z.string().max(500),
  counterparty: z.strictObject({ name: z.string().max(500), taxId: z.string().max(60).nullable() }).nullable(),
  /** The document's own date (operation; a correction — its own day). */
  operationOn: day,
  /** The day an invoice was issued (sales) or received (purchases), when it differs from the operation's. */
  issuedOn: day.optional(),
  period: bookPeriod, currency: z.string().min(3).max(3),
  vat: vatPart.nullable(), irpf: irpfPart.nullable(),
  /** Another currency without its sum in EUR: out of the Spanish books, with its own amount and sign (never a zero). */
  outside: z.literal("no_rate").optional(),
  foreign: z.strictObject({ currency: z.string().min(3).max(3), minor }).optional(),
  /** Another currency counted in EUR (fx income): its own amount and the rate that made the euros, with day and source. */
  fx: z.strictObject({ currency: z.string().min(3).max(3), minor, rate: z.string().max(20), on: day, source: z.string().max(500),
    /** «units_per_eur» — the ECB's quote as published; absent — EUR for 1 unit. */
    direction: z.enum(["eur_per_unit", "units_per_eur"]).optional() }).optional(),
  /** The IVA part waits: a provisional list holds the document until the owner records the filing. */
  held: z.literal(true).optional(),
  /** The document is in the recorded list of its 303 period: a later change is posted by difference, the filed entry stays. */
  filed: z.literal(true).optional(),
  /** The invoice a collection pays (its number), or a suplido belongs to. */
  invoice: z.string().max(200).optional(),
  /** A suplido: what the client's money paid (provisiones de fondos y suplidos). */
  amountMinor: minor.optional(),
});
export type BookLine = z.output<typeof bookLine>;

export const bookEntry = bookLine.extend({
  /** The entry's number in the books, in the order entries are made (the «número de anotación», RIVA art. 64.1). */
  seq: z.int().min(1), recordedOn: day,
  /** The number of the entry this one reverses (its amounts with the sign changed). */
  reverses: z.int().min(1).nullable(),
  /** «Por diferencias»: the change of a document of a filed period, posted beside its filed entry (RIVA art. 70). */
  difference: z.literal(true).optional(),
});
export type BookEntry = z.output<typeof bookEntry>;

export const keyOf = (row: Pick<BookLine, "book" | "document">) => `${row.book}\u0000${row.document}`;

/** JSON with the keys of every object sorted: two equal lines read equal whatever order their fields were built in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().filter(key => (value as Record<string, unknown>)[key] !== undefined)
    .map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}

/** What two lines must agree on to be the same posting: every field of the line. */
export function fingerprint(line: BookLine) {
  const { book, document, number, title, counterparty, operationOn, issuedOn, period, currency, vat, irpf, outside, foreign, held, filed, invoice, amountMinor, fx } = line;
  // `fx` only when the line has it: every line posted before keeps its fingerprint.
  return canonical([book, document, number, title, counterparty, operationOn, issuedOn ?? null, period, currency, vat, irpf, outside ?? null, foreign ?? null,
    held ?? null, filed ?? null, invoice ?? null, amountMinor ?? null, ...fx ? [fx] : []]);
}

const neg = (value: string) => value === "0" ? "0" : value.startsWith("-") ? value.slice(1) : `-${value}`;
/** The line with every amount's sign changed: the reversing entry of a posting. */
export function negated(line: BookLine): BookLine {
  return { ...line,
    vat: line.vat && { ...line.vat, baseMinor: neg(line.vat.baseMinor), quotaMinor: neg(line.vat.quotaMinor), deductibleMinor: neg(line.vat.deductibleMinor) },
    irpf: line.irpf && { ...line.irpf, minor: neg(line.irpf.minor), ...line.irpf.withheldMinor ? { withheldMinor: neg(line.irpf.withheldMinor) } : {} },
    ...line.foreign ? { foreign: { ...line.foreign, minor: neg(line.foreign.minor) } } : {}, ...line.fx ? { fx: { ...line.fx, minor: neg(line.fx.minor) } } : {},
    ...line.amountMinor ? { amountMinor: neg(line.amountMinor) } : {} };
}

/** The line of an entry (without its bookkeeping fields). */
export function lineOf(entry: BookEntry): BookLine {
  const { seq: _seq, recordedOn: _recordedOn, reverses: _reverses, difference: _difference, ...line } = entry;
  return line;
}

const documentKinds: Record<string, string> = { sale: "Счёт", purchase: "Покупка", income: "Поступление", expense: "Расход", asset: "Амортизация",
  cost: "Расход вне IVA", compensation: "Возмещение", suplido: "Суплидо" };

/** A document as the books name it: «Счёт DEAL/2026/1», «Поступление · Synthetic client payment». */
export function documentName(line: Pick<BookLine, "document" | "number" | "title">) {
  const kind = documentKinds[line.document.slice(0, line.document.indexOf(":"))] ?? "Документ";
  return line.number ? `${kind} ${line.number}` : `${kind} · ${line.title}`;
}

/** A document's sum with its currency: with IVA — base and quota in EUR; another currency — its own; else the IRPF part or a suplido's. */
export function documentAmount(line: Pick<BookLine, "vat" | "irpf" | "foreign" | "amountMinor">): { minor: string; currency: string } | null {
  if (line.vat) return { minor: (BigInt(line.vat.baseMinor) + BigInt(line.vat.quotaMinor)).toString(), currency: "EUR" };
  if (line.foreign) return { minor: line.foreign.minor, currency: line.foreign.currency };
  if (line.irpf) return { minor: line.irpf.minor, currency: "EUR" };
  if (line.amountMinor) return { minor: line.amountMinor, currency: "EUR" };
  return null;
}
