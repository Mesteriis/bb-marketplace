import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settlementStand } from "./fixture.ts";

function incomeRows(view: unknown): { id: string; date: string; minor: string }[] {
  const found: { id: string; date: string; minor: string }[][] = [];
  (function walk(value: unknown) {
    if (!value || typeof value !== "object") return;
    const record = value as Record<string, any>;
    if (record.sources?.income?.rows) found.push(record.sources.income.rows);
    for (const child of Object.values(record)) walk(child);
  })(view);
  return found.flat().map(({ id, date, minor }) => ({ id, date, minor }));
}

test("ручной счёт ЕС B2B от 30.09 — в 303 (casilla 59) и 349 (ключ S) III квартала; его оплата 10.11 — доход 130 IV квартала", async t => {
  const { call, issue, pay } = await settlementStand(t, [{ id: "r1", date: "2026-11-10", amount: "1000.00" }]);
  const invoice = await issue("71", "2026-09-30", [{ description: "Консультации", minor: "100000", vat: "eu_b2b" }]);
  await pay("r1", [{ invoiceId: invoice.id, minor: "100000" }]);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.rows.map((row: any) => [row.kind, row.date, row.treatment, row.baseMinor, row.outputMinor, row.boxes, row.reference]),
    [["sale", "2026-09-30", "eu_b2b", "100000", "0", ["59"], "71"]]);
  assert.deepEqual(third.form349.rows, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент", baseMinor: "100000" }]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(fourth.rows.filter((row: any) => row.kind === "sale"), []);
  assert.deepEqual(incomeRows(await call("cashflow.view")), [{ id: "r1", date: "2026-11-10", minor: "100000" }]);
});

async function voided(call: (method: string, input?: object) => Promise<any>, invoice: any, on: string) {
  const input = { id: invoice.id.slice("manual:".length), on, reason: "Выставлен по ошибке" };
  const { token } = await call("invoices.previewVoid", input);
  await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: token });
}
const sales = (quarter: any) => quarter.rows.filter((row: any) => row.kind === "sale")
  .map((row: any) => [row.date, row.treatment, row.baseMinor, row.outputMinor, row.rectifies ?? null]);

test("аннулирование в том же квартале: 303 неттируется, строки 349 нет", async t => {
  const { call, issue } = await settlementStand(t, []);
  const invoice = await issue("72", "2026-10-05", [{ description: "Работы", minor: "100000", vat: "eu_b2b" }]);
  await voided(call, invoice, "2026-11-02");
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(sales(fourth), [["2026-10-05", "eu_b2b", "100000", "0", null], ["2026-11-02", "eu_b2b", "-100000", "0", null]]);
  assert.deepEqual(fourth.form349, { needed: false, rows: [], notes: ["Контрагентов из ЕС в квартале нет: 349 не нужна."] });
});

test("аннулирование позже, исходный квартал не подан: он показывается уменьшенным, в квартале аннулирования ничего", async t => {
  const { call, issue } = await settlementStand(t, []);
  const invoice = await issue("73", "2026-09-15", [{ description: "Работы на месте", minor: "50000", vat: "domestic" },
    { description: "Удалённо", minor: "30000", vat: "client" }]);
  await voided(call, invoice, "2026-10-05");
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(sales(third), [
    ["2026-09-15", "domestic", "50000", "10500", null], ["2026-09-15", "domestic", "-50000", "-10500", null],
    ["2026-09-15", "eu_b2b", "30000", "0", null], ["2026-09-15", "eu_b2b", "-30000", "0", null],
  ]);
  assert.deepEqual(third.form349.rows, []);
  assert.deepEqual(sales(await call("spainTax.quarter", { year: 2026, quarter: 4 })), []);
});

test("аннулирование позже, исходный квартал подан: он не меняется; в квартале аннулирования — отрицательная продажа в 303 и rectificación в 349", async t => {
  const { call, issue } = await settlementStand(t, []);
  const invoice = await issue("74", "2026-09-15", [{ description: "Работы на месте", minor: "50000", vat: "domestic" },
    { description: "Удалённо", minor: "30000", vat: "client" }]);
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "303-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-15" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "303", formVersion: "2026", documentId: "f3", filingYear: 2026,
      filingDueOn: null, directDebitDueOn: null, deadlineSource: null },
  ]) await call("taxArchive.add", record);
  const before = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  await voided(call, invoice, "2026-10-20");
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual([third.rows, third.form349], [before.rows, before.form349]);
  assert.deepEqual(third.form349.rows, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент", baseMinor: "30000" }]);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  const filed = { year: 2026, quarter: 3, declaredMinor: "30000" };
  assert.deepEqual(sales(fourth), [["2026-10-20", "domestic", "-50000", "-10500", filed], ["2026-10-20", "eu_b2b", "-30000", "0", filed]]);
  assert.deepEqual(fourth.form349.rows, []);
  assert.deepEqual(fourth.form349.rectifications, [{ key: "S", country: "DE", vatNumber: "DE999999999", name: "Синтетический клиент",
    year: 2026, period: "3T", declaredMinor: "30000", correctedMinor: "0" }]);
});
