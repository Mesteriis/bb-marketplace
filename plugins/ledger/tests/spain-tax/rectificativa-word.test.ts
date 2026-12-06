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
  const tax = await rows(call);
  assert.deepEqual(tax.map((row: any) => [row.key, row.minor]), [["303r:2026:4:1", "5250"], ["303r:2026:4:2", "8400"], ["303:2027-01-30", "21000"]]);
  const budget = (await call("budget.month", { month: "2027-01" })).ES.mandatory.totalMinor;
  const reserve = (await call("cashflow.view")).setAside.neededMinor;
  const forecast = (await call("forecast.view")).ES.base.rows[0].taxesMinor;
  assert.deepEqual([budget, reserve, forecast], ["34650", "34650", "34650"]);
});

