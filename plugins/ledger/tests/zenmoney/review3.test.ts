// Review 3 of 642a2fb2: the reviewer's experiments as literals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { capture } from "../../src/adapters/bb/backup/snapshot.ts";
import { openZenmoneyStore } from "../../src/adapters/bb/zenmoney/store.ts";
import { verifyZenmoneyRows } from "../../src/adapters/bb/zenmoney/schema.ts";
import { tx } from "./fake.ts";
import { zenmoneyServer } from "./server-fixture.ts";

type View = { decisions: { key: string; kind: string; candidates: { id: string; minor: string }[] }[] };
const base = { income: 0, incomeAccount: "zm-bbva", outcomeAccount: "zm-bbva", incomeInstrument: 3, outcomeInstrument: 3 };

async function mapped(t: import("node:test").TestContext) {
  const env = await zenmoneyServer(t);
  await env.connect();
  await env.call("zenmoney.sync");
  await env.call("zenmoney.map", { zmAccount: "zm-bbva", account: env.accounts.bbva });
  const importCsv = async (lines: string[]) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n");
    const plan = await env.call<{ counts: unknown; token: string }>("accounts.previewImport", { id: env.accounts.bbva, format: "csv", content });
    await env.call("accounts.applyImport", { id: env.accounts.bbva, format: "csv", content, confirmation: plan.token });
    return plan.counts;
  };
  const pending = () => env.db.prepare("SELECT id FROM ledger_zenmoney_pending ORDER BY id").all().map(row => String(row.id));
  return { env, importCsv, pending, ids: () => env.operations(env.accounts.bbva).map(row => row.id) };
}
const rows = ["s1,2026-11-03,-4.20,EUR,CAFE UNO", "s2,2026-11-04,-4.20,EUR,CAFE DOS"];

test("1: ZenMoney удалил операцию, пока строки ждали решения, — строки встают в журнал, сирот нет", async t => {
  const { env, importCsv, pending, ids } = await mapped(t);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 4.2, payee: "Café" });
  await env.call("zenmoney.sync");
  assert.deepEqual(await importCsv(rows), { insert: 0, same: 0, conflict: 0, pending: 2 });
  assert.deepEqual(pending(), ["s1", "s2"]);
  env.zm.remove("transaction", tx("1"));
  await env.call("zenmoney.sync");
  assert.deepEqual(ids(), ["s1", "s2"]);
  assert.deepEqual(pending(), []);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);
  assert.deepEqual(await importCsv(rows), { insert: 0, same: 2, conflict: 0 });
  capture(env.db, "2026-12-03T12:00:00.000Z", 10_000_000);
});

test("1: ZenMoney сменил сумму — кандидаты пересобираются: не той суммы уходят в журнал", async t => {
  const { env, importCsv, pending, ids } = await mapped(t);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 4.2, payee: "Café" });
  await env.call("zenmoney.sync");
  await importCsv(rows);
  env.zm.change("transaction", tx("1"), { outcome: 5 });
  await env.call("zenmoney.sync");
  assert.deepEqual(ids(), ["s1", `zm:${tx("1")}`, "s2"]);
  assert.deepEqual(pending(), []);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);

});

test("1: строка ожидания без решения — нарушение целостности копии; повторный импорт вставляет такую строку", async t => {
  const { env, importCsv, pending, ids } = await mapped(t);
  env.db.exec("INSERT INTO ledger_zenmoney_pending VALUES ('" + env.accounts.bbva + "', 's9', '2026-11-09', '-100', 'EUR', 'ORPHAN')");
  assert.throws(() => capture(env.db, "2026-12-03T12:00:00.000Z", 10_000_000), /целостность/u);
  assert.deepEqual(await importCsv(["s9,2026-11-09,-1.00,EUR,ORPHAN"]), { insert: 1, same: 0, conflict: 0 });
  assert.deepEqual([ids(), pending()], [["s9"], []]);
  capture(env.db, "2026-12-03T12:00:00.000Z", 10_000_000);
});

test("3: кофе каждый день — 30 в ZenMoney и 29 в выписке: 29 связей, без решений", async t => {
  const { env, importCsv, ids } = await mapped(t);
  const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}`;
  for (let n = 1; n <= 30; n++) env.zm.transaction({ ...base, id: tx(String(n)), date: day(n), outcome: 1.5, payee: "Cafeteria Luz" });
  await env.call("zenmoney.sync");
  const lines = Array.from({ length: 30 }, (_, index) => index + 1).filter(n => n !== 15).map(n => `r${n},${day(n)},-1.50,EUR,CAFETERIA LUZ`);
  assert.deepEqual(await importCsv(lines), { insert: 0, same: 29, conflict: 0 });
  assert.equal(ids().length, 30);
  assert.deepEqual((await env.call<View>("zenmoney.view")).decisions, []);
});

test("4: Bar Pepe и BAR MANOLO, Яндекс Еда и YANDEX.TAXI — не связываются тихо", async t => {
  const { env, importCsv, ids, pending } = await mapped(t);
  env.zm.transaction({ ...base, id: tx("1"), date: "2026-11-03", outcome: 2.5, payee: "Bar Pepe" });
  env.zm.transaction({ ...base, id: tx("2"), date: "2026-11-05", outcome: 12, payee: "Яндекс Еда" });
  await env.call("zenmoney.sync");
  assert.deepEqual(await importCsv(["m,2026-11-04,-2.50,EUR,BAR MANOLO", "y,2026-11-05,-12.00,EUR,YANDEX.TAXI"]),
    { insert: 0, same: 0, conflict: 0, pending: 2 });
  assert.deepEqual([ids().length, pending()], [2, ["m", "y"]]);
});

test("5: база 1ea2f603 под новым кодом сразу проходит проверку целостности", () => {
  const raw = new DatabaseSync(":memory:");
  const db = { exec: (sql: string) => raw.exec(sql), prepare: (sql: string) => raw.prepare(sql) as never };
  raw.exec(`CREATE TABLE ledger_zenmoney_state (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL CHECK(json_valid(value))) STRICT;
    INSERT INTO ledger_zenmoney_state VALUES ('state', '{"serverTimestamp":1796000011,"configured":true,"connected":true,"needsReconnect":false,"lastSyncAt":"2026-12-03T12:00:00.000Z","lastError":null}');`);
  raw.exec("CREATE TABLE ledger_bank_operations (account TEXT NOT NULL, id TEXT NOT NULL, date TEXT NOT NULL, minor TEXT NOT NULL, currency TEXT NOT NULL, description TEXT NOT NULL, PRIMARY KEY (account, id)) STRICT");
  openZenmoneyStore(db);
  verifyZenmoneyRows(db);
  assert.deepEqual(JSON.parse(String(raw.prepare("SELECT value FROM ledger_zenmoney_state").get()?.value)), {
    serverTimestamp: 1796000011, configured: true, connected: true, needsReconnect: false, lastSyncAt: "2026-12-03T12:00:00.000Z",
    lastError: null, problems: [], redirectUri: null, method: null,
  });
});
