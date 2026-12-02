import { z } from "zod";
import { documentKey } from "../billing/contracts.ts";

export function reconciliationInvoiceNumber(value: string) {
  return /^[1-9][0-9]{0,5}$/.test(value) ? Number(value) : value;
}

export const reconciliationInvoiceKey = z.strictObject({
  archive: z.string().regex(/^[^\x00-\x1f\x7f]{1,256}$/u).refine(value => value.trim() === value),
  year: z.int().min(0).max(9999),
  number: z.union([z.int().min(1).max(999999),
    z.string().trim().min(1).max(2000).transform(reconciliationInvoiceNumber)]),
});
export const issuedInvoiceSource = documentKey.extend({ sha256: z.hash("sha256") });
export type InvoiceKey = z.output<typeof reconciliationInvoiceKey>;
export type IssuedInvoiceSource = z.output<typeof issuedInvoiceSource>;
