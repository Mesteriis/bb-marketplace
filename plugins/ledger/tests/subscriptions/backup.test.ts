import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { setup } from "../server/fixture.ts";

// Captured with the snapshot code of 4f6193a6 from a synthetic profile: a personal BBVA account (EUR) with three monthly
// «Streamly Synthetic» debits and a café; the first debit labelled «Подписки и сервисы» by hand. No subscription tables.
const oldSnapshot = readFileSync(new URL("./fixtures/snapshot-4f6193a6.json", import.meta.url));

async function profile(t: TestContext) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  return { call, db };
}
type List = { rows: { id: string; title: string; category: string | null; nextDate: string; hidden: boolean; state: string }[] };

test("копии: снимок 4f6193a6 восстанавливается, решений нет, подписки находятся заново", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const target = await profile(t);
  const snapshot = decode(oldSnapshot);
  const counts = preview(target.db, snapshot);
  assert.deepEqual([counts.ledger_bank_operations, counts.ledger_personal_labels, counts.ledger_subscription_decisions], [4, 4, 0]);
  await restore(target.db, snapshot);
  const { rows } = await target.call<List>("subscriptions.list");
  // One charge of three is labelled «Подписки и сервисы»: not more than half, so the subscription has no category (review 1).
  assert.deepEqual(rows.map(row => [row.title, row.category, row.nextDate, row.state]),
    [["Streamly Synthetic", null, "2026-12-05", "active"]]);
});

test("копии: новый снимок с решениями восстанавливается; испорченное решение отклоняется проверкой", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const source = await profile(t);
  await restore(source.db, decode(oldSnapshot));
  const [found] = (await source.call<List>("subscriptions.list")).rows;
  await source.call("subscriptions.update", { id: found.id, title: "Стриминг" });
  await source.call("subscriptions.cancel", { id: found.id, date: "2026-11-30" });
  await source.call("subscriptions.create", { id: "5f0c1d6e-0000-4000-8000-000000000005", title: "Синтетический VPN", minor: "499",
    currency: "EUR", region: "ES", period: "year", nextDate: "2027-02-01", sphere: "personal", category: null });
  const bytes = capture(source.db, "2026-12-03T12:00:00.000Z", 10_000_000);

  const target = await profile(t);
  const snapshot = decode(bytes);
  assert.deepEqual([preview(target.db, snapshot).ledger_subscription_decisions, preview(target.db, snapshot).ledger_subscription_journal], [2, 3]);
  await restore(target.db, snapshot);
  const { rows } = await target.call<List>("subscriptions.list");
  assert.deepEqual(rows.map(row => [row.title, row.state]), [["Синтетический VPN", "active"], ["Стриминг", "cancelled"]]);

  target.db.exec("UPDATE ledger_subscription_decisions SET body='{\"kind\":\"manual\"}'");
  assert.throws(() => capture(target.db, "2026-12-03T12:00:00.000Z", 10_000_000), /целостность/u);
});

test("копии, срез 2: «Возмещает», границы суммы и день ручной подписки переживают снимок; чужое поле отклоняется", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const source = await profile(t);
  await restore(source.db, decode(oldSnapshot));
  await source.call("registry.add", { kind: "business", id: "biz-synth", name: "Синтетическое дело" });
  await source.call("registry.add", { kind: "client", id: "client-itq", businessId: "biz-synth", name: "Клиент Синтез" });
  const [found] = (await source.call<List>("subscriptions.list")).rows;
  await source.call("subscriptions.update", { id: found.id, reimbursedBy: "client-itq" });
  await source.call("subscriptions.create", { id: "5f0c1d6e-0000-4000-8000-000000000006", title: "Синтетический ИИ", minor: "19000",
    match: { kind: "contains", text: "synthai" }, minMinor: "15000", maxMinor: "22000", day: { day: 13, tolerance: 3 },
    currency: "EUR", region: "ES", period: "month", nextDate: "2026-12-13", sphere: "business", category: null, reimbursedBy: "client-itq" });
  const bytes = capture(source.db, "2026-12-03T12:00:00.000Z", 10_000_000);

  const target = await profile(t);
  await restore(target.db, decode(bytes));
  type Row = { title: string; sphere: string; reimbursedBy: string | null };
  const { rows } = await target.call<{ rows: Row[] }>("subscriptions.list");
  assert.deepEqual(rows.map(row => [row.title, row.sphere, row.reimbursedBy]),
    [["Синтетический ИИ", "business", "client-itq"], ["Streamly Synthetic", "business", "client-itq"]]);
  const body = target.db.prepare("SELECT body FROM ledger_subscription_decisions WHERE id=?").get("5f0c1d6e-0000-4000-8000-000000000006");
  const manual = JSON.parse(String(body?.body)) as Record<string, unknown>;
  assert.deepEqual([manual.minMinor, manual.maxMinor, manual.day, manual.reimbursedBy],
    ["15000", "22000", { day: 13, tolerance: 3 }, "client-itq"]);

  target.db.exec(`UPDATE ledger_subscription_decisions SET body=json_set(body, '$.day', json('{"day":40,"tolerance":3}'))
    WHERE id='5f0c1d6e-0000-4000-8000-000000000006'`);
  assert.throws(() => capture(target.db, "2026-12-03T12:00:00.000Z", 10_000_000), /целостность/u);
});
