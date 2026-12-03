import assert from "node:assert/strict";
import { test } from "node:test";
import { setup } from "./fixture.ts";

const projectId = "synthetic-project";
const threadId = "synthetic-thread";

test("production server binds a Telegram result to the issuing owner session", async t => {
  const { harness, post, unlock, rpc } = await setup(t);
  harness.sdk.stub("threads.get", async () => ({ id: threadId, projectId }));
  harness.sdk.stub("threads.send", async () => ({ ok: true }));
  const token = await unlock();
  const other = await unlock();
  for (const session of [token, other]) {
    await rpc("telegram.bindThread", { token: session, projectId, threadId });
  }
  const search = { projectId, threadId, source: "telegram", chatId: "-12345", query: "receipt",
    dateFrom: "2026-10-01", dateTo: "2026-10-02" };
  await assert.rejects(rpc("expense_source_search", search), { code: "forbidden" });
  const result = await rpc("expense_source_search", { ...search, token }) as { requestId: string };
  const lookup = { projectId, requestId: result.requestId };
  await assert.rejects(rpc("expense_telegram_search_result", { ...lookup, token: other }), { code: "forbidden" });
  const report = (requestId: string) => harness.behavior.callAgentTool("ledger_expense_telegram_result", {
    requestId, result: { messages: [], next: null },
  }, { projectId, threadId });
  await report(result.requestId);
  assert.deepEqual(await rpc("expense_telegram_search_result", { ...lookup, token }), {
    status: "results", chatId: "-12345", verification: "thread_reported", messages: [], next: null,
  });
  const pending = await rpc("expense_source_search", { ...search, token }) as { requestId: string };
  await post("/owner/revoke", token);
  await assert.rejects(rpc("expense_telegram_search_result", { ...lookup, token }), { code: "forbidden" });
  assert.equal((await report(pending.requestId) as { isError: boolean }).isError, true);
});

test("production bank confirmation atomically persists the validated reason", async t => {
  const { bb, unlock, rpc } = await setup(t);
  const token = await unlock();
  const invoice = { archive: "synthetic-archive", year: 2026, number: 5 };
  bb.storage.database().prepare<[string, number, number, Uint8Array, Uint8Array]>(`
    INSERT INTO imported_invoices VALUES (?, ?, ?, '2026-10', 'EUR', '10000', ?, 'record', ?, 'pdf')
  `).run(invoice.archive, invoice.year, invoice.number, new Uint8Array(), new Uint8Array());
  const account = "synthetic-bank";
  const csv = "id,date,amount,currency,description\nop,2026-10-12,59.50,EUR,Synthetic";
  const batch = await rpc("bank.previewImport", { token, account, csv }) as { token: string };
  await rpc("bank.applyImport", { token, account, csv, confirmation: batch.token });
  const payment = { operation: { account, id: "op" }, invoice, feeMinor: "50" };
  const proposal = await rpc("bank.propose", { token, ...payment }) as { token: string };
  const confirmation = { token, ...payment, confirmation: proposal.token };
  await assert.rejects(rpc("bank.confirm", { ...confirmation, reason: "bank_fee" }), { code: "invalid" });
  assert.equal(bb.storage.database().prepare("SELECT * FROM ledger_bank_payments").all().length, 0);
  const result = await rpc("bank.confirm", { ...confirmation, reason: "partial_payment_with_fee" });
  assert.deepEqual(await rpc("bank.confirm", { ...confirmation, reason: "partial_payment_with_fee" }), result);
  await assert.rejects(rpc("bank.confirm", { ...confirmation, reason: null }), { code: "invalid" });
  const saved = bb.storage.database().prepare<[], { reason: string }>(
    "SELECT json_extract(receipt, '$.reason') AS reason FROM ledger_bank_payments",
  ).get();
  assert.equal(saved?.reason, "partial_payment_with_fee");
});

test("production RPC refuses owner methods when a client supplies no session", async t => {
  const { harness, unlock, rpc } = await setup(t);
  const { rpcMethods, cli } = harness.registrations;
  for (const method of [
    "import.preview", "import.apply", "import.journal", "registry.list", "time.calendar", "expense_list",
    "bank.balance", "billing.latest", "taxPlanning.profiles", "export.listQuarters", "expenses.requestCompensation",
  ]) {
    assert.ok(rpcMethods.includes(method), method);
  }
  // Receipt confirmations are gone: compensation is a mark on the expense, without a second way to write it.
  assert.deepEqual(rpcMethods.filter(method => method === "expenses.confirmCompensation" || method === "expenses.compensations"), []);
  for (const method of rpcMethods) {
    await assert.rejects(rpc(method, {}), { code: "forbidden" }, method);
  }
  assert.equal(cli, null);
  const token = await unlock();
  assert.deepEqual(await rpc("import.journal", { token }), []);
  assert.deepEqual(await rpc("expense_list", { token, projectId }), []);
  assert.deepEqual(await rpc("export.listQuarters", { token, projectId, taxpayerId: "test-tax", year: 2026, quarter: 4 }), []);
});

test("production compensation mark is written through the owner session and read back", async t => {
  const { unlock, rpc } = await setup(t);
  const token = await unlock();
  await rpc("registry.add", { token, kind: "business", id: "synthetic-business", name: "Synthetic business" });
  await rpc("registry.add", { token, kind: "client", id: "synthetic-client", businessId: "synthetic-business", name: "Synthetic client" });
  const expenseId = "synthetic-expense";
  await rpc("expense_save", {
    token, projectId: "_general", id: expenseId, supplier: "Учебный поставщик", category: "other",
    date: "2026-10-12", minor: "2499", currency: "EUR", basis: "Учебный чек",
  });
  await rpc("expenses.requestCompensation", { token, projectId: "_general", expenseId, clientId: "synthetic-client" });
  const { rows } = await rpc("expenses.compensationLedger", { token, year: 2026 }) as { rows: { compensation: unknown }[] };
  assert.deepEqual(rows.map(row => row.compensation), [{ state: "due", clientId: "synthetic-client" }]);
});

test("owner can calculate a registry contract without a server configuration file", async t => {
  const { bb, unlock, rpc } = await setup(t);
  const token = await unlock();
  const contractId = "direct-contract";
  const clientId = "direct-client";
  for (const row of [
    { kind: "business", id: "direct-business", name: "Synthetic company" },
    { kind: "client", id: clientId, businessId: "direct-business", name: "Synthetic client" },
    { kind: "contract", id: contractId, clientId, reference: "Synthetic direct contract", conversion: { kind: "none" } },
    { kind: "contractVersion", id: "direct-v1", contractId, version: 1, startsOn: "2026-11-01", source: "Synthetic policy" },
    { kind: "project", id: projectId, clientId, name: "Synthetic project" },
    { kind: "rate", id: "direct-rate", contractId, projectId, minor: "4500", currency: "EUR", unit: "hour",
      source: "Synthetic rate", startsOn: "2026-11-01", endsBefore: null },
  ]) await rpc("registry.add", { ...row, token });
  await rpc("registry.setSettlement", { token, contractId, clientId, contour: "autonomo", currency: "EUR", accountId: "direct-bank" });
  const { createTimeStore } = await import("../../src/adapters/bb/time/store.ts");
  const storage = bb.storage.database();
  createTimeStore({ exec: sql => storage.exec(sql), prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql) }).insert({
    id: "direct-worklog", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId, contractId, taskId: "direct-task", jira: null },
    startedAt: "2026-11-12T08:00:00Z", seconds: 7200, comment: "",
  });
  const { calculation } = await rpc("billing.preview", { token, contractId, month: "2026-11", compensations: [] }) as
    { calculation: { kind: string; totalMinor: string; currency: string } };
  assert.deepEqual([calculation.kind, calculation.totalMinor, calculation.currency], ["calculated_direct", "9000", "EUR"]);
  assert.equal(Object.hasOwn(await rpc("workspace.registry", { token }) as object, "contractId"), false);
});

test("server accepts a config containing legacy project and policy fields", async t => {
  const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const directory = mkdtempSync(join(tmpdir(), "ledger-legacy-config-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "config.json");
  writeFileSync(path, JSON.stringify({ archive: "legacy", jira: [], tax: [],
    contractId: "legacy-contract", billingProjectId: "quarter-project", projectIds: ["retired-project"],
    policies: [{ startsOn: "2026-11-01", policy: { contractId: "retired-contract" } }],
  }), { mode: 0o600 });
  const { rpc, unlock } = await setup(t, directory, path);
  const registry = await rpc("workspace.registry", { token: await unlock() }) as { archive: string };
  assert.equal(registry.archive, "legacy");
});

test("time zone comes from exactly one autónomo business", async t => {
  const { bb, unlock, rpc } = await setup(t);
  const token = await unlock();
  const storage = bb.storage.database();
  const { createRegistryStore } = await import("../../src/adapters/bb/registry/store.ts");
  const registry = createRegistryStore({
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  });
  const actor = { id: "synthetic-owner", role: "owner" as const };
  const timeZone = async () => (await import("../../src/adapters/bb/composition/time.ts")).ledgerTimeZone(registry, actor);
  assert.equal(await timeZone(), "Europe/Moscow");
  for (const [id, contour] of [["independent", "autonomo"], ["employee", "employment"]]) {
    await rpc("registry.add", { token, kind: "business", id, name: id, ...(contour === "employment" ? { timeZone: "UTC" } : {}) });
    await rpc("registry.add", { token, kind: "client", id, businessId: id, name: id });
    await rpc("registry.add", { token, kind: "contract", id, clientId: id, reference: id });
    await rpc("registry.setSettlement", { token, clientId: id, contractId: id, contour, currency: "EUR", accountId: id });
  }
  assert.equal(await timeZone(), "Europe/Moscow");
  const business = { kind: "business", id: "independent", name: "independent" };
  await rpc("registry.update", { ...business, token, timeZone: "Europe/Madrid" });
  assert.equal(await timeZone(), "Europe/Madrid");
  await rpc("registry.setSettlement", { token, clientId: "employee", contractId: "employee", contour: "autonomo", currency: "EUR", accountId: "employee" });
  assert.equal(await timeZone(), "Europe/Moscow");
  await rpc("registry.setSettlement", { token, clientId: "employee", contractId: "employee", contour: "employment", currency: "EUR", accountId: "employee" });
  storage.prepare<[string]>("UPDATE ledger_registry_records SET body=? WHERE kind='business' AND id='independent'")
    .run(JSON.stringify({ ...business, timeZone: "Mars/Olympus" }));
  assert.equal(await timeZone(), "Europe/Moscow");
  const { ledgerTimeZone } = await import("../../src/adapters/bb/composition/time.ts");
  assert.equal(ledgerTimeZone({ list() { throw new Error("Unavailable"); } }, actor), "Europe/Moscow");
});

test("registry writes reject an invalid business time zone and can read a legacy value", async t => {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const business = { kind: "business", id: "zone", name: "Synthetic company" };
  const invalid = { ...business, timeZone: "Mars/Olympus" };
  await assert.rejects(rpc("registry.add", { ...invalid, token }), { code: "invalid" });
  await rpc("registry.add", { ...business, token, timeZone: "Europe/Madrid" });
  await assert.rejects(rpc("registry.update", { ...invalid, token }), { code: "invalid" });
  assert.deepEqual(await rpc("registry.list", { token, kind: "business" }), {
    items: [{ ...business, timeZone: "Europe/Madrid" }], next: null,
  });
  bb.storage.database().prepare<[string]>("UPDATE ledger_registry_records SET body=? WHERE kind='business' AND id='zone'")
    .run(JSON.stringify(invalid));
  assert.deepEqual(await rpc("registry.list", { token, kind: "business" }), { items: [invalid], next: null });
  await assert.rejects(rpc("registry.update", { ...invalid, token, timeZone: "Mars/Gale" }), { code: "invalid" });
  const edited = { ...business, timeZone: "Mars/Olympus", bankName: "Synthetic bank" };
  assert.deepEqual(await rpc("registry.update", { ...edited, token }), edited);
  assert.deepEqual(await rpc("registry.list", { token, kind: "business" }), { items: [edited], next: null });
});

test("workspace time accepts the server's current day by default", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-31T21:30:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  for (const record of [
    { kind: "business", id: "biz", name: "Synthetic" },
    { kind: "client", id: "client", businessId: "biz", name: "Synthetic" },
    { kind: "project", id: "p", clientId: "client", name: "Synthetic" },
    { kind: "contract", id: "a", clientId: "client", reference: "A" },
    { kind: "rate", id: "r", contractId: "a", projectId: "p", startsOn: "2026-11-01", endsBefore: "2026-11-02",
      unit: "hour", currency: "EUR", minor: "100", source: "Реестр" },
  ]) await rpc("registry.add", { token, ...record });
  const target = { taskId: "local", projectId: "p", contractId: "a", jira: null };
  assert.deepEqual(await rpc("workspace.time", { token, taskId: "local" }), { targets: [{ target }] });
  await rpc("time.manual", { token, id: "draft", taskId: "local", projectId: "p", comment: "",
    startedAt: "2026-10-31T21:30:00Z", seconds: 60 });
  for (const [month, completed] of [["2026-10", true], ["2026-11", false]]) {
    const checks = await rpc("workspace.monthChecks", { token, month, contractId: "a" }) as { id: string; completed: boolean }[];
    assert.equal(checks.find(row => row.id === "time")?.completed, completed);
  }
  // A finished calendar meeting without a task does not hold the close: «Учесть встречу» stays done and names it
  // for information. «Отправить время» still reports only drafts and timers.
  const checksOf = async (month: string) => (await rpc("workspace.monthChecks", { token, month, contractId: "a" }) as
    { id: string; title: string; detail: string; completed: boolean }[]).filter(row => row.id === "time" || row.id === "meetings");
  bb.storage.database().prepare(`INSERT INTO ledger_meeting_events (key, series, title, starts_at, ends_at, meeting_id, seen_at, removed)
    VALUES (?, NULL, 'Синтетическая встреча', ?, ?, NULL, ?, 0)`)
    .run("uid-check#2026-10-20T10:00:00.000Z", Date.parse("2026-10-20T10:00:00Z"), Date.parse("2026-10-20T10:30:00Z"),
      Date.parse("2026-10-20T09:00:00Z"));
  assert.deepEqual(await checksOf("2026-10"), [
    { id: "time", title: "Отправить время", detail: "Черновики и таймеры по расчётному договору", completed: true },
    { id: "meetings", title: "Учесть встречу", detail: "Все встречи месяца разобраны", completed: true, unassigned: 1 },
  ]);
  await rpc("time.meetingSkip", { token, subject: "uid-check#2026-10-20T10:00:00.000Z", skipped: true });
  assert.deepEqual(await checksOf("2026-10"), [
    { id: "time", title: "Отправить время", detail: "Черновики и таймеры по расчётному договору", completed: true },
    { id: "meetings", title: "Учесть встречу", detail: "Все встречи месяца разобраны", completed: true, unassigned: 0 },
  ]);
  assert.equal((await rpc("workspace.registry", { token }) as { timeZone: string }).timeZone, "Europe/Moscow");
});

test("an unsupported registry schema leaves the time calendar available in Moscow", async t => {
  const { bb, rpc, unlock } = await setup(t, undefined, undefined, host => {
    host.storage.database().exec(`
      CREATE TABLE ledger_registry_schema (version INTEGER PRIMARY KEY) STRICT;
      INSERT INTO ledger_registry_schema VALUES (2);
    `);
  });
  bb.storage.database().exec(`
    INSERT INTO imported_worklogs VALUES
      ('one','known','synthetic',100,0,'1','ITQ-1','synthetic','2026-04-01',600,1774992600);
  `);
  const token = await unlock();
  const unavailable = { code: "conflict", message: "Реестр Ledger недоступен." };
  await assert.rejects(rpc("registry.list", { token, kind: "business" }), unavailable);
  await assert.rejects(rpc("registry.add", { token, kind: "business", id: "synthetic", name: "Synthetic business" }), unavailable);
  await assert.rejects(rpc("workspace.registry", { token }), unavailable);
  const calendar = await rpc("time.calendar", { token, view: "month", anchor: "2026-04-01" }) as {
    totalSeconds: number; entries: { day: string; seconds: number }[];
  };
  assert.equal(calendar.totalSeconds, 600);
  assert.deepEqual(calendar.entries.map(({ day, seconds }) => [day, seconds]), [["2026-04-01", 600]]);
});

test("expense_create, expense_save и expenses.create одинаково требуют проект из реестра или общие расходы", async t => {
  const { unlock, rpc } = await setup(t);
  const token = await unlock();
  const value = { projectId: "nope", id: "stray", supplier: "Учебный поставщик", category: "other",
    date: "2026-10-12", minor: "2499", currency: "EUR", basis: "Учебная трата" };
  const missing = { code: "not_found", message: "Проект не найден в реестре." };
  await assert.rejects(rpc("expense_create", { token, ...value }), missing);
  await assert.rejects(rpc("expense_save", { token, ...value }), missing);
  await assert.rejects(rpc("expenses.create", { token, expense: value, clientId: null }), missing);
  assert.deepEqual(await rpc("expense_list", { token, projectId: "nope" }), []);
  await rpc("expense_save", { token, ...value, projectId: "_general" });
  assert.equal((await rpc("expense_list", { token, projectId: "_general" }) as unknown[]).length, 1);
});
