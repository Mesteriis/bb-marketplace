import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { openAccountStore } from "../../src/adapters/bb/accounts/store.ts";
import { setup } from "../server/fixture.ts";

// Captured once with the snapshot code of 64effd78 from a synthetic profile: a business with an IBAN, an autónomo
// settlement «BBVA autónomo» with an accounted receipt, and an operation of the legacy pool.
const oldSnapshot = readFileSync(new URL("./fixtures/snapshot-64effd78.json", import.meta.url));

async function profile(t: TestContext) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input });
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  return { call, db };
}

const summary = (accounts: Record<string, unknown>[]) =>
  accounts.map(({ id, bank, origin, mask, complete, currencies }) => ({ id, bank, origin, mask, complete, currencies }));

test("резервная копия: снимок 64effd78 восстанавливается, счета появляются миграцией", async t => {
  const target = await profile(t);
  const snapshot = decode(oldSnapshot);
  assert.equal(preview(target.db, snapshot).ledger_owner_accounts, 0);
  await restore(target.db, snapshot);
  const { accounts } = await target.call("accounts.list") as { accounts: Record<string, unknown>[] };
  assert.deepEqual(summary(accounts), [
    { id: "BBVA autónomo", bank: "BBVA", origin: "migrated", mask: "•• 1332", complete: true, currencies: ["EUR"] },
    { id: "legacy-pool", bank: "legacy-pool", origin: "migrated", mask: null, complete: false, currencies: ["EUR"] },
  ]);
  assert.deepEqual(target.db.prepare("SELECT account, id FROM ledger_bank_non_invoice").all(), [{ account: "BBVA autónomo", id: "in-nov" }]);
});

test("резервная копия: полный новый снимок со счетами, остатками и переводами восстанавливается", async t => {
  const source = await profile(t);
  const account = await source.call("accounts.create", {
    bank: "Revolut", holder: "Synthetic Holder", country: "LT", purpose: "personal", kind: "current", currencies: ["EUR"],
    requisites: { scheme: "sepa", iban: "LT43325000012345678901", bic: "REVOLT21" },
  }) as { id: string };
  const csv = ["Тип,Продукт,Дата начала,Дата выполнения,Описание,Сумма,Комиссия,Валюта,State,Остаток средств",
    "Пополнение,Текущий,2026-08-01 09:00:00,2026-08-01 09:00:05,Пополнение,100.00,0.00,EUR,ВЫПОЛНЕНО,100.00"].join("\n");
  const input = { id: account.id, format: "revolut-csv", content: csv };
  const planned = await source.call("accounts.previewImport", input) as { token: string };
  await source.call("accounts.applyImport", { ...input, confirmation: planned.token });
  source.db.exec("INSERT INTO ledger_bank_operations VALUES ('legacy-pool','out','2026-08-01','-10000','EUR','Перевод себе')");
  // An operation of the legacy pool comes from an earlier version: the start follows it into an account (small slice 12:
  // a read no longer does).
  openAccountStore(source.db).sync();
  const { suggested } = await source.call("accounts.transfers") as { suggested: { from: object; to: object }[] };
  assert.equal(suggested.length, 1);
  await source.call("accounts.confirmTransfer", { from: suggested[0].from, to: suggested[0].to });
  const bytes = capture(source.db, "2026-12-03T10:00:00.000Z", 10_000_000);

  const target = await profile(t);
  const snapshot = decode(bytes);
  assert.deepEqual([preview(target.db, snapshot).ledger_owner_accounts, preview(target.db, snapshot).ledger_account_transfers], [2, 1]);
  await restore(target.db, snapshot);
  const restored = await target.call("accounts.list") as { accounts: Record<string, unknown>[]; balances: unknown };
  assert.deepEqual(summary(restored.accounts), [
    { id: account.id, bank: "Revolut", origin: "owner", mask: "•• 8901", complete: true, currencies: ["EUR"] },
    { id: "legacy-pool", bank: "legacy-pool", origin: "migrated", mask: null, complete: false, currencies: ["EUR"] },
  ]);
  assert.deepEqual(restored.balances, [
    { country: "ES", accounts: [{ id: "legacy-pool", rows: [], current: [] }] },
    { country: "LT", accounts: [{ id: account.id, rows: [
      { currency: "EUR", product: "Текущий", on: "2026-08-01", minor: "10000", debtMinor: null }],
    // The current balance (owner's decision of 11.12.2026): no ZenMoney here — the statement's alone.
    current: [{ currency: "EUR", source: "statement", minor: "10000", statement: { on: "2026-08-01", minor: "10000" },
      after: { count: 0, minor: "0", lastOn: null, doubted: 0 }, zenmoney: null, debtMinor: null }] }] },
  ]);
  const reveal = await target.call("accounts.reveal", { id: account.id }) as { requisites: { iban: string } };
  assert.equal(reveal.requisites.iban, "LT43325000012345678901");
  assert.deepEqual((await target.call("accounts.transfers") as { decided: { state: string }[] }).decided.map(row => row.state), ["confirmed"]);
});
