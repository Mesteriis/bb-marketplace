// A rectifying invoice on a part of the sum (K1c), through the plugin's own RPC: its R number, the debt lowered, an
// overpayment turned into the advance, never more than the lines have left; 303/349 by the rules of K1. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

async function stand(t: Parameters<typeof settlementStand>[0], receipts: { id: string; date: string; amount: string }[] = []) {
  const s = await settlementStand(t, receipts, "2026-12-21T10:00:00Z");
  const invoice = await s.issue("2026-12-01", [{ description: "Работы", minor: "785600", vat: "eu_b2b" }]);
  const rectify = async (minor: string) => {
    const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Скидка по согласованию", lines: [{ index: 0, minor }] };
    const preview = await s.call("invoices.previewRectify", input);
    const card = await s.call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: preview.token });
    return { preview, card };
  };
  return { ...s, invoice, rectify };
}

test("счёт 7 856,00, исправление −1 000,00: DEAL/2026/R/1, долг 6 856,00; второе −7 000,00 — отказ (больше остатка); 349 — в том же квартале уменьшает", async t => {
  const { call, invoice, rectify } = await stand(t);
  const { preview, card } = await rectify("-100000");
  assert.deepEqual([preview.reference, preview.amountMinor, preview.totalAfterMinor], ["DEAL/2026/R/1", "-100000", "685600"]);
  assert.deepEqual([card.totalMinor, card.rectifications.map((row: any) => [row.reference, row.amountMinor])], ["785600", [["DEAL/2026/R/1", "-100000"]]]);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "685600", advanceMinor: "0" }]);
  await assert.rejects(rectify("-700000"), { code: "invalid", message: "Исправление больше того, что осталось в строке счёта." });
  const quarter = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(quarter.rows.filter((row: any) => row.kind === "sale").map((row: any) => [row.date, row.baseMinor]),
    [["2026-12-01", "785600"], ["2026-12-21", "-100000"]]);
  assert.deepEqual(quarter.form349.rows.map((row: any) => row.baseMinor), ["685600"]);
  // The void after it takes back what is left, numbered next in the R series.
  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Выставлен по ошибке" };
  const { token } = await call("invoices.previewVoid", input);
  await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: token });
  const voided = (await call("invoices.get", { id: invoice.id })).invoice.voided;
  assert.deepEqual([voided.reference, voided.amountMinor], ["DEAL/2026/R/2", "-685600"]);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "0", advanceMinor: "0" }]);
});

test("оплаченный полностью до исправления: −1 000,00 становится авансом клиента", async t => {
  const { call, pay, invoice, rectify } = await stand(t, [{ id: "r1", date: "2026-12-10", amount: "7856.00" }]);
  await pay("r1", [{ invoiceId: invoice.id, minor: "785600" }]);
  await rectify("-100000");
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "-100000", advanceMinor: "100000" }]);
  assert.equal((await call("invoices.get", { id: invoice.id })).restMinor, "0");
  assert.equal((await call("settlements.check")).ok, true);
});
