import { issuedInvoiceSource, reconciliationInvoiceKey } from "../../../core/reconciliation/invoice.ts";
import { legacyTerms } from "../../../core/settlements/contract.ts";
import { nonInvoiceReceipt } from "../../../core/reconciliation/non-invoice.ts";
import { settlementForContract } from "../../../core/registry/model.ts";
import { z } from "zod";
import { validateBankKey } from "../../../core/reconciliation/csv.ts";
import { paymentFor, paymentReason, reconciliationReasons, type Payment } from "../../../core/reconciliation/payment.ts";
import type { ImportDatabase } from "../import.ts";
import { importedInvoice, resolvedIssuedInvoice } from "../reconciliation/invoices.ts";
import { sha256 } from "../mactower-snapshot.ts";
import { parseJson, requireIntegrity } from "./integrity.ts";

const key = z.string().refine(value => {
  try {
    validateBankKey(value);
    return true;
  } catch {
    return false;
  }
});
const minor = z.string().regex(/^(0|[1-9][0-9]{0,20})$/);
const balanceMinor = z.string().regex(/^(0|[1-9][0-9]{0,29})$/);
const currency = z.enum(["EUR", "RUB", "USD", "GBP", "CHF"]);
const operation = z.strictObject({
  account: key, id: key, date: z.iso.date(), minor, currency, description: z.string().max(4096),
});
const receiptSchema = z.strictObject({
  operation,
  invoice: reconciliationInvoiceKey,
  payment: z.strictObject({ netMinor: minor, feeMinor: minor }),
  balance: z.strictObject({ currency, totalMinor: balanceMinor, paidMinor: balanceMinor, netMinor: balanceMinor,
    feeMinor: balanceMinor, remainingMinor: balanceMinor }),
  token: z.hash("sha256"),
  reason: z.enum(reconciliationReasons).nullable().optional(),
  selection: settlementForContract.optional(),
  issued: issuedInvoiceSource.optional(),
});

function settlementHistory(db: ImportDatabase, autonomousOnly = false) {
  // A client may also pay into an account the owner added (not a settlement key): the contract's currency still holds.
  const owned = Boolean(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_owner_accounts'").get());
  const statement = db.prepare(`SELECT 1 FROM main.ledger_registry_journal
    WHERE kind='settlement' AND json_extract(after_body, '$.clientId')=?
    AND json_extract(after_body, '$.contractId')=? AND (json_extract(after_body, '$.accountId')=?
      ${owned ? "OR EXISTS (SELECT 1 FROM main.ledger_owner_accounts a WHERE a.id=? AND a.origin='owner')" : ""})
    AND json_extract(after_body, '$.currency')=?
    ${autonomousOnly ? "AND json_extract(after_body, '$.contour')='autonomo'" : ""} LIMIT 1`);
  return {
    get: (clientId: string, contractId: string, account: string, currency: string) =>
      statement.get(clientId, contractId, account, ...(owned ? [account] : []), currency),
  };
}

export function verifyConfirmedPayments(db: ImportDatabase) {
  // confirm inserts exactly once. Capture preserves rowid order and restore inserts in that order.
  const paidByInvoice = new Map<string, Payment>();
  const hasSettlement = settlementHistory(db);
  const hasAutonomo = settlementHistory(db, true);
  const zeroPayment = { netMinor: "0", feeMinor: "0" };
  const terms = new Map(db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='ledger_legacy_payment_terms'").get()
    ? db.prepare("SELECT account, id, body FROM main.ledger_legacy_payment_terms").all().map(row => {
      const parsed = legacyTerms.safeParse(parseJson(row.body));
      requireIntegrity(parsed.success);
      return [`${String(row.account)}\u0000${String(row.id)}`, parsed.data] as const;
    }) : []);
  const rows = db.prepare(`SELECT p.*, o.date, o.minor AS bank_minor, o.currency AS bank_currency, o.description
    FROM main.ledger_bank_payments p
    LEFT JOIN main.ledger_bank_operations o ON o.account=p.account AND o.id=p.id
    ORDER BY p.rowid`).all();
  for (const row of rows) {
    const parsed = receiptSchema.safeParse(parseJson(row.receipt));
    requireIntegrity(parsed.success);
    const { operation, invoice, payment, balance, token, reason, selection, issued } = parsed.data;
    const original = issued ? resolvedIssuedInvoice(db, invoice, issued) : importedInvoice(db, invoice);
    requireIntegrity(original);
    requireIntegrity(operation.account === row.account && operation.id === row.id && operation.date === row.date &&
      operation.minor === row.bank_minor && operation.currency === row.bank_currency && operation.description === row.description &&
      invoice.archive === row.archive && invoice.year === row.year && invoice.number === row.number &&
      payment.netMinor === row.net_minor && payment.netMinor === operation.minor && BigInt(payment.netMinor) > 0n &&
      payment.feeMinor === row.fee_minor && token === row.token &&
      balance.currency === original.currency && balance.currency === operation.currency);
    const split = terms.get(`${String(row.account)}\u0000${String(row.id)}`);
    // After K1 the amount is the register's: the calculation's total and, for a Spanish client, its IVA.
    requireIntegrity(split ? BigInt(balance.totalMinor) >= BigInt(original.minor) : balance.totalMinor === original.minor);
    if (issued) {
      requireIntegrity(selection && issued.contractId === selection.contractId &&
        hasAutonomo.get(selection.clientId, selection.contractId, operation.account, operation.currency));
    }
    if (selection) {
      requireIntegrity(Boolean(hasSettlement.get(selection.clientId, selection.contractId, operation.account, operation.currency)));
    }
    const invoiceKey = JSON.stringify([invoice.archive, invoice.year, invoice.number]);
    if (split) {
      // Linked after K1: the rest came from the settlements register and the receipt above it became an advance.
      const covered = BigInt(payment.netMinor) + BigInt(payment.feeMinor);
      const remaining = BigInt(split.restBeforeMinor) - BigInt(split.allocatedMinor);
      requireIntegrity(BigInt(split.allocatedMinor) <= BigInt(split.restBeforeMinor) && BigInt(payment.feeMinor) <= BigInt(split.allocatedMinor)
        && BigInt(split.advanceMinor) === covered - BigInt(split.allocatedMinor) && balance.remainingMinor === remaining.toString()
        && balance.paidMinor === (BigInt(balance.totalMinor) - remaining).toString());
      paidByInvoice.set(invoiceKey, balance);
    } else {
      const previous = paidByInvoice.get(invoiceKey) ?? zeroPayment;
      const expected = paymentFor(operation, { currency: balance.currency, minor: balance.totalMinor }, [previous], payment.feeMinor);
      requireIntegrity(JSON.stringify(balance) === JSON.stringify(expected.balance));
      paidByInvoice.set(invoiceKey, expected.balance);
    }
    requireIntegrity((reason === undefined || reason === paymentReason(payment, balance)) &&
      token === sha256(JSON.stringify(["ledger-bank-payment-v1", operation, invoice.archive, invoice.year, invoice.number,
        payment, balance, ...(selection ? [selection.clientId, selection.contractId] : []),
        ...(issued ? [issued] : []),
      ])));
  }
}

export function verifyNonInvoiceReceipts(db: ImportDatabase) {
  const hasSettlement = settlementHistory(db);
  const rows = db.prepare(`SELECT ni.*, o.minor, o.currency, p.id AS payment_id
    FROM main.ledger_bank_non_invoice ni
    LEFT JOIN main.ledger_bank_operations o USING (account, id)
    LEFT JOIN main.ledger_bank_payments p USING (account, id)`).all();
  for (const row of rows) {
    const parsed = nonInvoiceReceipt.safeParse(parseJson(row.receipt));
    requireIntegrity(parsed.success);
    const { operation, selection } = parsed.data;
    requireIntegrity(operation.account === row.account && operation.id === row.id &&
      typeof row.minor === "string" && /^[1-9][0-9]{0,19}$/.test(row.minor) && row.payment_id === null);
    if (selection) {
      requireIntegrity(Boolean(hasSettlement.get(selection.clientId, selection.contractId, operation.account, String(row.currency))));
    }
  }
}
