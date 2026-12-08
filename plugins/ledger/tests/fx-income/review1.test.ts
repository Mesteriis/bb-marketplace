// FX income, fixes after review 1 (review-fx-income.md, findings 1, 2, 4, 5). Literals; synthetic data.
// 3 600,00 USD paid by 3 300,00 € + 15,24 € fee (3 315,24 €): by devengo at 0,9050 the difference is +57,24 €, at 0,95
// (3 420,00 €) −104,76 € — a cost, in the books and in the calculation alike; at 0,9209 (3 315,24 €) none.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { recordFiling } from "../settlements/filing.ts";
import { fxStand } from "./fixture.ts";

type Case = { criterion: "cash" | "accrual"; rate: string | null; paid: boolean };
async function story(t: Parameters<typeof fxStand>[0], { criterion, rate, paid }: Case) {
  const stand = await fxStand(t, [{ id: "r1", date: "2026-11-20", amount: "3300.00" }], "2026-11-25T10:00:00Z");
  await stand.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: criterion });
  const invoice = await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
  if (rate) await stand.call("spainTax.setSaleRate", { invoiceId: invoice.id, rate, on: "2026-11-03", source: "Banco de España, tipo vendedor" });
  if (paid) {
    const input = { operation: { account: stand.account, id: "r1" }, ...stand.scope, feeMinor: "1524", coveredMinor: "360000",
      allocations: [{ invoiceId: invoice.id, minor: "360000" }] };
    const { token } = await stand.call("settlements.previewPayment", input);
    await stand.call("settlements.applyPayment", { requestId: randomUUID(), ...input, confirmation: token });
  }
  const annual = await stand.call("irpf.annual", { year: 2026 });
  const { ok, differences } = await stand.call("books.reconcile");
  await stand.call("books.post");
  const received = (await stand.call("books.view", { book: "received", year: 2026, quarter: null })).entries;
  return { stand, invoice, income: annual.incomeMinor as string, expenses: annual.expensesMinor as string,
    notes: (annual.notes as string[]).filter(note => note.startsWith("Доход в валюте")), reconcile: { ok, differences },
    fxdiff: received.filter((row: { document: string }) => row.document.startsWith("fxdiff:")).map((row: { irpf: { minor: string } }) => row.irpf.minor) };
}

const cases: [Case, string, string, string[]][] = [
  // [case, income, expenses (fee + a negative difference), the received book's differences]
  [{ criterion: "accrual", rate: "0.9050", paid: true }, "331524", "1524", []],
  [{ criterion: "accrual", rate: "0.95", paid: true }, "342000", "12000", ["10476"]],
  [{ criterion: "accrual", rate: "0.9209", paid: true }, "331524", "1524", []],
  [{ criterion: "cash", rate: "0.9050", paid: true }, "331524", "1524", []],
  [{ criterion: "cash", rate: "0.95", paid: true }, "331524", "1524", []],
  [{ criterion: "cash", rate: "0.9209", paid: true }, "331524", "1524", []],
];
for (const [given, income, expenses, fxdiff] of cases) {
  test(`Находка 1: ${given.criterion === "cash" ? "касса" : "начисление"}, курс ${given.rate} — доход ${income}, расходы ${expenses}, сверка пуста`, async t => {
    const result = await story(t, given);
    assert.deepEqual([result.income, result.expenses, result.fxdiff, result.reconcile], [income, expenses, fxdiff, { ok: true, differences: [] }]);
  });
}

const missing = "Доход в валюте при начислении: нужна сумма в EUR — счёт DEV/2026/1 (3 600,00 USD) без курса не учтён в доходе; задайте курс в карточке счёта.";
test("Находка 2: начисление, оплаченный счёт в USD без курса — доход не учтён и это сказано; комиссия — расход дня оплаты; сверка пуста", async t => {
  const result = await story(t, { criterion: "accrual", rate: null, paid: true });
  assert.deepEqual([result.income, result.expenses, result.notes.filter(note => note.includes("нужна сумма в EUR")), result.reconcile],
    ["0", "1524", [missing], { ok: true, differences: [] }]);
});

test("Находка 2: начисление, неоплаченный счёт в USD без курса — та же пометка", async t => {
  const result = await story(t, { criterion: "accrual", rate: null, paid: false });
  assert.deepEqual([result.income, result.notes], ["0", [missing]]);
});

test("Находка 4: курс впервые введён после записанной подачи 303 IV — «после подачи» +3 258,00 €, поданное прежнее", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-11-03", [{ description: "Backend development, October 2026", minor: "360000" }], "2026-10");
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.call("spainTax.setSaleRate", { invoiceId: invoice.id, rate: "0.9050", on: "2026-11-03", source: "Banco de España, tipo vendedor" });
  const quarter = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(quarter.afterFiling.rows.map((row: { baseMinor: string; vatMinor: string }) => [row.baseMinor, row.vatMinor]), [["325800", "0"]]);
  await stand.call("spainTax.setSaleRate", { invoiceId: invoice.id, rate: "0.9100", on: "2026-11-03", source: "Banco de España, tipo vendedor" });
  const changed = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(changed.afterFiling.rows.map((row: { baseMinor: string }) => row.baseMinor), ["327600"]);
});

test("Находка 5: лента — поступление в валюте счёта, покрытое в валюте договора отдельно", async t => {
  const { stand } = await story(t, { criterion: "cash", rate: null, paid: true });
  const rows = (await stand.call<{ id: string; detail: string }[]>("workspace.activity")).filter(row => row.id.startsWith("k1-payment:"));
  assert.deepEqual(rows.map(row => row.detail), ["поступление от 20.11.2026 · 3300,00 EUR, покрыто 3600,00 USD"]);
});
