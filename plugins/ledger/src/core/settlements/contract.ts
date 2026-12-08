// Wire contracts of the invoice document and the settlements register: stored documents and the owner's RPC.
import { z } from "zod";
import { id } from "../registry/model.ts";
import { invoiceDocument, invoicePeriod, invoiceSeries, invoiceView, manualInvoiceFields, rectificationGround, seriesNumber } from "../invoices/model.ts";
import { seriesCode } from "../invoices/numbering.ts";
import { numberChoices } from "./numbers.ts";
import { moveKinds } from "./posting.ts";

const bankKey = z.string().regex(/^[^\x00-\x1f\x7f]{1,256}$/u).refine(value => value.trim() === value);
const whole = z.string().regex(/^(0|[1-9][0-9]{0,17})$/);
const positive = z.string().regex(/^[1-9][0-9]{0,17}$/);
const signed = z.string().regex(/^(0|-?[1-9][0-9]{0,17})$/);
const reason = z.string().trim().min(1).max(2000);
const invoiceId = z.string().min(1).max(600);
export const allocation = z.strictObject({ invoiceId, minor: positive });

/** A receipt spread over invoices; what is left is the advance. Stored as is, never changed. */
export const settlementPayment = z.strictObject({
  id: z.uuid(), account: bankKey, operationId: bankKey, clientId: id, contractId: id, currency: z.string().regex(/^[A-Z]{3}$/),
  date: z.iso.date(), netMinor: positive, feeMinor: whole, allocations: z.array(allocation).max(500), advanceMinor: whole,
  /** A receipt in EUR against a contract in another currency: `netMinor` is what it covered in the contract's currency, the
   * register's fee 0; here — the euros the bank credited and the fee it kept (spec 2026-12-08-fx-income-design.md §3.2). */
  bank: z.strictObject({ currency: z.literal("EUR"), netMinor: positive, feeMinor: whole }).optional(),
  token: z.hash("sha256"), recordedAt: z.iso.datetime(), recordedBy: id,
});
export type SettlementPayment = z.output<typeof settlementPayment>;

/** Unlinking a payment: its moves are reversed; the payment and its moves stay. */
export const paymentUnlink = z.strictObject({
  id: z.uuid(), paymentId: z.uuid(), on: z.iso.date(), reason, token: z.hash("sha256"), recordedAt: z.iso.datetime(), recordedBy: id,
});
export type PaymentUnlink = z.output<typeof paymentUnlink>;

/** An advance set off against an invoice of the same contract and currency. */
export const advanceOffset = z.strictObject({
  id: z.uuid(), clientId: id, contractId: id, currency: z.string().regex(/^[A-Z]{3}$/), invoiceId, minor: positive, on: z.iso.date(),
  token: z.hash("sha256"), recordedAt: z.iso.datetime(), recordedBy: id,
});
export type AdvanceOffset = z.output<typeof advanceOffset>;

/** How a receipt linked by the earlier reconciliation after K1 splits: the invoice's share and the advance. */
export const legacyTerms = z.strictObject({
  invoiceId, restBeforeMinor: whole, allocatedMinor: whole, advanceMinor: whole,
});
export type LegacyTerms = z.output<typeof legacyTerms>;
/** Unlinking a link of the earlier reconciliation. */
export const legacyUnlink = z.strictObject({
  id: z.uuid(), on: z.iso.date(), reason, token: z.hash("sha256"), recordedAt: z.iso.datetime(), recordedBy: id,
});
export type LegacyUnlink = z.output<typeof legacyUnlink>;

/** A correction of the register the owner confirmed after its preview. */
export const settlementRepair = z.strictObject({
  id: z.uuid(), on: z.iso.date(), token: z.hash("sha256"), steps: z.int().nonnegative(), recordedAt: z.iso.datetime(), recordedBy: id,
});
export type SettlementRepair = z.output<typeof settlementRepair>;

/** The owner's word on two different invoices with one number: which acts, or both. A newer word replaces it. */
export const numberDecision = z.strictObject({
  id: z.uuid(), contractId: id, year: z.int().min(1900).max(9999), number: z.string().min(1).max(64),
  choice: z.enum(numberChoices), ledgerId: z.string(), importedId: z.string(), on: z.iso.date(), token: z.hash("sha256"),
  steps: z.int().nonnegative(), recordedAt: z.iso.datetime(), recordedBy: id,
});
export type NumberDecision = z.output<typeof numberDecision>;

export const move = z.strictObject({
  id: z.string(), clientId: z.string(), contractId: z.string(), currency: z.string(), date: z.iso.date(), kind: z.enum(moveKinds),
  invoiceId: z.string().nullable(), document: z.string(), minor: signed, reverses: z.string().nullable(),
});
const scope = z.strictObject({ clientId: id, contractId: id.optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional() });
const balance = z.strictObject({ clientId: z.string(), contractId: z.string(), currency: z.string(), minor: signed, advanceMinor: whole });
const operation = z.strictObject({ account: bankKey, id: bankKey });
const requestId = z.uuid();
const confirmation = z.hash("sha256");
const openInvoice = z.strictObject({ invoiceId, number: z.string(), date: z.iso.date(), totalMinor: z.string(), restMinor: z.string() });
const paymentPreview = z.strictObject({
  operation: z.strictObject({ account: z.string(), id: z.string(), date: z.iso.date(), minor: z.string(), currency: z.string() }),
  clientId: z.string(), contractId: z.string(), currency: z.string(), feeMinor: z.string(),
  allocations: z.array(allocation.extend({ restAfterMinor: z.string() })), advanceMinor: z.string(), token: confirmation,
  /** A receipt in EUR against a contract in another currency: the bank's euros and fee, and its rate (EUR for one unit). */
  bank: z.strictObject({ currency: z.literal("EUR"), netMinor: z.string(), feeMinor: z.string() }).optional(), rate: z.string().optional(),
  /** What the owner should know before confirming, e.g. a receipt dated before an invoice it pays (a prepayment). */
  warnings: z.array(z.string()),
});
const seriesChange = z.strictObject({ contractId: id, code: seriesCode,
  lastBefore: z.strictObject({ year: z.int().min(1000).max(9999), n: z.int().min(0).max(999_999) }).optional() });
const seriesView = z.strictObject({ contractId: z.string(), code: seriesCode.nullable(), lastBefore: z.record(z.string(), z.int()), fixed: z.boolean(),
  next: seriesNumber.nullable(),
  /** The year not started yet (K1c): the suggested last number before Ledger and the numbers of earlier documents. */
  start: z.strictObject({ year: z.int(), suggested: z.int(), taken: z.array(z.int()) }).nullable() });
const seriesPreview = z.strictObject({ contractId: z.string(), code: seriesCode, lastBefore: z.record(z.string(), z.int()),
  /** Numbers of the contract's earlier documents of the year being started: they count as taken. */
  taken: z.array(z.int()), token: confirmation });
const rectifyInput = z.strictObject({ id: z.uuid(), on: z.iso.date(), reason, ground: rectificationGround.optional(),
  lines: z.array(z.strictObject({ index: z.int().min(0).max(99), minor: z.string().regex(/^-[1-9][0-9]{0,10}$/) })).min(1).max(100) });
const documentInput = z.strictObject({ invoiceId, kind: z.enum(["time_report", "act", "compensations"]), on: z.iso.date() });
const documentView = invoiceDocument.extend({ number: z.string(), unlinked: z.strictObject({ on: z.iso.date(), id: z.string() }).optional(),
  /** A receipt whose rest on its date changed after it (an earlier payment entered later): the rest now and the receipt that changed it. */
  restChanged: z.strictObject({ nowMinor: z.string(), by: z.string().optional() }).optional() });
const numberSide = z.strictObject({ id: z.string(), currency: z.string(), totalMinor: z.string() });
const numberConflict = z.strictObject({ contractId: z.string(), year: z.int(), number: z.string(), choice: z.enum(numberChoices).nullable(),
  ledger: numberSide, imported: numberSide });
const numberInput = { contractId: id, year: z.int().min(1900).max(9999), number: z.string().trim().min(1).max(64), choice: z.enum(numberChoices) };
const check = z.strictObject({
  ok: z.boolean(), missing: z.array(z.string()), extra: z.array(z.string()), changed: z.array(z.string()),
  /** Invoices paid beyond their amount. */
  negative: z.array(z.string()),
  /** Bank operations linked twice — by the distribution and by the earlier reconciliation (a rollback that wrote). */
  doubleLinked: z.array(z.string()),
  /** Invoices carried over whose archive no contract claims: not posted. */
  unassigned: z.array(z.string()),
  /** Invoices to Spanish clients issued before IVA entered the total (never recalculated). */
  withoutVat: z.array(z.string()),
  /** Receipts a share of which went to an invoice no contract claims: in no client's balance. */
  unassignedPayments: z.array(z.string()),
  /** The client's money the register holds unallocated today, by contract and currency, any client (`domestic` — a Spanish one): an advance or a refund — the accountant's question. */
  clientExcess: z.array(z.strictObject({ contractId: z.string(), currency: z.string(), minor: z.string().regex(/^[1-9][0-9]*$/u), domestic: z.boolean(),
    accrual: z.boolean().optional() })).optional(),
  /** Carried-over invoices with the number, year, currency and total of one issued in Ledger for the same contract: replaced by it. */
  duplicates: z.array(z.string()),
  /** Two different invoices with one number and year (a carried-over one and one issued in Ledger): `choice: null` — not decided. */
  conflicts: z.array(numberConflict), moves: z.int().nonnegative(),
});
const invoiceCard = z.strictObject({ invoice: invoiceView, restMinor: z.string().nullable(), moves: z.array(move) });
const fileInput = z.strictObject({ name: z.string().trim().min(1).max(255).regex(/^[^/\\\x00-\x1f\x7f]+$/u), contentBase64: z.base64().min(4).max(14_000_000) });

export const settlementSchemas = {
  "invoices.list": { input: z.strictObject({ clientId: id.optional(), contractId: id.optional() }), output: z.array(invoiceView) },
  "invoices.get": { input: z.strictObject({ id: invoiceId }), output: invoiceCard },
  "invoices.createDraft": { input: z.strictObject({ requestId, fields: manualInvoiceFields }), output: invoiceView },
  "invoices.updateDraft": {
    input: z.strictObject({ id: z.uuid(), expectedRevision: z.int().positive(), fields: manualInvoiceFields }), output: invoiceView,
  },
  "invoices.previewIssue": { input: z.strictObject({ id: z.uuid() }),
    output: z.strictObject({ invoice: invoiceView, token: confirmation, warnings: z.array(z.string()) }) },
  /** `acceptSpanishVat` — the owner confirms Spanish IVA for an EU business without NIF-IVA (the preview's warning). */
  "invoices.issue": { input: z.strictObject({ id: z.uuid(), confirmation, acceptSpanishVat: z.literal(true).optional() }), output: invoiceView },
  "invoices.previewVoid": {
    input: z.strictObject({ id: z.uuid(), on: z.iso.date(), reason }), output: z.strictObject({ invoice: invoiceView, token: confirmation }),
  },
  "invoices.void": { input: z.strictObject({ requestId, id: z.uuid(), on: z.iso.date(), reason, confirmation }), output: invoiceView },
  "invoices.attachFile": { input: fileInput.extend({ id: z.uuid() }), output: invoiceView },
  "invoices.file": {
    input: z.strictObject({ id: z.uuid(), revision: z.int().positive() }),
    output: z.strictObject({ name: z.string(), contentBase64: z.base64(), sha256: z.hash("sha256") }),
  },
  "settlements.balances": { input: z.strictObject({ clientId: id.optional() }), output: z.array(balance) },
  "settlements.moves": {
    input: scope.extend({ from: z.iso.date().optional(), through: z.iso.date().optional() }),
    output: z.strictObject({ moves: z.array(move), turnover: z.array(z.strictObject({
      clientId: z.string(), contractId: z.string(), currency: z.string(), openingMinor: z.string(), chargedMinor: z.string(),
      paidMinor: z.string(), advanceMinor: z.string(), offsetMinor: z.string(), closingMinor: z.string() })) }),
  },
  "settlements.openInvoices": { input: z.strictObject({ clientId: id, contractId: id }), output: z.array(openInvoice) },
  "settlements.proposeAllocation": {
    input: z.strictObject({ operation, clientId: id, contractId: id, feeMinor: whole, coveredMinor: positive.optional() }),
    output: z.strictObject({ allocations: z.array(allocation), advanceMinor: z.string() }),
  },
  "settlements.previewPayment": {
    input: z.strictObject({ operation, clientId: id, contractId: id, feeMinor: whole, coveredMinor: positive.optional(), allocations: z.array(allocation).max(500) }),
    output: paymentPreview,
  },
  "settlements.applyPayment": {
    input: z.strictObject({ requestId, operation, clientId: id, contractId: id, feeMinor: whole, coveredMinor: positive.optional(),
      allocations: z.array(allocation).max(500), confirmation }),
    output: settlementPayment,
  },
  "settlements.previewUnlink": {
    input: z.strictObject({ paymentId: z.uuid(), on: z.iso.date(), reason }),
    output: z.strictObject({ payment: settlementPayment, moves: z.array(move), token: confirmation }),
  },
  "settlements.unlink": {
    input: z.strictObject({ requestId, paymentId: z.uuid(), on: z.iso.date(), reason, confirmation }), output: paymentUnlink,
  },
  "settlements.previewOffset": {
    input: z.strictObject({ clientId: id, contractId: id, invoiceId, minor: positive, on: z.iso.date() }),
    output: z.strictObject({ advanceMinor: z.string(), restMinor: z.string(), token: confirmation }),
  },
  "settlements.offset": {
    input: z.strictObject({ requestId, clientId: id, contractId: id, invoiceId, minor: positive, on: z.iso.date(), confirmation }),
    output: advanceOffset,
  },
  "settlements.check": { input: z.strictObject({}), output: check },
  "settlements.previewBankUnlink": {
    input: z.strictObject({ account: bankKey, operationId: bankKey, on: z.iso.date(), reason }),
    output: z.strictObject({ moves: z.array(move), token: confirmation }),
  },
  "settlements.unlinkBank": {
    input: z.strictObject({ requestId, account: bankKey, operationId: bankKey, on: z.iso.date(), reason, confirmation }), output: legacyUnlink,
  },
  "settlements.previewRepair": {
    input: z.strictObject({ on: z.iso.date() }),
    output: z.strictObject({ steps: z.array(z.strictObject({ base: z.string(), action: z.enum(["post", "storno", "replace"]),
      before: move.nullable(), after: move.nullable() })), moves: z.int().nonnegative(), token: confirmation }),
  },
  "settlements.repair": { input: z.strictObject({ requestId, on: z.iso.date(), confirmation }), output: settlementRepair },
  /** Two different invoices with one number: what the owner's word posts (dated today), before confirming. */
  "settlements.previewNumber": {
    input: z.strictObject(numberInput),
    output: z.strictObject({ conflict: numberConflict, on: z.iso.date(), steps: z.array(z.strictObject({ base: z.string(),
      action: z.enum(["post", "storno", "replace"]), before: move.nullable(), after: move.nullable() })), moves: z.int().nonnegative(), token: confirmation }),
  },
  /** K1b: a contract's series — the code, the last numbers before Ledger, whether the code is fixed, the next number. */
  "invoices.series": { input: z.strictObject({ contractId: id }), output: seriesView },
  "invoices.previewSeries": { input: seriesChange, output: seriesPreview },
  "invoices.setSeries": { input: seriesChange.extend({ confirmation }), output: invoiceSeries },
  /** Closed months of the contract no invoice bills yet (the month's state, billing/month-state.ts): their latest version. */
  "invoices.monthsToInvoice": { input: z.strictObject({ contractId: id }),
    output: z.array(z.strictObject({ month: invoicePeriod, version: z.int().positive() })) },
  /** Expenses the client is to compensate, in a currency, not billed yet: what a compensation line may take (K1 audit). */
  "invoices.dueExpenses": { input: z.strictObject({ clientId: id, currency: z.string().regex(/^[A-Z]{3}$/u) }),
    output: z.array(z.strictObject({ projectId: z.string(), expenseId: z.string(), supplier: z.string(), date: z.iso.date(), minor: z.string() })) },
  /** A draft from a closed month: one line of the month's calculation (its latest version unless named). */
  "invoices.draftFromMonth": {
    input: z.strictObject({ requestId, contractId: id, month: invoicePeriod, version: z.int().positive().optional() }), output: invoiceView,
  },
  /** The printed PDF of an issued invoice, a rectifying invoice or a document at an invoice: the same file every time (K1c). */
  "invoices.print": { input: z.strictObject({ id: z.string().min(1).max(600) }),
    output: z.strictObject({ name: z.string(), sha256: z.hash("sha256"), contentBase64: z.base64() }) },
  /** A draft's calculation lines brought to the versions in force (K1c). */
  "invoices.refreshCalculation": { input: z.strictObject({ id: z.uuid() }), output: invoiceView },
  /** Documents at an invoice, numbered `<invoice>/<k>`; a receipt is written by itself when a payment is linked. */
  "invoices.documents": { input: z.strictObject({ invoiceId }), output: z.array(documentView) },
  "invoices.previewDocument": { input: documentInput, output: z.strictObject({ number: z.string(), content: z.json(), token: confirmation }) },
  "invoices.createDocument": { input: documentInput.extend({ requestId, confirmation }), output: invoiceDocument },
  /** K1c: a rectifying invoice on a part of the sum — signed corrections of lines, its R number, the total after it. */
  "invoices.previewRectify": {
    input: rectifyInput, output: z.strictObject({ reference: z.string(), amountMinor: z.string(), totalAfterMinor: z.string(), token: confirmation }),
  },
  "invoices.rectify": { input: rectifyInput.extend({ requestId, confirmation }), output: invoiceView },
  /** Discrepancies waiting for the owner and the warning every consumer of the debt shows meanwhile. */
  "settlements.status": { input: z.strictObject({}), output: z.strictObject({ pending: z.int().nonnegative(), warning: z.string().nullable() }) },
  "settlements.decideNumber": { input: z.strictObject({ requestId, ...numberInput, confirmation }), output: numberDecision },
} as const;
