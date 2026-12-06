// The family budget RPC and the cash wallets' part of `accounts.*`; `bb` is already scoped to the owner's archive right.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { cashRpcSchemas } from "../../../core/accounts/cash-contract.ts";
import { AccountError } from "../../../core/accounts/model.ts";
import { budgetRpcSchemas, type TaxLinkInput } from "../../../core/budget/contract.ts";
import { TaxLinkError } from "../taxes/links.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { Cash } from "../accounts/cash.ts";
import { BudgetError, type Budget } from "./service.ts";

/** The owner's word on what paid a tax obligation (`budget.taxLink`, `budget.taxUnlink`). */
export type TaxWord = {
  link(actor: Actor, input: TaxLinkInput): Promise<{ changed: boolean }>;
  unlink(actor: Actor, obligation: string): Promise<{ changed: boolean }>;
};

export function registerBudget(bb: BbPluginApi, deps: { budget: Budget; cash: Cash; taxWord: TaxWord; resolveActor: () => Actor }) {
  const { budget, cash, resolveActor } = deps;
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof BudgetError || error instanceof AccountError || error instanceof TaxLinkError) {
        throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      }
      throw error;
    }
  }
  bb.rpc.register(defineRpcContract(budgetRpcSchemas), {
    "budget.month": ({ month }) => run(() => budget.month(month)),
    "budget.card": ({ month }) => run(() => budget.card(month)),
    "budget.proposeLimits": ({ month, region }) => run(() => budget.proposeLimits(month, region)),
    "budget.saveLimits": input => run(actor => budget.saveLimits(actor, input)),
    "budget.limitHistory": ({ region, category }) => run(() => budget.limitHistory(region, category)),
    "budget.setMandatory": ({ subscriptionId, mandatory }) => run(actor => budget.setMandatory(actor, subscriptionId, mandatory)),
    "budget.taxLink": input => run(actor => deps.taxWord.link(actor, input)),
    "budget.taxUnlink": ({ obligation }) => run(actor => deps.taxWord.unlink(actor, obligation)),
  });
  bb.rpc.register(defineRpcContract(cashRpcSchemas), {
    "accounts.cashSuggestions": range => run(() => cash.suggestions(range)),
    "accounts.previewCashBatch": input => run(() => cash.previewBatch(input)),
    "accounts.confirmCashBatch": input => run(actor => cash.confirmBatch(actor, input)),
    "accounts.addCashSource": input => run(actor => cash.addSource(actor, input)),
    "accounts.confirmCash": ({ operation, wallet, recount }) => run(actor => cash.confirm(actor, operation, wallet, recount)),
    "accounts.dismissCash": ({ operation }) => run(actor => cash.dismiss(actor, operation)),
    "accounts.previewCashCount": ({ wallet, on, minor }) => run(() => cash.preview(wallet, on, minor)),
    "accounts.applyCashCount": input => run(actor => cash.apply(actor, input)),
    "accounts.cashCounts": ({ wallet }) => run(() => cash.counts(wallet)),
    "accounts.cashCountHistory": ({ wallet }) => run(() => cash.history(wallet)),
  });
}
