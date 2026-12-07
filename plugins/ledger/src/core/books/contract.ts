// Wire contract of «Книги» (K2a): the books' entries by book and period, posting, the guard and the reconciliation with
// the calculations, the AEAT-format workbook.
import { z } from "zod";
import { bookEntry, bookKind, bookPeriod } from "./model.ts";

const year = z.int().min(2000).max(2100);
const difference = z.strictObject({ area: z.enum(["303", "349", "IRPF"]), period: z.string(), document: z.string().nullable(), title: z.string(),
  book: z.string(), calc: z.string(), explained: z.string().nullable() });
export const booksView = z.strictObject({
  book: bookKind, year, quarter: z.int().min(1).max(4).nullable(),
  entries: bookEntry.array(),
  /** Totals by quarter and for the year (Orden HAC/773/2019 art. 9.1): base, IVA, deductible IVA, IRPF. */
  totals: z.strictObject({ quarter: z.int().min(1).max(4).nullable(), baseMinor: z.string(), vatMinor: z.string(), deductibleMinor: z.string(),
    /** `null` — income by devengo: the totals go by IVA period, the income by the operation's day (see `irpfNote`). */
    irpfMinor: z.string().nullable(), withheldMinor: z.string(), amountMinor: z.string(), outside: z.int() }).array(),
  /** Why the issued book shows no IRPF income for the year (devengo, review 3 of K2a, 2); `null` — shown (by cash). */
  irpfNote: z.string().nullable(),
  /** Investment goods: the running quarter's depreciation to today — an estimate, never an entry. */
  estimates: z.strictObject({ asset: z.string(), title: z.string(), period: bookPeriod, minor: z.string() }).array(),
  /** Entries posting now would add (0 — the books are up to date). */
  pending: z.int(),
  years: year.array(),
  /** Today in the plugin's time zone (the screen's default year). */
  today: z.iso.date(),
});
export type BooksView = z.output<typeof booksView>;
/** `problems` — errors of the books; `pending` — what waits for «Провести» (no error). */
export const booksCheck = z.strictObject({ ok: z.boolean(), problems: z.string().array(), pending: z.string().array() });
export const booksReconcile = z.strictObject({ ok: z.boolean(), check: booksCheck, differences: difference.array(),
  /** Documents in another currency without a rate: out of the Spanish books, with their own amount and sign. */
  outside: z.strictObject({ document: z.string(), title: z.string(), period: bookPeriod, currency: z.string(), minor: z.string() }).array(),
  /** Years whose IRPF is counted by devengo: not reconciled (review 3 of K2a, 1), with the reason; `null` — every year by cash. */
  accrual: z.strictObject({ years: year.array().min(1), text: z.string() }).nullable(),
  /** K2b, the transition: the IRPF of the books (by cash) against the calculation's former selection, every difference named. */
  transition: difference.array() });
export type BooksReconcile = z.output<typeof booksReconcile>;

export const booksRpcSchemas = {
  "books.view": { input: z.strictObject({ book: bookKind, year, quarter: z.int().min(1).max(4).nullable() }), output: booksView },
  /** Posts what changed: reversals and new entries; the same state again adds nothing. */
  "books.post": { input: z.strictObject({}), output: z.strictObject({ added: z.int() }) },
  "books.check": { input: z.strictObject({}), output: booksCheck },
  "books.reconcile": { input: z.strictObject({}), output: booksReconcile },
  /** One book of a year in the columns of the AEAT format tipo (LSI.xlsx): the workbook, its file name and what it lacks. */
  "books.export": { input: z.strictObject({ year, book: bookKind }), output: z.strictObject({ name: z.string(), contentBase64: z.base64(),
    gaps: z.string().array() }) },
} as const;
