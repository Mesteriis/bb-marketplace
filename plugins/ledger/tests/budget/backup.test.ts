import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

// Captured with the snapshot code of e41d610a from a synthetic profile: a personal BBVA account (EUR) with a grocery
// debit of 45,00 € labelled «Продукты» and an ATM withdrawal of 100,00 €. No wallet, count or budget tables.
const atE41d610a = readFileSync(new URL("./fixtures/snapshot-e41d610a.json", import.meta.url));

async function profile(t: TestContext) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  return { call, db };
}
const budgetTables = ["ledger_cash_counts", "ledger_cash_dismissed", "ledger_budget_limits", "ledger_budget_mandatory", "ledger_budget_journal"];

test("копии e41d610a: восстанавливаются без бюджета и наличных; новая копия несёт кошелёк, сверку и лимиты; испорченный лимит отклоняется", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const source = await profile(t);
  const old = decode(atE41d610a);
  const counts = preview(source.db, old);
  assert.deepEqual([counts.ledger_bank_operations, counts.ledger_personal_labels, ...budgetTables.map(table => counts[table])], [2, 2, 0, 0, 0, 0, 0]);
  await restore(source.db, old);
  const empty = await source.call<BudgetMonthView>("budget.month", { month: "2026-11" });
  assert.deepEqual([empty.ES.categories, empty.ES.outsidePlan.rows, empty.ES.cash.wallets],
    [[], [{ category: "groceries", minor: "4500" }, { category: null, minor: "10000" }], []]);

  const [account] = (await source.call<{ accounts: { id: string }[] }>("accounts.list")).accounts;
  const wallet = await source.call<{ id: string }>("accounts.create", { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] });
  const opening = await source.call<{ token: string }>("accounts.previewCashCount", { wallet: wallet.id, on: "2026-11-01", minor: "5000" });
  await source.call("accounts.applyCashCount", { wallet: wallet.id, on: "2026-11-01", minor: "5000", confirmation: opening.token, lines: [] });
  await source.call("accounts.confirmCash", { operation: { account: account.id, id: "atm1" }, wallet: wallet.id });
  const closing = await source.call<{ token: string; spentMinor: string }>("accounts.previewCashCount", { wallet: wallet.id, on: "2026-11-30", minor: "3000" });
  assert.equal(closing.spentMinor, "12000");
  await source.call("accounts.applyCashCount", { wallet: wallet.id, on: "2026-11-30", minor: "3000", confirmation: closing.token,
    lines: [{ category: "cafe", minor: "12000" }] });
  // Review Н3: «Не наличные» only for a suggested operation, not for a grocery purchase.
  await assert.rejects(source.call("accounts.dismissCash", { operation: { account: account.id, id: "g1" } }),
    { code: "conflict", message: "Операция не предлагается как наличные." });
  await source.call("budget.saveLimits", { region: "ES", from: "2026-11", limits: [{ category: "groceries", minor: "40000" }] });
  const bytes = capture(source.db, "2026-12-04T12:00:00.000Z", 10_000_000);

  const target = await profile(t);
  const snapshot = decode(bytes);
  const next = preview(target.db, snapshot);
  assert.deepEqual(budgetTables.map(table => next[table]), [2, 0, 1, 0, 1]);
  await restore(target.db, snapshot);
  const month = await target.call<BudgetMonthView>("budget.month", { month: "2026-11" });
  assert.deepEqual(month.ES.cash.wallets.map(row => [row.minor, row.on]), [["3000", "2026-11-30"]]);
  assert.deepEqual(month.ES.categories.map(row => [row.category, row.limitMinor, row.factMinor]), [["groceries", "40000", "4500"]]);
  assert.deepEqual(month.ES.outsidePlan.rows, [{ category: "cafe", minor: "12000" }]);

  target.db.exec("UPDATE ledger_budget_limits SET minor='-5'");
  assert.throws(() => capture(target.db, "2026-12-04T12:00:00.000Z", 10_000_000), /целостность/u);
});
