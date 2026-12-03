import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setup } from "./fixture.ts";

async function seed(t: TestContext, contour: "autonomo" | "employment") {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input });
  for (const row of [
    { kind: "business", id: "biz", name: "Компания проверки" },
    { kind: "client", id: "client", businessId: "biz", name: "Клиент проверки" },
    { kind: "contract", id: "deal", clientId: "client", reference: "Договор проверки" },
    { kind: "project", id: "project", clientId: "client", name: "Проект проверки" },
    { kind: "client", id: "other", businessId: "biz", name: "Другой клиент" },
    { kind: "project", id: "foreign", clientId: "other", name: "Чужой проект" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour, currency: "EUR", accountId: "bank-a" });
  bb.storage.database().exec(`INSERT INTO ledger_bank_operations VALUES
    ('bank-a','in-sep','2026-09-10','520000','EUR','Поступление'),
    ('bank-a','in-nov-1','2026-11-05','400000','EUR','Поступление'),
    ('bank-a','in-nov-2','2026-11-25','240000','EUR','Поступление'),
    ('bank-a','wait-nov','2026-11-28','120000','EUR','Ожидает'),
    ('bank-a','wait-oct','2026-10-30','735000','EUR','Ожидает'),
    ('bank-a','out-nov','2026-11-12','-5000','EUR','Комиссия'),
    ('bank-b','elsewhere','2026-11-05','999900','EUR','Другой счёт')`);
  for (const id of ["in-sep", "in-nov-1", "in-nov-2"]) {
    await call("bank.accountNonInvoice", { clientId: "client", contractId: "deal", operation: { account: "bank-a", id },
      reason: "Синтетическое поступление" });
  }
  const expense = (projectId: string, id: string, date: string, minor: string, currency: string) => call("expense_save", {
    projectId, id, supplier: "Поставщик проверки", category: "other", date, minor, currency, basis: "Проверка" });
  await expense("project", "e1", "2026-11-03", "120000", "EUR");
  await expense("_general", "e2", "2026-11-20", "65000", "EUR");
  await expense("project", "e3", "2026-11-21", "990000", "RUB");
  await expense("project", "e4", "2026-10-02", "248000", "EUR");
  await expense("foreign", "e5", "2026-11-04", "777700", "EUR");
  bb.storage.database().prepare(`INSERT INTO ledger_meeting_events (key, series, title, starts_at, ends_at, meeting_id, seen_at, removed)
    VALUES (?, NULL, 'Учебная встреча', ?, ?, NULL, ?, 0)`)
    .run("uid-overview#2026-11-10T10:00:00.000Z", Date.parse("2026-11-10T10:00:00Z"), Date.parse("2026-11-10T10:30:00Z"),
      Date.parse("2026-11-10T09:00:00Z"));
  return call;
}

const months = (rows: [string, string, string][]) => rows.map(([id, receivedMinor, spentMinor]) => ({ id, receivedMinor, spentMinor }));

test("обзор autónomo: поступления, расходы, сверки, шаг закрытия, встречи", async t => {
  const call = await seed(t, "autonomo");
  assert.deepEqual(await call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-11" }), {
    currency: "EUR", contour: "autonomo",
    months: months([
      ["2026-06", "0", "0"], ["2026-07", "0", "0"], ["2026-08", "0", "0"],
      ["2026-09", "520000", "0"], ["2026-10", "0", "248000"], ["2026-11", "640000", "185000"],
    ]),
    otherExpenses: [{ currency: "RUB", minor: "990000" }],
    bank: [{ month: "2026-10", count: 1, minor: "735000" }, { month: "2026-11", count: 1, minor: "120000" }],
    // The meeting has no task: it does not hold the close, it is counted for information.
    close: { version: null, step: "calculation" },
    meetings: 0, unassignedMeetings: 1,
    // The only autónomo client of its business bears the business's general expenses.
    general: { minor: "65000", included: true },
    invoicesToIssue: [], problems: [],
    // Incoming operations wait in November and October: the month's bank check is open.
    checks: [{ id: "bank", title: "Объяснить банковское расхождение" }],
    // Nothing is marked «к компенсации» for this client.
    compensation: { client: "Клиент проверки", due: [] },
  });
  // An empty month: zeros, not a refusal.
  const empty = await call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-05" }) as
    { months: { receivedMinor: string; spentMinor: string }[]; bank: unknown[]; otherExpenses: unknown[] };
  assert.deepEqual(empty.months.at(-1), { id: "2026-05", receivedMinor: "0", spentMinor: "0" });
  assert.deepEqual([empty.bank, empty.otherExpenses], [[], []]);
  // The current month is not over: no close row yet.
  assert.equal((await call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-12" }) as
    { close: unknown }).close, null);
});

test("обзор трудового договора: выплаты как поступления, без встреч и закрытия", async t => {
  const call = await seed(t, "employment");
  const summary = await call("workspace.overview", { clientId: "client", contractId: "deal", month: "2026-11" }) as
    { contour: string; months: { receivedMinor: string }[]; close: unknown; meetings: unknown };
  assert.deepEqual([summary.contour, summary.months.at(-1)?.receivedMinor, summary.close, summary.meetings],
    ["employment", "640000", null, null]);
  assert.equal((summary as { unassignedMeetings?: unknown }).unassignedMeetings, null);
});

test("обзор отказывает для чужого договора", async t => {
  const call = await seed(t, "autonomo");
  await assert.rejects(call("workspace.overview", { clientId: "other", contractId: "deal", month: "2026-11" }),
    { message: "Договор не относится к выбранному клиенту." });
});

test("общие расходы на 101,00 €: у двух клиентов autónomo не распределены, у чужого и трудового не видны", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-02T10:00:00Z") });
  const { rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, input: object = {}) => rpc(method, { token, ...input });
  for (const row of [
    { kind: "business", id: "biz", name: "Предприниматель проверки" },
    { kind: "business", id: "other-biz", name: "Другой предприниматель" },
    { kind: "client", id: "a", businessId: "biz", name: "Клиент А" },
    { kind: "client", id: "b", businessId: "biz", name: "Клиент Б" },
    { kind: "client", id: "e", businessId: "biz", name: "Работодатель" },
    { kind: "client", id: "x", businessId: "other-biz", name: "Клиент Х" },
    { kind: "contract", id: "ca", clientId: "a", reference: "А" }, { kind: "contract", id: "cb", clientId: "b", reference: "Б" },
    { kind: "contract", id: "ce", clientId: "e", reference: "Е" }, { kind: "contract", id: "cx", clientId: "x", reference: "Х" },
  ]) await call("registry.add", row);
  for (const [clientId, contractId, contour, accountId] of [["a", "ca", "autonomo", "bank-a"], ["b", "cb", "autonomo", "bank-b"],
    ["e", "ce", "employment", "bank-e"], ["x", "cx", "employment", "bank-x"]]) {
    await call("registry.setSettlement", { clientId, contractId, contour, currency: "EUR", accountId });
  }
  await call("expense_save", { projectId: "_general", id: "g1", supplier: "Поставщик", category: "other", date: "2026-11-05",
    minor: "10100", currency: "EUR", basis: "Общий расход" });
  const general = async (clientId: string, contractId: string) => {
    const summary = await call("workspace.overview", { clientId, contractId, month: "2026-11" }) as
      { months: { spentMinor: string }[]; general: unknown };
    return [summary.months.at(-1)?.spentMinor, summary.general];
  };
  assert.deepEqual(await general("a", "ca"), ["0", { minor: "10100", included: false }]);
  assert.deepEqual(await general("b", "cb"), ["0", { minor: "10100", included: false }]);
  assert.deepEqual(await general("e", "ce"), ["0", null]);
  assert.deepEqual(await general("x", "cx"), ["0", null]);
  // With one autónomo client the business's general expenses are that client's.
  await call("registry.setSettlement", { clientId: "b", contractId: "cb", contour: "employment", currency: "EUR", accountId: "bank-b" });
  assert.deepEqual(await general("a", "ca"), ["10100", { minor: "10100", included: true }]);
  // With autónomo clients of two businesses nobody knows whose they are: shown apart at each, deducted from none.
  await call("registry.setSettlement", { clientId: "x", contractId: "cx", contour: "autonomo", currency: "EUR", accountId: "bank-x" });
  assert.deepEqual(await general("a", "ca"), ["0", { minor: "10100", included: false, among: "businesses" }]);
  assert.deepEqual(await general("x", "cx"), ["0", { minor: "10100", included: false, among: "businesses" }]);
  assert.deepEqual(await general("e", "ce"), ["0", null]);
});
