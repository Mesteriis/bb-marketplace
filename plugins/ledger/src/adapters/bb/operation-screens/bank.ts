import { bankRpcContract } from "../composition/bank-contract.ts";
import type { AccountingSelection } from "../reconciliation/accounting.ts";
import type { BankOperation } from "../../../core/reconciliation/csv.ts";
import type { InvoiceKey } from "../../../core/reconciliation/payment.ts";
import type { BankReconciliationProps, Rows } from "../../../ui/expense-reconciliation/index.ts";
import { LedgerClientError } from "../client/errors.ts";
import type { OperationCall } from "./session.ts";

type Method = keyof typeof bankRpcContract;

async function bankCall<M extends Method>(call: OperationCall, method: M, input: object) {
  const shape = bankRpcContract[method].output;
  const parsed = shape.safeParse(await call("archive", method, input));
  if (!parsed.success) throw new LedgerClientError("invalid_response");
  return parsed.data as (typeof bankRpcContract)[M]["output"]["_output"];
}

const key = ({ archive, year, number }: InvoiceKey) => ({ archive, year, number });

export function createBankActions(
  call: OperationCall,
  accounts: readonly string[],
  invoices: readonly InvoiceKey[],
  setOperations: (rows: Rows<BankOperation>) => void,
  context?: AccountingSelection,
): Omit<BankReconciliationProps, "invoices" | "operations" | "accounts" | "month"> {
  let load = 0;
  function accountAllowed(account: string) {
    if (!accounts.includes(account)) throw new LedgerClientError("forbidden");
  }
  function invoiceAllowed(invoice: InvoiceKey) {
    if (!invoices.some(row => row.archive === invoice.archive && row.year === invoice.year && row.number === invoice.number)) {
      throw new LedgerClientError("forbidden");
    }
  }
  function sameScope(selection?: AccountingSelection) {
    return selection?.clientId === context?.clientId && selection?.contractId === context?.contractId;
  }
  function checkProposal(result: (typeof bankRpcContract)["bank.propose"]["output"]["_output"],
    operation: { account: string; id: string }, invoice: InvoiceKey) {
    if (!sameScope(result.selection) || result.operation.account !== operation.account || result.operation.id !== operation.id ||
      result.invoice.archive !== invoice.archive || result.invoice.year !== invoice.year || result.invoice.number !== invoice.number) {
      throw new LedgerClientError("invalid_response");
    }
  }
  async function refreshOperations(account: string) {
    accountAllowed(account);
    const current = ++load;
    setOperations({ status: "loading" });
    try {
      const rows = await bankCall(call, "bank.unmatched", { account, ...context });
      if (rows.some(row => row.account !== account)) throw new LedgerClientError("invalid_response");
      if (current === load) setOperations({ status: "ready", rows });
      return rows;
    } catch (error) {
      if (current === load) setOperations({ status: "error", message: "Не удалось обновить операции счёта." });
      throw error;
    }
  }

  return {
    async loadOperations(account) { await refreshOperations(account); },
    async previewImport(account, csv) {
      accountAllowed(account);
      return bankCall(call, "bank.previewImport", { account, csv, ...context });
    },
    async applyImport(account, csv, confirmation) {
      accountAllowed(account);
      const result = await bankCall(call, "bank.applyImport", { account, csv, confirmation, ...context });
      await refreshOperations(account);
      return result;
    },
    async propose(operation, invoice, feeMinor) {
      accountAllowed(operation.account);
      invoiceAllowed(invoice);
      const result = await bankCall(call, "bank.propose", { operation, invoice: key(invoice), feeMinor, ...context });
      checkProposal(result, operation, invoice);
      return result;
    },
    async accountNonInvoice(operation, reason) {
      accountAllowed(operation.account);
      const result = await bankCall(call, "bank.accountNonInvoice", { operation, reason, ...context });
      if (result.operation.id !== operation.id || result.operation.account !== operation.account ||
        result.reason !== reason || !sameScope(result.selection)) throw new LedgerClientError("invalid_response");
      await refreshOperations(operation.account);
    },
    async confirm(operation, invoice, feeMinor, confirmation, reason) {
      accountAllowed(operation.account);
      invoiceAllowed(invoice);
      const result = await bankCall(call, "bank.confirm", { operation, invoice: key(invoice), feeMinor, confirmation, reason, ...context });
      checkProposal(result, operation, invoice);
      if (result.reason !== reason) throw new LedgerClientError("invalid_response");
      const remaining = await refreshOperations(operation.account);
      if (remaining.some(row => row.account === operation.account && row.id === operation.id)) {
        throw new LedgerClientError("invalid_response");
      }
      return result;
    },
  };
}

export function loadInvoiceChoices(call: OperationCall, invoices: readonly InvoiceKey[], context?: AccountingSelection) {
  return Promise.all(invoices.map(async invoice => {
    const { currency, totalMinor } = await bankCall(call, "bank.balance", { ...key(invoice), ...context });
    return { ...key(invoice), currency, minor: totalMinor, label: `№ ${invoice.number} · ${invoice.year} · ${invoice.archive}` };
  }));
}
