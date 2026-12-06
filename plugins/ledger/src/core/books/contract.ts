// Wire contract of «Книги» (K2a): the books' entries by book and period, posting, the guard and the reconciliation with
// the calculations, the AEAT-format workbook.
import { z } from "zod";
import { bookEntry, bookKind } from "./model.ts";

const year = z.int().min(2000).max(2100);
const difference = z.strictObject({ area: z.enum(["303", "349", "IRPF"]), period: z.string(), document: z.string().nullable(), title: z.string(),
  book: z.string(), calc: z.string(), explained: z.string().nullable() });
export const booksView = z.strictObject({
  book: bookKind, year, quarter: z.int().min(1).max(4).nullable(),
  entries: bookEntry.array(),
  /** Totals by quarter and for the year (Orden HAC/773/2019 art. 9.1): base, IVA, deductible IVA, IRPF. */
  totals: z.strictObject({ quarter: z.int().min(1).max(4).nullable(), baseMinor: z.string(), vatMinor: z.string(), deductibleMinor: z.string(),
    irpfMinor: z.string(), outside: z.int() }).array(),
  /** Entries posting now would add (0 — the books are up to date). */
  pending: z.int(),
  years: year.array(),
});
export type BooksView = z.output<typeof booksView>;
export const booksCheck = z.strictObject({ ok: z.boolean(), problems: z.string().array() });
export const booksReconcile = z.strictObject({ ok: z.boolean(), check: booksCheck, differences: difference.array() });
export type BooksReconcile = z.output<typeof booksReconcile>;

export const booksRpcSchemas = {
  "books.view": { input: z.strictObject({ book: bookKind, year, quarter: z.int().min(1).max(4).nullable() }), output: booksView },
  /** Posts what changed: reversals and new entries; the same state again adds nothing. */
  "books.post": { input: z.strictObject({}), output: z.strictObject({ added: z.int() }) },
  "books.check": { input: z.strictObject({}), output: booksCheck },
  "books.reconcile": { input: z.strictObject({}), output: booksReconcile },
  /** The year's books as the AEAT format (LSI.xlsx): the workbook in base64 and its file name. */
  "books.export": { input: z.strictObject({ year }), output: z.strictObject({ name: z.string(), contentBase64: z.base64() }) },
} as const;
