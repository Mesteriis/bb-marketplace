// Which debit of the autónomo is a supplier's operation for IVA. Out of IVA: Seguridad Social (RETA), taxes, transfers
// between own accounts, bank fees and interest (exempt, LIVA art. 20.Uno.18º: no IVA to deduct), refunds, «Не учитывать».
import { autonomoReason } from "../cashflow/autonomo.ts";
import type { CashOperation, SubscriptionFact } from "../cashflow/tax.ts";
import { isAeatTaxPayment } from "../personal/tax-payment.ts";

/** Categories of «Личные финансы» that are never a supplier's operation. */
const outsideCategories: ReadonlySet<string> = new Set(["taxes", "social-security", "bank-fees"]);
/** The RETA quota, even before the owner labels it. */
const socialSecurity = /seguridad\s+social|\btgss\b|cuota\s+(de\s+)?aut[oó]nomos?/iu;

export function vatDebitReason(row: CashOperation, subscription: SubscriptionFact | undefined) {
  if (row.region !== "ES" || !row.minor.startsWith("-") || row.minor === "-0") return null;
  if (row.category !== null && outsideCategories.has(row.category)) return null;
  if (isAeatTaxPayment(row.description) || socialSecurity.test(row.description)) return null;
  return autonomoReason(row, subscription);
}

/** Ledger expense kinds that are not a supplier's invoice (a tax paid). */
export const outsideExpenseKinds: ReadonlySet<string> = new Set(["tax"]);
