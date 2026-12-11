// The owner's accounts RPC; `bb` is already scoped to the owner's archive right.
import { defineRpcContract, experimental_PluginRpcRefusal, type BbPluginApi } from "@get-bb/plugin-sdk";
import { balanceSummary } from "../../../core/accounts/balances.ts";
import { currentBalances } from "../../../core/accounts/current.ts";
import type { AccountView } from "../../../core/accounts/model.ts";
import type { ZenmoneyBalanceFacts } from "../zenmoney/balances.ts";
import { accountsRpcSchemas } from "../../../core/accounts/contract.ts";
import { AccountError, type AccountInput } from "../../../core/accounts/model.ts";
import { ReconciliationError } from "../../../core/reconciliation/payment.ts";
import type { Actor } from "../../../core/registry/model.ts";
import type { OperationKey } from "../../../core/reconciliation/csv.ts";
import type { ImportDatabase } from "../import.ts";
import type { createAccountImport } from "./import.ts";
import type { AccountStore } from "./store.ts";
import type { openTransfers } from "./transfers.ts";

const pageSize = 200;

export function registerAccounts(bb: BbPluginApi, deps: {
  db: ImportDatabase; store: AccountStore; imports: ReturnType<typeof createAccountImport>;
  transfers: ReturnType<typeof openTransfers>; resolveActor: () => Actor;
  /** Small slice 16.2: the sides «обмен» by the owner's labels, asked only for a pair the database alone does not hold. */
  exchange?(): Promise<(key: OperationKey) => boolean>;
  /** After an import has committed: the new operations' labels and accounts follow it (small slice 12), not a read. */
  stored?(): void;
  /** What ZenMoney adds to the current balance (owner's decision of 11.12.2026); reads only. */
  zenmoney?(accounts: readonly AccountView[]): ZenmoneyBalanceFacts;
}) {
  const { db, store, imports, transfers, resolveActor } = deps;
  async function run<T>(action: (actor: Actor) => T | Promise<T>) {
    const actor = resolveActor();
    try {
      return await action(actor);
    } catch (error) {
      if (error instanceof AccountError) throw new experimental_PluginRpcRefusal({ code: error.code, message: error.message });
      if (error instanceof ReconciliationError) throw new experimental_PluginRpcRefusal({ code: "invalid", message: error.message });
      throw error;
    }
  }
  const settlementsOf = (id: string) => db.prepare(`SELECT json_extract(body, '$.clientId') AS clientId,
      json_extract(body, '$.contractId') AS contractId, json_extract(body, '$.contour') AS contour
    FROM ledger_registry_records WHERE kind='settlement' AND json_extract(body, '$.accountId')=? ORDER BY sequence`).all(id)
    .map(row => ({ clientId: String(row.clientId), contractId: String(row.contractId), contour: row.contour as "autonomo" | "employment" }));
  /** The current balances of open accounts by id (a cash wallet keeps its count: none). Reads only. */
  function currentOf(accounts: readonly AccountView[]) {
    const facts = deps.zenmoney?.(accounts) ?? { operations: [], zenmoney: [], syncedAt: null, only: [], created: [] };
    const all = currentBalances({ statements: store.balances(), operations: facts.operations, zenmoney: facts.zenmoney, syncedAt: facts.syncedAt });
    const of = (account: AccountView) => account.archived || account.kind === "cash" ? [] : account.currencies.flatMap(currency => {
      const row = all.get(`${account.id}\u0000${currency}`);
      return row ? [{ ...row, debtMinor: account.kind === "credit" && BigInt(row.minor) < 0n ? (-BigInt(row.minor)).toString() : null }] : [];
    });
    return { of, only: facts.only, created: facts.created };
  }
  const involves = (id: string) => (row: { from: { account: string }; to: { account: string } }) => row.from.account === id || row.to.account === id;

  bb.rpc.register(defineRpcContract(accountsRpcSchemas), {
    "accounts.list": () => run(() => {
      const problems = store.problems();
      const accounts = store.views();
      // Archived accounts (only in replaced settlement history) keep no balances.
      const current = currentOf(accounts);
      const byId = new Map(accounts.map(account => [account.id, account]));
      const balances = balanceSummary(accounts.filter(account => !account.archived), store.balances()).map(group => ({ ...group,
        accounts: group.accounts.map(row => ({ ...row, current: current.of(byId.get(row.id)!) })) }));
      return { accounts, balances, problems, zenmoneyOnly: current.only, fromZenmoney: current.created };
    }),
    "accounts.get": ({ id }) => run(async () => {
      const account = store.view(id);
      const rows = db.prepare(`SELECT account, id, date, minor, currency, description FROM ledger_bank_operations
        WHERE account=? ORDER BY date DESC, id DESC LIMIT ?`).all(id, pageSize + 1).map(row => ({
        account: String(row.account), id: String(row.id), date: String(row.date), minor: String(row.minor),
        currency: String(row.currency), description: String(row.description),
      }));
      const [own] = balanceSummary([account], store.balances().filter(row => row.account === id));
      return {
        account, balances: own?.accounts[0]?.rows ?? [], current: currentOf([account]).of(account), settlements: settlementsOf(id),
        operations: rows.slice(0, pageSize), more: rows.length > pageSize,
        transfers: (await transfers.suggestedWithReasons(deps.exchange)).filter(involves(id)), decided: transfers.decided().filter(involves(id)),
      };
    }),
    "accounts.create": input => run(actor => store.create(actor, input as Omit<AccountInput, "id">)),
    "accounts.update": input => run(actor => store.update(actor, input as AccountInput & { keepRequisites?: boolean })),
    "accounts.close": ({ id, closedOn }) => run(actor => store.close(actor, id, closedOn)),
    "accounts.reveal": ({ id, currency }) => run(actor => store.reveal(actor, id, currency)),
    "accounts.previewImport": input => run(() => imports.previewImport(input)),
    "accounts.applyImport": input => run(async () => {
      const result = await imports.applyImport(input);
      deps.stored?.();
      return result;
    }),
    "accounts.transfers": () => run(() => {
      return { suggested: transfers.suggested(), decided: transfers.decided() };
    }),
    "accounts.confirmTransfer": ({ from, to, manual }) => run(actor => {
      return transfers.confirm(actor.id, from, to, manual);
    }),
    "accounts.linkTransfer": ({ from, to }) => run(actor => {
      return transfers.confirm(actor.id, from, to, true);
    }),
    "accounts.rejectTransfer": ({ from, to }) => run(actor => {
      return transfers.reject(actor.id, from, to);
    }),
    "accounts.returnTransfer": ({ from, to }) => run(actor => transfers.returnToProposed(actor.id, from, to)),
  });
}
