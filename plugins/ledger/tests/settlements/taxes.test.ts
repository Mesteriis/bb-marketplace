import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settlementStand } from "./fixture.ts";
import { filingDay, recordFiling } from "./filing.ts";
import { legacyArchive, seedInvoices } from "./legacy-seed.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";

function incomeRows(view: unknown): { description: string; date: string; minor: string }[] {
  const found: { description: string; date: string; minor: string }[][] = [];
  (function walk(value: unknown) {
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, any>;
    if (record.sources?.income?.rows) found.push(record.sources.income.rows);
    for (const child of Object.values(record)) walk(child);
  })(view);
  // K2b: a source row names the books' document — its counterparty and invoice number, its day (owner's decision 08.12.2026).
  return found.flat().map(({ description, date, minor }) => ({ description, date, minor }));
}

test("ручной счёт ЕС B2B от 30.09 — в 303 (casilla 59) и 349 (ключ S) III квартала; его оплата 10.11 — доход 130 IV квартала", async t => {
  const { call, issue, pay } = await settlementStand(t, [{ id: "r1", date: "2026-11-10", amount: "1000.00" }]);
  const invoice = await issue("2026-09-30", [{ description: "Консультации", minor: "100000", vat: "eu_b2b" }]);
  await pay("r1", [{ invoiceId: invoice.id, minor: "100000" }]);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.rows.map((row: any) => [row.kind, row.date, row.treatment, row.baseMinor, row.outputMinor, row.boxes, row.reference]),
    [["sale", "2026-09-30", "eu_b2b", "100000", "0", ["59"], "DEAL/2026/1"]]);
  assert.deepEqual(third.form349.rows, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент", baseMinor: "100000" }]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(fourth.rows.filter((row: any) => row.kind === "sale"), []);
  assert.deepEqual(incomeRows(await call("cashflow.view")), [{ description: "Cobro · Синтетический клиент · счёт № DEAL/2026/1", date: "2026-11-10", minor: "100000" }]);
});

/** Voids on `on`, the stand's clock moved to that day: a void is dated today or later. */
async function voided(call: (method: string, input?: object) => Promise<any>, invoice: any, on: string, travel?: (day: string) => Promise<void>) {
  await travel?.(on);
  const input = { id: invoice.id.slice("manual:".length), on, reason: "Выставлен по ошибке" };
  const { token } = await call("invoices.previewVoid", input);
  await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: token });
}
const sales = (quarter: any) => quarter.rows.filter((row: any) => row.kind === "sale")
  .map((row: any) => [row.date, row.treatment, row.baseMinor, row.outputMinor, row.rectifies ?? null, ...row.form ? [row.form] : []]);
/** The AEAT archive holds the given models of the quarter as filed. */
async function file(call: (method: string, input?: object) => Promise<any>, year: number, quarter: number, models: ("303" | "349")[]) {
  const period = `p${year}-${quarter}`;
  await call("taxArchive.add", { kind: "period", id: period, taxpayerId: "biz", year, code: `${quarter}T` });
  for (const model of models) {
    await call("taxArchive.add", { kind: "document", id: `${period}-${model}`, periodId: period, name: `${model}-${quarter}T.pdf`,
      contentType: "application/pdf", contentBase64: "YWJj", issuedOn: `${year}-${String(quarter * 3 + 1).padStart(2, "0")}-15`.replace("-13-", "-12-") });
    await call("taxArchive.add", { kind: "declaration", id: `${period}-d${model}`, periodId: period, model, formVersion: String(year),
      documentId: `${period}-${model}`, filingYear: year, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
    // The owner records the filing with the day on the form (review 3 of the K1 audit): what is in the quarter now is in it.
    const on = filingDay(year, quarter, `${year}-${String(quarter * 3 + 1).padStart(2, "0")}-15`.replace("-13-", "-12-"));
    if (on) await recordFiling(call, model, year, quarter, on);
  }
}

test("аннулирование в том же квартале: 303 неттируется, строки 349 нет", async t => {
  const { call, issue, travel } = await settlementStand(t, []);
  const invoice = await issue("2026-10-05", [{ description: "Работы", minor: "100000", vat: "eu_b2b" }]);
  await voided(call, invoice, "2026-11-02", travel);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(sales(fourth), [["2026-10-05", "eu_b2b", "100000", "0", null], ["2026-11-02", "eu_b2b", "-100000", "0", null]]);
  assert.deepEqual(fourth.form349, { needed: false, rows: [], notes: ["Контрагентов из ЕС в квартале нет: 349 не нужна."] });
});

test("аннулирование позже, исходный квартал не подан: он показывается уменьшенным, в квартале аннулирования ничего", async t => {
  const { call, issue, travel } = await settlementStand(t, []);
  const invoice = await issue("2026-09-15", [{ description: "Работы на месте", minor: "50000", vat: "domestic" },
    { description: "Удалённо", minor: "30000", vat: "client" }]);
  await voided(call, invoice, "2026-10-05", travel);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(sales(third), [
    ["2026-09-15", "domestic", "50000", "10500", null], ["2026-09-15", "domestic", "-50000", "-10500", null],
    ["2026-09-15", "eu_b2b", "30000", "0", null], ["2026-09-15", "eu_b2b", "-30000", "0", null],
  ]);
  assert.deepEqual(third.form349.rows, []);
  assert.deepEqual(sales(await call("spainTax.quarter", { year: 2026, quarter: 4 })), []);
});

test("аннулирование позже, исходный квартал подан (303 и 349): он не меняется; в квартале аннулирования — отрицательная продажа в 303 и rectificación в 349", async t => {
  const { call, issue, travel } = await settlementStand(t, []);
  const invoice = await issue("2026-09-15", [{ description: "Работы на месте", minor: "50000", vat: "domestic" },
    { description: "Удалённо", minor: "30000", vat: "client" }]);
  await file(call, 2026, 3, ["303", "349"]);
  const before = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  await voided(call, invoice, "2026-10-20", travel);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual([third.rows, third.form349], [before.rows, before.form349]);
  assert.deepEqual(third.form349.rows, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент", baseMinor: "30000" }]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  const filed = { year: 2026, quarter: 3, declaredMinor: "30000" };
  assert.deepEqual(sales(fourth), [["2026-10-20", "domestic", "-50000", "-10500", null], ["2026-10-20", "eu_b2b", "-30000", "0", filed]]);
  assert.deepEqual(fourth.form349.rows, []);
  assert.deepEqual(fourth.form349.rectifications, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент",
    year: 2026, period: "3T", declaredMinor: "30000", correctedMinor: "0" }]);
});

test("подана только 349: 303 исходного квартала не подана — уменьшается там; 349 — rectificación в квартале аннулирования", async t => {
  const { call, issue, travel } = await settlementStand(t, []);
  const invoice = await issue("2026-09-15", [{ description: "Работы на месте", minor: "50000", vat: "domestic" },
    { description: "Удалённо", minor: "30000", vat: "client" }]);
  await file(call, 2026, 3, ["349"]);
  await voided(call, invoice, "2026-10-20", travel);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(sales(third), [
    ["2026-09-15", "domestic", "50000", "10500", null], ["2026-09-15", "domestic", "-50000", "-10500", null],
    ["2026-09-15", "eu_b2b", "30000", "0", null], ["2026-09-15", "eu_b2b", "-30000", "0", null, "303"],
  ]);
  const box = (quarter: any, code: string) => quarter.boxes.find((row: any) => row.box === code).minor;
  assert.deepEqual([box(third, "07"), box(third, "09"), box(third, "59")], ["0", "0", "0"]);
  // The filed 349 of III does not change: it still declares 300,00.
  assert.deepEqual(third.form349.rows, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент", baseMinor: "30000" }]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(sales(fourth), [["2026-10-20", "eu_b2b", "-30000", "0", { year: 2026, quarter: 3, declaredMinor: "30000" }, "349"]]);
  assert.deepEqual([box(fourth, "07"), box(fourth, "09"), box(fourth, "59")], ["0", "0", "0"]);
  assert.deepEqual(fourth.form349.rectifications, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент",
    year: 2026, period: "3T", declaredMinor: "30000", correctedMinor: "0" }]);
});

test("подана только 303: 349 исходного квартала не подана — показана уменьшенной, rectificación нет; 303 — отрицательная продажа в квартале аннулирования", async t => {
  const { call, issue, travel } = await settlementStand(t, []);
  const invoice = await issue("2026-09-15", [{ description: "Работы на месте", minor: "50000", vat: "domestic" },
    { description: "Удалённо", minor: "30000", vat: "client" }, { description: "Ещё", minor: "20000", vat: "eu_b2b" }]);
  const other = await issue("2026-09-20", [{ description: "Работы", minor: "10000", vat: "eu_b2b" }]);
  void other;
  await file(call, 2026, 3, ["303"]);
  const before = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  await voided(call, invoice, "2026-10-20", travel);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.boxes, before.boxes);
  // A filing of 303 does not fix 349 (review 3 of the K1 audit): the unfiled 349 shows its quarter lowered; 303 lists the
  // void as «не вошло», counted in IV.
  assert.deepEqual(third.form349.rows, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент", baseMinor: "10000" }]);
  assert.deepEqual([third.afterFiling.rows.map((row: any) => row.baseMinor), third.afterFiling.vatMinor], [["-50000", "-30000", "-20000"], "-10500"]);
  assert.match(third.afterFiling.note, /Не вошло в декларацию — 3, база −1\s000,00\s€, IVA −105,00\s€: учтено в периоде исправления\./u);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(sales(fourth), [
    ["2026-10-20", "domestic", "-50000", "-10500", null],
    ["2026-10-20", "eu_b2b", "-30000", "0", null, "303"],
    ["2026-10-20", "eu_b2b", "-20000", "0", null, "303"],
  ]);
  const box = (quarter: any, code: string) => quarter.boxes.find((row: any) => row.box === code).minor;
  // Tax audit of 10.12.2026, item 9: the void of an invoice of the filed III quarter modifies the base in IV — boxes 14/15
  // (art. 80 LIVA; AEAT, instrucciones 303 2026, «Modificación de bases y cuotas»), not 07/09 as before.
  assert.deepEqual([box(fourth, "07"), box(fourth, "09"), box(fourth, "14"), box(fourth, "15"), box(fourth, "59")], ["0", "0", "-50000", "-10500", "-50000"]);
  assert.deepEqual(fourth.form349, { needed: false, rows: [], notes: ["Контрагентов из ЕС в квартале нет: 349 не нужна."] });
});

test("повторная rectificación одного квартала — от последнего заявленного: 500 → 200, затем 200 → 0", async t => {
  const { call, issue, travel } = await settlementStand(t, []);
  const first = await issue("2026-08-10", [{ description: "Работы", minor: "30000", vat: "eu_b2b" }]);
  const second = await issue("2026-09-10", [{ description: "Работы", minor: "20000", vat: "eu_b2b" }]);
  await file(call, 2026, 3, ["303", "349"]);
  await voided(call, first, "2026-11-05", travel);
  const fix = (declaredMinor: string, correctedMinor: string) => [{ key: "S", country: "DE", vatNumber: "DE999999999",
    name: "Синтетический клиент", year: 2026, period: "3T", declaredMinor, correctedMinor }];
  assert.deepEqual((await call("spainTax.quarter", { year: 2026, quarter: 4 })).form349.rectifications, fix("50000", "20000"));
  // The IV quarter is filed after it ended (K3d-6b refuses a declaration for a period not ended).
  await travel("2027-01-05");
  await file(call, 2026, 4, ["303", "349"]);
  await voided(call, second, "2027-02-03", travel);
  assert.deepEqual((await call("spainTax.quarter", { year: 2027, quarter: 1 })).form349.rectifications, fix("20000", "0"));
  // The earlier rectification stays as filed.
  assert.deepEqual((await call("spainTax.quarter", { year: 2026, quarter: 4 })).form349.rectifications, fix("50000", "20000"));
});

test("аннулирование не меняет поданный период задним числом: 349 III подана — датой 25.09 отказ; датой в IV — rectificación, III не меняется", async t => {
  const { call, issue, travel } = await settlementStand(t, [], "2026-11-10T10:00:00Z");
  const invoice = await issue("2026-09-10", [{ description: "Работы", minor: "60000", vat: "eu_b2b" }]);
  await file(call, 2026, 3, ["349"]);
  const before = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  const input = { id: invoice.id.slice("manual:".length), on: "2026-09-25", reason: "Выставлен по ошибке" };
  await assert.rejects(call("invoices.previewVoid", input),
    { code: "invalid", message: "Дата аннулирования раньше сегодняшнего дня (10.11.2026): прошедший период задним числом не меняется." });
  await voided(call, invoice, "2026-11-10", travel);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  // The filed 349 of III does not change; the unfiled 303 of III shows the base lowered (filed is per model).
  assert.deepEqual(third.form349, before.form349);
  assert.deepEqual(sales(third), [["2026-09-10", "eu_b2b", "60000", "0", null], ["2026-09-10", "eu_b2b", "-60000", "0", null, "303"]]);
  assert.deepEqual((await call("spainTax.quarter", { year: 2026, quarter: 4 })).form349.rectifications, [{ key: "S", country: "DE",
    vatNumber: "DE999999999", name: "Синтетический клиент", year: 2026, period: "3T", declaredMinor: "60000", correctedMinor: "0" }]);
});

test("аннулирование датой внутри поданного квартала будущей подачи невозможно: подан IV — дата не раньше 01.01.2027", async t => {
  const { call, issue, travel, bb } = await settlementStand(t, [], "2026-12-20T10:00:00Z");
  const invoice = await issue("2026-12-01", [{ description: "Работы", minor: "60000", vat: "eu_b2b" }]);
  // The 303 of the IV quarter in the archive while the quarter runs: since K3d-6b only an earlier build let one in —
  // loaded after the quarter, its record dated 20.12 as that build wrote it, the clock back on 20.12.
  await travel("2027-01-02");
  await file(call, 2026, 4, ["303"]);
  (bb.storage.database() as unknown as { exec(sql: string): void }).exec("UPDATE ledger_tax_archive SET recorded_at='2026-12-20T10:00:00.000Z' WHERE period_id='p2026-4' OR id='p2026-4'");
  await travel("2026-12-20");
  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-20", reason: "Выставлен по ошибке" };
  await assert.rejects(call("invoices.previewVoid", input),
    { code: "invalid", message: "IV квартал 2026 подан (303): аннулирование — датой не раньше 01.01.2027, правкой в квартале аннулирования." });
  await voided(call, invoice, "2027-01-02", travel);
});

test("исправление на часть, исходный квартал подан (303 и 349): III не меняется; в IV — отрицательные продажи на сумму исправления и rectificación 349 с 300,00 на 250,00", async t => {
  const { call, issue, travel } = await settlementStand(t, []);
  const invoice = await issue("2026-09-15", [{ description: "Работы на месте", minor: "50000", vat: "domestic" },
    { description: "Удалённо", minor: "30000", vat: "client" }]);
  await file(call, 2026, 3, ["303", "349"]);
  const before = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  await travel("2026-10-20");
  const input = { id: invoice.id.slice("manual:".length), on: "2026-10-20", reason: "Скидка", lines: [{ index: 0, minor: "-10000" }, { index: 1, minor: "-5000" }] };
  const card = await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  assert.deepEqual(card.rectifications.map((row: any) => [row.reference, row.amountMinor]), [["DEAL/2026/R/1", "-17100"]]);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual([third.rows, third.form349], [before.rows, before.form349]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  const filed = { year: 2026, quarter: 3, declaredMinor: "30000" };
  assert.deepEqual(sales(fourth), [["2026-10-20", "domestic", "-10000", "-2100", null], ["2026-10-20", "eu_b2b", "-5000", "0", filed]]);
  assert.deepEqual(fourth.form349.rows, []);
  assert.deepEqual(fourth.form349.rectifications, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент",
    year: 2026, period: "3T", declaredMinor: "30000", correctedMinor: "25000" }]);
});

test("аудит K1-1: два договора клиента — 100 € и 5 000 ₽; исправление −50 € в поданном квартале — 349 «100 → 50 €», рубли ни с чем не складываются", async t => {
  const stand = await settlementStand(t, []);
  const { call, issue, travel } = stand;
  const { id: rubAccount } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["RUB"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  await call("registry.add", { kind: "contract", id: "rub", clientId: "client", reference: "Договор в рублях", conversion: { kind: "none" } });
  await call("registry.setSettlement", { clientId: "client", contractId: "rub", contour: "autonomo", currency: "RUB", accountId: rubAccount });
  const series = { contractId: "rub", code: "RUBS", lastBefore: { year: 2026, n: 0 } };
  await call("invoices.setSeries", { ...series, confirmation: (await call("invoices.previewSeries", series)).token });
  const eur = await issue("2026-09-10", [{ description: "Услуги", minor: "10000" }]);
  await issue("2026-09-11", [{ description: "Услуги", minor: "500000" }], { clientId: "client", contractId: "rub", currency: "RUB" });
  await file(call, 2026, 3, ["303", "349"]);
  await travel("2026-12-21");
  const input = { id: eur.id.slice("manual:".length), on: "2026-12-21", reason: "Скидка", lines: [{ index: 0, minor: "-5000" }] };
  await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(fourth.form349.rectifications, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент",
    year: 2026, period: "3T", declaredMinor: "10000", correctedMinor: "5000" }]);
  // The guard of currencies: no sum of K1 adds euros and roubles — the balances, 349, 303, the forecast.
  assert.deepEqual((await call("settlements.balances")).map((row: any) => [row.contractId, row.currency, row.minor]).sort(),
    [["deal", "EUR", "5000"], ["rub", "RUB", "500000"]]);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.form349.rows.map((row: any) => row.baseMinor), ["10000"]);
  assert.deepEqual(third.rows.filter((row: any) => row.kind === "sale").map((row: any) => [row.reference, row.treatment, row.baseMinor]).sort(),
    [["DEAL/2026/1", "eu_b2b", "10000"], ["RUBS/2026/1", "foreign_currency", "500000"]]);
  const forecast = await call("forecast.view", {});
  const income = forecast.ES.base.rows.flatMap((row: any) => row.sources.income.map((source: any) => [row.month, source.minor]));
  assert.ok(income.every(([, minor]: string[]) => minor !== "500000" && minor !== "505000"), JSON.stringify(income));
});

test("аудит K1-3: поданный III квартал не пересчитывается — счёт датой 12.09 после подачи отклонён; смена страны клиента не трогает 349 и ячейку 59", async t => {
  const { call, issue } = await settlementStand(t, []);
  await issue("2026-09-10", [{ description: "Услуги", minor: "10000" }]);
  await file(call, 2026, 3, ["303", "349"]);
  await assert.rejects(issue("2026-09-12", [{ description: "Услуги", minor: "20000" }]), { code: "invalid",
    message: "III квартал 2026 подан (303 и 349): счёт выпускается датой открытого периода — не раньше 01.10.2026." });
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "US", taxId: "98-7654321",
    taxKind: "non_eu_business", address: "1 Main Street, Springfield" });
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.form349.rows.map((row: any) => [row.country, row.vatNumber, row.baseMinor]), [["DE", "DE999999999", "10000"]]);
  assert.deepEqual(sales(third), [["2026-09-10", "eu_b2b", "10000", "0", null]]);
});

test("аудит K1-6: счёт 100 € с IVA 21 € и 100 € без IVA; строка с IVA снята исправлением; оплата оставшихся 100 € — доход 130 ровно 100 €", async t => {
  const { call, issue, pay, travel } = await settlementStand(t, [{ id: "r1", date: "2026-12-15", amount: "100.00" }], "2026-12-10T10:00:00Z");
  const invoice = await issue("2026-12-01", [{ description: "На месте", minor: "10000", vat: "domestic" }, { description: "Удалённо", minor: "10000", vat: "eu_b2b" }]);
  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-10", reason: "Снята строка", lines: [{ index: 0, minor: "-10000" }] };
  await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  await travel("2026-12-21");
  await pay("r1", [{ invoiceId: invoice.id, minor: "10000" }]);
  assert.equal((await call("invoices.get", { id: invoice.id })).restMinor, "0");
  assert.deepEqual(incomeRows(await call("cashflow.view")), [{ description: "Cobro · Синтетический клиент · счёт № DEAL/2026/1", date: "2026-12-15", minor: "10000" }]);
});

test("аудит K1-8: строки с IVA 10 % и 4 % по 100 € — 303 разносит базы и квоты по ячейкам ставок: 04–06 и 01–03, ячейки 21 % пусты", async t => {
  const { call, issue } = await settlementStand(t, []);
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
    taxKind: "es_business", address: "Calle Sintética 2, 46002 València" });
  const invoice = await issue("2026-12-01", [{ description: "Реду", minor: "10000", vat: "domestic", rate: "10" },
    { description: "Супер", minor: "10000", vat: "domestic", rate: "4" }]);
  assert.equal(invoice.totalMinor, "21400");
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  const box = (id: string) => fourth.boxes.find((row: any) => row.box === id);
  assert.deepEqual(["01", "02", "03", "04", "05", "06", "07", "09", "27"].map(id => [id, box(id)?.minor ?? box(id)?.text ?? null]), [
    ["01", "10000"], ["02", "4"], ["03", "400"], ["04", "10000"], ["05", "10"], ["06", "1000"], ["07", "0"], ["09", "0"], ["27", "1400"]]);
});

test("налоговый аудит 15: выпущенный счёт и его архивная копия с тем же номером — в долг, 303 и 349 идут один раз", async t => {
  const { call, bb, account, issue } = await settlementStand(t, []);
  await issue("2026-09-10", [{ description: "Услуги", minor: "10000" }]);
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  seedInvoices(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower",
    { issued: [], imported: [{ number: 1, period: "2026-09", minor: "10000" }], payments: [] });
  assert.deepEqual((await call("settlements.balances")).map((row: any) => row.minor), ["10000"]);
  assert.deepEqual((await call("settlements.check")).duplicates, [`imported:${legacyArchive}:2026:1`]);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.form349.rows.map((row: any) => row.baseMinor), ["10000"]);
  assert.deepEqual(sales(third), [["2026-09-10", "eu_b2b", "10000", "0", null]]);
});

test("налоговый аудит 22: одна услуга ЕС 50 000,01 € в июле — 349 III квартала с предупреждением о помесячной подаче; IV квартал тоже (предшествующий квартал превысил)", async t => {
  const { call, issue } = await settlementStand(t, []);
  await issue("2026-07-15", [{ description: "Servicios", minor: "5000001" }]);
  const warning = (quarter: any) => quarter.issues.filter((issue: string) => issue.startsWith("349 подаётся помесячно"));
  assert.deepEqual(warning(await call("spainTax.quarter", { year: 2026, quarter: 3 })),
    ["349 подаётся помесячно: операции ЕС в III квартале 2026 — 50\u00a0000,01\u00a0€ без IVA, больше 50 000 € (ст. 81 RIVA). Ledger показывает квартал, а сроки в календаре и радаре "
      + "не изменены — периоды и сроки помесячной подачи сверьте с gestoría."]);
  assert.equal(warning(await call("spainTax.quarter", { year: 2026, quarter: 4 })).length, 1);
  assert.deepEqual(warning(await call("spainTax.quarter", { year: 2026, quarter: 2 })), []);
});
