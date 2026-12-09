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
  await restore(target, old);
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
  await restore(fresh, snapshot);
  assert.deepEqual(openExpenseMarks(fresh).view(key).compensation, { state: "due", clientId: "client-k" });
});

async function withVersions(t: import("node:test").TestContext) {
  const { quarterFixture, scope } = await import("../server/quarter-fixture.ts");
  const { calculation: calculationSchema } = await import("../../src/core/billing/contracts.ts");
  const { calculateItq } = await import("../../src/core/billing/calculation.ts");
  const { calendarWindow } = await import("../../src/core/time/calendar.ts");
  const { openBillingStore } = await import("../../src/adapters/bb/billing/store.ts");
  const { sha256 } = await import("../../src/adapters/bb/mactower-snapshot.ts");
  const host = await quarterFixture(t);
  const { rpc, token } = host;
  await rpc("registry.add", { token, kind: "project", id: scope.projectId, clientId: "customer", name: "Synthetic project" });
  const storage = host.bb.storage.database();
  const db = { exec: (sql: string) => storage.exec(sql),
    prepare: (sql: string) => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const value = { projectId: scope.projectId, id: "billed-once", supplier: "Учебный поставщик", category: "other",
    date: "2026-10-10", minor: "45000", currency: "EUR", basis: "Учебная трата" };
  await rpc("expense_save", { token, ...value });
  const original = await rpc("expense_original_upload", { token, projectId: scope.projectId, expenseId: value.id, kind: "invoice",
    name: "invoice.pdf", source: { kind: "manual" }, content: Buffer.from("%PDF-1.7\nУчебный счёт\n%%EOF\n").toString("base64") }) as { id: string };
  const [stored] = [...(await import("../../src/adapters/bb/expenses/store.ts")).openExpenseStore(storage).readOriginals(scope.projectId)];
  const day = "2026-10-01";
  const close = (version: number, compensations: unknown[]) => {
    const calculation = calculationSchema.parse(calculateItq({
      month: "2026-10", contract: { contractId: "itq", versionId: "v1", source: "Договор", eurSurcharge: "2",
        surchargeSource: "Договор", issuanceChannel: "accounting" },
      calendar: { ...calendarWindow("month", day), totalSeconds: 3600, readyToClose: true,
        entries: [{ day, seconds: 3600, startedAt: `${day}T08:00:00Z`, origin: "jira", state: "submitted",
          target: { projectId: scope.projectId, contractId: "itq", taskId: "TEST-1", jira: null },
          jira: { instance: "test", issueKey: "TEST-1" }, remoteId: "1", localId: null, needsReview: false }] },
      fx: { status: "official", date: "2026-10-28", source: "Источник", calendarSource: "Календарь", baseCurrency: "RUB",
        rates: { RUB: { nominal: 1, value: "1" }, EUR: { nominal: 1, value: "98" }, USD: { nominal: 1, value: "90" } } },
      compensations: compensations as never,
    }, () => ({ kind: "rate", id: "rate", contractId: "itq", projectId: scope.projectId, startsOn: day,
      endsBefore: null, currency: "RUB", unit: "hour", minor: String(290000 + version), source: "Ставка" })));
    openBillingStore(db).close({ contractId: "itq", month: "2026-10", calculation, digest: sha256(JSON.stringify(calculation)),
      confirmationId: null, closedAt: "2026-10-28T00:00:00Z", closedBy: "ledger-owner" }, version - 1);
  };
  const { bytes: _bytes, ...metadata } = stored;
  return { ...host, db, scope, value, original, close, metadata };
}

test("трату из любой прежней версии расчёта нельзя перенести: копии продолжают сниматься", async t => {
  const { rpc, token, db, value, original, close, metadata } = await withVersions(t);
  assert.ok(original.id);
  close(1, [{ projectId: value.projectId, expenseId: value.id, eurMinor: "45000", basis: "Учебное основание", expense: value, originals: [metadata] }]);
  close(2, []);
  const key = { projectId: value.projectId, expenseId: value.id };
  await assert.rejects(rpc("expenses.update", { token, ...key, expense: { ...value, projectId: "_general" } }),
    { code: "conflict", message: "Трата входила в расчёт месяца, хотя бы в прежнюю версию: перенести её в другой проект нельзя, исправить поля можно." });
  await rpc("expenses.update", { token, ...key, expense: { ...value, supplier: "Исправленный поставщик" } });
  assert.ok(capture(db, "2026-12-01T00:00:00Z", 5_000_000).length > 0);
});

test("копия снимается после переноса траты, которая не входила в расчёт", async t => {
  const { rpc, token, db, value } = await withVersions(t);
  const key = { projectId: value.projectId, expenseId: value.id };
  await rpc("expenses.update", { token, ...key, expense: { ...value, projectId: "_general" } });
  const snapshot = decode(capture(db, "2026-12-01T00:00:00Z", 5_000_000));
  assert.equal(snapshot.tables.ledger_expense_originals.length, 1);
  assert.equal(snapshot.tables.ledger_expense_originals[0][0], "_general");
});
