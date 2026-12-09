import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { capture, decode, initializeBackupProfile, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { setup } from "../server/fixture.ts";

const employment = { clientId: "client", contractId: "employment" };

async function source(t: Parameters<typeof setup>[0]) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, value: object) => rpc(method, { ...value, token });
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный клиент" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { ...employment, contour: "employment", currency: "RUB", accountId: "employment-account" });
  const storage = bb.storage.database();
  const db: ImportDatabase = { exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  return { db, call };
}

test("отметки сверки зарплаты сохраняются в копии и восстанавливаются; испорченная отметка отклоняется", async t => {
  const { db, call } = await source(t);
  const csv = { ...employment, format: "csv", content: "id,date,amount,currency,description\nin-1,2026-11-20,42500.00,RUB,Synthetic salary\n" };
  const { token } = await call("payroll.previewImport", csv) as { token: string };
  await call("payroll.applyImport", { ...csv, confirmation: token });
  await call("payroll.mark", { ...employment, operation: "in-1", action: { kind: "salary", month: "2026-11" } });

  const snapshot = decode(capture(db, "2026-12-03T00:00:00Z", 5_000_000));
  assert.equal(preview(db, snapshot).ledger_payroll_marks, 1);
  const fresh = new DatabaseSync(":memory:");
  t.after(() => fresh.close());
  assert.equal(initializeBackupProfile(db, fresh), false);
  await restore(fresh, snapshot);
  const row = fresh.prepare("SELECT account, id, json_extract(body, '$.label') AS label FROM ledger_payroll_marks").get();
  assert.deepEqual({ ...row }, { account: "employment-account", id: "in-1", label: "{\"kind\":\"salary\",\"month\":\"2026-11\"}" });

  const corrupted = structuredClone(snapshot);
  corrupted.tables.ledger_payroll_marks[0][2] = JSON.stringify({ label: { kind: "salary", month: "13" }, unlinked: [] });
  assert.throws(() => preview(db, corrupted), /целостност/u);
});

test("копия старого формата без отметок восстанавливается, в том числе в профиль без таблицы отметок", async t => {
  const { db } = await source(t);
  const old = decode(readFileSync(new URL("./snapshot-before-payroll.json", import.meta.url)));
  assert.equal(preview(db, old).ledger_payroll_marks, 0);
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());
  assert.equal(initializeBackupProfile(db, target), false);
  target.exec("DROP TABLE ledger_payroll_marks");
  assert.equal(initializeBackupProfile(db, target), false);
  await restore(target, old);
  assert.deepEqual({ ...target.prepare("SELECT id, minor FROM ledger_bank_operations").get() }, { id: "old-csv-1", minor: "4250000" });
  assert.deepEqual({ ...target.prepare("SELECT count(*) AS total FROM ledger_payroll_marks").get() }, { total: 0 });
});

test("копия b34c59f3: отметки расходов без отметок зарплаты восстанавливаются, в том числе в профиль без таблицы зарплаты", async t => {
  const { db } = await source(t);
  const marksEra = decode(readFileSync(new URL("./snapshot-with-expense-marks.json", import.meta.url)));
  const counts = preview(db, marksEra);
  assert.deepEqual([counts.ledger_expense_marks, counts.ledger_payroll_marks, counts.ledger_bank_operations], [1, 0, 1]);
  for (const dropPayroll of [false, true]) {
    const target = new DatabaseSync(":memory:");
    t.after(() => target.close());
    assert.equal(initializeBackupProfile(db, target), false);
    if (dropPayroll) {
      target.exec("DROP TABLE ledger_payroll_marks");
      assert.equal(initializeBackupProfile(db, target), false);
    }
    await restore(target, marksEra);
    assert.deepEqual({ ...target.prepare("SELECT project_id, expense_id, body FROM ledger_expense_marks").get() },
      { project_id: "project", expense_id: "taxi", body: "{\"compensation\":{\"state\":\"due\",\"clientId\":\"client\"}}" });
    assert.deepEqual({ ...target.prepare("SELECT count(*) AS total FROM ledger_payroll_marks").get() }, { total: 0 });
  }
});

test("полная копия: отметки расходов и отметки зарплаты вместе", async t => {
  const { db, call } = await source(t);
  await call("registry.add", { kind: "project", id: "project", clientId: "client", name: "Учебный проект" });
  await call("expense_save", { projectId: "project", id: "taxi", supplier: "Учебное такси", category: "other",
    date: "2026-11-03", minor: "120000", currency: "RUB", basis: "Синтетическая поездка" });
  db.prepare("INSERT INTO ledger_expense_marks VALUES (?, ?, ?)").run("project", "taxi", JSON.stringify({ compensation: { state: "due", clientId: "client" } }));
  const csv = { ...employment, format: "csv", content: "id,date,amount,currency,description\nin-1,2026-11-20,42500.00,RUB,Synthetic salary\n" };
  const { token } = await call("payroll.previewImport", csv) as { token: string };
  await call("payroll.applyImport", { ...csv, confirmation: token });
  await call("payroll.mark", { ...employment, operation: "in-1", action: { kind: "notSalary" } });
  const snapshot = decode(capture(db, "2026-12-03T00:00:00Z", 5_000_000));
  const counts = preview(db, snapshot);
  assert.deepEqual([counts.ledger_expense_marks, counts.ledger_payroll_marks], [1, 1]);
  const fresh = new DatabaseSync(":memory:");
  t.after(() => fresh.close());
  assert.equal(initializeBackupProfile(db, fresh), false);
  await restore(fresh, snapshot);
  assert.deepEqual({ ...fresh.prepare("SELECT expense_id FROM ledger_expense_marks").get() }, { expense_id: "taxi" });
  assert.deepEqual({ ...fresh.prepare("SELECT id, json_extract(body, '$.label.kind') AS kind FROM ledger_payroll_marks").get() },
    { id: "in-1", kind: "notSalary" });
});
