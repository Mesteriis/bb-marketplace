import { DatabaseSync } from "node:sqlite";
import { capture, decode, initializeBackupProfile, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountingContext } from "../../src/adapters/bb/reconciliation/accounting.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";
import { createRegistryStore } from "../../src/adapters/bb/registry/store.ts";
import { createTaxPlanningStore } from "../../src/adapters/bb/tax-planning/store.ts";
import { quarterFixture, request, scope } from "../server/quarter-fixture.ts";

async function setup(t: TestContext) {
  const { rpc, token, bb, close, attach } = await quarterFixture(t);
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input });
  await call("registry.add", { kind: "client", id: "worker", businessId: "test-tax", name: "Synthetic employee" });
  await call("registry.add", { kind: "contract", id: "job", clientId: "worker", reference: "Synthetic employment", importedArchive: "salary-archive" });
  await call("registry.add", { kind: "project", id: scope.projectId, clientId: "customer", name: "Synthetic project",
    jiraInstance: "stub", jiraProjectKey: "TEST" });
  const business = { clientId: "customer", contractId: "itq" };
  const employee = { clientId: "worker", contractId: "job" };
  await call("registry.setSettlement", { ...business, accountId: "business-bank", currency: "EUR", contour: "autonomo" });
  await call("registry.setSettlement", { ...employee, accountId: "salary-bank", currency: "EUR", contour: "employment" });
  const db = bb.storage.database();
  db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('business-bank','payment','2026-10-15','-15000','EUR','business'),
    ('salary-bank','salary','2026-10-15','-15000','EUR','salary'),
    ('legacy-bank','legacy','2026-10-15','1234','GBP','legacy');
    INSERT INTO imported_invoices VALUES ('test-archive',2026,1,'2026-10','EUR','10000',X'00','x',X'00','y'),
    ('legacy-archive',2026,9001,'2026-10','GBP','1234',X'00','x',X'00','y');`);
  return { call, db, business, employee, close, attach };
}

test("архив сверки берётся из выбранного договора autónomo", async t => {
  const { call, db, business, employee } = await setup(t);
  const second = { clientId: "customer", contractId: "second" };
  await call("registry.add", { kind: "contract", id: second.contractId, clientId: second.clientId, reference: "Second" });
  await call("registry.setSettlement", { ...second, accountId: "second-bank", currency: "EUR", contour: "autonomo" });
  await call("registry.add", { kind: "contract", id: "archive-contract", clientId: "customer",
    reference: "Archive contract", importedArchive: "mactower" });
  await call("registry.setSettlement", { clientId: "customer", contractId: "archive-contract",
    accountId: "archive-bank", currency: "EUR", contour: "autonomo" });
  const storage = {
    exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  const accounting = accountingContext(storage, createRegistryStore(storage), { role: "owner", id: "ledger-owner" });
  assert.equal(accounting.invoiceArchive({ ...business, contractId: "archive-contract" }), "mactower");
  assert.equal(accounting.invoiceArchive(second), null);
  assert.equal(accounting.invoiceArchive(employee), null);
});

test("банковские операции и каталог ограничены выбранным клиентом и счётом даже при совпадающей валюте", async t => {
  const { call, business, employee } = await setup(t);
  assert.deepEqual((await call("workspace.reporting", business) as { accounts: string[] }).accounts, ["business-bank"]);
  assert.deepEqual((await call("workspace.reporting", employee) as { invoices: unknown[] }).invoices, []);
  const rows = await call("bank.unmatched", { ...business, account: "business-bank" }) as { id: string; minor: string }[];
  assert.deepEqual(rows.map(({ id, minor }) => [id, minor]), [["payment", "-15000"]]);
  await assert.rejects(call("bank.unmatched", { ...business, account: "salary-bank" }), { code: "invalid" });
  await assert.rejects(call("bank.unmatched", { account: "salary-bank" }), { code: "invalid" });
  assert.equal((await call("bank.unmatched", { account: "legacy-bank" }) as unknown[]).length, 1);
  await assert.rejects(call("bank.previewImport", { ...business, account: "business-bank",
    csv: "id,date,amount,currency,description\nforeign,2026-10-15,1.00,RUB,Fixture" }), { code: "invalid" });
  const invoice = { archive: "test-archive", year: 2026, number: 1 };
  await assert.rejects(call("bank.balance", { ...employee, ...invoice }), { code: "invalid" });
  await assert.rejects(call("bank.balance", invoice), { code: "invalid" });
  const legacy = { archive: "legacy-archive", year: 2026, number: 9001 };
  assert.deepEqual((await call("workspace.reporting") as { invoices: unknown[] }).invoices, [legacy]);
  assert.equal((await call("bank.balance", legacy) as { remainingMinor: string }).remainingMinor, "1234");
});

test("остаток и предложение сверки относятся к одному счёту", async t => {
  const { call, db, business } = await setup(t);
  const invoice = { archive: "test-archive", year: 2026, number: 1 };
  db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('business-bank','business-in','2026-10-15','6000','EUR','business'),
    ('salary-bank','salary-in','2026-10-15','3000','EUR','salary')`);
  await assert.rejects(call("bank.propose", { ...business, invoice, feeMinor: "0",
    operation: { account: "salary-bank", id: "salary-in" } }), { code: "invalid" });
  const input = { ...business, invoice, feeMinor: "0", operation: { account: "business-bank", id: "business-in" } };
  const proposal = await call("bank.propose", input) as { token: string };
  await call("bank.confirm", { ...input, confirmation: proposal.token, reason: "partial_payment" });
  assert.deepEqual(await call("bank.balance", { ...business, ...invoice }), {
    currency: "EUR", totalMinor: "10000", paidMinor: "6000", netMinor: "6000", feeMinor: "0", remainingMinor: "4000",
  });
  await call("registry.setSettlement", { ...business, accountId: "replacement-bank", contour: "autonomo", currency: "EUR" });
  await assert.rejects(call("bank.unmatched", { account: "business-bank" }), { code: "invalid" });
  assert.deepEqual((await call("workspace.reporting") as { accounts: string[] }).accounts, ["legacy-bank"]);
});

test("закрытие месяца и готовность квартала используют только расчётный контур ITQ", async t => {
  const { call, db } = await setup(t);
  db.exec("INSERT INTO ledger_bank_operations VALUES ('salary-bank','salary-in','2026-10-15','15555','EUR','salary')");
  const checks = await call("workspace.monthChecks", { month: "2026-10", contractId: "itq" }) as { id: string; completed: boolean }[];
  assert.equal(checks.find(row => row.id === "bank")?.completed, true);
  assert.deepEqual(await call("export.quarterReadiness", { ...scope, projectId: "employment-project" }), { ready: false, invoices: [] });
});

test("явный учёт поступления без счёта снимает блокировку в обоих месяцах окна", async t => {
  const { call, db, business, employee } = await setup(t);
  db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('business-bank','interest','2026-10-15','123','EUR','Bank interest'),
    ('business-bank','invoice-in','2026-11-30','6000','EUR','Invoice receipt')`);
  async function bankCheck(month: string) {
    const checks = await call("workspace.monthChecks", { month, contractId: "itq" }) as { id: string; completed: boolean }[];
    return checks.find(row => row.id === "bank")?.completed;
  }
  assert.equal(await bankCheck("2026-10"), false);
  assert.equal(await bankCheck("2026-11"), false);
  const input = { ...business, operation: { account: "business-bank", id: "interest" }, reason: "Банковские проценты" };
  await assert.rejects(call("bank.accountNonInvoice", { ...input, ...employee }), { code: "invalid" });
  await assert.rejects(call("bank.accountNonInvoice", { ...input, reason: " " }), { code: "invalid" });
  const result = await call("bank.accountNonInvoice", input) as { author: string; reason: string };
  assert.equal(result.author, "ledger-owner");
  assert.equal(result.reason, input.reason);
  assert.deepEqual(await call("bank.accountNonInvoice", input), result);
  await assert.rejects(call("bank.accountNonInvoice", { ...input, reason: "Другая причина" }), { code: "invalid" });
  assert.equal(await bankCheck("2026-10"), true);
  assert.equal(await bankCheck("2026-11"), false, "Несопоставленная оплата счёта продолжает блокировать.");
  const invoice = { archive: "test-archive", year: 2026, number: 1 };
  assert.equal((await call("bank.balance", { ...business, ...invoice }) as { remainingMinor: string }).remainingMinor, "10000");
  await assert.rejects(call("bank.propose", { ...business, invoice, operation: input.operation, feeMinor: "0" }), { code: "invalid" });
  const payment = { ...business, invoice, operation: { account: "business-bank", id: "invoice-in" }, feeMinor: "0" };
  const proposal = await call("bank.propose", payment) as { token: string };
  await call("bank.confirm", { ...payment, confirmation: proposal.token, reason: "partial_payment" });
  assert.equal(await bankCheck("2026-11"), true);
  assert.equal(await bankCheck("2026-12"), true);
  await assert.rejects(call("bank.accountNonInvoice", { ...input, operation: payment.operation }), { code: "invalid" });
});

test("AEAT проверяет клиента и контур сервера при совпадающих валюте, дате, сумме и налогоплательщике", async t => {
  // The clock after the IV quarter 2026 the declaration is for (it ran on the real clock; tails of K3, move 1: a declaration
  // for a period not ended is refused).
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-20T10:00:00Z") });
  const { call, db, business, employee } = await setup(t);
  const add = (input: object) => call("taxArchive.add", input);
  await add({ kind: "period", id: "p", taxpayerId: "test-tax", year: 2026, code: "4T" });
  await add({ kind: "document", id: "file", periodId: "p", name: "test.pdf", contentType: "application/pdf",
    contentBase64: "YWJj", issuedOn: "2026-10-15" });
  await add({ kind: "declaration", id: "declaration", periodId: "p", model: "303", formVersion: "fixture",
    documentId: "file", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await add({ kind: "payment", id: "aeat-payment", periodId: "p", declarationId: "declaration", documentId: "file",
    paidOn: "2026-10-15", minor: "15000", reference: "Recibo" });
  const wrong = { paymentId: "aeat-payment", account: "salary-bank", operationId: "salary", reason: "Synthetic receipt" };
  await assert.rejects(call("taxPlanning.matchPayment", wrong), { code: "invalid" });
  await assert.rejects(call("taxPlanning.matchPayment", { ...wrong, clientId: employee.clientId }), { code: "invalid" });
  await assert.rejects(call("taxPlanning.matchPayment", { ...wrong, clientId: business.clientId }), { code: "invalid" });
  const good = { ...wrong, account: "business-bank", operationId: "payment" };
  assert.equal((await call("taxPlanning.matchPayment", { ...good, clientId: business.clientId }) as { account: string }).account, "business-bank");
  assert.equal((await call("taxPlanning.matchPayment", good) as { operationId: string }).operationId, "payment");

  await add({ kind: "payment", id: "legacy-payment", periodId: "p", declarationId: "declaration", documentId: "file",
    paidOn: "2026-10-15", minor: "9900", reference: "Fixture" });
  db.exec("UPDATE ledger_bank_operations SET minor='-9900' WHERE account='salary-bank'");
  db.prepare("INSERT INTO ledger_tax_planning_bank_matches VALUES (?, ?, ?, ?)").run("legacy-payment", "salary-bank", "salary",
    JSON.stringify({ ...wrong, paymentId: "legacy-payment", confirmedBy: "ledger-owner", confirmedAt: "2026-10-16T00:00:00.000Z" }));
  const owner = { id: "ledger-owner", role: "owner" as const };
  const store = createTaxPlanningStore({
    exec: sql => db.exec(sql),
    prepare: sql => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  }, { read: () => ({ source: "Fixture", data: { entries: [{ side: "output", recognizedOn: "2026-11-15", vatMinor: "21000" }] },
    gaps: [] }) }, () => "2026-12-31");
  store.saveProfile(owner, {
    id: "general", taxpayerId: "test-tax", startsOn: "2026-01-01", endsBefore: null,
    regime: { territory: "common", rule: "vat-general", cadence: "quarterly" },
    verification: { checkedOn: "2026-01-05", gestor: "Fixture", reference: "Fixture" },
  });
  await store.saveForecast(owner, { id: "forecast", taxpayerId: "test-tax", profileId: "general", on: "2026-12-31" });
  const compare = { id: "forecast", model: "303" };
  await assert.rejects(call("taxPlanning.compare", { ...compare, clientId: employee.clientId }), { code: "invalid" });
  const result = await call("taxPlanning.compare", { ...compare, clientId: business.clientId }) as {
    paidMinor: string; differenceMinor: string; payments: { id: string; bank: { operationId: string } }[];
  };
  assert.equal(result.paidMinor, "15000");
  assert.equal(result.differenceMinor, "-6000");
  assert.deepEqual(result.payments.map(row => [row.id, row.bank.operationId]), [["aeat-payment", "payment"]]);
});

test("квартальная выгрузка не содержит зарплатных операций и сумм", async t => {
  const { call, db, close, attach } = await setup(t);
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");
  db.exec("UPDATE ledger_bank_operations SET minor='-95555' WHERE account='salary-bank'");
  await assert.rejects(call("export.issueQuarter", { ...request, accounts: ["salary-bank"] }), { code: "invalid" });
  await assert.rejects(call("export.issueQuarter", { ...request, accounts: ["business-bank", "salary-bank"] }), { code: "invalid" });
  await call("export.issueQuarter", { ...request, accounts: ["business-bank"] });
  const saved = await call("export.readQuarter", { id: request.id, format: "xlsx" }) as { contentBase64: string };
  const dir = mkdtempSync(join(tmpdir(), "ledger-isolation-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "quarter.xlsx");
  writeFileSync(file, Buffer.from(saved.contentBase64, "base64"));
  const xml = execFileSync("unzip", ["-p", file, "xl/worksheets/sheet*.xml"], { encoding: "utf8" });
  assert.match(xml, /business-bank/);
  assert.match(xml, /-15000/);
  assert.doesNotMatch(xml, /salary-bank|-95555|>salary</);
});

test("снимок сохраняет явный учёт и scoped-токен подтверждения инвойса", async t => {
  const { call, db, business } = await setup(t);
  const source = { exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  db.prepare("UPDATE imported_invoices SET record_hash=?, pdf_hash=?").run(sha256(Buffer.from([0])), sha256(Buffer.from([0])));
  db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('business-bank','interest','2026-10-15','123','EUR','Bank interest'),
    ('business-bank','invoice-in','2026-10-15','6000','EUR','Invoice receipt')`);
  const classified = await call("bank.accountNonInvoice", { ...business, operation: { account: "business-bank", id: "interest" },
    reason: "Банковские проценты" });
  const input = { ...business, operation: { account: "business-bank", id: "invoice-in" },
    invoice: { archive: "test-archive", year: 2026, number: 1 }, feeMinor: "0" };
  const proposal = await call("bank.propose", input) as { token: string };
  await call("bank.confirm", { ...input, confirmation: proposal.token, reason: "partial_payment" });

  const snapshot = decode(capture(source, "2026-11-30T00:00:00.000Z", 50_000));
  assert.equal(preview(source, snapshot).ledger_bank_non_invoice, 1);
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());
  assert.equal(initializeBackupProfile(source, target), false);
  await restore(target, snapshot);
  const row = target.prepare("SELECT receipt FROM ledger_bank_non_invoice").get();
  assert.deepEqual(JSON.parse(String(row?.receipt)), classified);
  assert.equal(target.prepare("SELECT token FROM ledger_bank_payments").get()?.token, proposal.token);

  const corrupt = structuredClone(snapshot);
  const payment = corrupt.tables.ledger_bank_payments[0];
  const receipt = JSON.parse(String(payment[8]));
  receipt.selection.clientId = "worker";
  payment[8] = JSON.stringify(receipt);
  assert.throws(() => preview(source, corrupt), /целостност/u);
});

test("снимок до появления отметок восстанавливается с пустым реестром учёта", async t => {
  const { db } = await setup(t);
  const source = { exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  const before = decode(readFileSync(new URL("./snapshot-before-non-invoice.json", import.meta.url)));
  before.tables.ledger_time_assignments.push(["jira", "88", "EDGR-7", "gold"]);
  assert.equal(preview(source, before).ledger_bank_non_invoice, 0);
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());
  assert.equal(initializeBackupProfile(source, target), false);
  target.exec("ALTER TABLE ledger_time_assignments DROP COLUMN contract_id");
  assert.equal(initializeBackupProfile(source, target), false);
  await restore(target, before);
  assert.deepEqual({ ...target.prepare("SELECT instance, remote_id, task_id, project_id, contract_id FROM ledger_time_assignments").get() },
    { instance: "jira", remote_id: "88", task_id: "EDGR-7", project_id: "gold", contract_id: null });
  assert.deepEqual({ ...target.prepare("SELECT id, minor FROM ledger_bank_operations").get() },
    { id: "addressed-later", minor: "123" });
  assert.equal(target.prepare("SELECT count(*) AS total FROM ledger_bank_non_invoice").get()?.total, 0);
});

test("выданный счёт и прежнее сопоставление доступны после снятия привязки импортированного архива", async t => {
  const { call, db, business, close, attach } = await setup(t);
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");
  const invoice = { archive: "test-archive", year: 2026, number: 6 };
  const operation = { account: "business-bank", id: "previous-payment" };
  db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('business-bank','previous-payment','2026-12-02','2901','EUR','Previously matched invoice'),
    ('business-bank','previous-import','2026-12-02','10000','EUR','Previously matched import')`);
  async function match(paymentId: string, number: number) {
    const proposal = { ...business, operation: { account: "business-bank", id: paymentId },
      invoice: { archive: "test-archive", year: 2026, number }, feeMinor: "0" };
    const { token } = await call("bank.propose", proposal) as { token: string };
    const confirmation = { ...proposal, confirmation: token, reason: null };
    return { confirmation, receipt: await call("bank.confirm", confirmation) };
  }
  const { confirmation, receipt: prior } = await match("previous-payment", 6);
  await match("previous-import", 1);

  await call("registry.update", { kind: "contract", id: "itq", clientId: "customer", reference: "ITQ" });
  // The carried-over invoice № 1 is no longer the contract's: the guard shows it, the owner confirms the correction.
  const check = await call("settlements.check", {}) as { ok: boolean; extra: string[]; changed: string[] };
  assert.equal(check.ok, false);
  const repair = await call("settlements.previewRepair", { on: "2026-12-05" }) as { steps: { action: string }[]; token: string };
  assert.deepEqual(repair.steps.map(step => step.action), ["storno", "storno"]);
  await call("settlements.repair", { requestId: "8a9d6f2e-2f3c-4f39-9d6b-3d6c3c1f7a11", on: "2026-12-05", confirmation: repair.token });
  assert.equal((await call("settlements.check", {}) as { ok: boolean }).ok, true);
  const result = await call("workspace.reporting", business) as { invoices: unknown[]; invoiceConflicts: unknown[]; insights: unknown[] };
  assert.deepEqual(result.invoices, [{ archive: "test-archive", year: 2026, number: 6 }]);
  assert.deepEqual(result.invoiceConflicts, []);
  assert.deepEqual(result.insights, [{
    currency: "EUR", periods: [{ id: "2026-12", label: "2026-12", receivedMinor: "2901", spentMinor: null }],
    // K1: counted by the settlements register after the correction (invoice № 1 reversed off the contract, kept in history).
    payments: { periodLabel: "Все счета договора", paid: 1, partial: 0, unpaid: 0 },
  }]);
  assert.deepEqual(await call("bank.balance", { ...business, ...invoice }), {
    currency: "EUR", totalMinor: "2901", paidMinor: "2901", netMinor: "2901", feeMinor: "0", remainingMinor: "0",
  });
  assert.deepEqual(await call("bank.confirm", confirmation), prior);
  await assert.rejects(call("bank.balance", { ...business, archive: "test-archive", year: 2026, number: 1 }), { code: "invalid" });
  await assert.rejects(call("bank.balance", { ...business, archive: "other", year: 2026, number: 6 }), { code: "invalid" });
  await assert.rejects(call("bank.balance", invoice), { code: "invalid" });

  db.exec(`INSERT INTO imported_invoices VALUES ('other',2026,7,'2026-10','EUR','10000',X'00','x',X'00','y')`);
  await call("registry.update", { kind: "contract", id: "itq", clientId: "customer", reference: "ITQ", importedArchive: "other" });
  const rebound = await call("workspace.reporting", business) as { invoices: unknown[] };
  assert.deepEqual(rebound.invoices, [
    { archive: "other", year: 2026, number: 7 },
    { archive: "test-archive", year: 2026, number: 6 },
  ]);
  assert.deepEqual(await call("bank.confirm", confirmation), prior);
});

test("закреплённый за новым договором архив сразу исключается из общей сверки", async t => {
  const { call, db } = await setup(t);
  db.exec(`INSERT INTO imported_invoices VALUES ('owned',2026,99,'2026-10','EUR','10000',X'00','x',X'00','y')`);
  await call("registry.add", { kind: "contract", id: "before-settlement", clientId: "customer",
    reference: "Synthetic contract without settlement", importedArchive: "owned" });
  const result = await call("workspace.reporting") as { invoices: unknown[] };
  assert.deepEqual(result.invoices, [{ archive: "legacy-archive", year: 2026, number: 9001 }]);
  await assert.rejects(call("bank.balance", { archive: "owned", year: 2026, number: 99 }), { code: "invalid" });
  await assert.rejects(call("bank.balance", { clientId: "customer", contractId: "before-settlement",
    archive: "owned", year: 2026, number: 99 }), { code: "invalid" });
});

test("штатно выпущенный счёт доступен для scoped сверки и сохраняется при восстановлении", async t => {
  const { call, db, business, employee, close, attach } = await setup(t);
  const closed = close("2026-11", 1);
  assert.ok(closed.calculation.kind === "calculated");
  assert.equal(closed.calculation.totalEurMinor, "2901");
  const original = await attach("2026-11", 1, "2026-12-01") as { number: string; sha256: string };
  assert.equal(original.number, "6");
  const invoice = { archive: "test-archive", year: 2026, number: 6 };
  assert.equal(db.prepare("SELECT number FROM imported_invoices WHERE number=6").get(), undefined);
  const { invoices } = await call("workspace.reporting", business) as { invoices: unknown[] };
  assert.deepEqual(invoices, [invoice, { ...invoice, number: 1 }]);
  assert.equal((await call("bank.balance", { ...business, ...invoice }) as { remainingMinor: string }).remainingMinor, "2901");
  await assert.rejects(call("bank.balance", { ...employee, ...invoice }), { code: "invalid" });
  await assert.rejects(call("bank.balance", invoice), { code: "invalid" });

  async function importPayment(account: string, selection: typeof business) {
    const statement = { ...selection, account,
      csv: "id,date,amount,currency,description\nledger-issued,2026-12-02,29.01,EUR,Issued invoice" };
    const { token } = await call("bank.previewImport", statement) as { token: string };
    await call("bank.applyImport", { ...statement, confirmation: token });
  }
  await importPayment("business-bank", business);
  await importPayment("salary-bank", employee);
  const input = { ...business, invoice, operation: { account: "business-bank", id: "ledger-issued" }, feeMinor: "0" };
  await assert.rejects(call("bank.propose", { ...input, operation: { ...input.operation, account: "salary-bank" } }),
    { code: "invalid" });
  const proposal = await call("bank.propose", input) as { token: string };
  const confirmation = { ...input, confirmation: proposal.token, reason: null };
  const confirmed = await call("bank.confirm", confirmation);
  assert.deepEqual(await call("bank.confirm", confirmation), confirmed);
  assert.equal((await call("bank.balance", { ...business, ...invoice }) as { remainingMinor: string }).remainingMinor, "0");

  const source = { exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  db.prepare("UPDATE imported_invoices SET record_hash=?, pdf_hash=?").run(sha256(Buffer.from([0])), sha256(Buffer.from([0])));
  const snapshot = decode(capture(source, "2026-12-03T00:00:00.000Z", 50_000));
  assert.equal(preview(source, snapshot).ledger_bank_payments, 1);
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());
  assert.equal(initializeBackupProfile(source, target), false);
  await restore(target, snapshot);
  const payment = target.prepare("SELECT receipt FROM ledger_bank_payments").get();
  assert.deepEqual(JSON.parse(String(payment?.receipt)), confirmed);
  const issued = target.prepare("SELECT body FROM ledger_billing_documents").get();
  assert.equal(JSON.parse(String(issued?.body)).sha256, original.sha256);
  assert.equal(target.prepare("SELECT number FROM imported_invoices WHERE number=6").get(), undefined);
  const actor = { id: "ledger-owner", role: "owner" as const };
  const registry = createRegistryStore(target);
  const restoredBank = createReconciliation(target, { accounting: accountingContext(target, registry, actor), issuedArchive: "test-archive" });
  assert.equal(restoredBank.balance(invoice, business).remainingMinor, "0");
  assert.deepEqual(restoredBank.confirm(input.operation, invoice, "0", proposal.token, null, business), confirmed);

  await call("registry.setSettlement", { ...business, accountId: "replacement-rub", currency: "RUB", contour: "autonomo" });
  assert.deepEqual((await call("workspace.reporting", business) as { invoices: unknown[] }).invoices, []);
  await assert.rejects(call("bank.balance", { ...business, ...invoice }), { code: "invalid" });
});

async function annualSeriesFixture(t: TestContext) {
  const fixture = await setup(t);
  const { call, close } = fixture;
  const second = { clientId: "customer", contractId: "second" };
  await call("registry.add", { kind: "contract", id: second.contractId, clientId: second.clientId, reference: "Second" });
  await call("registry.setSettlement", { ...second, accountId: "second-bank", currency: "EUR", contour: "autonomo" });
  close("2026-11", 1);
  close("2026-11", 1, second.contractId);
  const contentBase64 = Buffer.from("%PDF-1.7\nSynthetic invoice\n%%EOF").toString("base64");
  const document = { month: "2026-11", version: 1, kind: "issued", number: "6",
    channel: "accounting", reference: "Synthetic issuance", name: "original.pdf", issuedOn: "2026-12-01", contentBase64 };
  return { ...fixture, second, document };
}

const annualNumberConflict = { code: "conflict", message: "Счёт с таким номером за этот год уже зарегистрирован." };

test("годовой номер выпущенного счёта занят и для договора с другим счётом", async t => {
  const { call, document, second } = await annualSeriesFixture(t);
  await call("billing.attach", { ...document, contractId: "itq" });
  await assert.rejects(call("billing.attach", { ...document, contractId: second.contractId }), annualNumberConflict);
  const revision = await call("billing.attach", { ...document, contractId: "itq", name: "replacement.pdf" }) as { revision: number };
  assert.equal(revision.revision, 2);
  const signed = await call("billing.attach", { ...document, contractId: "itq", kind: "signed", name: "signed.pdf" }) as { revision: number };
  assert.equal(signed.revision, 3);
  assert.deepEqual(await call("billing.documents", { contractId: "second", month: "2026-11", version: 1 }), []);
});

test("перенесённый счёт из другого архива занимает годовой номер", async t => {
  const { call, db, document } = await annualSeriesFixture(t);
  db.exec("INSERT INTO imported_invoices VALUES ('unrelated',2026,42,'2026-10','GBP','10000',X'00','x',X'00','y')");
  await assert.rejects(call("billing.attach", { ...document, contractId: "itq", number: "42" }), annualNumberConflict);
  const textual = await call("billing.attach", { ...document, contractId: "itq", number: "0042" }) as { number: string };
  assert.equal(textual.number, "0042");
});

test("общий годовой ключ различает новый счёт и ревизию одного договора", async t => {
  const { call, close, document } = await annualSeriesFixture(t);
  await call("billing.attach", { ...document, contractId: "itq" });
  close("2026-10", 1);
  await assert.rejects(call("billing.attach", { ...document, contractId: "itq", month: "2026-10" }), annualNumberConflict);
  const revision = await call("billing.attach", { ...document, contractId: "itq", name: "next.pdf" }) as { revision: number };
  assert.equal(revision.revision, 2);
});

test("общий годовой ключ помечает импортированные дубликаты из разных архивов", async t => {
  const { call, db, business } = await setup(t);
  db.exec("INSERT INTO imported_invoices VALUES ('unrelated',2026,1,'2026-10','EUR','10000',X'00','x',X'00','y')");
  const result = await call("workspace.reporting", business) as { invoices: unknown[]; invoiceConflicts: unknown[] };
  assert.deepEqual(result.invoices, []);
  assert.deepEqual(result.invoiceConflicts, [{ archive: "test-archive", year: 2026, number: 1 }]);
});

test("одинаковый строковый номер 0042 нельзя зарегистрировать на втором договоре", async t => {
  const { call, document, second } = await annualSeriesFixture(t);
  const original = await call("billing.attach", { ...document, contractId: "itq", number: "0042" }) as { number: string };
  assert.equal(original.number, "0042");
  await assert.rejects(call("billing.attach", { ...document, contractId: second.contractId, number: "0042" }), annualNumberConflict);
});

test("конфликт выпуска и импорта виден в обоих каталогах и при чтении импортированного счёта", async t => {
  const { call, db, document, business, second } = await annualSeriesFixture(t);
  await call("billing.attach", { ...document, contractId: "itq" });
  await call("registry.update", { kind: "contract", id: "second", clientId: "customer", reference: "Second",
    importedArchive: "second-archive" });
  db.exec("INSERT INTO imported_invoices VALUES ('second-archive',2026,6,'2026-10','EUR','10000',X'00','x',X'00','y')");
  const issued = await call("workspace.reporting", business) as { invoices: unknown[]; invoiceConflicts: unknown[] };
  assert.deepEqual(issued.invoices, [{ archive: "test-archive", year: 2026, number: 1 }]);
  assert.deepEqual(issued.invoiceConflicts, [{ archive: "test-archive", year: 2026, number: 6 }]);
  await t.test("каталог импортированного счёта показывает конфликт", async () => {
    const imported = await call("workspace.reporting", second) as { invoices: unknown[]; invoiceConflicts: unknown[] };
    assert.deepEqual(imported.invoices, []);
    assert.deepEqual(imported.invoiceConflicts, [{ archive: "second-archive", year: 2026, number: 6 }]);
  });
  await t.test("остаток импортированного счёта недоступен", async () => {
    await assert.rejects(call("bank.balance", { ...second, archive: "second-archive", year: 2026, number: 6 }),
      { code: "invalid", message: "Номер счёта неоднозначен: за этот год зарегистрировано несколько счетов." });
  });
});

test("одинаковый номер допускается в другом году по дате выставления", async t => {
  // An issue is dated today at the latest (K1 audit): the stand's clock is in January 2027.
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-10T10:00:00Z") });
  const { call, document, second } = await annualSeriesFixture(t);
  await call("billing.attach", { ...document, contractId: "itq" });
  const result = await call("billing.attach", { ...document, contractId: second.contractId, issuedOn: "2027-01-02" }) as
    { number: string; issuedOn: string };
  assert.deepEqual([result.number, result.issuedOn], ["6", "2027-01-02"]);
});

for (const [number, expectedKey] of [["6", 6], ["0042", "0042"]] as const) {
  test(`старые выпущенные дубликаты ${number} конфликтуют в обоих каталогах до сверки`, async t => {
    const { call, db, document, business, second } = await annualSeriesFixture(t);
    await call("billing.attach", { ...document, contractId: "itq", number });
    db.exec(`INSERT INTO ledger_billing_documents
      SELECT 'second', month, version, revision, json_set(body, '$.contractId', 'second'), pdf
      FROM ledger_billing_documents WHERE contract_id='itq'`);
    for (const [selection, expected] of [[business, [{ archive: "test-archive", year: 2026, number: 1 }]], [second, []]] as const) {
      const { invoices, invoiceConflicts } = await call("workspace.reporting", selection) as { invoices: unknown[]; invoiceConflicts: unknown[] };
      assert.deepEqual(invoices, expected);
      assert.deepEqual(invoiceConflicts, [{ archive: "test-archive", year: 2026, number: expectedKey }]);
      await assert.rejects(call("bank.balance", { ...selection, archive: "test-archive", year: 2026, number: expectedKey }), /неоднозначен/u);
    }
    const revision = await call("billing.attach", { ...document, contractId: "itq", number, name: "legacy-revision.pdf" }) as { revision: number };
    assert.equal(revision.revision, 2);
    assert.equal(db.prepare<[], { total: number }>("SELECT count(*) AS total FROM ledger_bank_payments").get()?.total, 0);
  });
}

test("дубли номера и года исключаются из каталога и не подменяют подтверждённый оригинал", async t => {
  const { call, db, business, close, attach } = await setup(t);
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");
  const invoice = { archive: "test-archive", year: 2026, number: 6 };
  const operation = { account: "business-bank", id: "first" };
  db.exec(`INSERT INTO ledger_bank_operations VALUES
    ('business-bank','first','2026-12-02','1000','EUR','Initial deposit'),
    ('business-bank','second','2026-12-03','1901','EUR','Second payment')`);
  const input = { ...business, invoice, operation, feeMinor: "0" };
  const proposal = await call("bank.propose", input) as { token: string };
  const confirmation = { ...input, confirmation: proposal.token, reason: "partial_payment" };
  const confirmed = await call("bank.confirm", confirmation);

  // Simulate an older database that allowed issuing multiple invoices with the same annual key.
  close("2026-10", 1);
  db.exec(`INSERT INTO ledger_billing_documents
    SELECT contract_id, '2026-10', version, revision, json_set(body, '$.month', '2026-10', '$.issuedOn', '2026-11-01'), pdf
    FROM ledger_billing_documents WHERE contract_id='itq' AND month='2026-11'`);
  const { invoices, invoiceConflicts } = await call("workspace.reporting", business) as {
    invoices: unknown[]; invoiceConflicts: unknown[];
  };
  assert.deepEqual(invoices, [{ ...invoice, number: 1 }]);
  assert.deepEqual(invoiceConflicts, [invoice]);
  await assert.rejects(call("bank.balance", { ...business, ...invoice }), /неоднозначен/u);
  await assert.rejects(call("bank.propose", { ...input, operation: { ...operation, id: "second" } }), /неоднозначен/u);
  assert.deepEqual(await call("bank.confirm", confirmation), confirmed);

  const source = { exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  db.prepare("UPDATE imported_invoices SET record_hash=?, pdf_hash=?").run(sha256(Buffer.from([0])), sha256(Buffer.from([0])));
  const snapshot = decode(capture(source, "2026-12-04T00:00:00.000Z", 50_000));
  assert.equal(preview(source, snapshot).ledger_bank_payments, 1);
  const payment = snapshot.tables.ledger_bank_payments[0];
  const receipt = JSON.parse(String(payment[8]));
  receipt.issued.sha256 = "0".repeat(64);
  payment[8] = JSON.stringify(receipt);
  assert.throws(() => preview(source, snapshot), /целостност/u);

  // An imported invoice colliding with one native invoice is ambiguous too.
  db.prepare("DELETE FROM ledger_billing_documents WHERE month=?").run("2026-10");
  db.exec("INSERT INTO imported_invoices VALUES ('test-archive',2026,6,'2026-11','EUR','9000',X'00','x',X'00','y')");
  assert.deepEqual((await call("workspace.reporting", business) as { invoices: unknown[] }).invoices, [{ ...invoice, number: 1 }]);
  await assert.rejects(call("bank.balance", { ...business, ...invoice }), /неоднозначен/u);
  assert.deepEqual(await call("bank.confirm", confirmation), confirmed);

  // Keep the receipt and replace the only currently visible source under its archive key.
  db.prepare("DELETE FROM ledger_billing_documents WHERE month=?").run("2026-11");
  await assert.rejects(call("bank.propose", { ...input, operation: { ...operation, id: "second" } }), {
    code: "invalid", message: "Под этим номером уже сверялся другой счёт.",
  });
});

test("выданный номер с префиксом и ведущими нулями сохраняется в сверке и копии", async t => {
  const { call, db, business, close } = await setup(t);
  close("2026-11", 1);
  const pdf = Buffer.from("%PDF-1.7\nSynthetic issued invoice\n%%EOF\n");
  await call("billing.attach", { contractId: business.contractId, month: "2026-11", version: 1,
    kind: "issued", number: "BB-0007", channel: "accounting", reference: "synthetic",
    name: "original.pdf", issuedOn: "2026-12-01", contentBase64: pdf.toString("base64") });
  const invoice = { archive: "test-archive", year: 2026, number: "BB-0007" };
  assert.deepEqual((await call("workspace.reporting", business) as { invoices: unknown[] }).invoices,
    [invoice, { ...invoice, number: 1 }]);
  await assert.rejects(call("bank.balance", { ...business, ...invoice, number: 7 }), { code: "invalid" });
  db.exec("INSERT INTO ledger_bank_operations VALUES ('business-bank','exact','2026-12-02','2901','EUR','Exact amount')");
  const input = { ...business, invoice, operation: { account: "business-bank", id: "exact" }, feeMinor: "0" };
  const { token } = await call("bank.propose", input) as { token: string };
  await call("bank.confirm", { ...input, confirmation: token, reason: null });
  assert.equal(db.prepare<[], { number: string }>("SELECT number FROM ledger_bank_payments").get()?.number, "BB-0007");
  assert.equal((await call("bank.balance", { ...business, ...invoice }) as { remainingMinor: string }).remainingMinor, "0");
  const source = { exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  db.prepare("UPDATE imported_invoices SET record_hash=?, pdf_hash=?").run(sha256(Buffer.from([0])), sha256(Buffer.from([0])));
  const snapshot = decode(capture(source, "2026-12-03T00:00:00.000Z", 50_000));
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());
  assert.equal(initializeBackupProfile(source, target), false);
  await restore(target, snapshot);
  assert.equal(target.prepare("SELECT number FROM ledger_bank_payments").get()?.number, "BB-0007");
});

test("профиль и снимок с целочисленным номером сохраняют прежнюю банковскую связь", async t => {
  const { call, db, business } = await setup(t);
  const invoice = { archive: "test-archive", year: 2026, number: 1 };
  const operation = { account: "business-bank", id: "legacy-link" };
  db.exec("INSERT INTO ledger_bank_operations VALUES ('business-bank','legacy-link','2026-10-15','6000','EUR','Legacy link')");
  const input = { ...business, invoice, operation, feeMinor: "0" };
  const { token } = await call("bank.propose", input) as { token: string };
  const confirmed = await call("bank.confirm", { ...input, confirmation: token, reason: "partial_payment" });

  const source = { exec: (sql: string) => db.exec(sql),
    prepare: (sql: string) => db.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) };
  db.prepare("UPDATE imported_invoices SET record_hash=?, pdf_hash=?").run(sha256(Buffer.from([0])), sha256(Buffer.from([0])));
  db.exec(`ALTER TABLE ledger_bank_payments RENAME TO new_payments;
    CREATE TABLE ledger_bank_payments (
      account TEXT NOT NULL, id TEXT NOT NULL,
      archive TEXT NOT NULL, year INTEGER NOT NULL, number INTEGER NOT NULL,
      net_minor TEXT NOT NULL, fee_minor TEXT NOT NULL, token TEXT NOT NULL, receipt TEXT NOT NULL,
      PRIMARY KEY (account, id),
      FOREIGN KEY (account, id) REFERENCES ledger_bank_operations (account, id)
    ) STRICT;
    INSERT INTO ledger_bank_payments SELECT * FROM new_payments ORDER BY rowid;
    DROP TABLE new_payments;
    CREATE INDEX ledger_bank_payments_invoice
      ON ledger_bank_payments (archive, year, number);`);
  const oldSnapshot = decode(capture(source, "2026-11-30T00:00:00.000Z", 50_000));
  const target = new DatabaseSync(":memory:");
  t.after(() => target.close());
  assert.equal(initializeBackupProfile(source, target), false);
  assert.equal(target.prepare("SELECT type FROM pragma_table_info('ledger_bank_payments') WHERE name='number'").get()?.type, "INTEGER");

  const actor = { id: "ledger-owner", role: "owner" as const };
  const accounting = accountingContext(source, createRegistryStore(source), actor);
  const bank = createReconciliation(source, { accounting, issuedArchive: "test-archive" });
  assert.deepEqual(bank.confirm(operation, invoice, "0", token, "partial_payment", business), confirmed);
  assert.equal(preview(source, oldSnapshot).ledger_bank_payments, 1);
  assert.equal(initializeBackupProfile(source, target), false);
  assert.equal(target.prepare("SELECT type FROM pragma_table_info('ledger_bank_payments') WHERE name='number'").get()?.type, "ANY");
  await restore(target, oldSnapshot);
  assert.equal(target.prepare("SELECT number FROM ledger_bank_payments").get()?.number, 1);
  assert.equal(target.prepare("SELECT token FROM ledger_bank_payments").get()?.token, token);
});
