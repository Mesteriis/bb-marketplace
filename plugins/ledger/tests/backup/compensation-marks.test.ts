import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { capture, decode, initializeBackupProfile, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { openExpenseMarks } from "../../src/adapters/bb/expenses/marks.ts";
import { setup } from "../server/fixture.ts";

const legacy = { projectId: "test-project", expenseId: "legacy-expense" };

test("копия старого формата (компенсация по чеку в закрытом расчёте) открывается как «в счёте», суммы расчёта прежние", async t => {
  const { bb } = await setup(t);
  const storage = bb.storage.database();
  const source = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const old = decode(readFileSync(new URL("./snapshot-before-marks.json", import.meta.url)));
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());
  assert.equal(initializeBackupProfile(source, target), false);
  assert.equal(preview(source, old).ledger_expense_marks, 0);
  restore(target, old);
  assert.deepEqual(openExpenseMarks(target).view(legacy).compensation,
    { state: "invoiced", clientId: "customer", invoice: { contractId: "itq", month: "2026-10" } });
  assert.equal(openExpenseMarks(target).view(legacy).locked, true);
  const body = JSON.parse(String(target.prepare("SELECT body FROM ledger_billing_versions WHERE contract_id='itq' AND month='2026-10'").get()?.body));
  assert.equal(body.calculation.compensationEurMinor, "45000");
  assert.equal(body.calculation.totalEurMinor, "47900");
});

test("новая копия хранит отметки траты, восстанавливает их и отклоняет испорченную отметку", async t => {
  const { bb, rpc, unlock } = await setup(t);
  const storage = bb.storage.database();
  const source = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const token = await unlock();
  for (const row of [
    { kind: "business", id: "business", name: "Учебное дело" },
    { kind: "client", id: "client-k", businessId: "business", name: "Клиент К" },
  ]) await rpc("registry.add", { token, ...row });
  await rpc("expense_save", { token, projectId: "_general", id: "general-1", supplier: "Учебный поставщик", category: "other",
    date: "2026-10-03", minor: "18000", currency: "EUR", basis: "Учебная поездка" });
  const key = { projectId: "_general", expenseId: "general-1" };
  await rpc("expenses.requestCompensation", { token, ...key, clientId: "client-k" });
  const snapshot = decode(capture(source, "2026-12-01T00:00:00Z", 5_000_000));
  assert.equal(preview(source, snapshot).ledger_expense_marks, 1);
  const corrupted = structuredClone(snapshot);
  corrupted.tables.ledger_expense_marks[0][2] = JSON.stringify({ compensation: { state: "due" } });
  assert.throws(() => preview(source, corrupted), /целостност/u);
  const fresh = new DatabaseSync(":memory:");
  t.after(() => fresh.close());
  assert.equal(initializeBackupProfile(source, fresh), false);
  restore(fresh, snapshot);
  assert.deepEqual(openExpenseMarks(fresh).view(key).compensation, { state: "due", clientId: "client-k" });
});
