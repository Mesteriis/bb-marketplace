import { z } from "zod";
import { date, id } from "../registry/model.ts";
import { validateBankKey } from "../reconciliation/csv.ts";

const scopedId = z.string().min(1).max(256);
const money = z.string().regex(/^(0|-?[1-9][0-9]{0,29})$/);
const currency = z.string().regex(/^[A-Z]{3}$/);
const rate = z.string().regex(/^(0|[1-9][0-9]{0,19})(\.[0-9]{1,18})?$/)
  .refine(value => /[1-9]/.test(value), "El tipo de cambio debe ser positivo.");
const label = z.string().trim().min(1).max(500);
const exchangeRate = z.strictObject({ rate, date, source: label, basis: label });
const taxValue = exchangeRate.extend({ eurMinor: money });
const fileIntegrity = z.strictObject({ bytes: z.int().positive(), sha256: z.hash("sha256") });

export const quarterScope = z.object({
  projectId: scopedId, taxpayerId: id, year: z.int().min(1).max(9998), quarter: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
});

export const quarterRequest = quarterScope.extend({
  id,
  accounts: z.array(z.string().refine(value => {
    try { validateBankKey(value); return true; } catch { return false; }
  })).max(100),
  questions: z.array(z.string().trim().min(1).max(2000)).max(500),
  expenseTax: z.array(z.strictObject({ expenseId: scopedId, value: taxValue })).max(10_000).default([]),
}).strict();

export const quarterVersion = quarterScope.extend({
  id, version: z.int().positive(), issuedAt: z.iso.datetime(), issuedBy: id,
  xlsx: fileIntegrity, zip: fileIntegrity,
}).strict();

export type QuarterScope = z.infer<typeof quarterScope>;
export type QuarterRequest = z.input<typeof quarterRequest>;
export type QuarterVersion = z.infer<typeof quarterVersion>;

export function quarterWindow({ year, quarter }: QuarterScope) {
  const format = (number: number, month: number) => `${String(number).padStart(4, "0")}-${String(month).padStart(2, "0")}-01`;
  return { from: format(year, quarter * 3 - 2), until: quarter === 4 ? format(year + 1, 1) : format(year, quarter * 3 + 1) };
}

export const exportOriginal = z.strictObject({
  id: scopedId, name: z.string().min(1).max(500),
  mediaType: z.string().min(1).max(128), sha256: z.hash("sha256"), bytes: z.custom<Uint8Array>(value => value instanceof Uint8Array),
});

export const issuedInvoice = z.strictObject({
  id: scopedId, projectId: scopedId, number: label, client: label,
  documentOn: date, operationOn: date,
  currency, minor: money, taxableBaseMinor: money.nullable(), vatMinor: money.nullable(),
  tax: taxValue.nullable(), contractRate: exchangeRate.nullable(),
  originals: z.array(exportOriginal),
  /** A question to the gestoría on this document (review 2 of the K1 audit, 1: a quarter filed without a date). */
  note: z.string().trim().min(1).max(2000).optional(),
  /** Declared in the autoliquidación rectificativa of this earlier period, not in the package's quarter (review 6). */
  amends: z.strictObject({ model: z.literal("303"), year: z.int(), quarter: z.int().min(1).max(4) }).optional(),
});

export type ExportOriginal = z.infer<typeof exportOriginal>;
export type IssuedInvoice = z.infer<typeof issuedInvoice>;

/** Reads immutable issued billing versions by operation date in [from, until). Called inside the export snapshot. */
export const expectedInvoice = z.strictObject({
  id: scopedId, month: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
});

export const quarterReadiness = z.strictObject({
  ready: z.boolean(),
  invoices: z.array(z.discriminatedUnion("status", [
    expectedInvoice.extend({ status: z.literal("expected") }),
    z.strictObject({ status: z.literal("issued"), id: scopedId, number: label, issuedOn: date }),
  ])),
});

export const quarterRpcSchemas = {
  "export.issueQuarter": { input: quarterRequest, output: quarterVersion },
  "export.listQuarters": { input: quarterScope, output: z.array(quarterVersion) },
  "export.quarterReadiness": { input: quarterScope, output: quarterReadiness },
  "export.archiveQuarter": { input: z.strictObject({ id }), output: quarterVersion },
  "export.listArchivedQuarters": { input: z.strictObject({}), output: z.array(quarterVersion) },
  "export.readQuarter": {
    input: z.strictObject({ id, format: z.enum(["xlsx", "zip"]) }),
    output: z.strictObject({ metadata: quarterVersion, contentBase64: z.base64() }).nullable(),
  },
} as const;

export interface BillingExportPort {
  readExpected(query: { projectId: string; from: string; until: string }): Iterable<z.infer<typeof expectedInvoice>>;
  readIssued(query: { projectId: string; from: string; until: string }): Iterable<IssuedInvoice>;
  /** The package against the IVA register (K1 audit): a text explaining the difference, or null when they agree. */
  check?(query: { projectId: string; from: string; until: string }): string | null;
}
