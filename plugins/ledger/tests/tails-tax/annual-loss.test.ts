// Old tails of the tax audit, item 6 (review A: «отрицательная база переносится на 4 года; совместная подача с убытком —
// литерал через irpf.annual»). LIRPF art. 50.3 (BOE-A-2006-20764, https://www.boe.es/buscar/act.php?id=BOE-A-2006-20764#a50):
// «Si la base liquidable general resultase negativa, su importe podrá ser compensado con los de las bases liquidables
// generales positivas que se obtengan en los cuatro años siguientes.» Ledger does not keep that carry-forward: the annual
// estimate says so in words, without a figure. Art. 48 and 84.1: a joint return integrates a loss of the activity with the
// spouse's income; art. 84.2.3.º: 3 400 € of reduction. A cost of 10 000 € and no income in 2026. Synthetic, RPC.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

const loss = "Отрицательная база 2026: −10 000,00 €. По ст. 50.3 LIRPF её можно зачесть в положительные базы следующих четырёх лет; Ledger этот перенос не ведёт и в следующих годах не вычитает — укажите его в декларации и сверьте с бухгалтером.";

async function lossYear(t: TestContext) {
  const s = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "rent", supplier: "SYNTHOFFICE SL", category: "other",
    date: "2026-06-10", minor: "1210000", currency: "EUR", basis: "Alquiler (sintético)", vat: { baseMinor: "1000000", rate: "21", vatMinor: "210000" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "rent", regime: "es_vat", supplierName: "Synthoffice SL", country: "ES",
    vatNumber: null, reference: "SO-1" });
  return s;
}

test("хвост 6: убыток деятельности 10 000 € при индивидуальной подаче — база 0 и слова о переносе по ст. 50.3 без расчёта", async t => {
  const s = await lossYear(t);
  const view = await s.call("irpf.annual", { year: 2026 });
  assert.deepEqual([view.netMinor, view.baseMinor, view.resultMinor], ["-1000000", "0", "0"]);
  assert.deepEqual(view.notes.filter((note: string) => note.startsWith("Отрицательная база")), [loss]);
});

test("хвост 6: совместная подача — убыток 10 000 € и доход супруга 30 000 €: общая база 16 600 € (ст. 48, 84.2.3.º), слов о переносе нет", async t => {
  const s = await lossYear(t);
  await s.call("irpf.saveFamily", { marriedOn: "2020-05-01", spouseResident: true, spouseIncomeMinor: "3000000", children: [] });
  await s.call("irpf.saveFiling", { year: 2026, filing: "joint" });
  const view = await s.call("irpf.annual", { year: 2026 });
  assert.deepEqual([view.filing.selected, view.filing.joint?.baseMinor, view.baseMinor, view.filing.individual.baseMinor], ["joint", "1660000", "1660000", "0"]);
  assert.deepEqual(view.notes.filter((note: string) => note.startsWith("Отрицательная база")), []);
});
