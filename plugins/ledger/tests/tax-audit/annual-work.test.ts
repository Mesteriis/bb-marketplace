// Tax audit of 10.12.2026, items 1 and 2 (Modelo 100, resident of Catalonia under 65, individual, foreign salary counted):
// art. 48 LIRPF — the activity's loss offsets the work income within the general base, without limit; art. 20 LIRPF — the
// reduction of small net work income. Literals from the norm (BOE-A-2006-20764: art. 19.2.f 2 000 €; art. 20 thresholds
// 14 852 / 17 673,52 / 19 747,5 €, 7 302 €, 1,75 and 1,14, other income over 6 500 €) and the 2026 scales of the state
// (art. 63) and Catalonia; never counted by the code under test. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

const residence = { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null }, source: "Синтетика: решение владельца",
  review: "needs_review", includeForeign: true, foreignCredit: "none" };
async function annual(t: Parameters<typeof settlementStand>[0], salaryMinor: string, lossMinor: string | null) {
  const s = await settlementStand(t, [], "2026-12-10T10:00:00Z");
  if (lossMinor) await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "loss", supplier: "SYNTHTOOLS SL", category: "other",
    date: "2026-03-10", minor: lossMinor, currency: "EUR", basis: "Servicio (sintético)" } });
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), foreign: { incomeMinor: salaryMinor, taxMinor: "0", source: "Синтетика: ЭКОС" } });
  await s.call("irpf.saveResidence", residence);
  const view = await s.call("irpf.annual", { year: 2026 });
  return [view.foreign.baseWithMinor, view.resultMinor];
}

test("аудит, п. 1 (ст. 48 LIRPF): зарплата 42 000 €, убыток деятельности 10 000 € — база 30 000 €, налог 6 183,25 € (3 055,50 + 3 127,75)", async t => {
  assert.deepEqual(await annual(t, "4200000", "1000000"), ["3000000", "618325"]);
});

test("аудит, п. 1: зарплата 30 000 €, убыток 10 000 € — база 18 000 €, налог 2 669,25 €", async t => {
  assert.deepEqual(await annual(t, "3000000", "1000000"), ["1800000", "266925"]);
});

test("аудит, п. 2 (ст. 20 LIRPF): единственный доход — иностранная зарплата 12 500 € — 12 500 − 2 000 − 7 302 = 3 198 €, налог 0", async t => {
  assert.deepEqual(await annual(t, "1250000", null), ["319800", "0"]);
});
