// What the forecast reads beyond the budget: invoices to clients not paid in full, by the settlements register (Spain:
// EUR), and the parsed payslips (Russia). Read only; a missing table is no data.
import type { ExpectedReceipt, PayslipFigure } from "../../../core/forecast/build.ts";
import { addDays } from "../../../core/subscriptions/dates.ts";
import type { ImportDatabase } from "../import.ts";
import { payslipParser } from "../payroll/payslips.ts";
import { labelledOpenInvoices } from "../settlements/receivables.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const dayText = (date: string) => date.split("-").reverse().join(".");
/** An invoice is expected 30 days after its date. */
export const invoiceTermDays = 30;

/**
 * Invoices to clients in `currency` with a rest in the settlements register — issued in Ledger, carried over from
 * MacTower (dated their period's last day) or manual — dated up to today: their expected day and the rest. Since K1 an
 * old invoice stays expected until it is paid (no 180-day window): a debt does not vanish with time.
 */
export function expectedInvoices(db: ImportDatabase, today: string, currency = "EUR"): ExpectedReceipt[] {
  return labelledOpenInvoices(db).filter(row => row.currency === currency && row.date <= today).map(row => {
    const due = addDays(row.date, invoiceTermDays);
    const number = row.number ?? row.invoiceId;
    const when = row.period ? `за ${row.period.slice(5, 7)}.${row.period.slice(0, 4)}` : `от ${dayText(row.date)}`;
    return { date: due, minor: row.restMinor,
      label: `Счёт № ${number} ${when}${row.restMinor !== row.totalMinor ? " (остаток)" : ""}, ожидается ${dayText(due)}` };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}

/** The parsed payslips: «к выплате» by month (the larger of two files of one month). */
export function payslipFigures(db: ImportDatabase): PayslipFigure[] {
  if (!tableExists(db, "ledger_payroll_payslips")) return [];
  const byMonth = new Map<string, bigint>();
  for (const row of db.prepare("SELECT result FROM ledger_payroll_payslips WHERE parser=?").all(payslipParser)) {
    try {
      const value = JSON.parse(String(row.result)) as { month?: unknown; payableMinor?: unknown } | null;
      if (!value || typeof value.month !== "string" || !/^\d{4}-\d{2}$/u.test(value.month) || typeof value.payableMinor !== "string"
        || !/^\d+$/u.test(value.payableMinor)) continue;
      const minor = BigInt(value.payableMinor);
      if (minor > (byMonth.get(value.month) ?? -1n)) byMonth.set(value.month, minor);
    } catch {
      continue;
    }
  }
  return [...byMonth].sort(([a], [b]) => a.localeCompare(b)).map(([month, minor]) => ({ month, payableMinor: minor.toString() }));
}
