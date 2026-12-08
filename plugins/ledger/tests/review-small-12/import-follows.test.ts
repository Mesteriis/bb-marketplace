// Small slice 12, review 1, finding 5: the imports follow the owner's accounts at once, through their own hooks — the
// statement of the reconciliation (`bank.applyImport`) and ZenMoney's operations. A key no write has followed yet (a row
// an earlier version left) becomes an account with the import, before any read. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "../server/fixture.ts";
import { tx } from "../zenmoney/fake.ts";
import { zenmoneyServer } from "../zenmoney/server-fixture.ts";

const zmBase = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };
type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[]; run(...args: unknown[]): unknown } };
const ids = (db: Db) => db.prepare("SELECT id FROM ledger_owner_accounts ORDER BY id").all().map(row => row.id);

test("импорт выписки через сверку: новый ключ выписки — счёт владельца сразу, без чтения", { timeout: 120_000 }, async t => {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const db = bb.storage.database() as unknown as Db;
  const statement = { token, account: "test-bank", csv: "id,date,amount,currency,description\nop,2026-10-12,59.50,EUR,Synthetic" };
  const batch = await rpc("bank.previewImport", statement) as { token: string };
  await rpc("bank.applyImport", { ...statement, confirmation: batch.token });
  // Was (before small slice 12): no account until a read followed the key.
  assert.deepEqual(ids(db), ["test-bank"]);
});

test("ZenMoney: перенос операций сводит счета — несведённый ключ прежней версии становится счётом, без чтения", { timeout: 120_000 }, async t => {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  env.db.prepare("INSERT INTO ledger_bank_operations VALUES ('legacy-pool', 'old', '2026-01-15', '-10000', 'EUR', 'Перевод себе')").run();
  const before = ids(env.db as unknown as Db);
  assert.equal(before.includes("legacy-pool"), false);
  env.zm.transaction({ ...zmBase, id: tx("1"), date: "2026-11-03", outcome: 3.5, payee: "Mercadona" });
  await env.call("zenmoney.sync");
  assert.deepEqual(ids(env.db as unknown as Db), [...before, "legacy-pool"].sort());
});
