import { reconciliationInvoiceKey } from "../../../core/reconciliation/invoice.ts";
import { z } from "zod";
import { archiveRecord } from "../../../core/tax-archive/model.ts";
import { settlement } from "../../../core/registry/model.ts";

export const reportingSchema = z.strictObject({
  periods: z.array(archiveRecord), accounts: z.array(z.string()),
  invoices: reconciliationInvoiceKey.array(),
  invoiceConflicts: reconciliationInvoiceKey.array(),
  taxDates: z.array(z.strictObject({ taxpayerId: z.string(), on: z.iso.date() })),
  settlement: settlement.nullable(),
  insights: z.array(z.strictObject({
    currency: settlement.shape.currency,
    periods: z.array(z.strictObject({ id: z.string(), label: z.string(),
      receivedMinor: z.string().regex(/^-?\d+$/).nullable(), spentMinor: z.string().regex(/^-?\d+$/).nullable() })),
    payments: z.strictObject({ periodLabel: z.string(),
      paid: z.int().nonnegative(), partial: z.int().nonnegative(), unpaid: z.int().nonnegative() }).nullable(),
  })),
});
