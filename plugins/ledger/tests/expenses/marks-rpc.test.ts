import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerExpenseMarks } from "../../src/adapters/bb/composition/expense-marks.ts";
import { openExpenseStore } from "../../src/adapters/bb/expenses/store.ts";
import { createImporter, type ImportDatabase } from "../../src/adapters/bb/import.ts";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";
import { registerRegistryRoutes } from "../../src/adapters/bb/registry/routes.ts";

type Row = { expense: { projectId: string; id: string; date: string }; originals: { id: string }[];
  spent: unknown; compensation: Record<string, unknown>; locked: boolean };
type Ledger = { rows: Row[]; totals: unknown[] };

async function fixture(t: TestContext) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  createImporter(db, ".");
  registerRegistryRoutes(bb, () => ({ id: "owner", role: "owner" }));
  createReconciliation(db);
  const expenses = openExpenseStore(storage);
  registerExpenseMarks(bb, db, expenses);
  const call = harness.behavior.callRpc.bind(harness.behavior);
  for (const row of [
    { kind: "business", id: "business", name: "Учебное дело" },
    { kind: "client", id: "client-k", businessId: "business", name: "Клиент К" },
    { kind: "project", id: "project-p", clientId: "client-k", name: "Проект П" },
  ]) await call("registry.add", row);
  const operation = db.prepare("INSERT INTO ledger_bank_operations VALUES (?, ?, ?, ?, ?, ?)");
  operation.run("bank", "debit-1", "2026-10-03", "-18000", "EUR", "Учебное списание");
  operation.run("bank", "credit-1", "2026-11-20", "18000", "EUR", "Учебное поступление");
  const ledger = async (year = 2026) => await call("expenses.compensationLedger", { year }) as Ledger;
  const row = async (projectId: string, id: string) =>
    (await ledger()).rows.find(item => item.expense.projectId === projectId && item.expense.id === id);
  return { call, db, expenses, ledger, row };
}

const general = {
  projectId: "_general", id: "general-1", supplier: "Учебный поставщик", category: "other",
  date: "2026-10-03", minor: "18000", currency: "EUR", basis: "Учебная поездка",
} as const;

test("общая трата 180,00 € к компенсации клиенту К: итог 180,00 €, после «компенсировано» — 0,00 € и 180,00 €", async t => {
  const { call, expenses, ledger } = await fixture(t);
  expenses.save(general);
  const key = { projectId: general.projectId, expenseId: general.id };
  const marked = await call("expenses.requestCompensation", { ...key, clientId: "client-k" }) as Row;
  assert.deepEqual(marked.compensation, { state: "due", clientId: "client-k" });
  assert.deepEqual((await ledger()).totals, [{ clientId: "client-k", currency: "EUR", dueMinor: "18000", settledMinor: "0" }]);
  await call("expenses.settleCompensation", { ...key, on: "2026-11-20" });
  assert.deepEqual((await ledger()).totals, [{ clientId: "client-k", currency: "EUR", dueMinor: "0", settledMinor: "18000" }]);
  assert.deepEqual((await ledger(2027)).totals, []);
  await assert.rejects(call("expenses.requestCompensation", { ...key, clientId: "missing" }), { code: "not_found" });
});

test("трата без оригинала и без связи с выпиской получает все отметки, связи необязательны и проверяются", async t => {
  const { call, expenses, row } = await fixture(t);
  expenses.save(general);
  const key = { projectId: general.projectId, expenseId: general.id };
  const plain = await row(general.projectId, general.id);
  assert.deepEqual({ spent: plain?.spent, originals: plain?.originals, compensation: plain?.compensation, locked: plain?.locked },
    { spent: null, originals: [], compensation: { state: "none" }, locked: false });
  await call("expenses.requestCompensation", { ...key, clientId: "client-k" });
  const settled = await call("expenses.settleCompensation", { ...key, on: "2026-11-20" }) as Row;
  assert.deepEqual(settled.compensation,
    { state: "settled", clientId: "client-k", settledOn: "2026-11-20", automatic: false });
  assert.deepEqual((await call("expenses.revertCompensation", key) as Row).compensation, { state: "due", clientId: "client-k" });
  await assert.rejects(call("expenses.settleCompensation", { ...key, on: "2026-11-20",
    receipt: { account: "bank", operationId: "debit-1" } }), { code: "invalid" });
  const linked = await call("expenses.settleCompensation", { ...key, on: "2026-11-20",
    receipt: { account: "bank", operationId: "credit-1" } }) as Row;
  assert.deepEqual(linked.compensation, { state: "settled", clientId: "client-k", settledOn: "2026-11-20",
    receipt: { account: "bank", operationId: "credit-1" }, automatic: false });
  await assert.rejects(call("expenses.linkSpent", { ...key, spent: { account: "bank", operationId: "credit-1" } }), { code: "invalid" });
  const spent = await call("expenses.linkSpent", { ...key, spent: { account: "bank", operationId: "debit-1" } }) as Row;
  assert.deepEqual(spent.spent, { account: "bank", operationId: "debit-1" });
  assert.equal(spent.compensation.state, "settled");
  assert.equal((await call("expenses.linkSpent", { ...key, spent: null }) as Row).spent, null);
  await call("expenses.revertCompensation", key);
  assert.deepEqual((await call("expenses.withdrawCompensation", key) as Row).compensation, { state: "none" });
});

test("перенос траты с проекта в общие сохраняет id оригиналов, отметки и связи; в проекте её больше нет", async t => {
  const { call, expenses, row } = await fixture(t);
  const projectExpense = { ...general, projectId: "project-p", id: "moved-1" };
  expenses.save(projectExpense);
  const bytes = Buffer.from("%PDF-1.7\nУчебный счёт\n%%EOF\n");
  const saved = expenses.saveOriginal({ id: sha256("moved-original"), projectId: "project-p", expenseId: "moved-1",
    kind: "invoice", name: "invoice.pdf", format: "application/pdf", size: bytes.length, sha256: sha256(bytes),
    provenance: { kind: "manual", verification: "manual" } }, bytes);
  assert.ok(saved);
  const key = { projectId: "project-p", expenseId: "moved-1" };
  await call("expenses.requestCompensation", { ...key, clientId: "client-k" });
  await call("expenses.linkSpent", { ...key, spent: { account: "bank", operationId: "debit-1" } });
  const moved = await call("expenses.update", { ...key, expense: { ...projectExpense, projectId: "_general", supplier: "Исправленный" } }) as Row;
  assert.deepEqual(moved.expense, { ...projectExpense, projectId: "_general", supplier: "Исправленный" });
  assert.deepEqual(moved.originals.map(item => item.id), [saved.id]);
  assert.deepEqual(moved.compensation, { state: "due", clientId: "client-k" });
  assert.deepEqual(moved.spent, { account: "bank", operationId: "debit-1" });
  assert.deepEqual(expenses.list("project-p"), []);
  assert.equal(await row("project-p", "moved-1"), undefined);
  assert.equal(expenses.getOriginal("_general", "moved-1", saved.id)?.bytes.equals(bytes), true);
  await assert.rejects(call("expenses.update", { projectId: "_general", expenseId: "moved-1",
    expense: { ...projectExpense, projectId: "missing-project" } }), { code: "not_found" });
  await assert.rejects(call("expenses.update", { projectId: "_general", expenseId: "moved-1",
    expense: { ...projectExpense, projectId: "_general", id: "other-id" } }), { code: "invalid" });
});

test("прежняя подтверждённая компенсация по чеку читается как «к компенсации» клиента проекта", async t => {
  const { db, expenses, row } = await fixture(t);
  const projectExpense = { ...general, projectId: "project-p", id: "legacy-1" };
  expenses.save(projectExpense);
  const bytes = Buffer.from("%PDF-1.7\nУчебный чек\n%%EOF\n");
  const receipt = expenses.saveOriginal({ id: sha256("legacy-receipt"), projectId: "project-p", expenseId: "legacy-1",
    kind: "receipt", name: "receipt.pdf", format: "application/pdf", size: bytes.length, sha256: sha256(bytes),
    provenance: { kind: "manual", verification: "manual" } }, bytes);
  db.prepare("INSERT INTO ledger_confirmed_compensations VALUES (?, ?, ?, ?, ?, ?)")
    .run("project-p", "legacy-1", receipt!.id, "18000", "EUR", "2026-10-04T00:00:00.000Z");
  assert.deepEqual((await row("project-p", "legacy-1"))?.compensation, { state: "due", clientId: "client-k" });
});

test("перенос траты с прежним подтверждением чека сохраняет клиента и состояние отметки", async t => {
  const { call, db, expenses, row } = await fixture(t);
  await call("registry.add", { kind: "client", id: "client-m", businessId: "business", name: "Клиент М" });
  await call("registry.add", { kind: "project", id: "project-m", clientId: "client-m", name: "Проект М" });
  const value = { ...general, projectId: "project-p", id: "legacy-move" };
  expenses.save(value);
  const bytes = Buffer.from("%PDF-1.7\nУчебный чек\n%%EOF\n");
  const receipt = expenses.saveOriginal({ id: sha256("legacy-move-receipt"), projectId: "project-p", expenseId: value.id,
    kind: "receipt", name: "receipt.pdf", format: "application/pdf", size: bytes.length, sha256: sha256(bytes),
    provenance: { kind: "manual", verification: "manual" } }, bytes);
  db.prepare("INSERT INTO ledger_confirmed_compensations VALUES (?, ?, ?, ?, ?, ?)")
    .run("project-p", value.id, receipt!.id, "18000", "EUR", "2026-10-04T00:00:00.000Z");
  await call("expenses.update", { projectId: "project-p", expenseId: value.id, expense: { ...value, projectId: "project-m" } });
  assert.deepEqual((await row("project-m", value.id))?.compensation, { state: "due", clientId: "client-k" });
  await call("expenses.update", { projectId: "project-m", expenseId: value.id, expense: { ...value, projectId: "_general" } });
  assert.deepEqual((await row("_general", value.id))?.compensation, { state: "due", clientId: "client-k" });
});
