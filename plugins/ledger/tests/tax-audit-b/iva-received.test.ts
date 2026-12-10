// Tax audit of 1310a0e3, item 6 (ledger-core-work/tax-audit/audit.md): the input IVA of a domestic invoice is deductible
// from the moment the invoice is received — LIVA art. 99.Cuatro: «Se entenderán soportadas las cuotas deducibles en el
// momento en que el empresario o profesional que las soportó reciba la correspondiente factura», art. 99.Tres: in the
// period they were borne or later. An invoice of 1 000 € + 210 € IVA dated 31.03.2026, received 04.04.2026: 0 € in the
// I quarter, 210 € from the II. The IRPF expense keeps its own day (item 3). Through the plugin's RPC; synthetic data.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

const box = (view: any, code: string) => view.boxes.find((row: any) => row.box === code)?.minor ?? null;

async function stand(t: TestContext, receivedOn: string | null) {
  const s = await settlementStand(t, [], "2026-07-10T10:00:00Z");
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "tool", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-03-31", minor: "121000", currency: "EUR", basis: "Licencia (sintética)",
    vat: { baseMinor: "100000", rate: "21", vatMinor: "21000", ...receivedOn ? { receivedOn } : {} } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "tool", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-1" });
  const quarter = async (q: number) => {
    const view = await s.call("spainTax.quarter", { year: 2026, quarter: q });
    return { base28: box(view, "28"), quota29: box(view, "29"), rows: view.rows.filter((row: any) => row.kind === "purchase").map((row: any) => [row.id, row.date]) };
  };
  const irpf = async () => (await s.call("irpf.deductions", { year: 2026 })).rows.filter((row: any) => row.id === "tool").map((row: any) => [row.date, row.quarter, row.irpfMinor]);
  return { ...s, quarter, irpf };
}

test("п. 6: счёт 31.03, получен 04.04 — вычет IVA 0 в I квартале, 210,00 € во II; расход IRPF — 31.03, I квартал", async t => {
  const s = await stand(t, "2026-04-04");
  assert.deepEqual(await s.quarter(1), { base28: "0", quota29: "0", rows: [] });
  assert.deepEqual(await s.quarter(2), { base28: "100000", quota29: "21000", rows: [["tool", "2026-04-04"]] });
  assert.deepEqual(await s.irpf(), [["2026-03-31", 1, "100000"]]);
  // The book of received invoices: IVA in the II quarter, the IRPF expense on 31.03; the books agree with the calculation.
  await s.call("books.post");
  const book = await s.call("books.view", { book: "received", year: 2026, quarter: null });
  assert.deepEqual(book.entries.map((row: any) => [row.document, row.period.quarter, row.vat?.deductibleMinor ?? null, row.irpf?.minor ?? null, row.irpf?.date ?? null]),
    [["purchase:tool", 2, "21000", "100000", "2026-03-31"]]);
  const check = await s.call("books.reconcile");
  assert.deepEqual([check.ok, check.differences], [true, []]);
});

test("п. 6: счёт без даты получения — как прежде, вычет по дате счёта (I квартал), с напоминанием задать дату", async t => {
  const s = await stand(t, null);
  assert.deepEqual(await s.quarter(1), { base28: "100000", quota29: "21000", rows: [["tool", "2026-03-31"]] });
  assert.deepEqual(await s.quarter(2), { base28: "0", quota29: "0", rows: [] });
});

test("п. 6: поданный 303 за I квартал со счётом не пересчитывается — дата получения, заданная после подачи, не уводит вычет во II квартал", async t => {
  const s = await stand(t, null);
  await recordFiling(s.call, "303", 2026, 1, "2026-04-20");
  const filed = await s.call("spainTax.quarter", { year: 2026, quarter: 1 });
  assert.deepEqual([box(filed, "28"), box(filed, "29"), filed.resultMinor], ["100000", "21000", "-21000"]);
  // The owner sets the day of receipt afterwards.
  const expense = { projectId: "_general", id: "tool", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-03-31", minor: "121000", currency: "EUR",
    basis: "Licencia (sintética)", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000", receivedOn: "2026-04-04" } };
  await s.call("expenses.update", { projectId: "_general", expenseId: "tool", expense });
  const after = await s.call("spainTax.quarter", { year: 2026, quarter: 1 });
  assert.deepEqual(JSON.stringify([after.rows, after.boxes, after.resultMinor]), JSON.stringify([filed.rows, filed.boxes, filed.resultMinor]));
  assert.deepEqual(await s.quarter(2), { base28: "0", quota29: "0", rows: [] });
});
