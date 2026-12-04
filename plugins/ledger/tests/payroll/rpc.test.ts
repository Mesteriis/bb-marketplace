import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setup } from "../server/fixture.ts";
import { octoberPayslip, payslipPdf } from "./payslip-fixture.ts";
import { overlappingPdf, personal, statementPdf } from "./statement-fixture.ts";

const employment = { clientId: "client", contractId: "employment" };
const autonomo = { clientId: "client", contractId: "autonomo" };
const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const ids = {
  oct06: "tbank:2026-10-06T09:15/2026-10-06T09:15/4250000/1234",
  oct21: "tbank:2026-10-21T10:00/2026-10-21T10:02/4250000/1234",
  nov05: "tbank:2026-11-05T12:40/2026-11-05T12:40/5950000/1234",
};

async function profile(t: TestContext) {
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, value: object = {}) => rpc(method, { ...value, token });
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный клиент" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
    { kind: "contract", id: "autonomo", clientId: "client", reference: "A-1" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { ...employment, contour: "employment", currency: "RUB", accountId: "employment-account" });
  await call("registry.setSettlement", { ...autonomo, contour: "autonomo", currency: "EUR", accountId: "autonomo-account" });
  const upload = (id: string, month: number, bytes: Uint8Array) => call("registry.employment.upload", {
    ...employment, id, type: "payslip", year: 2026, month, name: "synthetic.pdf", contentType: "application/pdf", contentBase64: base64(bytes),
  });
  return { bb, rpc, call, upload, db: bb.storage.database() };
}

test("выписка PDF: предпросмотр, импорт, архив документов; повтор и пересечение не добавляют операций", async t => {
  const { call, db } = await profile(t);
  const pdf = { ...employment, format: "pdf", content: base64(statementPdf()) };
  const preview = await call("payroll.previewImport", pdf) as { token: string };
  assert.deepEqual({ ...preview, token: "" }, { counts: { insert: 5, same: 0, conflict: 0 }, conflicts: [], token: "", operations: 5 });
  await assert.rejects(call("payroll.applyImport", { ...pdf, confirmation: "0".repeat(64) }),
    { code: "invalid", message: "Предпросмотр импорта устарел." });
  const applied = await call("payroll.applyImport", { ...pdf, confirmation: preview.token }) as { document: string };
  assert.match(applied.document, /^statement-[0-9a-f]{24}$/u);
  assert.deepEqual(db.prepare("SELECT id, date, minor, currency FROM ledger_bank_operations WHERE account='employment-account' ORDER BY date").all(), [
    { id: "tbank:2026-10-01T08:00/2026-10-01T08:01/-120050/4321", date: "2026-10-01", minor: "-120050", currency: "RUB" },
    { id: ids.oct06, date: "2026-10-06", minor: "4250000", currency: "RUB" },
    { id: ids.oct21, date: "2026-10-21", minor: "4250000", currency: "RUB" },
    { id: ids.nov05, date: "2026-11-05", minor: "5950000", currency: "RUB" },
    { id: "tbank:2026-11-29T22:37/2026-11-30T04:13/-4900/9629", date: "2026-11-29", minor: "-4900", currency: "RUB" },
  ]);
  const { items } = await call("documents.list") as { items: { id: string; title: string; type: string; counterparty: string; name: string; date: string }[] };
  assert.deepEqual(items.map(({ id, title, type, counterparty, name, date }) => ({ id, title, type, counterparty, name, date })), [{
    id: applied.document, title: "Выписка трудового счёта · 01.10.2026–29.11.2026", type: "certificate", counterparty: "Т-Банк",
    name: "tbank-statement-2026-10-01-2026-11-29.pdf", date: "2026-11-29",
  }]);

  const again = await call("payroll.previewImport", pdf) as { token: string; counts: object };
  assert.deepEqual(again.counts, { insert: 0, same: 5, conflict: 0 });
  assert.deepEqual((await call("payroll.applyImport", { ...pdf, confirmation: again.token }) as { document: string }).document, applied.document);
  const overlap = { ...employment, format: "pdf", content: base64(overlappingPdf()) };
  const crossing = await call("payroll.previewImport", overlap) as { token: string; counts: object };
  assert.deepEqual(crossing.counts, { insert: 0, same: 2, conflict: 0 });
  await call("payroll.applyImport", { ...overlap, confirmation: crossing.token });
  assert.deepEqual(db.prepare("SELECT count(*) AS total FROM ledger_bank_operations").get(), { total: 5 });
  assert.equal((await call("documents.list") as { items: unknown[] }).items.length, 2);
});

test("выписка: отказы — итоги, не PDF, договор autónomo, без ключа", async t => {
  const { call, rpc } = await profile(t);
  await assert.rejects(call("payroll.previewImport", { ...employment, format: "pdf", content: base64(statementPdf(["1,00 ₽", "1 249,50 ₽"])) }),
    { code: "invalid", message: "Итоги справки не совпали с операциями: поступления 1,00 ₽ в справке, 144 500,00 ₽ в операциях." });
  await assert.rejects(call("payroll.previewImport", { ...employment, format: "pdf", content: base64(new TextEncoder().encode("not a pdf")) }),
    { code: "invalid", message: "Файл не читается как PDF." });
  await assert.rejects(call("payroll.previewImport", { ...autonomo, format: "pdf", content: base64(statementPdf()) }),
    { code: "invalid", message: "Сверка зарплаты доступна трудовому договору с настроенным счётом." });
  await assert.rejects(rpc("payroll.view", employment), { code: "forbidden" });
});

test("выписка CSV прежнего формата импортируется на счёт трудового договора", async t => {
  const { call } = await profile(t);
  const csv = { ...employment, format: "csv", content: "id,date,amount,currency,description\ncsv-1,2026-11-20,42500.00,RUB,Synthetic salary\n" };
  const preview = await call("payroll.previewImport", csv) as { token: string; counts: object };
  assert.deepEqual(preview.counts, { insert: 1, same: 0, conflict: 0 });
  await call("payroll.applyImport", { ...csv, confirmation: preview.token });
  await assert.rejects(call("payroll.previewImport", { ...csv, content: csv.content.replace("RUB", "EUR") }),
    { code: "invalid", message: "Валюта операции не соответствует расчётному счёту." });
  const view = await call("payroll.view", employment) as { unmatched: unknown[] };
  assert.deepEqual(view.unmatched, [{ id: "csv-1", date: "2026-11-20", minor: "4250000", description: "Synthetic salary", similar: false, mark: null }]);
});

async function imported(t: TestContext) {
  const context = await profile(t);
  await context.upload("october", 10, payslipPdf());
  await context.upload("september", 9, payslipPdf(["Квитанция без листка", "Сумма 100,00"]));
  const pdf = { ...employment, format: "pdf", content: base64(statementPdf()) };
  const preview = await context.call("payroll.previewImport", pdf) as { token: string };
  await context.call("payroll.applyImport", { ...pdf, confirmation: preview.token });
  return context;
}

type View = {
  months: { month: string; document: string | null; status: string; payments: { key: string; operation: { id: string } | null; state: string; delayDays: number | null; manual: boolean }[] }[];
  unmatched: { id: string; similar: boolean; mark: unknown }[];
  missingPayslips: string[]; received: { month: string; minor: string }[];
};

test("сверка: листки разобраны и закэшированы по хешу, нераспознанный листок показан", async t => {
  const { call, db } = await imported(t);
  const view = await call("payroll.view", employment) as View;
  assert.deepEqual(view.months.map(row => [row.month, row.status, row.payments.map(p => [p.key, p.operation?.id, p.state, p.delayDays])]), [
    ["2026-10", "parsed", [["324/2026-10-20/4250000", ids.oct21, "received", 1], ["331/2026-11-05/5950000", ids.nov05, "received", 0]]],
    ["2026-09", "unrecognized", []],
  ]);
  assert.deepEqual(view.unmatched.map(row => [row.id, row.similar, row.mark]), [[ids.oct06, true, null]]);
  assert.deepEqual(view.missingPayslips, []);
  assert.deepEqual(view.received, [{ month: "2026-10", minor: "4250000" }, { month: "2026-11", minor: "5950000" }]);
  assert.deepEqual(db.prepare("SELECT parser, json_extract(result, '$.month') AS month FROM ledger_payroll_payslips ORDER BY month").all(),
    [{ parser: 3, month: null }, { parser: 3, month: "2026-10" }]);
  // The cached result answers the next read: a changed cache row shows, the file is not parsed again.
  db.exec("UPDATE ledger_payroll_payslips SET result=replace(result, '\"5950000\"', '\"5950001\"')");
  const cached = await call("payroll.view", employment) as View;
  assert.deepEqual(cached.months.map(row => [row.month, row.status, row.payments.map(p => p.key)]), [
    ["2026-11", "missing", []],
    ["2026-10", "parsed", ["324/2026-10-20/4250000", "331/2026-11-05/5950001"]],
    ["2026-09", "unrecognized", []],
  ]);
});

test("ручные отметки: не зарплата, зарплата за месяц, отвязка и привязка, снятие", async t => {
  const { call } = await imported(t);
  const mark = (operation: string, action: object) => call("payroll.mark", { ...employment, operation, action }) as Promise<View>;
  let view = await mark(ids.oct06, { kind: "notSalary" });
  assert.deepEqual(view.unmatched.map(row => row.mark), [{ kind: "notSalary" }]);
  view = await mark(ids.oct06, { kind: "salary", month: "2026-12" });
  assert.deepEqual(view.missingPayslips, ["2026-12"]);
  assert.deepEqual(view.received[0], { month: "2026-10", minor: "8500000" });
  view = await mark(ids.oct06, { kind: "clear" });
  assert.deepEqual(view.unmatched.map(row => row.mark), [null]);
  view = await mark(ids.oct21, { kind: "unlink", payment: "324/2026-10-20/4250000" });
  assert.equal(view.months[0].payments[0].operation, null);
  view = await mark(ids.oct06, { kind: "link", payment: "324/2026-10-20/4250000" });
  assert.deepEqual(view.months[0].payments[0], { ...view.months[0].payments[0], operation: { id: ids.oct06, date: "2026-10-06" }, manual: true });
  assert.deepEqual(view.unmatched.map(row => [row.id, row.similar]), [[ids.oct21, true]]);
  await assert.rejects(mark("missing-operation", { kind: "notSalary" }), { code: "invalid", message: "Поступление не найдено на счёте договора." });
  await assert.rejects(mark("tbank:2026-11-29T22:37/2026-11-30T04:13/-4900/9629", { kind: "notSalary" }),
    { code: "invalid", message: "Поступление не найдено на счёте договора." });
  await assert.rejects(mark(ids.oct21, { kind: "link", payment: "999/2026-10-20/1" }),
    { code: "invalid", message: "Выплата не найдена в листках договора." });
  view = await mark(ids.oct21, { kind: "clear" });
  assert.equal(view.months[0].payments[1].operation?.id, ids.nov05);
});

test("в базе нет данных шапки справки и листка", async t => {
  const { call, db } = await imported(t);
  await call("payroll.mark", { ...employment, operation: ids.oct06, action: { kind: "notSalary" } });
  const rows = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];
  const tables = rows("SELECT name FROM sqlite_schema WHERE type='table'").map(row => String(row.name));
  const values = tables.flatMap(table => rows(`SELECT * FROM "${table}"`).flatMap(row => Object.values(row)))
    .filter((value): value is string => typeof value === "string");
  assert.ok(values.length > 0);
  for (const needle of [...personal, "Тестова Анна Сергеевна", "Тестировщик"]) {
    assert.equal(values.some(value => value.includes(needle)), false, needle);
  }
});

test("обзор трудового договора: поступления месяца — закрывшие выплаты и отмеченные как зарплата; ближайшие сверки", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { call } = await imported(t);
  const overview = async () => await call("workspace.overview", { ...employment, month: "2026-11" }) as
    { months: { id: string; receivedMinor: string }[]; bank: unknown[]; payroll: unknown };
  let summary = await overview();
  assert.deepEqual(summary.months.map(row => [row.id, row.receivedMinor]), [
    ["2026-06", "0"], ["2026-07", "0"], ["2026-08", "0"], ["2026-09", "0"], ["2026-10", "4250000"], ["2026-11", "5950000"],
  ]);
  assert.deepEqual(summary.bank, []);
  assert.deepEqual(summary.payroll, {
    missingPayslips: [], notReceived: { count: 0, minor: "0" }, late: { count: 0, minor: "0", maxDays: 0 },
    withoutPayslip: { count: 1, minor: "4250000" },
  });
  await call("payroll.mark", { ...employment, operation: ids.oct06, action: { kind: "salary", month: "2026-12" } });
  summary = await overview();
  assert.deepEqual(summary.months.slice(-2).map(row => [row.id, row.receivedMinor]), [["2026-10", "8500000"], ["2026-11", "5950000"]]);
  assert.deepEqual(summary.payroll, {
    missingPayslips: ["2026-12"], notReceived: { count: 0, minor: "0" }, late: { count: 0, minor: "0", maxDays: 0 },
    withoutPayslip: { count: 0, minor: "0" },
  });
});

test("замена листка: привязка к исчезнувшей выплате устаревает, операция снова сопоставляется, отметку можно снять", async t => {
  const { call, upload } = await imported(t);
  await call("payroll.mark", { ...employment, operation: ids.oct21, action: { kind: "unlink", payment: "324/2026-10-20/4250000" } });
  await call("payroll.mark", { ...employment, operation: ids.oct06, action: { kind: "link", payment: "324/2026-10-20/4250000" } });
  await call("payroll.mark", { ...employment, operation: ids.oct21, action: { kind: "clear" } });
  const corrected = octoberPayslip.map(line => line === "20.10.26)" ? "07.10.26)" : line);
  await upload("october-v2", 10, payslipPdf(corrected));
  let view = await call("payroll.view", employment) as View;
  const october = view.months.find(row => row.month === "2026-10")!;
  assert.deepEqual(october.payments.map(p => [p.key, p.operation?.id, p.state, p.manual]), [
    ["324/2026-10-07/4250000", ids.oct06, "received", false],
    ["331/2026-11-05/5950000", ids.nov05, "received", false],
  ]);
  assert.deepEqual(view.unmatched.map(row => [row.id, row.mark]), [[ids.oct21, null]]);
  await call("payroll.mark", { ...employment, operation: ids.oct21, action: { kind: "link", payment: "324/2026-10-07/4250000" } });
  await upload("october-v3", 10, payslipPdf(corrected.map(line => line === "07.10.26)" ? "01.11.26)" : line)));
  view = await call("payroll.view", employment) as View;
  // Both links are stale now: each receipt shows its own, and each can be cleared.
  assert.deepEqual(view.unmatched.map(row => [row.id, row.mark]), [
    [ids.oct06, { kind: "link", payment: "324/2026-10-20/4250000" }], [ids.oct21, { kind: "link", payment: "324/2026-10-07/4250000" }],
  ]);
  view = await call("payroll.mark", { ...employment, operation: ids.oct21, action: { kind: "clear" } }) as View;
  assert.deepEqual(view.unmatched.map(row => [row.id, row.mark]), [[ids.oct06, { kind: "link", payment: "324/2026-10-20/4250000" }], [ids.oct21, null]]);
});

test("обзор: поступление, учтённое «без счёта» и отмеченное «Не зарплата», не входит в поступления", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { call } = await profile(t);
  const csv = { ...employment, format: "csv", content: "id,date,amount,currency,description\nown-1,2026-11-20,1000.00,RUB,Own transfer\n" };
  const preview = await call("payroll.previewImport", csv) as { token: string };
  await call("payroll.applyImport", { ...csv, confirmation: preview.token });
  await call("bank.accountNonInvoice", { ...employment, operation: { account: "employment-account", id: "own-1" }, reason: "Синтетический перевод" });
  const november = async () => ((await call("workspace.overview", { ...employment, month: "2026-11" })) as
    { months: { id: string; receivedMinor: string }[] }).months.at(-1);
  assert.deepEqual(await november(), { id: "2026-11", receivedMinor: "100000", spentMinor: "0" });
  await call("payroll.mark", { ...employment, operation: "own-1", action: { kind: "notSalary" } });
  assert.deepEqual(await november(), { id: "2026-11", receivedMinor: "0", spentMinor: "0" });
});

test("более новый нераспознанный листок того же месяца не вытесняет распознанный: видны оба, сверка по распознанному", async t => {
  const { call, upload } = await imported(t);
  await upload("october-scan", 10, payslipPdf(["Скан без текста"]));
  const view = await call("payroll.view", employment) as View;
  assert.deepEqual(view.months.map(row => [row.month, row.document, row.status, row.payments.map(p => p.operation?.id ?? null)]), [
    ["2026-10", "october", "parsed", [ids.oct21, ids.nov05]],
    ["2026-10", "october-scan", "unrecognized", []],
    ["2026-09", "september", "unrecognized", []],
  ]);
});

test("обзор трудового договора после слияния: и траты к компенсации клиента, и сверка зарплаты", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { call, db } = await imported(t);
  await call("registry.add", { kind: "project", id: "project", clientId: "client", name: "Учебный проект" });
  await call("expense_save", { projectId: "project", id: "taxi", supplier: "Учебное такси", category: "other",
    date: "2026-11-03", minor: "120000", currency: "RUB", basis: "Синтетическая поездка" });
  db.prepare("INSERT INTO ledger_expense_marks VALUES (?, ?, ?)").run("project", "taxi", JSON.stringify({ compensation: { state: "due", clientId: "client" } }));
  const summary = await call("workspace.overview", { ...employment, month: "2026-11" }) as { compensation: unknown; payroll: unknown };
  assert.deepEqual(summary.compensation, { client: "Учебный клиент", due: [{ currency: "RUB", minor: "120000" }] });
  assert.deepEqual(summary.payroll, {
    missingPayslips: [], notReceived: { count: 0, minor: "0" }, late: { count: 0, minor: "0", maxDays: 0 },
    withoutPayslip: { count: 1, minor: "4250000" },
  });
});
