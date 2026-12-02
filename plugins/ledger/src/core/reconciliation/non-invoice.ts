import { z } from "zod";
import { id, settlementForContract } from "../registry/model.ts";
import { validateBankKey } from "./csv.ts";

const operationKey = z.string().refine(value => {
  try {
    validateBankKey(value);
    return true;
  } catch {
    return false;
  }
});

export const nonInvoiceReason = z.string().trim().min(1).max(500);
export const nonInvoiceReceipt = z.strictObject({
  operation: z.strictObject({ account: operationKey, id: operationKey }),
  reason: nonInvoiceReason,
  author: id,
  recordedAt: z.iso.datetime(),
  selection: settlementForContract.optional(),
});
export type NonInvoiceReceipt = z.infer<typeof nonInvoiceReceipt>;
