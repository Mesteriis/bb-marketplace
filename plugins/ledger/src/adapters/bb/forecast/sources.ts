// What the forecast reads beyond the budget: invoices to clients issued in Ledger and not paid in full (Spain), and the
// parsed payslips (Russia). Read only; a missing table is no data.
import { calculationTotal } from "../../../core/billing/calculation.ts";
import type { ExpectedReceipt, PayslipFigure } from "../../../core/forecast/build.ts";
import { addDays } from "../../../core/subscriptions/dates.ts";
import type { ImportDatabase } from "../import.ts";
import { payslipParser } from "../payroll/payslips.ts";

const tableExists = (db: ImportDatabase, name: string) =>
  Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name=?").get(name));
const dayText = (date: string) => date.split("-").reverse().join(".");
/** An invoice is expected 30 days after it is issued; older than 180 days it is not expected any more. */
export const invoiceTermDays = 30;
export const invoiceHorizonDays = 180;

type Billing = { version(key: { contractId: string; month: string; version: number }): { calculation: Parameters<typeof calculationTotal>[0] } | null | undefined };

/** Invoices to clients in EUR issued in Ledger with an unpaid rest: their expected day and the rest. */
export function expectedInvoices(db: ImportDatabase, billing: Billing, today: string): ExpectedReceipt[] {
  if (!tableExists(db, "ledger_billing_documents")) return [];
  const since = addDays(today, -invoiceHorizonDays);
  const paid = tableExists(db, "ledger_bank_payments") ? db.prepare(`SELECT net_minor, fee_minor FROM ledger_bank_payments
    WHERE json_extract(receipt, '$.issued.contractId')=? AND json_extract(receipt, '$.issued.month')=? AND json_extract(receipt, '$.issued.version')=?`) : null;
  const seen = new Set<string>();
  const result: ExpectedReceipt[] = [];
  for (const row of db.prepare(`SELECT contract_id, month, version, body FROM ledger_billing_documents
    WHERE json_extract(body, '$.kind')='issued' ORDER BY contract_id, month, version, revision DESC`).all()) {
    const key = { contractId: String(row.contract_id), month: String(row.month), version: Number(row.version) };
    const id = JSON.stringify(key);
    if (seen.has(id)) continue;
    seen.add(id);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(String(row.body)) as Record<string, unknown>;
    } catch {
      continue;
    }
    const issuedOn = typeof body.issuedOn === "string" ? body.issuedOn : null;
    if (!issuedOn || issuedOn < since || issuedOn > today) continue;
    let total: ReturnType<typeof calculationTotal> | null = null;
    try {
      const saved = billing.version(key);
      total = saved ? calculationTotal(saved.calculation) : null;
    } catch {
      total = null;
    }
    if (!total || total.currency !== "EUR") continue;
    const received = (paid?.all(key.contractId, key.month, key.version) ?? [])
      .reduce((sum, item) => sum + BigInt(String(item.net_minor)) + BigInt(String(item.fee_minor)), 0n);
    const rest = BigInt(total.minor) - received;
    if (rest <= 0n) continue;
    const due = addDays(issuedOn, invoiceTermDays);
    const number = typeof body.number === "string" && body.number.trim() ? body.number.trim() : key.month;
    result.push({ date: due, minor: rest.toString(),
      label: `Счёт № ${number} за ${key.month.slice(5, 7)}.${key.month.slice(0, 4)}${received ? " (остаток)" : ""}, ожидается ${dayText(due)}` });
  }
  return result.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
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
