// The one place an account's balance is assembled (the owner's word: «учётное ядро — один источник истины»): the stored
// statement balances, ZenMoney's operations and balances, put together by `core/accounts/current.ts`. Every screen and
// calculation takes an account's balance from here — never from `ledger_account_balances` or the statement rows itself
// (`tests/balance-source-guard.test.ts`). Reads only.
import { currentBalances, currentStatementRows, type CurrentBalance, type CurrentRow } from "../../../core/accounts/current.ts";
import type { StoredBalance } from "../../../core/accounts/balances.ts";
import type { AccountView } from "../../../core/accounts/model.ts";
import type { ZenmoneyBalanceFacts } from "../zenmoney/balances.ts";

const none: ZenmoneyBalanceFacts = { operations: [], zenmoney: [], syncedAt: null, only: [], created: [] };

export function openAccountBalances(deps: {
  store: { views(): AccountView[]; balances(): StoredBalance[] };
  /** What ZenMoney adds (`zenmoney/balances.ts`); none without ZenMoney. */
  zenmoney?(views: readonly AccountView[]): ZenmoneyBalanceFacts;
}) {
  function assemble(views: readonly AccountView[] = deps.store.views()) {
    const facts = deps.zenmoney?.(views) ?? none;
    const statements = deps.store.balances();
    const current: Map<string, CurrentBalance> = currentBalances({ statements, operations: facts.operations, zenmoney: facts.zenmoney, syncedAt: facts.syncedAt });
    return { facts, statements, current };
  }
  return {
    /** The statement rows, the current balances by `account\u0000currency` and ZenMoney's facts — for «Банковские счета». */
    assemble,
    /** The balance rows every money calculation takes: the current balance in place of the account's own statement row. */
    rows(): CurrentRow[] {
      const { statements, current } = assemble();
      return currentStatementRows(statements, current);
    },
  };
}
export type AccountBalances = ReturnType<typeof openAccountBalances>;
/** What a money calculation needs of the accounts: their views and the one source of their balances. */
export type CurrentSource = { views(): AccountView[]; currentBalances(): CurrentRow[] };
