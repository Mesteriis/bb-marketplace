// K3a: the one state of the periods (year → quarters → months) gathered from the freezes Ledger keeps today — the month's
// calculation closed, a filed 130/303/349, the AEAT archive, a closed IRPF year — with what changed after each freeze. The
// owner's view and guard; nothing here closes or reopens (K3b). Spec: docs/specs/2026-12-08-period-close-design.md.
import { z } from "zod";

const day = z.iso.date();
export const periodState = z.enum(["open", "closed", "filed", "closed_year"]);
export type PeriodState = z.output<typeof periodState>;

/** One freeze holding the period: what, from which store, since when; `provisional` — a list the owner did not confirm. */
export const freeze = z.strictObject({
  /** K3 tails: the freezes of documents and dates — an issued invoice (F3), a filing's result (F9), a write-off and the
   *  threshold's closed dates (F11), the posted books (F12), a cash count; they raise no state. */
  kind: z.enum(["month_close", "filing", "archive", "closed_year", "quarter_close", "invoices", "filing_result", "write_off", "low_value", "books", "cash_count",
    /** K3d-6b: what a declaration of the archive fixed, by its own rows' day. */
    "composition"]),
  label: z.string(), on: day.nullable(), provisional: z.literal(true).optional(),
});
/** What changed after the freeze: «после подачи», «по действующему правилу было бы», a document the books have not posted. */
export const change = z.strictObject({
  kind: z.enum(["after_filing", "rule", "books_pending", "after_close", "reopen"]), text: z.string(),
  /** The document the owner opens (`sale:…`, `purchase:…`), when the change names one. */
  document: z.string().nullable(),
});
/** An entry of the period journal as the screen shows it (K3b): what, who, when, why. */
export const journalLine = z.strictObject({ action: z.enum(["closed", "filed", "closed_year", "reopened", "superseded"]), label: z.string(), actor: z.string(),
  at: z.iso.datetime(), reason: z.string().nullable() });
const node = { state: periodState, frozen: freeze.array(), changed: change.array(), journal: journalLine.array() };
/** K3c-1, dry mode: what K3c would have refused at a write of this period — nothing is refused now. */
export const dryView = z.strictObject({ id: z.string().min(1).max(100), at: z.iso.datetime(), day, action: z.string(), text: z.string(), path: z.string(),
  preliminary: z.literal(true).optional() });
export type DryView = z.output<typeof dryView>;
export const monthView = z.strictObject({ month: z.string().regex(/^\d{4}-\d{2}$/u), ...node,
  /** Contracts with work in the month (time, meetings, a calculation version) and how many closed theirs (K3b, decision 1);
   *  `null` — no work. */
  contracts: z.strictObject({ closed: z.int().min(0), total: z.int().min(1) }).nullable() });
/** K3c-1 review, item 6: a period carries its count of lines «отказал бы» and the latest of them (newest first); the rest
 * is read by period in portions (`periods.dry`) — the answer does not grow with the table. */
export const dryTail = 10;
export const dryPage = 200;
const dryNode = { dry: dryView.array().max(dryTail), dryTotal: z.int().min(0) };
/** K3d-6b: notes for the reconciliation of the archive's declarations (a replacement, an early one) — no state of the guard. */
const notes = { notes: z.array(z.string()).optional() };
export const quarterView = z.strictObject({ quarter: z.int().min(1).max(4), ...node, months: monthView.array(), ...dryNode, ...notes });
export const yearView = z.strictObject({ year: z.int(), ...node, quarters: quarterView.array(), ...dryNode, ...notes });
export const periodsView = z.strictObject({ today: day, years: yearView.array(), dryCount: z.int().min(0) });
export type PeriodsView = z.output<typeof periodsView>;
export type Freeze = z.output<typeof freeze>;
export type Change = z.output<typeof change>;

/** A disagreement between the freezes: named by its period, never an error of a calculation. */
export const finding = z.strictObject({ period: z.string(), text: z.string() });
export const periodsCheck = z.strictObject({ ok: z.boolean(), findings: finding.array() });
export type PeriodsCheck = z.output<typeof periodsCheck>;

const quarterInput = z.strictObject({ year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4) });
export const periodsRpcSchemas = {
  "periods.view": { input: z.strictObject({}), output: periodsView },
  "periods.check": { input: z.strictObject({}), output: periodsCheck },
  /** K3c-1: the lines «отказал бы» of a quarter (or of a year, `quarter: null`), newest first, in portions after a cursor (K3c-3). */
  "periods.dry": { input: z.strictObject({ year: z.int().min(2000).max(2100), quarter: z.int().min(1).max(4).nullable(),
    /** K3c-3: the cursor — the last line seen (`null` — from the newest): a line written between portions repeats nothing, skips nothing. */
    after: z.string().min(1).max(100).nullable(), limit: z.int().min(1).max(dryPage) }), output: z.strictObject({ lines: dryView.array().max(dryPage), total: z.int().min(0) }) },
  /** «Закрыть квартал без подачи» (K3b, decision 2): what will be fixed and the warnings (consequence A) — never a refusal. */
  "periods.previewCloseQuarter": { input: quarterInput, output: z.strictObject({ title: z.string(), fixed: z.string().array(), warnings: z.string().array(),
    note: z.string(), token: z.hash("sha256") }) },
  "periods.closeQuarter": { input: quarterInput.extend({ confirmation: z.hash("sha256") }), output: z.strictObject({ changed: z.boolean() }) },
  /** «Переоткрыть» a quarter closed without filing; a filed one is refused with its way out (rectificativa). */
  "periods.previewReopenQuarter": { input: quarterInput, output: z.strictObject({ text: z.string(), token: z.hash("sha256") }) },
  /** The reason is checked by the service (500 characters, said with the length), not by the wire schema. */
  /** K3c-7 review: «Снять остатки закрытия года» — the write-offs a year reopened by a build before kept, and the figures. */
  "periods.previewReleaseYear": { input: z.strictObject({ year: z.int().min(2000).max(2100) }), output: z.strictObject({ title: z.string(), assets: z.string().array(),
    figures: z.string().array(), note: z.string(), token: z.hash("sha256") }) },
  "periods.releaseYear": { input: z.strictObject({ year: z.int().min(2000).max(2100), confirmation: z.hash("sha256") }), output: z.strictObject({ changed: z.boolean() }) },
  "periods.reopenQuarter": { input: quarterInput.extend({ reason: z.string().max(10_000), confirmation: z.hash("sha256") }), output: z.strictObject({ changed: z.boolean() }) },
} as const;
