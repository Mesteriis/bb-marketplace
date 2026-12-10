// Small slice 12, the guard «reads write nothing» over every calculation's read: on a profile with the registry (a rouble
// employment contract), an imported statement and two payslips, the base is taken before the first read. Each read is
// asked twice: the second answer is the first, and no table changes. A statement key no write has followed yet (a row an
// earlier version left) stays unfollowed by the reads: following it is the start's and the writes' work. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fxStand } from "../fx-income/fixture.ts";
import { legacyArchive, seedInvoices } from "../settlements/legacy-seed.ts";
import { settlementStand } from "../settlements/fixture.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { payslipPdf } from "../payroll/payslip-fixture.ts";
import { setup } from "../server/fixture.ts";
import { readFileSync } from "node:fs";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import plugin from "../../server.ts";

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[]; run(...args: unknown[]): unknown } };
const snapshot = (db: Db) => Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
  .map(row => String(row.name)).map(name => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all())]));
const nb = " ";
const payslip = (month: number) => {
  const names = ["ЯНВАРЬ", "ФЕВРАЛЬ"];
  const short = ["янв.", "февр."];
  return [`РАСЧЕТНЫЙ ЛИСТОК ЗА ${names[month - 1]} 2026`, `Начислено: 300${nb}000,00 Удержано: 41${nb}000,00`,
    `Оплата по окладу ${short[month - 1]} 2026 300 000,00 НДФЛ ${short[month - 1]} 2026 41${nb}000,00`,
    `К выплате: 259${nb}000,00 Выплачено: 259${nb}000,00`, `Зарплата за месяц (Банк, вед. № ${month} от 05.0${month + 1}.26) ${short[month - 1]} 2026 259 000,00`];
};
const employment = { clientId: "client", contractId: "employment" };
const reads: [string, object][] = [
  ["irpf.annual", { year: 2026 }], ["irpf.deductions", { year: 2026 }], ["cashflow.view", {}], ["budget.month", { month: "2026-03" }],
  ["forecast.card", {}], ["forecast.view", {}], ["personal.operations", {}], ["books.reconcile", {}],
  ["spainTax.quarter", { year: 2026, quarter: 1 }], ["periods.view", {}], ["accounts.list", {}], ["accounts.transfers", {}],
  ["russiaTax.year", { year: 2026 }], ["russiaTax.rates", {}], ["russiaTax.cbrHistory", {}], ["russiaTax.eurRateToday", {}], ["spainTax.ecbRates", {}], ["workspace.overview", { ...employment, month: "2026-03" }],
  ["payroll.view", employment], ["accounts.get", { id: "employment-account" }], ["accounts.cashSuggestions", {}],
];

test("чтения расчётов ничего не пишут с первого вызова, второй ответ равен первому; несведённый ключ выписки чтение не сводит", { timeout: 240_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-03-10T10:00:00Z") });
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(String(url));
    throw new TypeError("network down");
  });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = (method: string, value: object = {}) => rpc(method, { ...value, token });
  for (const row of [
    { kind: "business", id: "business", name: "Учебная организация" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный работодатель" },
    { kind: "contract", id: "employment", clientId: "client", reference: "T-1" },
  ]) await call("registry.add", row);
  await call("registry.setSettlement", { ...employment, contour: "employment", currency: "RUB", accountId: "employment-account" });
  for (const month of [1, 2]) await call("registry.employment.upload", { ...employment, id: `slip-${month}`, type: "payslip",
    year: 2026, month, name: "synthetic.pdf", contentType: "application/pdf", contentBase64: Buffer.from(payslipPdf(payslip(month))).toString("base64") });
  const account = await call("accounts.create", { bank: "Revolut", holder: "Synthetic Holder", country: "LT", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "LT43325000012345678901", bic: "REVOLT21" } }) as { id: string };
  const csv = ["Тип,Продукт,Дата начала,Дата выполнения,Описание,Сумма,Комиссия,Валюта,State,Остаток средств",
    "Пополнение,Текущий,2026-02-01 09:00:00,2026-02-01 09:00:05,Пополнение,100.00,0.00,EUR,ВЫПОЛНЕНО,100.00",
    "Оплата картой,Текущий,2026-02-03 12:00:00,2026-02-03 12:00:05,Synthetic Shop,-12.50,0.00,EUR,ВЫПОЛНЕНО,87.50"].join("\n");
  const input = { id: account.id, format: "revolut-csv", content: csv };
  const planned = await call("accounts.previewImport", input) as { token: string };
  await call("accounts.applyImport", { ...input, confirmation: planned.token });
  const db = bb.storage.database() as unknown as Db;
  // A key no write has followed yet: a row an earlier version left between two starts.
  db.prepare("INSERT INTO ledger_bank_operations VALUES ('legacy-pool', 'old', '2026-01-15', '-10000', 'EUR', 'Перевод себе')").run();
  const before = snapshot(db);
  const fetched = asked.length;
  for (const [method, value] of reads) {
    const first = await call(method, value);
    assert.deepEqual(await call(method, value), first, `второй ответ ${method} отличается от первого`);
  }
  const after = snapshot(db);
  assert.deepEqual(Object.keys(after), Object.keys(before), "чтение создало или удалило таблицы");
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], `таблица ${name} изменилась при чтении`);
  assert.equal(asked.length, fetched, "чтение ходило в сеть");
});

// Merged with main 0fdf13ba: the sale rates of invoices in another currency (the ECB's quote kept by the owner's
// «Предложить курс ЕЦБ», an action that writes; the reads below never do). One invoice with its rate, one without.
test("курсы продаж в валюте: spainTax.saleRates и квартал со счётом с курсом и без ничего не пишут, второй ответ равен первому", { timeout: 120_000 }, async t => {
  const header = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,TITLE";
  const quotes = [header, ...["2026-10-28", "2026-10-29", "2026-10-30"].map(day => `EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,${day},1.1172,A,"US dollar/Euro"`)].join("\n");
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string) => {
    asked.push(String(url));
    return new Response(quotes);
  });
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const rated = await stand.issue("2026-10-30", [{ description: "Backend development, October 2026", minor: "360000" }]);
  await stand.issue("2026-10-30", [{ description: "Backend development, extra", minor: "120000" }]);
  const { euroMinor: _, note: __, ...proposal } = await stand.call("spainTax.proposeSaleRate", { invoiceId: rated.id });
  await stand.call("spainTax.setSaleRate", { invoiceId: rated.id, ...proposal });
  const db = stand.bb.storage.database() as unknown as Db;
  const before = snapshot(db);
  const fetched = asked.length;
  for (const [method, value] of [["spainTax.saleRates", {}], ["spainTax.autoRateNotes", {}], ["spainTax.quarter", { year: 2026, quarter: 4 }]] as const) {
    const first = await stand.call(method, value);
    assert.deepEqual(await stand.call(method, value), first, `второй ответ ${method} отличается от первого`);
  }
  const quarter = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  // Both invoices are in the quarter: the one with the owner's rate in euros, the other still asks for its sum in EUR and
  // waits for the ECB's official rate (small slice 15: the history at the issue did not cover its day).
  assert.deepEqual(quarter.rows.filter((row: { kind: string }) => row.kind === "sale")
    .map((row: { reference: string; treatment: string; baseMinor: string; note: string }) => [row.reference, row.treatment, row.baseMinor, row.note.slice(0, 40)]).sort((a: string[], b: string[]) => a[0]!.localeCompare(b[0]!)),
    [["DEV/2026/1", "non_eu", "322234", "No sujeta: ст. 69 LIVA. Курс 1,1172 USD "], ["DEV/2026/2", "foreign_currency", "120000", "Счёт в USD: нужна сумма в EUR. Ждёт офиц"]]);
  const after = snapshot(db);
  assert.deepEqual(Object.keys(after), Object.keys(before), "чтение создало или удалило таблицы");
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], `таблица ${name} изменилась при чтении`);
  assert.equal(asked.length, fetched, "чтение ходило в сеть");
});

// Merged with the rates history slice: the history of both official sources loaded (the owner's «Обновить»; the start and
// the schedule write the same tables). With every table of it holding rows, the state reads and a proposal for a day the
// history covers write nothing and ask nothing.
test("история курсов: таблицы ЕЦБ и ЦБ РФ полны; состояние, курсы ЦБ, Россия, курсы продаж и предложение на покрытый день ничего не пишут", { timeout: 120_000 }, async t => {
  const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const dotted = (date: string) => date.split("-").reverse().join(".");
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (target: string) => {
    asked.push(String(target));
    const url = new URL(String(target));
    const rows: string[] = [];
    if (url.host === "www.cbr.ru") {
      const iso = (text: string | null) => (text ?? "").split("/").reverse().join("-");
      const [from, until] = [iso(url.searchParams.get("date_req1")), iso(url.searchParams.get("date_req2"))];
      for (let day = from; day <= until; day = shift(day, 1)) {
        if ([2, 3, 4, 5, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())) {
          rows.push(`<Record Date="${dotted(day)}" Id="R01239"><Nominal>1</Nominal><Value>90,1234</Value><VunitRate>90,1234</VunitRate></Record>`);
        }
      }
      return new Response(`<?xml version="1.0" encoding="windows-1251"?><ValCurs ID="R01239" DateRange1="${dotted(from)}" DateRange2="${dotted(until)}" `
        + `name="Foreign Currency Market Dynamic">${rows.join("")}</ValCurs>`, { status: 200 });
    }
    for (let day = url.searchParams.get("startPeriod") ?? ""; day <= (url.searchParams.get("endPeriod") ?? ""); day = shift(day, 1)) {
      if (![0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay())) rows.push(`EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,${day},1.1172`);
    }
    return new Response(rows.length ? ["KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE", ...rows].join("\n") : "", { status: 200 });
  });
  const stand = await fxStand(t, [], "2026-11-25T17:00:00Z");
  const invoice = await stand.issue("2026-10-31", [{ description: "Backend development, October 2026", minor: "360000" }]);
  await stand.call("spainTax.refreshEcbRates");
  await stand.call("russiaTax.refreshCbrHistory");
  const db = stand.bb.storage.database() as unknown as Db;
  const count = (table: string) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).all()[0]?.n);
  // Every table of the history holds rows: the guard compares them whole.
  assert.ok(["ledger_ecb_rates", "ledger_ecb_runs", "ledger_cbr_eur_history", "ledger_cbr_history_runs"].every(table => count(table) > 0));
  const before = snapshot(db);
  const fetched = asked.length;
  for (const [method, value] of [["russiaTax.cbrHistory", {}], ["spainTax.ecbRates", {}], ["russiaTax.rates", {}], ["russiaTax.year", { year: 2026 }],
    ["spainTax.saleRates", {}], ["spainTax.proposeSaleRate", { invoiceId: invoice.id }]] as const) {
    const first = await stand.call(method, value);
    assert.deepEqual(await stand.call(method, value), first, `второй ответ ${method} отличается от первого`);
  }
  const after = snapshot(db);
  assert.deepEqual(Object.keys(after), Object.keys(before), "чтение создало или удалило таблицы");
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], `таблица ${name} изменилась при чтении`);
  assert.equal(asked.length, fetched, "чтение ходило в сеть");
});

// Cash (`accounts/cash.ts`): a write of the wallet's operations keeps their first labels itself, as an import does; the
// reads after it write nothing. Synthetic descriptions.
test("касса: подтверждение снятий и внесения само сохраняет разметку своих операций; чтения после него ничего не пишут", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-03T10:00:00Z") });
  const { bb, rpc, unlock } = await setup(t);
  const token = await unlock();
  const call = <T = any>(method: string, value: object = {}) => rpc(method, { ...value, token }) as Promise<T>;
  const { id } = await call<{ id: string }>("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal",
    kind: "current", currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const content = ["id,date,amount,currency,description",
    "w1,2026-10-02,-50.00,EUR,Ret. efectivo a debito con tarj. en cajero. aut. · Tarjeta •• 1111",
    "d1,2026-11-05,200.00,EUR,Ingreso en efectivo · Bbva oficina 0182-0001"].join("\n") + "\n";
  const preview = await call<{ token: string }>("accounts.previewImport", { id, format: "csv", content });
  await call("accounts.applyImport", { id, format: "csv", content, confirmation: preview.token });
  const batch = await call<{ token: string }>("accounts.previewCashBatch", { region: "ES", from: "2026-10-01", through: "2026-11-30" });
  const { wallet } = await call<{ wallet: string }>("accounts.confirmCashBatch", { region: "ES", from: "2026-10-01", through: "2026-11-30", confirmation: batch.token });
  const db = bb.storage.database() as unknown as Db;
  // Was: the wallet's mirrored operations stayed without a label row until some later pass kept one.
  assert.deepEqual(db.prepare(`SELECT o.account, o.id FROM ledger_bank_operations o
    LEFT JOIN ledger_personal_labels l USING (account, id) WHERE l.id IS NULL`).all(), []);
  const before = snapshot(db);
  for (const [method, value] of [["personal.operations", {}], ["budget.month", { month: "2026-11" }], ["cashflow.view", {}], ["forecast.view", {}],
    ["accounts.cashSuggestions", {}], ["accounts.cashCounts", { wallet }], ["accounts.cashCountHistory", { wallet }]] as const) {
    const first = await call(method, value);
    assert.deepEqual(await call(method, value), first, `второй ответ ${method} отличается от первого`);
  }
  const after = snapshot(db);
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], `таблица ${name} изменилась при чтении`);
});

// Review 1 of small slice 12, finding 4: the reads the reviewer found no input for, on a profile with an archive's
// invoices, a goal and the tax archive. `backup.list` reads the backup repository only, never the Ledger base.
test("чтения без входа у проверяющего: баланс и документы счёта, документы расчёта, архив AEAT, история цели, пакет квартала, сравнение — ничего не пишут", { timeout: 120_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb, account } = stand;
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, importedArchive: legacyArchive });
  seedInvoices(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower", { issued: [],
    imported: [1, 2].map(number => ({ number, period: `2026-0${number}`, minor: "10000" })), payments: [] });
  await call("goals.save", { kind: "target", region: "ES", targetMinor: "600000", cushionMonths: null, deadline: "2027-06-30", contributionMinor: null,
    id: "car", title: "Машина", account });
  const db = bb.storage.database() as unknown as Db;
  const before = snapshot(db);
  const results: [string, string][] = [];
  for (const [method, value] of [
    ["bank.balance", { clientId: "client", contractId: "deal", archive: legacyArchive, year: 2026, number: 1 }],
    ["invoices.documents", { invoiceId: `imported:${legacyArchive}:2026:1` }],
    ["billing.documents", { contractId: "deal", month: "2026-11", version: 1 }],
    ["taxArchive.list", { kind: "document" }],
    ["goals.history", { id: "car" }],
    ["export.listQuarters", { projectId: "deal", taxpayerId: "test-tax", year: 2026, quarter: 4 }],
    ["export.quarterReadiness", { projectId: "deal", taxpayerId: "test-tax", year: 2026, quarter: 4 }],
    ["taxPlanning.compare", { id: "forecast", model: "303", clientId: "client" }],
  ] as const) {
    const first = await call(method, value).then(value => ({ value }), (error: Error) => ({ error: error.message }));
    const second = await call(method, value).then(value => ({ value }), (error: Error) => ({ error: error.message }));
    assert.deepEqual(second, first, `второй ответ ${method} отличается от первого`);
    results.push([method, "error" in first ? `отказ: ${first.error}` : "ответ"]);
  }
  // Two refuse on this profile (no closed month's version, no saved forecast); by their code both only read
  // (`billing/store.ts` documents: two SELECTs; `tax-planning/payments.ts` compare: no write).
  assert.deepEqual(results, [["bank.balance", "ответ"], ["invoices.documents", "ответ"],
    ["billing.documents", "отказ: Сохранённая версия расчёта не найдена."], ["taxArchive.list", "ответ"], ["goals.history", "ответ"],
    ["export.listQuarters", "ответ"], ["export.quarterReadiness", "ответ"], ["taxPlanning.compare", "отказ: Версия прогноза не найдена."]]);
  const after = snapshot(db);
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], `таблица ${name} изменилась при чтении`);
});

// K3b: the start's named writes include the move of the freezes into the period journal. On a profile of 5d1ee926 (its copy,
// journal undone) the first start writes the journal; the second start and the calculations' reads after it write nothing.
test("старт: перенос заморозок в журнал периода — названная запись первого старта; второй старт и чтения после него не пишут ни строки", { timeout: 120_000 }, async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-01T10:00:00Z") });
  const settle = () => new Promise(resolve => setTimeout(resolve, 300));
  const host = await setup(t);
  const fresh = host.bb.storage.database() as unknown as Db & { exec(sql: string): void };
  await restore(fresh as never, decode(readFileSync(new URL("../periods/fixtures/snapshot-5d1ee926.json", import.meta.url))));
  fresh.prepare("DELETE FROM ledger_period_journal").run();
  const first = await host.harness.lifecycle.reload(next => plugin(next));
  t.after(() => first.harness.lifecycle.dispose());
  await settle();
  const moved = first.bb.storage.database() as unknown as Db;
  assert.equal(moved.prepare("SELECT count(*) AS n FROM ledger_period_journal WHERE json_extract(body, '$.reason')='migration'").all()[0]?.n, 8);
  const before = snapshot(moved);
  const second = await first.harness.lifecycle.reload(next => plugin(next));
  t.after(() => second.harness.lifecycle.dispose());
  await settle();
  const response = await second.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" });
  const { token } = await response.json() as { token: string };
  for (const [method, input] of [["periods.view", {}], ["periods.check", {}], ["irpf.annual", { year: 2026 }], ["irpf.deductions", { year: 2026 }],
    ["spainTax.quarter", { year: 2026, quarter: 4 }], ["books.reconcile", {}], ["cashflow.view", {}], ["budget.month", { month: "2027-01" }],
    ["russiaTax.rates", {}], ["spainTax.saleRates", {}]] as const) {
    const answer = await second.harness.behavior.callRpc(method, { token, ...input });
    assert.deepEqual(await second.harness.behavior.callRpc(method, { token, ...input }), answer, `второй ответ ${method} отличается от первого`);
  }
  const after = snapshot(second.bb.storage.database() as unknown as Db);
  assert.deepEqual(Object.keys(after), Object.keys(before), "старт или чтение создали или удалили таблицы");
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], `таблица ${name} изменилась`);
});
