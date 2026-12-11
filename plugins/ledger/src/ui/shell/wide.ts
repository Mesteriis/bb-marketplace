import type { LedgerSection } from "./sections.ts";

/**
 * The sections laid out for the whole width of the pane (the wide dashboard, the owner's word of 11.12.2026). A
 * section joins with the slice that lays it out; the others keep the readable column of `--ledger-page-width`.
 */
export const wideSections: ReadonlySet<LedgerSection> = new Set<LedgerSection>([
  "overview", "forecast", "budget", "cashflow", "invoices", "month", "clients", "contracts", "expenses", "close"]);

export function isWide(section: LedgerSection): boolean {
  return wideSections.has(section);
}
