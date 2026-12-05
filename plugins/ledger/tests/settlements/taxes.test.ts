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

test("строка с IVA 21 % в счёте клиента ЕС; аннулирование в IV квартале — отрицательная продажа датой аннулирования", async t => {
  const { call, issue } = await settlementStand(t, []);
  const invoice = await issue("72", "2026-09-15", [{ description: "Работы на месте", minor: "50000", vat: "domestic" },
    { description: "Удалённо", minor: "30000", vat: "client" }]);
  const third = await call("spainTax.quarter", { year: 2026, quarter: 3 });
  assert.deepEqual(third.rows.map((row: any) => [row.treatment, row.baseMinor, row.outputMinor, row.boxes]),
    [["eu_b2b", "30000", "0", ["59"]], ["domestic", "50000", "10500", ["07", "09"]]]);
  const id = invoice.id.slice("manual:".length);
  const input = { id, on: "2026-10-05", reason: "Выставлен по ошибке" };
  const { token } = await call("invoices.previewVoid", input);
  await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: token });
  assert.deepEqual((await call("spainTax.quarter", { year: 2026, quarter: 3 })).rows.length, 2);
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(fourth.rows.map((row: any) => [row.date, row.treatment, row.baseMinor, row.outputMinor]),
    [["2026-10-05", "eu_b2b", "-30000", "0"], ["2026-10-05", "domestic", "-50000", "-10500"]]);
  assert.deepEqual(fourth.form349, { needed: true, rows: [],
    notes: ["Счёт № 72 аннулирован: исправьте 349 его квартала (rectificación), в этом квартале строки нет."] });
});
