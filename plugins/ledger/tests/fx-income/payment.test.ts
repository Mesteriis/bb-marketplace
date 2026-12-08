// FX income, slice 2: a receipt in EUR on the owner's account pays a USD invoice. The register keeps the client's debt in
// USD — the owner says how many dollars the receipt covered; the euros are the bank's, as received; the bank's fee is the
// owner's cost in EUR and pays none of the client's debt. Literals (spec 2026-12-08-fx-income-design.md §3.2); synthetic.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { fxStand } from "./fixture.ts";

async function standWithInvoice(t: Parameters<typeof fxStand>[0], amount: string) {
  const stand = await fxStand(t, [{ id: "r1", date: "2026-11-20", amount }]);
  const invoice = await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
  const pay = async (coveredMinor: string, feeMinor: string, allocations: { invoiceId: string; minor: string }[]) => {
    const input = { operation: { account: stand.account, id: "r1" }, ...stand.scope, feeMinor, coveredMinor, allocations };
    const preview = await stand.call("settlements.previewPayment", input);
    const payment = await stand.call("settlements.applyPayment", { requestId: randomUUID(), ...input, confirmation: preview.token });
    return { preview, payment };
  };
  return { stand, invoice, pay };
}
const shape = (preview: any) => ({ currency: preview.currency, feeMinor: preview.feeMinor, allocations: preview.allocations, advanceMinor: preview.advanceMinor,
  bank: preview.bank, rate: preview.rate });

test("3 600,00 USD покрыто поступлением 3 315,24 EUR без комиссии — долг 0, курс банка 0,9209", async t => {
  const { stand, invoice, pay } = await standWithInvoice(t, "3315.24");
  const { preview, payment } = await pay("360000", "0", [{ invoiceId: invoice.id, minor: "360000" }]);
  assert.deepEqual(shape(preview), { currency: "USD", feeMinor: "0", allocations: [{ invoiceId: invoice.id, minor: "360000", restAfterMinor: "0" }],
    advanceMinor: "0", bank: { currency: "EUR", netMinor: "331524", feeMinor: "0" }, rate: "0.9209" });
  assert.deepEqual([payment.currency, payment.netMinor, payment.feeMinor, payment.advanceMinor, payment.bank],
    ["USD", "360000", "0", "0", { currency: "EUR", netMinor: "331524", feeMinor: "0" }]);
  assert.deepEqual(await stand.call("settlements.openInvoices", stand.scope), []);
});

test("3 300,00 EUR зачислено и 15,24 EUR комиссии за 3 600,00 USD — долг 0, комиссия не гасит долг клиента", async t => {
  const { stand, invoice, pay } = await standWithInvoice(t, "3300.00");
  const { preview } = await pay("360000", "1524", [{ invoiceId: invoice.id, minor: "360000" }]);
  assert.deepEqual(shape(preview), { currency: "USD", feeMinor: "0", allocations: [{ invoiceId: invoice.id, minor: "360000", restAfterMinor: "0" }],
    advanceMinor: "0", bank: { currency: "EUR", netMinor: "330000", feeMinor: "1524" }, rate: "0.9209" });
  assert.deepEqual(await stand.call("settlements.openInvoices", stand.scope), []);
});

test("Частичная оплата: 2 000,00 USD из 1 842,00 EUR — долг 1 600,00 USD", async t => {
  const { stand, invoice, pay } = await standWithInvoice(t, "1842.00");
  const { preview } = await pay("200000", "0", [{ invoiceId: invoice.id, minor: "200000" }]);
  assert.equal(preview.rate, "0.9210");
  assert.deepEqual((await stand.call("settlements.openInvoices", stand.scope)).map((row: any) => [row.invoiceId, row.restMinor]), [[invoice.id, "160000"]]);
});

test("Переплата: 3 700,00 USD покрыто — счёт закрыт, аванс 100,00 USD", async t => {
  const { stand, invoice, pay } = await standWithInvoice(t, "3407.33");
  const { payment } = await pay("370000", "0", [{ invoiceId: invoice.id, minor: "360000" }]);
  assert.deepEqual([payment.advanceMinor, payment.currency], ["10000", "USD"]);
  assert.deepEqual(await stand.call("settlements.openInvoices", stand.scope), []);
});

test("Поступление в EUR по договору в USD без суммы в USD — отказ с объяснением", async t => {
  const { stand, invoice } = await standWithInvoice(t, "3315.24");
  await assert.rejects(stand.call("settlements.previewPayment", { operation: { account: stand.account, id: "r1" }, ...stand.scope, feeMinor: "0",
    allocations: [{ invoiceId: invoice.id, minor: "360000" }] }),
    { message: "Поступление в EUR по договору в USD: укажите, сколько USD оно покрыло." });
});
