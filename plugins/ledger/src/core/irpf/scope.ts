// Which debit of the autónomo is an IRPF cost though not a supplier's operation for IVA: RETA (Seguridad Social) and
// bank fees and interest. Taxes, transfers and «Не учитывать» are never a cost here.
import { autonomoReason } from "../cashflow/autonomo.ts";
import type { CashOperation, SubscriptionFact } from "../cashflow/tax.ts";
import { isAeatTaxPayment } from "../personal/tax-payment.ts";
import { vatDebitReason } from "../spain-tax/scope.ts";

export function irpfOutsideVatReason(row: CashOperation, subscription: SubscriptionFact | undefined) {
  // A debit a Ledger expense stands behind stays here: the deductions keep it only when that expense is no purchase row
  // (a «tax» kind expense such as the RETA quota) — one payment, one deduction.
  if (vatDebitReason(row, subscription)) return null;
  if (row.region !== "ES" || !row.minor.startsWith("-") || row.minor === "-0") return null;
  if (row.category === "taxes" || isAeatTaxPayment(row.description)) return null;
  return autonomoReason(row, subscription);
}
