// Calculation defects found by the books (small slice 5), items 1 and 2: what a client's payment brings into the income of
// model 130 / 100 by cobros.
// 1. A bank fee kept out of a payment (marked in the payment as its fee) is an expense of the activity, whole (the transfer
//    is exempt from IVA, art. 20.Uno.18º LIVA); the income is the invoice's base share of what the client paid, fee included
//    (art. 28.1 LIRPF → art. 10.3 LIS). Without the mark the shortfall stays the client's debt.
// 2. A client's IRPF retention is a payment on account of the tax (art. 99 LIRPF), not less income: the income is the base
//    share of the invoice even where the base is not below the sum to pay (no IVA, or IVA 10 % with 15 % retained).
// Synthetic data only.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

const spanish = { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999", taxKind: "es_business",
  address: "Calle Real 1, València" };
const american = { kind: "client", id: "client", businessId: "biz", name: "Synthetic Inc.", country: "US", taxId: "98-7654321", taxKind: "non_eu_business",
  address: "1 Main Street, Springfield" };
const retained = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" };

async function stand(t: TestContext, client: object, amount: string, contract?: object) {
  const made = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount }], "2026-12-21T10:00:00Z");
  await made.call("registry.update", client);
  if (contract) await made.call("registry.update", contract);
  return made;
}
async function target(s: Awaited<ReturnType<typeof stand>>) {
  const view = (await s.call("cashflow.view")).taxTarget;
  const annual = await s.call("irpf.annual", { year: 2026 });
  return { income: view.incomeMinor, expenses: view.expensesMinor, net: view.netMinor,
    // K2b: the fee's source row names the books' document (owner's decision 08.12.2026).
    fees: view.sources.expenses.rows.filter((row: { reason: string }) => row.reason === "bank_fee").map((row: { description: string; date: string; minor: string }) => [row.description, row.date, row.minor]),
    annual: [annual.incomeMinor, annual.expensesMinor] };
}

test("1. комиссия 10,00 удержана из оплаты счёта 6 400,00 + 1 344,00: доход 6 400,00, расход 10,00; 303 прежняя", async t => {
  const s = await stand(t, spanish, "7734.00");
  const invoice = await s.issue("2026-12-05", [{ description: "Consultoría", minor: "640000", vat: "domestic", rate: "21" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }], "1000");
  // Was: income 6 391,74 (the base share of the fee taken off), no expense.
  assert.deepEqual(await target(s), { income: "640000", expenses: "1000", net: "639000", fees: [["Комиссия банка: DEAL/2026/1", "2026-12-10", "1000"]], annual: ["640000", "1000"] });
  const fourth = await s.call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["07", "09", "27"].map(id => fourth.boxes.find((row: { box: string }) => row.box === id)?.minor), ["640000", "134400", "134400"]);
  assert.deepEqual((await s.call("settlements.balances")).map((row: { minor: string }) => row.minor), ["0"]);
});

test("1. без отметки комиссии недоплата 10,00 остаётся долгом клиента; доход — доля базы поступления, расхода нет (как было)", async t => {
  const s = await stand(t, spanish, "7734.00");
  const invoice = await s.issue("2026-12-05", [{ description: "Consultoría", minor: "640000", vat: "domestic", rate: "21" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "773400" }]);
  // 7 734,00 × 6 400 / 7 744 = 6 391,7355… → 6 391,73.
  assert.deepEqual(await target(s), { income: "639173", expenses: "0", net: "639173", fees: [], annual: ["639173", "0"] });
  assert.deepEqual((await s.call("settlements.balances")).map((row: { minor: string }) => row.minor), ["1000"]);
});

test("1. клиент из США без IVA, банки удержали 25,00: доход 1 000,00 и расход 25,00 — чистый доход тот же 975,00", async t => {
  const s = await stand(t, american, "975.00");
  const invoice = await s.issue("2026-12-05", [{ description: "Consulting", minor: "100000", vat: "non_eu" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "100000" }], "2500");
  // Was: income 975,00, no expense.
  assert.deepEqual(await target(s), { income: "100000", expenses: "2500", net: "97500", fees: [["Комиссия банка: DEAL/2026/1", "2026-12-10", "2500"]], annual: ["100000", "2500"] });
});

test("2. счёт без IVA 1 000,00 с удержанием 15 %, оплата 850,00: доход 1 000,00, удержание — не уменьшение дохода", async t => {
  const s = await stand(t, american, "850.00", retained);
  const invoice = await s.issue("2026-12-05", [{ description: "Honorarios", minor: "100000", vat: "non_eu" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "85000" }]);
  // Was: income 850,00.
  assert.deepEqual(await target(s), { income: "100000", expenses: "0", net: "100000", fees: [], annual: ["100000", "0"] });
  // The retention itself is not deducted yet (known limit, said as before).
  assert.ok((await s.call("cashflow.view")).taxTarget.notes.includes(
    "Не учтено: удержания IRPF клиентами 150,00 € за 2026 — это уже уплаченный налог, а оценка 130 и 100 его пока не вычитает."));
});

test("2. IVA 10 % и удержание 15 %: 1 000,00 + 100,00 − 150,00, оплата 950,00 — доход 1 000,00", async t => {
  const s = await stand(t, spanish, "950.00", retained);
  const invoice = await s.issue("2026-12-05", [{ description: "Honorarios", minor: "100000", vat: "domestic", rate: "10" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "95000" }]);
  // Was: income 950,00.
  assert.deepEqual(await target(s), { income: "100000", expenses: "0", net: "100000", fees: [], annual: ["100000", "0"] });
});

test("2. модель 100 при удержании: рядом с «Retenciones 0» сказано, что удержание учтено в доходе и должно попасть в строку удержаний", async t => {
  const s = await stand(t, american, "850.00", retained);
  const invoice = await s.issue("2026-12-05", [{ description: "Honorarios", minor: "100000", vat: "non_eu" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "85000" }]);
  const annual = await s.call("irpf.annual", { year: 2026 });
  const note = "Удержание IRPF клиентами 150,00\u00a0€ за 2026 учтено в доходе (ст. 99.5 LIRPF: доход — вся сумма до удержания), а в строке Retenciones "
    + "его нет: перенесите его в удержания модели 100 — оценка пока его не вычитает.";
  const line = annual.lines.find((row: { key: string }) => row.key === "withholding");
  assert.deepEqual({ income: annual.incomeMinor, line: [line.minor, line.note], notes: annual.notes.filter((row: string) => row.startsWith("Удержание IRPF")) },
    { income: "100000", line: ["0", note], notes: [note] });
});
