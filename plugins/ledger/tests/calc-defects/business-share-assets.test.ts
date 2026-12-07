// Review of small slice 5, finding 1: a share of business use is not the same thing for an asset and for a service.
// - An asset (a laptop) is indivisible: art. 29.2 LIRPF / art. 22.3 RIRPF — «En ningún caso serán susceptibles de afectación
//   parcial elementos patrimoniales indivisibles». Its cost to depreciate is not cut by the share: 2 000,00 stays 2 000,00 for a
//   reverse charge, as before the slice (a Spanish invoice keeps what it had: its base was cut by art. 95 LIVA already).
// - A service or a supply used in part (a subscription): the share is the owner's estimate, the accountant confirms — said so,
//   no article claimed. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { settlementStand } from "../settlements/fixture.ts";

async function purchase(t: Parameters<typeof settlementStand>[0], regime: string, vat: object, minor: string, category = "equipment") {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "lap", supplier: "SYNTH LTD", category, date: "2026-11-20", minor,
    currency: "EUR", basis: "Factura", vat: { ...vat, businessPercent: 50 } } });
  const country = regime.startsWith("eu") ? "IE" : "ES";
  await stand.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "lap", regime, supplierName: "Synth", country,
    vatNumber: country === "IE" ? "IE9999999W" : null, reference: "R-1" });
  return stand;
}
const laptop = { id: null, title: "Ноутбук (синтетика)", group: "information", inServiceOn: "2026-11-20", isNew: true,
  source: { projectId: "_general", expenseId: "lap" }, costMinor: null };

test("ноутбук 2 000,00 из Ирландии (eu_reverse) с долей 50 %: стоимость основного средства 2 000,00, как до среза (на 55accae0 — 1 000,00)", async t => {
  const stand = await purchase(t, "eu_reverse", { baseMinor: "200000", rate: "0", vatMinor: "0" }, "200000");
  const preview = await stand.call("irpf.previewAsset", laptop);
  assert.deepEqual([preview.asset.costMinor, preview.expenseMinor], ["200000", "200000"]);
  const saved = await stand.call("irpf.saveAsset", laptop);
  assert.equal(saved.asset.costMinor, "200000");
});

test("ноутбук по испанскому счёту 2 000,00 + 420,00 с долей 50 %: стоимость 1 000,00 — как было и до среза", async t => {
  const stand = await purchase(t, "es_vat", { baseMinor: "200000", rate: "21", vatMinor: "42000" }, "242000");
  assert.equal((await stand.call("irpf.previewAsset", laptop)).asset.costMinor, "100000");
});

test("подписка из Ирландии 500,00 с долей 50 %: расход IRPF 250,00 — оценка владельца, требует подтверждения бухгалтера", async t => {
  const stand = await purchase(t, "eu_reverse", { baseMinor: "50000", rate: "0", vatMinor: "0" }, "50000", "ai_subscription");
  const rows = (await stand.call("irpf.deductions", { year: 2026 })).rows;
  assert.deepEqual(rows.map((row: { irpfMinor: string; note: string | null }) => [row.irpfMinor, row.note]), [["25000",
    "Доля делового использования 50 % (ст. 95 LIVA). Расход IRPF — доля делового использования 50 %: оценка владельца, требует подтверждения бухгалтера."]]);
});
