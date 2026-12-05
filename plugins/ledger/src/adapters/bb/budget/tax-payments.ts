// What may have paid a tax, read the same way for the budget and «Обзор»: the AEAT archive's payments and the bank's
// «Pago de impuestos» not already taken by model 130 of the tax target. `settleTaxes` ties them to deadlines by one rule.
import type { TaxTarget } from "../../../core/cashflow/contract.ts";
import type { CashflowInput } from "../../../core/cashflow/view.ts";
import { isAeatTaxPayment } from "../../../core/personal/tax-payment.ts";

export function taxPayments(input: CashflowInput, target: TaxTarget) {
  // Bank tax payments the 130 of the target already took (by account and operation) are not offered to 303 and 100.
  const taken = new Set(target.sources.payments.rows.filter(row => row.kind !== "other").map(row => row.id));
  const bank = input.operations.filter(row => row.region === "ES" && row.currency === "EUR" && row.minor.startsWith("-")
    && row.sphere !== "excluded" && row.sphere !== "exchange" && isAeatTaxPayment(row.description) && !taken.has(`${row.account}:${row.id}`))
    .map(row => ({ date: row.date, minor: row.minor.slice(1) })).sort((a, b) => a.date.localeCompare(b.date));
  const archive = input.archivePayments.map(row => ({ model: row.model, year: row.year, quarter: row.quarter, paidOn: row.paidOn, minor: row.minor }));
  return { bank, archive };
}
