// Tax audit of 10.12.2026, item 8: the IVA of a capital good goes into 303's boxes 30/31 («operaciones interiores con bienes
// de inversión»), not 28/29 (current ones). Capital goods (art. 108 LIVA): tangible, normally used over a year as a means of
// work; not «cualquier otro bien cuyo valor de adquisición sea inferior a quinientas mil pesetas» — 3 005,06 €. Ledger knows
// it by the owner's fixed-asset register (an asset made from the expense). AEAT, instrucciones 303 2026, casillas 28 a 39:
// «distinguiendo si se trata de operaciones corrientes u operaciones con bienes de inversión (Artículo 108 LIVA)».
import assert from "node:assert/strict";
import { test } from "node:test";
import { auditStand } from "./fixture.ts";

const box = (view: any, id: string) => view.boxes.find((row: any) => row.box === id)?.minor ?? null;

test("п. 8: рабочий компьютер 5 000 € + 1 050 € IVA, средство из расхода — поля 30/31, не 28/29; вычет 1 050 € тот же", async t => {
  const { call, purchase } = await auditStand(t);
  await purchase("pc-1", { supplier: "Synthtools SL", date: "2026-10-10", minor: "605000", vat: { baseMinor: "500000", rate: "21", vatMinor: "105000" },
    regime: "es_vat", country: "ES", vatNumber: null });
  await call("irpf.saveAsset", { id: null, title: "Ноутбук (синтетика)", group: "information", inServiceOn: "2026-10-10", isNew: true,
    source: { projectId: "_general", expenseId: "pc-1" }, costMinor: null });
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["28", "29", "30", "31", "45"].map(id => [id, box(fourth, id)]),
    [["28", "0"], ["29", "0"], ["30", "500000"], ["31", "105000"], ["45", "105000"]]);
});

test("п. 8: расход без средства и средство дешевле 3 005,06 € — как раньше, поля 28/29", async t => {
  const { call, purchase } = await auditStand(t);
  await purchase("chair", { supplier: "Synthtools SL", date: "2026-10-10", minor: "60500", vat: { baseMinor: "50000", rate: "21", vatMinor: "10500" },
    regime: "es_vat", country: "ES", vatNumber: null });
  await call("irpf.saveAsset", { id: null, title: "Кресло (синтетика)", group: "furniture", inServiceOn: "2026-10-10", isNew: true,
    source: { projectId: "_general", expenseId: "chair" }, costMinor: null });
  await purchase("paper", { supplier: "Synthtools SL", date: "2026-10-11", minor: "12100", vat: { baseMinor: "10000", rate: "21", vatMinor: "2100" },
    regime: "es_vat", country: "ES", vatNumber: null });
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["28", "29", "30", "31"].map(id => [id, box(fourth, id)]), [["28", "60000"], ["29", "12600"], ["30", null], ["31", null]]);
});

// Review of report C, item 2: the threshold is the full price without IVA (art. 108.Dos.5.º «valor de adquisición»), not the
// business share: a computer of 6 000 € used 50 % is a capital good; its deduction (half) is as before.
test("п. 8: компьютер 6 000 € + 1 260 € IVA при доле 50 % — поля 30/31 (порог от полной цены), вычет половина", async t => {
  const { call, purchase } = await auditStand(t);
  await purchase("pc-2", { supplier: "Synthtools SL", date: "2026-10-10", minor: "726000", vat: { baseMinor: "600000", rate: "21", vatMinor: "126000", businessPercent: 50 },
    regime: "es_vat", country: "ES", vatNumber: null });
  await call("irpf.saveAsset", { id: null, title: "Ноутбук 50 % (синтетика)", group: "information", inServiceOn: "2026-10-10", isNew: true,
    source: { projectId: "_general", expenseId: "pc-2" }, costMinor: null });
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["28", "29", "30", "31", "45"].map(id => [id, box(fourth, id)]),
    [["28", "0"], ["29", "0"], ["30", "300000"], ["31", "63000"], ["45", "63000"]]);
});
