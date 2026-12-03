import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { registerBillingRoutes } from "../../src/adapters/bb/billing/routes.ts";
import { registerExpenseMarks } from "../../src/adapters/bb/composition/expense-marks.ts";
import { registerExpenseRoutes } from "../../src/adapters/bb/expenses/routes.ts";
import { openExpenseStore } from "../../src/adapters/bb/expenses/store.ts";
import { createImporter, type ImportDatabase } from "../../src/adapters/bb/import.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";
import { registerRegistryRoutes } from "../../src/adapters/bb/registry/routes.ts";
import { registerTimeRpc } from "../../src/adapters/bb/time/rpc.ts";
import { timeSchemas } from "../../src/core/time/contract.ts";

type Row = { expense: { id: string }; compensation: Record<string, unknown>; locked: boolean };

async function fixture(t: TestContext) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  const actor = { id: "owner", role: "owner" as const };
  createImporter(db, ".");
  registerRegistryRoutes(bb, () => actor);
  createReconciliation(db);
  registerTimeRpc(bb, { timeZone: "UTC", resolve: () => [],
    jira: { list: async () => [], submit: async () => { throw new Error("Сценарий только читает Jira"); } } });
  const expenses = openExpenseStore(storage);
  const marks = registerExpenseMarks(bb, db, expenses);
  registerExpenseRoutes(bb, () => true, { locked: marks.locked });
  registerBillingRoutes(bb, {
    archive: "test", resolveActor: () => actor, now: () => new Date("2026-11-02T10:00:00Z"),
    compensationSummary: (month, contractId) => marks.summary(month, contractId),
    readCalendar: async month => timeSchemas["time.calendar"].output.parse(
      await harness.behavior.callRpc("time.calendar", { view: "month", anchor: `${month}-01` })),
  });
  const call = harness.behavior.callRpc.bind(harness.behavior);
  for (const row of [
    { kind: "business", id: "business", name: "Учебное дело" },
    { kind: "client", id: "client-k", businessId: "business", name: "Клиент К" },
    { kind: "contract", id: "direct", clientId: "client-k", reference: "Учебный договор", conversion: { kind: "none" } },
    { kind: "contractVersion", id: "direct-v1", contractId: "direct", version: 1, startsOn: "2026-01-01", source: "Договор" },
    { kind: "project", id: "project-p", clientId: "client-k", name: "Проект П" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { contractId: "direct", clientId: "client-k", contour: "autonomo", accountId: "bank", currency: "EUR" });
  const base = { supplier: "Учебный поставщик", category: "other", currency: "EUR", basis: "Учебная трата" } as const;
  const rows = [
    { ...base, projectId: "_general", id: "oct-a", date: "2026-10-05", minor: "45000" },
    { ...base, projectId: "project-p", id: "oct-b", date: "2026-10-20", minor: "24000" },
    { ...base, projectId: "_general", id: "nov-c", date: "2026-11-03", minor: "10000" },
  ];
  for (const value of rows) {
    expenses.save(value);
    await call("expenses.requestCompensation", { projectId: value.projectId, expenseId: value.id, clientId: "client-k" });
  }
  const pick = (value: typeof rows[number]) => ({ projectId: value.projectId, expenseId: value.id, eurMinor: value.minor,
    basis: "Возмещение учебной траты", originalIds: [] as string[] });
  return { call, db, expenses, marks, base, rows, pick };
}

test("закрытие месяца включает выбранные траты «к компенсации», не даёт включить их дважды и закрывает оплатой", async t => {
  const { call, db, expenses, base, rows, pick } = await fixture(t);
  const october = { contractId: "direct", month: "2026-10" };
  const choices = await call("expenses.billingChoices", october) as { expenseId: string; minor: string }[];
  assert.deepEqual(choices.map(row => [row.expenseId, row.minor]), [["oct-a", "45000"], ["oct-b", "24000"]]);
  const selection = { ...october, compensations: [pick(rows[0]), pick(rows[1])] };
  const preview = await call("billing.preview", selection) as { digest: string; calculation: { compensationMinor: string; totalMinor: string } };
  assert.equal(preview.calculation.compensationMinor, "69000");
  assert.equal(preview.calculation.totalMinor, "69000");
  await assert.rejects(call("billing.preview", { ...october, compensations: [pick(rows[2])] }),
    { code: "invalid", message: "Трата позже конца расчётного месяца." });
  expenses.save({ ...base, projectId: "_general", id: "unmarked", date: "2026-10-07", minor: "500" });
  await assert.rejects(call("billing.preview", { ...october, compensations: [{ ...pick(rows[0]), expenseId: "unmarked" }] }),
    { code: "invalid", message: "Трата не отмечена к компенсации этому клиенту." });
  await call("billing.close", { ...selection, expectedVersion: 0, expectedDigest: preview.digest });

  const ledger = async () => (await call("expenses.compensationLedger", { year: 2026 }) as { rows: Row[] }).rows;
  const state = async () => Object.fromEntries((await ledger()).map(row => [row.expense.id, row.compensation.state]));
  assert.deepEqual(await state(), { "oct-a": "invoiced", "oct-b": "invoiced", "nov-c": "due", unmarked: "none" });
  assert.deepEqual((await ledger()).find(row => row.expense.id === "oct-a")?.compensation,
    { state: "invoiced", clientId: "client-k", invoice: { contractId: "direct", month: "2026-10" } });

  const november = { contractId: "direct", month: "2026-11" };
  assert.deepEqual((await call("expenses.billingChoices", november) as { expenseId: string }[]).map(row => row.expenseId), ["nov-c"]);
  await assert.rejects(call("billing.preview", { ...november, compensations: [pick(rows[0])] }),
    { code: "conflict", message: "Расход уже включён в другой расчёт." });

  const locked = { code: "conflict", message: "Трата вошла в подтверждённый расчёт: её нельзя изменить или перенести." };
  await assert.rejects(call("expenses.update", { projectId: "_general", expenseId: "oct-a",
    expense: { ...rows[0], supplier: "Другой" } }), locked);
  await assert.rejects(call("expenses.update", { projectId: "project-p", expenseId: "oct-b",
    expense: { ...rows[1], projectId: "_general" } }), locked);
  await assert.rejects(call("expense_save", { ...rows[0], minor: "1" }), locked);
  await assert.rejects(call("expenses.withdrawCompensation", { projectId: "_general", expenseId: "oct-a" }), { code: "conflict" });

  const draft = await call("billing.preparePdf", { ...october, version: 1 }) as { contentBase64: string; sha256: string };
  const issued = await call("billing.attach", { ...october, version: 1, kind: "issued", number: "12", name: "invoice.pdf",
    issuedOn: "2026-11-02", channel: "Makosh Ledger", reference: "Учебный выпуск", contentBase64: draft.contentBase64 }) as { revision: number; sha256: string };
  db.prepare("INSERT INTO ledger_bank_operations VALUES (?, ?, ?, ?, ?, ?)")
    .run("bank", "credit-1", "2026-11-25", "69000", "EUR", "Учебное поступление");
  const source = { ...october, version: 1, revision: issued.revision, sha256: issued.sha256 };
  db.prepare("INSERT INTO ledger_bank_payments VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run("bank", "credit-1", "test", 2026, "12",
    "69000", "0", "synthetic-token", JSON.stringify({
      operation: { account: "bank", id: "credit-1", date: "2026-11-25", minor: "69000", currency: "EUR", description: "Учебное поступление" },
      invoice: { archive: "test", year: 2026, number: 12 }, payment: { netMinor: "69000", feeMinor: "0" },
      balance: { currency: "EUR", totalMinor: "69000", paidMinor: "69000", netMinor: "69000", feeMinor: "0", remainingMinor: "0" },
      token: "synthetic-token", reason: null, issued: source,
    }));
  assert.deepEqual(await state(), { "oct-a": "settled", "oct-b": "settled", "nov-c": "due", unmarked: "none" });
  assert.deepEqual((await ledger()).find(row => row.expense.id === "oct-b")?.compensation, { state: "settled", clientId: "client-k",
    settledOn: "2026-11-25", invoice: { contractId: "direct", month: "2026-10" }, automatic: true });
  assert.deepEqual((await call("expenses.compensationLedger", { year: 2026 }) as { totals: unknown }).totals,
    [{ clientId: "client-k", currency: "EUR", dueMinor: "10000", settledMinor: "69000" }]);
});

type Choice = { expenseId: string; minor: string; included: boolean; eurMinor?: string; basis?: string };

test("пересчёт месяца сохраняет сумму компенсаций: включённые траты снова предложены и отмечены", async t => {
  const { call, rows, pick } = await fixture(t);
  const october = { contractId: "direct", month: "2026-10" };
  const first = { ...october, compensations: [{ ...pick(rows[0]), basis: "Первое основание" }, pick(rows[1])] };
  const preview = await call("billing.preview", first) as { digest: string };
  await call("billing.close", { ...first, expectedVersion: 0, expectedDigest: preview.digest });
  const choices = await call("expenses.billingChoices", october) as Choice[];
  assert.deepEqual(choices.map(row => [row.expenseId, row.included, row.eurMinor, row.basis]), [
    ["oct-a", true, "45000", "Первое основание"], ["oct-b", true, "24000", "Возмещение учебной траты"],
  ]);
  const again = { ...october, compensations: choices.filter(row => row.included).map(row => ({
    projectId: rows.find(item => item.id === row.expenseId)!.projectId, expenseId: row.expenseId,
    eurMinor: row.eurMinor!, basis: row.expenseId === "oct-a" ? "Второе основание" : row.basis!, originalIds: [] })) };
  const second = await call("billing.preview", again) as { digest: string; calculation: { compensationMinor: string } };
  assert.equal(second.calculation.compensationMinor, "69000");
  const saved = await call("billing.close", { ...again, expectedVersion: 1, expectedDigest: second.digest }) as { version: number };
  assert.equal(saved.version, 2);
  const ledger = await call("expenses.compensationLedger", { year: 2026 }) as { rows: Row[] };
  assert.deepEqual(ledger.rows.filter(row => row.expense.id.startsWith("oct")).map(row => row.compensation.state), ["invoiced", "invoiced"]);
});

test("сводка месяца считает только включённые в расчёт траты; для траты в EUR сумма компенсации равна сумме траты", async t => {
  const { call, rows, pick } = await fixture(t);
  const october = { contractId: "direct", month: "2026-10" };
  const summary = async () => {
    const value = await call("billing.overview", october) as { compensationEurMinor: string | null; compensationNeedsConversion: boolean };
    return [value.compensationEurMinor, value.compensationNeedsConversion];
  };
  assert.deepEqual(await summary(), ["0", false]);
  await assert.rejects(call("billing.preview", { ...october, compensations: [{ ...pick(rows[0]), eurMinor: "1" }] }),
    { code: "invalid", message: "Сумма компенсации в EUR должна совпадать с суммой траты." });
  const selection = { ...october, compensations: [pick(rows[0])] };
  const preview = await call("billing.preview", selection) as { digest: string };
  await call("billing.close", { ...selection, expectedVersion: 0, expectedDigest: preview.digest });
  assert.deepEqual(await summary(), ["45000", false]);
});
