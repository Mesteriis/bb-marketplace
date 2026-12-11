// FX income, slice 3, by the owner's decisions of 08.12.2026 (the accountant not asked yet, questions 76–78):
// 1. by cash, a payment of a USD invoice is income of its day in EUR — the euros received plus the bank's fee, the fee a
//    cost of its own;
// 2. by devengo, the income is the invoice in EUR at the owner's rate of its day, and the payment adds the line «Курсовая
//    разница» — the euros against the invoice's EUR. Literals: 3 600,00 USD, rate 0,9050 (3 258,00 €), paid 3 300,00 € +
//    15,24 € fee (3 315,24 €; difference +57,24 €). Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { fxStand } from "./fixture.ts";

type Line = { document: string; title: string; irpf: string | null; outside: string | null; fx: Record<string, string> | null };

async function paid(t: Parameters<typeof fxStand>[0], criterion: "cash" | "accrual") {
  const stand = await fxStand(t, [{ id: "r1", date: "2026-11-20", amount: "3300.00" }], "2026-11-25T10:00:00Z");
  await stand.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: criterion });
  const invoice = await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
  await stand.call("spainTax.setSaleRate", { invoiceId: invoice.id, rate: "0.9050", on: "2026-11-03", source: "Banco de España, tipo vendedor" });
  const input = { operation: { account: stand.account, id: "r1" }, ...stand.scope, feeMinor: "1524", coveredMinor: "360000",
    allocations: [{ invoiceId: invoice.id, minor: "360000" }] };
  const { token } = await stand.call("settlements.previewPayment", input);
  const payment = await stand.call("settlements.applyPayment", { requestId: randomUUID(), ...input, confirmation: token });
  await stand.call("books.post");
  const lines = async (book: "issued" | "received"): Promise<Line[]> => (await stand.call("books.view", { book, year: 2026, quarter: null })).entries
    .map((row: any) => ({ document: row.document.replace(payment.id, "P").replace(invoice.id, "I"), title: row.title, irpf: row.irpf?.minor ?? null,
      outside: row.outside ?? null, fx: row.fx ?? null }));
  return { stand, lines, income: async () => (await stand.call("irpf.annual", { year: 2026 })).incomeMinor,
    ruleNotes: async () => ((await stand.call("irpf.annual", { year: 2026 })).notes as string[]).filter(note => note.startsWith("Доход в валюте")),
    reconcile: async () => { const { ok, differences } = await stand.call("books.reconcile"); return { ok, differences }; } };
}

test("По кассе: оплата 3 600,00 USD — доход 3 315,24 € (3 300,00 € + комиссия 15,24 €) дня оплаты, комиссия — расход", async t => {
  const { lines, income } = await paid(t, "cash");
  assert.deepEqual((await lines("issued")).filter(row => row.document.startsWith("income:")), [
    { document: "income:P|I", title: "Cobro · Synthetic Devices LLC", irpf: "331524", outside: null,
      fx: { currency: "USD", minor: "360000", rate: "0.9209", on: "2026-11-20", source: "курс банка" } }]);
  assert.deepEqual((await lines("received")).filter(row => row.document.startsWith("fee:")), [
    { document: "fee:P|I", title: "Комиссия банка: DEV/2026/1", irpf: "1524", outside: null, fx: null }]);
  assert.equal(await income(), "331524");
});

test("При начислении: доход 3 258,00 € по курсу 0,9050 на 03.11.2026; оплата — курсовая разница +57,24 € и комиссия 15,24 €", async t => {
  const { lines, income } = await paid(t, "accrual");
  const issued = await lines("issued");
  assert.deepEqual(issued.filter(row => row.document.startsWith("sale:")).map(row => [row.irpf, row.fx?.rate]), [["325800", "0.9050"]]);
  assert.deepEqual(issued.filter(row => row.document.startsWith("fxdiff:")), [
    { document: "fxdiff:P|I", title: "Курсовая разница: DEV/2026/1", irpf: "5724", outside: null,
      fx: { currency: "USD", minor: "360000", rate: "0.9209", on: "2026-11-20", source: "курс банка" } }]);
  assert.deepEqual((await lines("received")).filter(row => row.document.startsWith("fee:")).map(row => row.irpf), ["1524"]);
  assert.equal(await income(), "331524");
});

for (const criterion of ["cash", "accrual"] as const) {
  test(`Сверка книг с прежним расчётом (${criterion === "cash" ? "по кассе" : "при начислении"}): доход, комиссия и разница совпадают`, async t => {
    const { reconcile } = await paid(t, criterion);
    assert.deepEqual(await reconcile(), { ok: true, differences: [] });
  });
}

test("Правило дохода в валюте названо у IRPF года с источником: решение владельца 08.12.2026, ждёт бухгалтера", async t => {
  const cash = await paid(t, "cash");
  assert.deepEqual(await cash.ruleNotes(), ["Доход в валюте по кассе: полученные EUR плюс комиссия банка, комиссия — расход дня оплаты. "
    + "Правило fx-income-1 с 01.01.2026 — решение владельца 08.12.2026, ждёт бухгалтера (вопросы 76–78)."]);
});

test("При начислении — своё правило той же версии", async t => {
  const accrual = await paid(t, "accrual");
  assert.deepEqual(await accrual.ruleNotes(), ["Доход в валюте при начислении: счёт по курсу владельца на день операции, «Курсовая разница» — в день оплаты. "
    + "Правило fx-income-1 с 01.01.2026 — решение владельца 08.12.2026, ждёт бухгалтера (вопросы 76–78)."]);
});
