// The record books of the autónomo (K2a): three books kept jointly for IVA and IRPF, as the AEAT format has them
// (Orden HAC/773/2019 art. 12; RIVA art. 62.3; AEAT LSI.xlsx): issued invoices and income (U), received invoices and
// expenses (V), investment goods (W). An entry is a document of the source as Ledger counts it — its period from the one
// placement rule of K1 — with its IVA part and its IRPF part. Entries are only added: a changed document is a reversing
// entry and a new one («por sustitución»). Spanish books are in EUR; a document in another currency without its sum in
// EUR is an entry «вне книги: нет курса», never a zero.
import { z } from "zod";

export const bookKind = z.enum(["issued", "received", "assets"]);
export type BookKind = z.output<typeof bookKind>;
export const bookTitles: Record<BookKind, string> = {
  issued: "Счета выставленные и доходы", received: "Счета полученные и расходы", assets: "Основные средства",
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
export const irpfPart = z.strictObject({ minor, date: day, withheldMinor: minor.optional() });
export type IrpfPart = z.output<typeof irpfPart>;

export const bookLine = z.strictObject({
  book: bookKind,
  /** The source document: `sale:…`, `purchase:…` (as the filings' lists), `income:…`, `expense:…`, `asset:…:<year>`. */
  document: z.string().min(1).max(500),
  number: z.string().max(200).nullable(), title: z.string().max(500),
  counterparty: z.strictObject({ name: z.string().max(500), taxId: z.string().max(60).nullable() }).nullable(),
  /** The document's own date (operation; a correction — its own day). */
  operationOn: day,
  period: bookPeriod, currency: z.string().min(3).max(3),
  vat: vatPart.nullable(), irpf: irpfPart.nullable(),
  outside: z.literal("no_rate").optional(),
});
export type BookLine = z.output<typeof bookLine>;

export const bookEntry = bookLine.extend({
  /** The entry's number in the books, in the order entries are made (the «número de anotación», RIVA art. 64.1). */
  seq: z.int().min(1), recordedOn: day,
  /** The number of the entry this one reverses (its amounts with the sign changed). */
  reverses: z.int().min(1).nullable(),
});
export type BookEntry = z.output<typeof bookEntry>;

export const keyOf = (row: Pick<BookLine, "book" | "document">) => `${row.book}\u0000${row.document}`;

/** What two lines must agree on to be the same posting: every field of the line. */
export function fingerprint(line: BookLine) {
  const { book, document, number, title, counterparty, operationOn, period, currency, vat, irpf, outside } = line;
  return JSON.stringify([book, document, number, title, counterparty, operationOn, period, currency, vat, irpf, outside ?? null]);
}

const neg = (value: string) => value === "0" ? "0" : value.startsWith("-") ? value.slice(1) : `-${value}`;
/** The line with every amount's sign changed: the reversing entry of a posting. */
export function negated(line: BookLine): BookLine {
  return { ...line,
    vat: line.vat && { ...line.vat, baseMinor: neg(line.vat.baseMinor), quotaMinor: neg(line.vat.quotaMinor), deductibleMinor: neg(line.vat.deductibleMinor) },
    irpf: line.irpf && { ...line.irpf, minor: neg(line.irpf.minor), ...line.irpf.withheldMinor ? { withheldMinor: neg(line.irpf.withheldMinor) } : {} } };
}

/** The line of an entry (without its bookkeeping fields). */
export function lineOf(entry: BookEntry): BookLine {
  const { seq: _seq, recordedOn: _recordedOn, reverses: _reverses, ...line } = entry;
  return line;
}
