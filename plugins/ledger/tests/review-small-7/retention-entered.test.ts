// Small slice 7, item 4 (review of small slice 5 fix, finding 1): once the owner has entered the clients' retention in
// «Retenciones» of model 100, the line carries no note — and the year's notes must not say «в строке Retenciones его нет»
// either. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

const american = { kind: "client", id: "client", businessId: "biz", name: "Synthetic Inc.", country: "US", taxId: "98-7654321", taxKind: "non_eu_business",
  address: "1 Main Street, Springfield" };
const retained = { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, irpfRetention: "15" };

test("удержание 150,00 вписано в Retenciones: ни у строки, ни в заметках года нет «в строке Retenciones его нет»", async t => {
  const s = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "850.00" }], "2026-12-21T10:00:00Z");
  await s.call("registry.update", american);
  await s.call("registry.update", retained);
  const invoice = await s.issue("2026-12-05", [{ description: "Honorarios", minor: "100000", vat: "non_eu" }]);
  await s.pay("r1", [{ invoiceId: invoice.id, minor: "85000" }]);
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), withholdingMinor: "15000" });
  const annual = await s.call("irpf.annual", { year: 2026 });
  const line = annual.lines.find((row: { key: string }) => row.key === "withholding");
  // Was: the line 150,00 without a note, the year's notes still «…а в строке Retenciones его нет…».
  assert.deepEqual({ line: [line.minor, line.note], notes: annual.notes.filter((row: string) => row.includes("Retenciones")) },
    { line: ["15000", null], notes: [] });
});
