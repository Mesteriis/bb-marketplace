import { experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { ReconciliationError } from "../../../core/reconciliation/payment.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { createReconciliation } from "../reconciliation/service.ts";
import { bankRpcContract } from "./bank-contract.ts";

function selection({ clientId, contractId }: { clientId?: string; contractId?: string }) {
  if (clientId === undefined && contractId === undefined) return undefined;
  if (clientId === undefined || contractId === undefined) throw new ReconciliationError("Выберите клиента и договор.");
  return { clientId, contractId };
}

export function registerBank(bb: BbPluginApi, bank: ReturnType<typeof createReconciliation>, resolveActor: () => Actor,
  /** Runs after a payment is confirmed: posts the settlements register. */
  afterConfirm?: () => void) {
  function run<T>(action: () => T) {
    try {
      return action();
    } catch (error) {
      if (!(error instanceof ReconciliationError)) throw error;
      throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.message });
    }
  }
  bb.rpc.register(bankRpcContract, {
    "bank.previewImport": ({ account, csv, ...scope }) => run(() => bank.previewImport(account, csv, selection(scope))),
    "bank.applyImport": ({ account, csv, confirmation, ...scope }) => run(() => bank.applyImport(account, csv, confirmation, selection(scope))),
    "bank.unmatched": ({ account, ...scope }) => run(() => bank.unmatched(account, selection(scope))),
    "bank.accountNonInvoice": ({ operation, reason, ...scope }) =>
      run(() => bank.accountNonInvoice(operation, reason, resolveActor().id, selection(scope))),
    "bank.balance": ({ archive, year, number, ...scope }) => run(() => bank.balance({ archive, year, number }, selection(scope))),
    "bank.propose": ({ operation, invoice, feeMinor, ...scope }) => run(() => bank.propose(operation, invoice, feeMinor, selection(scope))),
    "bank.confirm": ({ operation, invoice, feeMinor, confirmation, reason, ...scope }) =>
      run(() => {
        const receipt = bank.confirm(operation, invoice, feeMinor, confirmation, reason, selection(scope));
        afterConfirm?.();
        return receipt;
      }),
  });
}
