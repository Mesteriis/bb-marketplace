// The number of an invoice and of the documents at it, made and read by one function (K1b): `<code>/<year>/<n>` for an
// invoice, `<code>/<year>/R/<n>` for a rectifying invoice (its own series, RD 1619/2012 art. 6.1.a 2.º),
// `<code>/<year>/<n>/<k>` for a document at an invoice. `n` and `k` run without gaps from 1; the year resets `n`.
// VERI*FACTU's NumSerieFactura is «Alfanumérico (60)» (Orden HAC/1177/2024): the longest number here is 26 characters.
import { z } from "zod";

/** A contract's series code: capital Latin letters, digits and a hyphen, 2–12 characters, no hyphen at either end. */
export const seriesCode = z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,10}[A-Z0-9]$/u);

export type InvoiceNumber = { code: string; year: number; n: number; rectification?: true; document?: number };

const whole = (value: number) => Number.isInteger(value) && value >= 1 && value <= 999_999;

export function formatInvoiceNumber(number: InvoiceNumber) {
  if (!seriesCode.safeParse(number.code).success || !Number.isInteger(number.year) || number.year < 1000 || number.year > 9999
    || !whole(number.n) || (number.document !== undefined && (!whole(number.document) || number.rectification))) {
    throw new Error("Номер счёта собран неверно.");
  }
  return [number.code, String(number.year), ...number.rectification ? ["R"] : [], String(number.n),
    ...number.document !== undefined ? [String(number.document)] : []].join("/");
}

const counter = /^[1-9][0-9]{0,5}$/u;

/** The parts of a number; null for anything `formatInvoiceNumber` would not make. */
export function parseInvoiceNumber(text: string): InvoiceNumber | null {
  const parts = text.split("/");
  if (parts.length < 3 || parts.length > 4 || !seriesCode.safeParse(parts[0]).success || !/^[1-9][0-9]{3}$/u.test(parts[1])) return null;
  const base = { code: parts[0], year: Number(parts[1]) };
  if (parts.length === 3) return counter.test(parts[2]) ? { ...base, n: Number(parts[2]) } : null;
  if (parts[2] === "R") return counter.test(parts[3]) ? { ...base, n: Number(parts[3]), rectification: true } : null;
  return counter.test(parts[2]) && counter.test(parts[3]) ? { ...base, n: Number(parts[2]), document: Number(parts[3]) } : null;
}

/** The next number of a series and year: after the last one used before Ledger and every number taken in it. */
export function nextInSeries({ used, lastBefore }: { used: readonly number[]; lastBefore: number | null }) {
  return Math.max(lastBefore ?? 0, ...used) + 1;
}
