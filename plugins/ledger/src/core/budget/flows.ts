// How one labelled operation counts in the family budget: the family's own spending (personal sphere) by category, the
// autónomo's spending apart, income of any sphere. Each region in its own currency; nothing is converted.
import type { Category } from "../personal/categories.ts";
import { neutralSpheres } from "../personal/label.ts";
import type { Region } from "../personal/summary.ts";

export const budgetCurrency: Record<Region, string> = { ES: "EUR", RU: "RUB" };

export type BudgetOperation = {
  account: string; id: string; date: string; minor: string; currency: string; region: Region; sphere: string; category: string | null;
};

export type Flow =
  | { side: "spend"; category: string | null; minor: bigint }
  | { side: "autonomo"; minor: bigint }
  | { side: "income"; minor: bigint };

/** `null` — outside the budget: a transfer, «не учитывать», another currency, an operation of a mandatory payment. */
export function flowOf(row: BudgetOperation, types: ReadonlyMap<string, Category["type"]>, mandatory: ReadonlySet<string>,
  waiting?: ReadonlySet<string>): Flow | null {
  if (neutralSpheres.has(row.sphere) || row.currency !== budgetCurrency[row.region]) return null;
  // A cash deposit waiting for the owner's word («Это наличные» / «Не наличные») is neither income nor spending yet.
  if (waiting?.has(JSON.stringify([row.account, row.id]))) return null;
  const minor = BigInt(row.minor);
  const type = row.category ? types.get(row.category) : undefined;
  const side = type ?? (minor < 0n ? "expense" : "income");
  if (side === "income") return { side: "income", minor };
  if (row.sphere === "business") return { side: "autonomo", minor: -minor };
  if (row.sphere !== "personal" || mandatory.has(JSON.stringify([row.account, row.id]))) return null;
  // A refund (plus in an expense category) lowers the category.
  return { side: "spend", category: row.category, minor: -minor };
}

export function shiftMonth(month: string, by: number) {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index - 1 + by, 1)).toISOString().slice(0, 7);
}

export const daysIn = (month: string) => {
  const [year, index] = month.split("-").map(Number);
  return new Date(Date.UTC(year, index, 0)).getUTCDate();
};
