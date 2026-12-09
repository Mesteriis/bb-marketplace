import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { setup } from "../server/fixture.ts";

// Captured once with the snapshot code of b8f67950 from a synthetic profile: a personal BBVA account (EUR) with three
// operations and a Т-Банк account (RUB) with one; no personal tables existed then.
const oldSnapshot = readFileSync(new URL("./fixtures/snapshot-b8f67950.json", import.meta.url));

async function profile(t: TestContext) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input });
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  return { call, db };
}

type Rows = { rows: { id: string; sphere: string; category: string | null; source: string; region: string }[] };

test("резервная копия: снимок b8f67950 восстанавливается, операции размечены умолчаниями", async t => {
  const target = await profile(t);
  const snapshot = decode(oldSnapshot);
  assert.equal(preview(target.db, snapshot).ledger_personal_labels, 0);
  await restore(target.db, snapshot);
  const { rows } = await target.call("personal.operations") as Rows;
  assert.deepEqual(rows.map(row => [row.id, row.region, row.sphere, row.category, row.source]), [
    ["r1", "RU", "personal", null, "default"],
    ["s3", "ES", "personal", null, "default"],
    ["s2", "ES", "personal", null, "default"],
    ["s1", "ES", "personal", null, "default"],
  ]);
  // The migration marks the restored operations as seen: a rule made now reaches them only through «Применить к прошлым».
  assert.equal(target.db.prepare("SELECT count(*) AS n FROM ledger_personal_labels").get()?.n, 4);
  const ruleId = "1b6b8a3e-6f0c-4d8a-9a51-2f0f5c111111";
  await target.call("personal.createRule", { id: ruleId, match: { kind: "contains", text: "mercadona" }, action: { category: "groceries" } });
  assert.equal((await target.call("personal.previewRule", { id: ruleId }) as { count: number }).count, 1);
});

test("резервная копия: новый снимок с разметкой, правилами и категориями восстанавливается", async t => {
  const source = await profile(t);
  await restore(source.db, decode(oldSnapshot));
  const { rows } = await source.call("personal.operations") as Rows & { rows: { account: string }[] };
  const s2 = rows.find(row => row.id === "s2") as unknown as { account: string; id: string };
  await source.call("personal.label", { operations: [{ account: s2.account, id: s2.id }], category: "cafe" });
  const category = { id: "2d4b1c2e-0000-4000-8000-000000000001", name: "Кошка", type: "expense" };
  await source.call("personal.createCategory", category);
  await source.call("personal.renameCategory", { id: "groceries", name: "Еда дома" });
  const ruleId = "2b6b8a3e-6f0c-4d8a-9a51-2f0f5c111111";
  await source.call("personal.createRule", { id: ruleId, match: { kind: "contains", text: "mercadona" }, action: { category: "groceries" } });
  const planned = await source.call("personal.previewRule", { id: ruleId }) as { token: string };
  await source.call("personal.applyRule", { id: ruleId, confirmation: planned.token });
  const bytes = capture(source.db, "2026-12-03T12:00:00.000Z", 10_000_000);

  const target = await profile(t);
  const snapshot = decode(bytes);
  const counts = preview(target.db, snapshot);
  assert.deepEqual([counts.ledger_personal_labels, counts.ledger_personal_categories, counts.ledger_personal_rules,
    counts.ledger_personal_journal], [4, 2, 1, 5]);
  await restore(target.db, snapshot);
  const restored = await target.call("personal.operations") as Rows;
  assert.deepEqual(restored.rows.map(row => [row.id, row.category, row.source]), [
    ["r1", null, "default"], ["s3", null, "default"], ["s2", "cafe", "owner"], ["s1", "groceries", "rule"],
  ]);
  const { categories } = await target.call("personal.categories") as { categories: { id: string; name: string }[] };
  assert.deepEqual([categories[0].name, categories.at(-1)?.name], ["Еда дома", "Кошка"]);
  // The applied rule answers its repeat from the restored record.
  assert.deepEqual(await target.call("personal.applyRule", { id: ruleId, confirmation: planned.token }), { ruleId, changed: 1 });

  // A rule that passes the schema but does not build is refused by the snapshot checks.
  target.db.prepare("UPDATE ledger_personal_rules SET body=json_set(body, '$.match', json('{\"kind\":\"pattern\",\"text\":\"a|\"}'))").run();
  assert.throws(() => capture(target.db, "2026-12-03T12:00:00.000Z", 10_000_000), /целостность/u);
  target.db.prepare("DELETE FROM ledger_personal_rules").run();
  // A broken label body is refused by the snapshot checks.
  target.db.exec("UPDATE ledger_personal_labels SET owner='{\"sphere\":\"transfer\"}' WHERE id='s3'");
  assert.throws(() => capture(target.db, "2026-12-03T12:00:00.000Z", 10_000_000), /целостность/u);
});
