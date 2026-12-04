// Which debit is the autónomo's: one rule for the deductions of the tax target and for IVA («Налоги Испании»).
import { neutralSpheres } from "../personal/label.ts";
import type { CashOperation, SubscriptionFact } from "./tax.ts";

/** A Ledger expense, an autónomo subscription, or what the owner (or his rule) marked autónomo — not the default sphere
 * of the autónomo account, which takes every coffee paid from it. `null` — not the autónomo's. */
export function autonomoReason(row: CashOperation, subscription: SubscriptionFact | undefined): "expense" | "subscription" | "business" | null {
  if (neutralSpheres.has(row.sphere)) return null;
  const marked = row.sphere === "business" && (row.source === "owner" || row.source === "rule");
  return row.expense ? "expense" : subscription?.sphere === "business" ? "subscription" : marked ? "business" : null;
}
