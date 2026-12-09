import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { BudgetMonthView } from "../../src/core/budget/contract.ts";
import type { GoalsListView } from "../../src/core/goals/contract.ts";
import type { AnnualView } from "../../src/core/irpf/contract.ts";
import plugin from "../../server.ts";
import { setup } from "../server/fixture.ts";
import { isolatePluginEnv } from "../support/plugin-env.ts";

// Captured with the snapshot code of 8efa84d1 from a synthetic profile: a personal BBVA account (EUR) with a balance of
// 5 000,00 € on 01.12.2026, a debit of 45,00 € without a category, a grocery limit of 400 € from November and IRPF settings of 2026
// without a filing. No goal or family tables.
const at8efa84d1 = readFileSync(new URL("./fixtures/snapshot-8efa84d1.json", import.meta.url));

async function profile(t: TestContext) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = unknown>(method: string, input: object = {}) => rpc(method, { token, ...input }) as Promise<T>;
  const storage = bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  return { call, db };
}
const newTables = ["ledger_goals", "ledger_goals_journal", "ledger_family_status"];

test("копии 8efa84d1: восстанавливаются без целей и анкеты; новая копия несёт цели и анкету; испорченная цель отклоняется", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const source = await profile(t);
  const old = decode(at8efa84d1);
  const counts = preview(source.db, old);
  assert.deepEqual([counts.ledger_account_balances, counts.ledger_budget_limits, counts.ledger_irpf_years, ...newTables.map(table => counts[table])],
    [1, 1, 1, 0, 0, 0]);
  await restore(source.db, old);
  assert.deepEqual((await source.call<GoalsListView>("goals.list")).goals, []);
  assert.deepEqual(await source.call("irpf.family"), { family: null, stored: false });
  const month = await source.call<BudgetMonthView>("budget.month", { month: "2026-11" });
  // The debit has no category in that profile: outside the plan.
  assert.deepEqual(month.ES.categories.map(row => [row.category, row.limitMinor, row.factMinor]), [["groceries", "40000", "0"]]);
  assert.deepEqual(month.ES.outsidePlan.rows, [{ category: null, minor: "4500" }]);
  // 8efa84d1 has no questionnaire: model 100 stays individual, as it was.
  assert.equal((await source.call<AnnualView>("irpf.annual", { year: 2026 })).filing.selected, "individual");

  const [account] = (await source.call<{ accounts: { id: string }[] }>("accounts.list")).accounts;
  await source.call("goals.save", { id: "car", title: "Машина", kind: "target", region: "ES", targetMinor: "600000", cushionMonths: null,
    deadline: "2027-06-30", account: account.id, contributionMinor: null });
  await source.call("goals.allocate", { account: account.id, rows: [{ goal: "car", minor: "150000" }] });
  await source.call("irpf.saveFamily", { marriedOn: "2025-05-10", spouseResident: true, spouseIncomeMinor: "0", children: [] });
  await source.call("irpf.saveFiling", { year: 2026, filing: "individual" });
  const bytes = capture(source.db, "2026-12-04T12:00:00.000Z", 10_000_000);

  const target = await profile(t);
  const snapshot = decode(bytes);
  assert.deepEqual(newTables.map(table => preview(target.db, snapshot)[table]), [2, 2, 1]);
  await restore(target.db, snapshot);
  const goals = await target.call<GoalsListView>("goals.list");
  assert.deepEqual(goals.goals.map(row => [row.id, row.savedMinor, row.contribution?.minor, row.version]), [["car", "150000", "65000", 2]]);
  assert.equal((await target.call<{ stored: boolean }>("irpf.family")).stored, true);
  assert.equal((await target.call<AnnualView>("irpf.annual", { year: 2026 })).filing.selected, "individual");

  target.db.exec(`UPDATE ledger_goals SET body=json_set(body, '$.region', 'US')`);
  assert.throws(() => capture(target.db, "2026-12-04T12:00:00.000Z", 10_000_000), /целостность/u);
});

test("миграция: база 8efa84d1 (без таблиц целей и анкеты) после обновления получает их, данные на месте", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-04T10:00:00Z") });
  const { bb, harness, unlock, rpc } = await setup(t);
  const token = await unlock();
  await rpc("budget.saveLimits", { token, region: "ES", from: "2026-11", limits: [{ category: "groceries", minor: "40000" }] });
  const db = bb.storage.database();
  // The tables of 8efa84d1: drop what F2 added.
  db.exec("DROP TABLE ledger_goals; DROP TABLE ledger_goals_journal; DROP TABLE ledger_family_status");
  const end = isolatePluginEnv({ LEDGER_OWNER_VERIFIER_SHA256: createHash("sha256").update("A".repeat(43)).digest("hex") });
  let next: typeof bb | undefined;
  let replaced;
  try {
    replaced = await harness.lifecycle.reload(async host => {
      next = host as typeof bb;
      await plugin(host);
    });
  } finally {
    end();
  }
  const response = await replaced.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" });
  const fresh = (await response.json() as { token: string }).token;
  const call = <T = unknown>(method: string, input: object = {}) => replaced.harness.behavior.callRpc(method, { token: fresh, ...input }) as Promise<T>;
  const tables = next!.storage.database().prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name IN ('ledger_goals','ledger_goals_journal','ledger_family_status') ORDER BY name").all();
  assert.deepEqual(tables.map(row => (row as { name: string }).name), ["ledger_family_status", "ledger_goals", "ledger_goals_journal"]);
  assert.deepEqual((await call<GoalsListView>("goals.list")).goals, []);
  assert.deepEqual((await call<{ rows: { minor: string }[] }>("budget.limitHistory", { region: "ES" })).rows.map(row => row.minor), ["40000"]);
});
