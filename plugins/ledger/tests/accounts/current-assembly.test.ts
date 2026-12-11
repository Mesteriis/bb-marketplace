// Review of 6fd32df9: the one assembly (`adapters/bb/accounts/current.ts`) tells the core which accounts are cash
// wallets — «Банковские счета» and the money calculations get «кошелёк = пересчёт» from the same place.
import assert from "node:assert/strict";
import { test } from "node:test";
import { openAccountBalances } from "../../src/adapters/bb/accounts/current.ts";
import type { AccountView } from "../../src/core/accounts/model.ts";

const view = (id: string, kind: "current" | "cash") =>
  ({ id, title: id, country: "RU", kind, purpose: "personal", currencies: ["RUB"], archived: false }) as unknown as AccountView;
const stored = [{ account: "w", currency: "RUB", product: "cash", on: "2026-12-04", minor: "3000000" },
  { account: "r", currency: "RUB", product: "", on: "2026-12-10", minor: "1215401" }];

test("сборка: кошелёк с привязанным ZenMoney 29 000,00 ₽ — только пересчёт 30 000,00 ₽, в текущих остатках его нет", () => {
  const balances = openAccountBalances({ store: { views: () => [view("r", "current"), view("w", "cash")], balances: () => stored },
    zenmoney: () => ({ operations: [], zenmoney: [{ account: "w", currency: "RUB", minor: "2900000" }], syncedAt: "2026-12-11T09:30:00.000Z", only: [], created: [] }) });
  assert.deepEqual(balances.rows().map(row => [row.account, row.product, row.minor]), [["w", "cash", "3000000"], ["r", "", "1215401"]]);
  assert.deepEqual([...balances.assemble().current.keys()], ["r\u0000RUB"]);
});
