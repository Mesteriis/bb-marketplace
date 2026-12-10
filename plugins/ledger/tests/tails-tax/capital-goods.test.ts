// Old tails of the tax audit, items 3 and 4: capital goods in 303.
// Art. 108 LIVA (BOE-A-1992-28740, https://www.boe.es/buscar/act.php?id=BOE-A-1992-28740#a108): «Dos. No tendrán la
// consideración de bienes de inversión: … 5.º Cualquier otro bien cuyo valor de adquisición sea inferior a quinientas mil
// pesetas.» AEAT, Manual práctico de IVA 2026, «Concepto de bienes de inversión»
// (https://sede.agenciatributaria.gob.es/Sede/ayuda/manuales-videos-folletos/manuales-practicos/manual-iva-2026/capitulo-05-deducciones-devoluciones/deducciones/regularizacion-deducciones-bienes-inversion/concepto-bienes-inversion.html):
// «Cualquier otro bien de valor inferior a 3.005,06 euros» — 3 005,06 € is a capital good, 3 005,05 € is not.
// AEAT, instrucciones del modelo 303 (2026), casillas 28 a 39 («distinguiendo si se trata de operaciones corrientes u
// operaciones con bienes de inversión (Artículo 108 LIVA)»): an intra-EU acquisition of a capital good goes into 38/39
// («Adquisiciones intracomunitarias de bienes y servicios · bienes de inversión»), not 36/37 (corrientes); its self-assessed
// quota stays in 10/11. https://sede.agenciatributaria.gob.es/Sede/todas-gestiones/impuestos-tasas/iva/modelo-303-iva-autoliquidacion_/instrucciones-2026/instrucciones-02-12-2t-4t-2026.html
import assert from "node:assert/strict";
import { test } from "node:test";
import { auditStand } from "../tax-audit-c/fixture.ts";

const box = (view: any, id: string) => view.boxes.find((row: any) => row.box === id)?.minor ?? null;

async function bought(t: any, input: { id: string; baseMinor: string; regime: "es_vat" | "eu_reverse" }) {
  const { call, purchase } = await auditStand(t);
  const eu = input.regime === "eu_reverse";
  const vatMinor = eu ? "0" : (BigInt(input.baseMinor) * 21n / 100n).toString();
  await purchase(input.id, { supplier: eu ? "Synthtech GmbH" : "Synthtools SL", date: "2026-10-10",
    minor: (BigInt(input.baseMinor) + BigInt(vatMinor)).toString(), vat: { baseMinor: input.baseMinor, rate: eu ? "0" : "21", vatMinor },
    regime: input.regime, country: eu ? "DE" : "ES", vatNumber: eu ? "DE999999999" : null });
  await call("irpf.saveAsset", { id: null, title: "Оборудование (синтетика)", group: "information", inServiceOn: "2026-10-10", isNew: true,
    source: { projectId: "_general", expenseId: input.id }, costMinor: null });
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  return (ids: string[]) => ids.map(id => [id, box(fourth, id)]);
}

test("хвост 3: компьютер из ЕС 5 000 € (inversión del sujeto pasivo), средство из расхода — 10/11 = 5 000/1 050, вычет в 38/39, 36/37 = 0", async t => {
  const boxes = await bought(t, { id: "pc-eu", baseMinor: "500000", regime: "eu_reverse" });
  assert.deepEqual(boxes(["10", "11", "36", "37", "38", "39", "45", "46"]),
    [["10", "500000"], ["11", "105000"], ["36", "0"], ["37", "0"], ["38", "500000"], ["39", "105000"], ["45", "105000"], ["46", "0"]]);
});

test("хвост 3: услуга из ЕС без средства — как прежде, 36/37; полей 38/39 в форме нет", async t => {
  const { call, purchase } = await auditStand(t);
  await purchase("cloud", { supplier: "Synthetic Cloud Ireland Ltd", date: "2026-10-10", minor: "100000", vat: { baseMinor: "100000", rate: "0", vatMinor: "0" },
    regime: "eu_reverse", country: "IE", vatNumber: "IE9999999X" });
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(["36", "37", "38", "39"].map(id => [id, box(fourth, id)]), [["36", "100000"], ["37", "21000"], ["38", null], ["39", null]]);
});

test("хвост 4: граница ст. 108 — 3 005,06 € без IVA — имущество (30/31)", async t => {
  const at = await bought(t, { id: "at", baseMinor: "300506", regime: "es_vat" });
  assert.deepEqual(at(["28", "29", "30", "31"]), [["28", "0"], ["29", "0"], ["30", "300506"], ["31", "63106"]]);
});

test("хвост 4: граница ст. 108 — 3 005,05 € без IVA — текущие (28/29)", async t => {
  const below = await bought(t, { id: "below", baseMinor: "300505", regime: "es_vat" });
  assert.deepEqual(below(["28", "29", "30", "31"]), [["28", "300505"], ["29", "63106"], ["30", null], ["31", null]]);
});
