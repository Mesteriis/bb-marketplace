import { staleCalculationMessages } from "../../../core/billing/contracts.ts";
import { LedgerClientError } from "../client/errors.ts";

const stale = new Set<string>(Object.values(staleCalculationMessages));

/**
 * Month close shows the server's reason for a refused calculation. Only a calculation that changed after the
 * preview keeps the generic "Ledger data changed" text, which tells the user to refresh.
 */
export function billingRefusal(error: unknown) {
  if (!(error instanceof LedgerClientError) || error.code !== "conflict" || !error.reason || stale.has(error.reason)) {
    return error;
  }
  const refusal = new LedgerClientError("conflict", undefined, error.reason);
  refusal.message = error.reason;
  return refusal;
}
