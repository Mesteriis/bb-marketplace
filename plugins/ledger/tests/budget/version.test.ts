import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import { setup } from "../server/fixture.ts";

// Review 2, п. 5: the caches follow the data version, and a write made by another connection (a restored copy, a
// background job) is a new version too.
test("кэш: запись другим соединением видна следующему чтению бюджета и «Личных финансов»", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const { id } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const content = "id,date,amount,currency,description\na1,2026-11-10,-10.00,EUR,Synthetic shop\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  const outside = async () => (await call<BudgetMonthView>("budget.month", { month: "2026-11" })).ES.outsidePlan.minor;
  assert.equal(await outside(), "1000");
  const file = String((bb.storage.database().prepare("PRAGMA database_list").all() as { name: string; file: string }[])
    .find(row => row.name === "main")?.file);
  const other = new DatabaseSync(file);
  other.prepare("INSERT INTO ledger_bank_operations (account, id, date, minor, currency, description) VALUES (?, ?, ?, ?, ?, ?)")
    .run(id, "a2", "2026-11-11", "-2000", "EUR", "Synthetic shop two");
  other.close();
  assert.equal(await outside(), "3000");
  const { rows } = await call<{ rows: { id: string }[] }>("personal.operations");
  assert.deepEqual(rows.map(row => row.id), ["a2", "a1"]);
});
