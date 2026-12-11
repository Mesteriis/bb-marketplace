import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { fakeApp, tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

// Captured with the snapshot code of f33851d6 from a synthetic profile: a BBVA account with three statement operations,
// one labelled «Кафе и рестораны» by hand. No ZenMoney tables existed then.
const oldSnapshot = readFileSync(new URL("./fixtures/snapshot-f33851d6.json", import.meta.url));

test("копии: снимок f33851d6 восстанавливается, таблицы ZenMoney пусты, Ledger работает", async t => {
  const env = await zenmoneyServer(t, { seed: false });
  // An empty profile: the fixture's own accounts must not collide.
  for (const table of ["ledger_owner_account_journal", "ledger_owner_accounts"]) env.db.exec(`DELETE FROM ${table}`);
  const snapshot = decode(oldSnapshot);
  const counts = preview(env.db, snapshot);
  assert.deepEqual([counts.ledger_bank_operations, counts.ledger_personal_labels, counts.ledger_zenmoney_links], [3, 3, 0]);
  await restore(env.db, snapshot);
  const { rows } = await env.call<{ rows: { id: string; category: string | null; source: string }[] }>("personal.operations");
  assert.deepEqual(rows.map(row => [row.id, row.category, row.source]), [["s3", null, "default"], ["s2", "cafe", "owner"], ["s1", null, "default"]]);
  const view = await env.call<{ status: { configured: boolean; synced: boolean }; accounts: unknown[] }>("zenmoney.view");
  assert.deepEqual([view.status.configured, view.status.synced, view.accounts.length], [false, false, 0]);
});

test("копии: новый снимок с данными ZenMoney восстанавливается; ключей и токенов в файле нет", async t => {
  const source = await zenmoneyServer(t);
  await source.connect();
  await source.call("zenmoney.sync");
  await source.call("zenmoney.map", { zmAccount: "zm-bbva", account: source.accounts.bbva });
  const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };
  source.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 12.5, payee: "Mercadona", tag: ["tag-food"] });
  source.zm.transaction({ ...base, id: tx("2"), date: "2026-11-04", outcome: 3.3, payee: "Café", hold: true });
  await source.call("zenmoney.sync");
  await source.call("zenmoney.mapTag", { tag: "tag-fun", category: "entertainment" });
  const bytes = capture(source.db, "2026-12-03T12:00:00.000Z", 10_000_000);
  const text = new TextDecoder().decode(bytes);
  for (const secret of [fakeApp.key, fakeApp.secret, ...source.zm.issued]) {
    assert.equal(text.includes(secret), false, `секрет в копии: ${secret.slice(0, 12)}`);
  }

  const target = await zenmoneyServer(t, { seed: false });
  for (const table of ["ledger_owner_account_journal", "ledger_owner_accounts"]) target.db.exec(`DELETE FROM ${table}`);
  const snapshot = decode(bytes);
  const counts = preview(target.db, snapshot);
  assert.deepEqual([counts.ledger_zenmoney_accounts, counts.ledger_zenmoney_transactions, counts.ledger_zenmoney_links,
    // Mappings: BBVA bound by the owner and the wallet «Кошелёк» the sync made (fix 1 of the current-balance task).
    counts.ledger_zenmoney_mappings, counts.ledger_zenmoney_tag_categories], [5, 2, 1, 2, 1]);
  await restore(target.db, snapshot);
  const view = await target.call<{ status: { configured: boolean; connected: boolean; synced: boolean; hold: number };
    accounts: { id: string; mapped: string | null }[] }>("zenmoney.view");
  // The restored profile has no tokens in its vault: the flags come with the data, the owner connects again.
  assert.deepEqual([view.status.synced, view.status.hold], [true, 1]);
  assert.equal(view.accounts.find(row => row.id === "zm-bbva")?.mapped, source.accounts.bbva);
  const { rows } = await target.call<{ rows: { id: string; category: string | null; source: string }[] }>("personal.operations");
  assert.deepEqual(rows.map(row => [row.id, row.category, row.source]), [[`zm:${tx("1")}`, "groceries", "zenmoney"]]);

  // A broken body is refused by the snapshot checks.
  target.db.exec("UPDATE ledger_zenmoney_links SET applied='{\"key\":1}'");
  assert.throws(() => capture(target.db, "2026-12-03T12:00:00.000Z", 10_000_000), /целостность/u);
});
