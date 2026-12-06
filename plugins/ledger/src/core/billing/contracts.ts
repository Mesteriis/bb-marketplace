import { z } from "zod";
import { contractSurchargeSource, decimal, id, rate, rateAt, settlement } from "../registry/model.ts";
import type { Rate } from "../registry/model.ts";
import { calendarEntry, timeSchemas } from "../time/contract.ts";
import type { BillingRatesResult } from "../billing-fx/rates.ts";
import { expense, original, maxOriginalBytes } from "../expenses/contracts.ts";

/** An expense a month close offers: the contract's client reimburses it and it is dated up to the month's end. */
export const billingChoice = z.object({
  projectId: expense.shape.projectId, expenseId: expense.shape.id, supplier: expense.shape.supplier, date: expense.shape.date,
  currency: expense.shape.currency, minor: expense.shape.minor, originalIds: z.array(original.shape.id).max(20),
  /** The latest version of this month already holds it: offered ticked, with the amount and basis chosen then. */
  included: z.boolean(), eurMinor: z.string().regex(/^[1-9][0-9]{0,29}$/).optional(), basis: z.string().trim().min(1).max(2000).optional(),
});
export const month = z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/);
export const key = z.strictObject({ contractId: id, month });
const description = z.string().trim().min(1).max(2000);
const amount = z.string().regex(/^(0|[1-9][0-9]{0,29})$/);
const positiveAmount = amount.refine(value => value !== "0");
export const contractPolicy = z.strictObject({
  contractId: id, versionId: id, source: description, eurSurcharge: decimal,
  surchargeSource: contractSurchargeSource, issuanceChannel: description,
});
// XML_daily.asp accepts 1–15 digits on either side of the separator and
// preserves leading zeros. Integer quotes also cover RUB and manual inputs.
const quoteValue = z.string().regex(/^[0-9]{1,15}(\.[0-9]{1,15})?$/).refine(value => /[1-9]/.test(value));
const quote = z.strictObject({ nominal: z.int().positive(), value: quoteValue });
const fxFields = {
  date: z.iso.date(), source: description, calendarSource: description, baseCurrency: z.literal("RUB"),
  rates: z.strictObject({ RUB: quote, EUR: quote, USD: quote }),
};
export const official = z.strictObject({ status: z.literal("official"), ...fxFields });
export const manualInput = z.strictObject({ ...fxFields, reason: description });
export const manual = manualInput.extend({
  status: z.literal("confirmed"), confirmedBy: id, confirmedAt: z.iso.datetime(),
});
export const compensationInput = z.strictObject({
  projectId: expense.shape.projectId, expenseId: expense.shape.id, eurMinor: positiveAmount,
  basis: description, originalIds: z.array(original.shape.id).max(20),
});
export const compensation = compensationInput.extend({ expense, originals: z.array(original) }).omit({ originalIds: true });
export type Compensation = z.infer<typeof compensation>;
export const selection = key.extend({ compensations: z.array(compensationInput).max(100), confirmationId: z.uuid().optional() });
/** Output of `billing.manualRequirement`: `date` is the month's last working day, or null while its calendar is unconfirmed. */
export const manualRequirement = z.object({ required: z.boolean(), date: z.iso.date().nullable() });
export const closeInput = selection.extend({ expectedVersion: z.int().nonnegative(), expectedDigest: z.hash("sha256") });
export const versionKey = key.extend({ version: z.int().positive() });
const documentName = z.string().trim().min(1).max(255).regex(/^[^/\\\x00-\x1f\x7f]+$/u);
export const upload = versionKey.extend({
  kind: z.enum(["issued", "signed"]), name: documentName,
  /** Typed by hand only while the contract has no series code (K1c); with a code Ledger gives it. */
  number: description.optional(), issuedOn: z.iso.date(), channel: description, reference: description,
  contentBase64: z.base64().min(4).max(4 * Math.ceil(maxOriginalBytes / 3)),
});
export const documentKey = versionKey.extend({ revision: z.int().positive() });
export const document = upload.omit({ contentBase64: true }).extend({
  number: description,
  /** The number was given by the contract's series (K1c); absent — typed by hand. */
  numbered: z.literal("series").optional(),
  revision: z.int().positive(), sha256: z.hash("sha256"), bytes: z.int().positive(),
  recordedBy: id, recordedAt: z.iso.datetime(),
});

export type BillingKey = z.infer<typeof key>;
export type ContractPolicy = z.infer<typeof contractPolicy>;
export type CalendarMonth = z.infer<typeof timeSchemas["time.calendar"]["output"]>;
export type FxSnapshot = BillingRatesResult | z.infer<typeof manual>;
export type RateLookup = (input: z.infer<typeof rateAt>) => Rate | null;

/** Refusal while the month's rate awaits a separate manual confirmation. */
export const manualRateMessage = "Для курса требуется отдельное ручное подтверждение.";
/** The only billing refusals that mean the calculation changed after the preview the user saw. */
export const staleCalculationMessages = {
  digest: "Данные изменились после предпросмотра.",
  version: "Появилась другая версия расчёта.",
  policy: "Правило пересчёта валюты изменилось во время расчёта.",
} as const;

export class BillingError extends Error {
  readonly code: "invalid" | "conflict" | "forbidden" | "not_found";

  constructor(code: BillingError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const whole = z.string().regex(/^(0|[1-9][0-9]*)$/);
const convertedCalculation = z.strictObject({
  kind: z.literal("calculated"), month, contract: contractPolicy, fx: z.union([official, manual]),
  effectiveEurRate: z.strictObject({ numerator: whole, denominator: whole }),
  lines: z.array(z.strictObject({
    projectId: id, rubMinor: whole, rates: z.array(z.strictObject({ rate, seconds: z.int().positive() })),
    worklogs: z.array(calendarEntry),
  })),
  compensations: z.array(compensation),
  servicesRubMinor: whole, servicesEurMinor: whole, compensationEurMinor: whole, totalEurMinor: whole,
});
const directCalculation = z.strictObject({
  kind: z.literal("calculated_direct"), month, contractId: id, versionId: id, currency: settlement.shape.currency,
  lines: z.array(convertedCalculation.shape.lines.element.omit({ rubMinor: true }).extend({ minor: whole })),
  compensations: z.array(compensation),
  servicesMinor: whole, compensationMinor: whole, totalMinor: whole,
});
export const calculation = z.discriminatedUnion("kind", [convertedCalculation, directCalculation]);
export const saved = versionKey.extend({
  calculation, digest: z.hash("sha256"), closedBy: id, closedAt: z.iso.datetime(), confirmationId: z.uuid().nullable(),
});
export const file = z.strictObject({ contentBase64: z.base64(), sha256: z.hash("sha256") });
const importedKey = z.strictObject({
  archive: id, year: z.int().min(2000).max(9999), number: z.int().min(1).max(999999),
});
const importedInvoice = importedKey.extend({
  period: month, currency: z.enum(["EUR", "RUB", "USD", "GBP", "CHF"]), minor: positiveAmount, sha256: z.hash("sha256"),
});
export type ImportedInvoice = z.infer<typeof importedInvoice>;

export const billingSchemas = {
  "billing.preview": {
    input: selection,
    output: z.strictObject({ calculation, digest: z.hash("sha256"), savedVersion: z.int().nonnegative(), changed: z.boolean() }),
  },
  "billing.overview": { input: key, output: z.strictObject({
    seconds: z.int().nonnegative(), servicesRubMinor: whole.nullable(),
    services: z.strictObject({ currency: settlement.shape.currency, minor: whole }).nullable().optional(),
    compensationEurMinor: whole.nullable(), compensationNeedsConversion: z.boolean(),
  }) },
  "billing.close": { input: closeInput, output: saved },
  "billing.latest": { input: key, output: saved.nullable() },
  "billing.version": { input: versionKey, output: saved },
  "billing.confirmRates": {
    input: key.extend({ snapshot: manualInput }),
    output: z.strictObject({ id: z.uuid(), snapshot: manual }),
  },
  "billing.preparePdf": { input: versionKey, output: file },
  "billing.attach": { input: upload, output: document },
  "billing.documents": { input: versionKey, output: z.array(document) },
  "billing.file": { input: documentKey, output: file },
  "billing.importedList": { input: z.strictObject({ contractId: id.optional() }), output: z.array(importedInvoice) },
  "billing.importedFile": { input: importedKey.extend({ contractId: id.optional() }), output: file },
} as const;
