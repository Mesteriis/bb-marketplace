import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./fixture.ts";

test("квартал без выставленных счетов читается без записи и блокирует выпуск", async t => {
  const { unlock, rpc } = await setup(t);
  const scope = { projectId: "test-project", taxpayerId: "test-tax", year: 2026, quarter: 4 };
  const token = await unlock();
  await assert.rejects(rpc("export.quarterReadiness", scope), { code: "forbidden" });
  assert.deepEqual(await rpc("export.quarterReadiness", { ...scope, token }), { invoices: [], ready: false });
  await assert.rejects(rpc("export.issueQuarter", {
    ...scope, token, id: "quarter-first", accounts: [], questions: [],
  }), { code: "conflict" });
  assert.deepEqual(await rpc("export.listQuarters", { ...scope, token }), []);
});

test("реальный RPC использует закреплённый проект, расчётный месяц и дату выставления", async t => {
  const { quarterFixture, scope, request } = await import("./quarter-fixture.ts");
  const { rpc, token, close, attach } = await quarterFixture(t);
  const input = { ...scope, token };
  close("2026-09", 1);
  close("2026-11", 1);
  assert.deepEqual(await rpc("export.quarterReadiness", input), {
    ready: false, invoices: [{ status: "expected", id: "itq:2026-11:1", month: "2026-11" }],
  });
  assert.deepEqual(await rpc("export.quarterReadiness", { ...input, projectId: "another" }), {
    ready: false, invoices: [],
  });
  await assert.rejects(rpc("export.issueQuarter", { ...request, token }), { code: "conflict" });
  await attach("2026-11", 1, "2026-12-01");
  assert.deepEqual(await rpc("export.quarterReadiness", input), {
    ready: true, invoices: [{ status: "issued", id: "itq:2026-11:1", number: "6", issuedOn: "2026-12-01" }],
  });
  const first = await rpc("export.issueQuarter", { ...request, token });
  const file = await rpc("export.readQuarter", { token, id: request.id, format: "zip" });
  close("2026-11", 2);
  await assert.rejects(rpc("export.issueQuarter", { ...request, token, id: "quarter-next" }), { code: "conflict" });
  assert.deepEqual(await rpc("export.issueQuarter", { ...request, token }), first);
  assert.deepEqual(await rpc("export.readQuarter", { token, id: request.id, format: "zip" }), file);
});

test("выпуск требует налогоплательщика расчётного договора и допускает исправление в том же запросе", async t => {
  const { quarterFixture, scope, request } = await import("./quarter-fixture.ts");
  const { rpc, token, close, attach } = await quarterFixture(t);
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");
  await rpc("registry.add", { token, kind: "business", id: "another-tax", name: "Synthetic other company" });
  for (const taxpayerId of ["typo-tax", "another-tax"]) {
    await assert.rejects(rpc("export.issueQuarter", { ...request, taxpayerId, token }), { code: "invalid" });
    assert.deepEqual(await rpc("export.listQuarters", { ...scope, taxpayerId, token }), []);
  }
  const input = { ...request, token };
  const saved = await rpc("export.issueQuarter", input);
  assert.deepEqual(await rpc("export.issueQuarter", input), saved);
  assert.deepEqual(await rpc("export.listQuarters", { ...scope, token }), [saved]);
});

test("архив AEAT сохраняет ссылку на точную выданную версию и её исходный ZIP", async t => {
  const { quarterFixture, request } = await import("./quarter-fixture.ts");
  const { rpc, token, close, attach } = await quarterFixture(t);
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");
  const period = { token, kind: "period", id: "year-quarter", taxpayerId: "test-tax", year: 2026, code: "4T" };
  await rpc("taxArchive.add", period);
  await rpc("taxArchive.add", { ...period, id: "wrong-quarter", code: "3T" });
  const first = await rpc("export.issueQuarter", { ...request, token });
  const file = await rpc("export.readQuarter", { token, id: request.id, format: "zip" });
  assert.deepEqual(await rpc("export.listArchivedQuarters", { token }), []);
  const archive = { token, id: request.id };
  await assert.rejects(rpc("export.archiveQuarter", { ...archive, id: "missing" }), { code: "not_found" });
  const result = await rpc("export.archiveQuarter", archive);
  assert.deepEqual(await rpc("export.archiveQuarter", archive), result);
  await rpc("export.issueQuarter", { ...request, id: "second-version", token });
  assert.deepEqual(await rpc("export.listArchivedQuarters", { token }), [first]);
  assert.deepEqual(await rpc("export.readQuarter", { token, id: request.id, format: "zip" }), file);
});

test("обзор читает рабочие проверки месяца, история показывает только совершённые операции", async t => {
  const { quarterFixture, scope, request } = await import("./quarter-fixture.ts");
  const { bb, rpc, token, close, attach, pdf } = await quarterFixture(t, { bindArchive: false });
  const input = { token, month: "2026-11", contractId: "itq" };
  const initial = await rpc("workspace.monthChecks", input) as { id: string; completed: boolean }[];
  assert.deepEqual(initial.map(({ id, completed }) => [id, completed]), [
    ["time", true], ["meetings", true], ["expenses", true], ["bank", true],
  ]);
  assert.deepEqual(await rpc("workspace.activity", { token }), []);
  const storage = bb.storage.database();
  storage.prepare("INSERT INTO mactower_import_runs VALUES ('synthetic-import', '2026-11-02T00:00:00Z', '{}')").run();
  const { createTimeStore } = await import("../../src/adapters/bb/time/store.ts");
  const time = createTimeStore({
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  });
  time.insert({
    id: "meeting-record", source: "meeting", sourceId: "test-meeting", state: "submitted", remoteId: "9",
    target: { projectId: scope.projectId, contractId: "itq", taskId: "TEST-1", jira: { instance: "test", issueKey: "TEST-1" } },
    startedAt: "2026-11-04T08:00:00Z", seconds: 3600, comment: "",
  });
  await rpc("registry.add", { token, kind: "project", id: scope.projectId, clientId: "customer",
    name: "Synthetic project", jiraInstance: "jira", jiraProjectKey: "TEST" });
  await rpc("expense_save", {
    token, projectId: scope.projectId, id: "receipt-expense", supplier: "Учебный поставщик", category: "other",
    date: "2026-11-12", minor: "2499", currency: "EUR", basis: "Учебный чек",
  });
  const { id: receiptId } = await rpc("expense_original_upload", {
    token, projectId: scope.projectId, expenseId: "receipt-expense", kind: "receipt", name: "test.pdf",
    source: { kind: "manual" }, content: pdf.toString("base64"),
  }) as { id: string };
  // An earlier version's receipt confirmation: history still shows it.
  storage.prepare("INSERT INTO ledger_confirmed_compensations VALUES (?, 'receipt-expense', ?, '2499', 'EUR', '2026-11-13T00:00:00.000Z')")
    .run(scope.projectId, receiptId);
  const invoice = { archive: "test-archive", year: 2026, number: 5 };
  storage.prepare("INSERT INTO imported_invoices VALUES ('test-archive', 2026, 5, '2026-10', 'EUR', '10000', X'', 'record', X'', 'pdf')").run();
  const statement = { token, account: "test-bank", csv: "id,date,amount,currency,description\nop,2026-10-12,59.50,EUR,Synthetic" };
  const batch = await rpc("bank.previewImport", statement) as { token: string };
  await rpc("bank.applyImport", { ...statement, confirmation: batch.token });
  const payment = { token, operation: { account: statement.account, id: "op" }, invoice, feeMinor: "50" };
  const proposal = await rpc("bank.propose", payment) as { token: string };
  await rpc("bank.confirm", { ...payment, confirmation: proposal.token, reason: "partial_payment_with_fee" });
  const resolved = await rpc("workspace.monthChecks", input) as typeof initial;
  assert.deepEqual(resolved.map(({ id, completed }) => [id, completed]), [
    ["time", true], ["meetings", true], ["expenses", true], ["bank", true],
  ]);
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");
  await rpc("export.issueQuarter", { ...request, token });
  await rpc("export.archiveQuarter", { token, id: request.id });
  const events = await rpc("workspace.activity", { token }) as { title: string }[];
  assert.deepEqual(events.map(event => event.title).sort(), [
    "Выпуск квартального пакета", "Выпуск счёта", "Закрытие месяца", "Пакет сохранён в архив AEAT",
    "Перенос MacTower", "Учтена встреча", "Подтверждена компенсация", "Подтверждена банковская сверка",
  ].sort());
  await assert.rejects(rpc("workspace.activity", {}), { code: "forbidden" });
});

test("неподтверждённый чек трудового договора больше не держит проверки месяца", async t => {
  const { quarterFixture, scope } = await import("./quarter-fixture.ts");
  const { rpc, token, pdf } = await quarterFixture(t);
  const contractId = "itq";
  const month = "2026-11";
  const projectId = scope.projectId;
  await rpc("registry.setSettlement", { token, clientId: "customer", contractId,
    contour: "employment", currency: "EUR", accountId: "salary-bank" });
  await rpc("registry.add", { token, kind: "project", id: projectId, clientId: "customer", name: "Synthetic employment project" });
  await rpc("expense_save", { token, projectId, id: "employment-expense", supplier: "Учебный поставщик",
    category: "other", date: "2026-11-12", minor: "2499", currency: "EUR", basis: "Учебный чек" });
  await rpc("expense_original_upload", { token, projectId, expenseId: "employment-expense", kind: "receipt",
    name: "test.pdf", source: { kind: "manual" }, content: pdf.toString("base64") });

  const bank = { token, clientId: "customer", contractId, account: "salary-bank",
    csv: "id,date,amount,currency,description\nsalary,2026-11-12,450.00,EUR,Synthetic payroll" };
  const batch = await rpc("bank.previewImport", bank) as { token: string };
  await rpc("bank.applyImport", { ...bank, confirmation: batch.token });
  const operations = await rpc("bank.unmatched", { token, clientId: "customer", contractId, account: "salary-bank" }) as { id: string }[];
  assert.deepEqual(operations.map(row => row.id), ["salary"]);

  const forbidden = { code: "forbidden", message: "Расчёт месяца доступен только договорам autónomo." };
  await assert.rejects(rpc("billing.overview", { token, contractId, month }), forbidden);
  await assert.rejects(rpc("billing.preview", { token, contractId, month, compensations: [] }), forbidden);
  const checks = await rpc("workspace.monthChecks", { token, month, contractId }) as { id: string; completed: boolean }[];
  assert.deepEqual(checks.map(({ id, completed }) => [id, completed]), [
    ["time", true], ["meetings", true], ["expenses", true], ["bank", true],
  ]);
});
