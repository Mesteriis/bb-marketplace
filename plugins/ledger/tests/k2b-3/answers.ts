// Shared by the guard and its fixture writer: the answers of the calculations of one wide history by cash, canonical
// (random ids replaced, arrays in one order) so two runs of the same history compare byte for byte.
export const calls: [string, object][] = [["cashflow.view", {}], ["irpf.annual", { year: 2026 }], ["irpf.deductions", { year: 2026 }],
  ["spainTax.quarter", { year: 2026, quarter: 4 }], ["spainTax.quarter", { year: 2027, quarter: 1 }], ["spainTax.reconcile", { year: 2026 }],
  ["budget.month", { month: "2027-01" }], ["settlements.balances", {}], ["books.reconcile", {}], ["books.check", {}]];
const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|acct-[0-9a-f]{8}|\bU\d+\b|DEAL\/20\d\d\/(R\/)?\d+/gu;
export function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return typeof value === "string" ? value.replace(id, "ID") : value;
}
