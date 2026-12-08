// What the forecast reads beyond the budget: invoices to clients not paid in full, by the settlements register (Spain:
// EUR), and the parsed payslips (Russia). Read only; a missing table is no data.
import type { ExpectedReceipt, PayslipFigure } from "../../../core/forecast/build.ts";
import { addDays } from "../../../core/subscriptions/dates.ts";
import type { ImportDatabase } from "../import.ts";
import { payslipParser } from "../payroll/payslips.ts";
import { labelledOpenInvoices } from "../settlements/receivables.ts";
import { storedMoves } from "../settlements/register.ts";
import { advanceOf } from "../../../core/settlements/balance.ts";
import { estimateInEuro, type KnownRate } from "../../../core/forecast/foreign.ts";
import { bankRate } from "../../../core/settlements/payment.ts";
import { settlementPayment } from "../../../core/settlements/contract.ts";
import { paymentUnlinksTable, settlementPaymentsTable } from "../settlements/schema.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const dayText = (date: string) => date.split("-").reverse().join(".");
/** An invoice is expected its contract's payment term after its date: 30 days unless the registry sets another. */
export const invoiceTermDays = 30;

/**
 * Invoices to clients in `currency` with a rest in the settlements register — issued in Ledger, carried over from
 * MacTower (dated their period's last day) or manual — dated up to today: their expected day and the rest. Since K1 an
 * old invoice stays expected until it is paid (no 180-day window): a debt does not vanish with time.
 */
export function expectedInvoices(db: ImportDatabase, today: string, currency = "EUR"): ExpectedReceipt[] {
  const open = labelledOpenInvoices(db).filter(row => row.currency === currency && row.date <= today);
  if (!open.length) return [];
  // The contract's payment term, 30 days unless the registry says otherwise.
  const terms = new Map(db.prepare(`SELECT id, json_extract(body, '$.paymentTermDays') AS days FROM ledger_registry_records
    WHERE kind='contract'`).all().map(row => [String(row.id), typeof row.days === "number" ? row.days : invoiceTermDays]));
  // New money only (K1 audit): a contract's advance the client already paid covers its earliest open invoices first, as
  // the balance on «Обзор» and in the registry nets it; the forecast expects what is left.
  const advances = new Map<string, bigint>();
  const covered = [...open].sort((a, b) => a.date.localeCompare(b.date) || a.invoiceId.localeCompare(b.invoiceId)).map(row => {
    const key = JSON.stringify([row.clientId, row.contractId, row.currency]);
    if (!advances.has(key)) {
      const scope = { clientId: row.clientId, contractId: row.contractId, currency: row.currency };
      advances.set(key, advanceOf(storedMoves(db, scope), scope));
    }
    const advance = advances.get(key)!;
    const rest = BigInt(row.restMinor);
    const taken = advance < rest ? (advance > 0n ? advance : 0n) : rest;
    advances.set(key, advance - taken);
    return { ...row, restMinor: (rest - taken).toString(), afterAdvance: taken > 0n };
  }).filter(row => row.restMinor !== "0");
  return covered.map(row => {
    const due = addDays(row.date, terms.get(row.contractId) ?? invoiceTermDays);
    const number = row.number ?? row.invoiceId;
    const when = row.period ? `за ${row.period.slice(5, 7)}.${row.period.slice(0, 4)}` : `от ${dayText(row.date)}`;
    // An overdue invoice is expected now: the forecast puts it into the current month.
    const expected = due < today ? `просрочен с ${dayText(addDays(due, 1))}` : `ожидается ${dayText(due)}`;
    return { date: due, minor: row.restMinor,
      label: `Счёт № ${number} ${when}${row.afterAdvance ? " (после аванса)" : row.restMinor !== row.totalMinor ? " (остаток)" : ""}, ${expected}` };
  }).sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
}

/**
 * Ledger's last known rate of a currency: the bank's rate of the latest receipt in EUR that paid it (still linked).
 * `null` — no such receipt yet.
 */
export function lastBankRate(db: ImportDatabase, currency: string): KnownRate | null {
  if (!tableExists(db, settlementPaymentsTable)) return null;
  const unlinked = tableExists(db, paymentUnlinksTable) ? `AND NOT EXISTS (SELECT 1 FROM ${paymentUnlinksTable} u WHERE u.payment_id=p.id)` : "";
  let last: KnownRate | null = null;
  for (const row of db.prepare(`SELECT p.body FROM ${settlementPaymentsTable} p WHERE json_extract(p.body, '$.bank') IS NOT NULL
    AND json_extract(p.body, '$.currency')=? ${unlinked}`).all(currency)) {
    const payment = settlementPayment.parse(JSON.parse(String(row.body)));
    if (payment.bank && (!last || payment.date > last.on)) last = { rate: bankRate(payment.bank, payment.netMinor), on: payment.date };
  }
  return last;
}

/** Open invoices in currencies other than EUR, in EUR at the last known rate (an estimate); none without a rate. */
export function foreignExpectedInvoices(db: ImportDatabase, today: string): ExpectedReceipt[] {
  const currencies = [...new Set(labelledOpenInvoices(db).map(row => row.currency).filter(currency => currency !== "EUR"))].sort();
  return currencies.flatMap(currency => estimateInEuro(expectedInvoices(db, today, currency), currency, lastBankRate(db, currency)));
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
