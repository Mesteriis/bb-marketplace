// Review 7 of the K1 audit, 1–2: the owner's word on a rectificativa obligation works as on 303, 130 and 100 — by debits,
// «оплачено иначе», «не оплачено» — and stays with it after «подана» is recorded: the obligation keeps one key,
// 303r:<year>:<quarter>:<n>, before and after. Two rectificativas of one day are two rows, the budget, the forecast and the
// reserve give one sum. Synthetic data; the reviewer's R1 and Q4.
import assert from "node:assert/strict";
import { test } from "node:test";
import { omittedSale } from "./omitted-sale.ts";

const sepa = { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" };
const rows = async (call: any, month = "2027-01") => (await call("budget.month", { month })).ES.mandatory.rows.filter((row: any) => row.kind === "tax");

test("проверка 7, 1 (R1): rectificativa 52,50 и списание AEAT 60,00 — «Это оплата» гасит её; привязка остаётся после записи «подана»; «оплачено иначе» и «не оплачено» тоже", async t => {
  const { call } = await omittedSale(t, "ES");
  const { id: account } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: sepa });
  const content = "id,date,amount,currency,description\nt1,2027-01-25,-60.00,EUR,Pago de impuestos · Nrc. 0000AAAA1111\n";
  await call("accounts.applyImport", { id: account, format: "csv", content, confirmation: (await call("accounts.previewImport", { id: account, format: "csv", content })).token });
  const rect = async () => (await rows(call)).find((row: any) => row.title.includes("rectificativa"));
  const before = await rect();
  assert.deepEqual([before.key, before.status, before.reconcile.obligation, before.reconcile.candidates.map((row: any) => [row.id, row.minor])],
    ["303r:2026:4:1", "review", "303r:2026:4:1", [["t1", "6000"]]]);
  assert.deepEqual(await call("budget.taxLink", { obligation: "303r:2026:4:1", debits: [{ account, id: "t1" }] }), { changed: true });
  assert.deepEqual([(await rect()).status, (await rect()).reconcile.owner], ["paid", "debits"]);
  // «Подана»: the same obligation, the owner's word with it.
  const preview = await call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 });
  await call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-25", resultMinor: "5250", confirmation: preview.token });
  const after = await rect();
  assert.deepEqual([after.key, after.title.includes("подана"), after.status, after.reconcile.owner], ["303r:2026:4:1", true, "paid", "debits"]);
  await call("budget.taxUnlink", { obligation: "303r:2026:4:1" });
  await call("budget.taxLink", { obligation: "303r:2026:4:1", mark: "paid_elsewhere" });
  assert.deepEqual([(await rect()).status, (await rect()).reconcile.owner], ["paid", "paid_elsewhere"]);
  await call("budget.taxLink", { obligation: "303r:2026:4:1", mark: "unpaid" });
  const unpaid = await rect();
  assert.deepEqual([unpaid.status, unpaid.minor, unpaid.reconcile.owner], ["expected", "5250", "unpaid"]);
});

test("проверка 7, 2 (Q4): rectificativa 52,50 подана и не оплачена, затем ещё 400,00 + 84,00 — две строки одного дня; бюджет, прогноз и резерв — 346,50", async t => {
  const { call, sale } = await omittedSale(t, "ES");
  const preview = await call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 });
  await call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-25", resultMinor: "5250", confirmation: preview.token });
  sale(3, "2026-12", "40000");
  // The 303 of the IV quarter is due on 01.02.2027 (30.01.2027 is a Saturday: the next working day, Ley 39/2015 art. 30.5 — calendar.ts).
  const tax = [...await rows(call), ...await rows(call, "2027-02")];
  assert.deepEqual(tax.map((row: any) => [row.key, row.minor]), [["303r:2026:4:1", "5250"], ["303r:2026:4:2", "8400"], ["303:2027-02-01", "21000"]]);
  const month = async (id: string) => BigInt((await call("budget.month", { month: id })).ES.mandatory.totalMinor);
  const budget = (await month("2027-01") + await month("2027-02")).toString();
  const reserve = (await call("cashflow.view")).setAside.neededMinor;
  const forecastRows = (await call("forecast.view")).ES.base.rows;
  assert.deepEqual(forecastRows.slice(0, 2).map((row: any) => [row.month, row.taxesMinor]), [["2027-01", "13650"], ["2027-02", "21000"]]);
  const forecast = (BigInt(forecastRows[0].taxesMinor) + BigInt(forecastRows[1].taxesMinor)).toString();
  assert.deepEqual([budget, reserve, forecast], ["34650", "34650", "34650"]);
});

test("проверка 7, 3: один платёж архива 4T 300,00 на 303 IV (210,00) и rectificativa (52,50) — обе оплачены, переплата 37,50 названа в бюджете и прогнозе", async t => {
  const { call } = await omittedSale(t, "ES");
  for (const record of [{ kind: "period", id: "p4", taxpayerId: "tp", year: 2026, code: "4T" },
    { kind: "document", id: "f4", periodId: "p4", name: "303.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2027-01-20" },
    { kind: "declaration", id: "d4", periodId: "p4", model: "303", formVersion: "2026", documentId: "f4", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null },
    { kind: "payment", id: "pay4", periodId: "p4", declarationId: "d4", documentId: "f4", paidOn: "2027-01-25", minor: "30000", reference: "Recibo" }]) await call("taxArchive.add", record);
  assert.deepEqual([...await rows(call), ...await rows(call, "2027-02")].map((row: any) => [row.key, row.status]), [["303r:2026:4:1", "paid"], ["303:2027-02-01", "paid"]]);
  // Review 8 of the K1 audit, 1: a payment above Ledger's figure is often Ledger's estimate falling short, not an overpayment.
  const note = "Платёж AEAT от 25.01.2027 (303, IV квартал 2026) на 37,50 € больше, чем Ledger насчитал по обязательствам периода: возможно, "
    + "оценка Ledger занижена — внесите результат подачи; если это переплата — уточните у бухгалтера.";
  assert.ok((await call("budget.month", { month: "2027-01" })).notes.includes(note));
  assert.ok((await call("forecast.view")).notes.includes(note));
});

test("проверка 7, 6: 31.01 в 23:30 по Мадриду (по часовому поясу настроек уже 01.02) — rectificativa датирована 31.01 и стоит в бюджете января", async t => {
  const { call } = await omittedSale(t, "ES", "2027-01-31T22:30:00Z");
  assert.deepEqual((await rows(call)).filter((row: any) => row.key.startsWith("303r:")).map((row: any) => [row.key, row.date]), [["303r:2026:4:1", "2027-01-31"]]);
});
