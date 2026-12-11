// Old tails of the tax audit, move 3, item 2 — the mirror for an expense. Art. 7.4 RIRPF (BOE-A-2007-6820,
// https://www.boe.es/buscar/act.php?id=BOE-A-2007-6820#a7): «En ningún caso, los cambios de criterio de imputación temporal …
// comportarán que algún gasto o ingreso quede sin computar o que se impute nuevamente en otro ejercicio». A supplier's
// invoice of 1 000 € + 210 € IVA dated 05.12.2026 (2026 by devengo), paid by a linked debit on 10.01.2027 (2027 by cash):
// a cost of 2026 once, on the invoice's day; nothing in 2027. Synthetic data, RPC.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("хвост 6 (ст. 7.4 RIRPF): расход 05.12.2026 по начислению, оплачен 10.01.2027 по кассе — расход 1 000 € только в 2026, в 2027 — 0", async t => {
  const s = await settlementStand(t, [], "2027-02-15T10:00:00Z");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  await s.call("irpf.saveSettings", { ...defaultSettings(2027), incomeCriterion: "cash" });
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "tool", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-12-05", minor: "121000", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "100000", rate: "21", vatMinor: "21000" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "tool", regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: "ST-1" });
  const content = "id,date,amount,currency,description\nout1,2027-01-10,-1210.00,EUR,SYNTHTOOLS SL\n";
  await s.call("accounts.applyImport", { id: s.account, format: "csv", content,
    confirmation: (await s.call("accounts.previewImport", { id: s.account, format: "csv", content })).token });
  await s.call("expenses.linkSpent", { projectId: "_general", expenseId: "tool", spent: { account: s.account, operationId: "out1" } });
  const costs = async (year: number) => (await s.call("irpf.deductions", { year })).rows.filter((row: any) => row.id.endsWith("tool"))
    .map((row: any) => [row.id, row.date, row.irpfMinor]);
  assert.deepEqual(await costs(2026), [["tool", "2026-12-05", "100000"]]);
  assert.deepEqual(await costs(2027), []);
  assert.deepEqual([(await s.call("irpf.annual", { year: 2026 })).expensesMinor, (await s.call("irpf.annual", { year: 2027 })).expensesMinor], ["100000", "0"]);
  const check = await s.call("books.reconcile");
  assert.deepEqual([check.ok, check.transition], [true, []]);
});
