import assert from "node:assert/strict";
import { test } from "node:test";
import { annualEstimate, type AnnualInput } from "../../src/core/irpf/annual.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { cuotaOf, scales2026 } from "../../src/core/irpf/scales.ts";
import { residenceFor } from "../../src/core/spain-tax/residence.ts";

test("шкалы 2026: государственная и Cataluña на 27 000 € и mínimo 5 550 €", () => {
  assert.equal(cuotaOf(scales2026.state, 2_700_000n), 313_275n);
  assert.equal(cuotaOf(scales2026.state, 555_000n), 52_725n);
  assert.equal(cuotaOf(scales2026.catalonia, 2_700_000n), 317_500n);
  assert.equal(cuotaOf(scales2026.catalonia, 555_000n), 52_725n);
  assert.equal(cuotaOf(scales2026.catalonia, 9_000_000n), 1_589_000n);
  assert.equal(cuotaOf(scales2026.state, 30_000_100n), 6_295_100n);
});

// Synthetic: 30 000 € of net income before the allowance, 130 filed: II quarter 0 (negativa), III quarter 2 817,85.
const base: AnnualInput = {
  year: 2026, residence: residenceFor([], 2026), settings: defaultSettings(2026), method: "simplified",
  incomeMinor: "4000000", expensesMinor: "1000000",
  quarters: [
    { quarter: 1, filedMinor: null, estimateMinor: null, state: "before_start" },
    { quarter: 2, filedMinor: "0", estimateMinor: "0", state: "nothing" },
    { quarter: 3, filedMinor: "281785", estimateMinor: "290000", state: "paid" },
    { quarter: 4, filedMinor: null, estimateMinor: "120000", state: "accruing" },
  ],
};

test("модель 100 за 2026: 30 000 € → gastos 3 000 (потолок), база 27 000, cuota 5 253,25, минус авансы 2 817,85 → 2 435,40", () => {
  const view = annualEstimate(base);
  assert.equal(view.status, "estimated");
  assert.deepEqual([view.netPreviousMinor, view.allowanceMinor, view.netMinor, view.baseMinor, view.minimumMinor],
    ["3000000", "300000", "2700000", "2700000", "555000"]);
  assert.deepEqual([view.state.cuotaMinor, view.region.cuotaMinor, view.cuotaMinor], ["260550", "264775", "525325"]);
  assert.deepEqual([view.advancesMinor, view.withholdingMinor, view.resultMinor], ["281785", "0", "243540"]);
  assert.deepEqual(view.advances.map(row => [row.quarter, row.filedMinor, row.note]), [
    [1, null, "До начала деятельности."], [2, "0", null], [3, "281785", null],
    [4, null, "Ещё не подан: оценка 1 200,00 € — не вычтена."],
  ]);
  assert.equal(view.review, "needs_review");
  assert.equal(view.foreign.state, "off");
});

test("gastos de difícil justificación 2026: 10 % ниже потолка — 20 000 € → 2 000", () => {
  const view = annualEstimate({ ...base, incomeMinor: "3000000", expensesMinor: "1000000" });
  assert.deepEqual([view.allowanceMinor, view.netMinor], ["200000", "1800000"]);
});

test("ЭКОС выключен — в 100 нет; включён — отдельная справочная строка, основной итог не меняется", () => {
  const settings = { ...defaultSettings(2026), foreign: { incomeMinor: "2000000", taxMinor: "260000", source: "Синтетика: справка 2-НДФЛ" } };
  const off = annualEstimate({ ...base, settings });
  assert.deepEqual([off.foreign.state, off.resultMinor], ["off", "243540"]);
  const residence = { ...residenceFor([], 2026), includeForeign: true };
  const on = annualEstimate({ ...base, settings, residence });
  assert.equal(on.resultMinor, "243540");
  assert.equal(on.cuotaMinor, "525325");
  assert.deepEqual(on.foreign.state === "counted" && [on.foreign.workNetMinor, on.foreign.baseWithMinor, on.foreign.cuotaWithMinor,
    on.foreign.creditMinor, on.foreign.extraMinor], ["1800000", "4500000", "1153625", "260000", "368300"]);
  const missing = annualEstimate({ ...base, residence });
  assert.equal(missing.foreign.state, "missing");
});

test("резидент России в 2026 — модель 100 не считается", () => {
  const residence = { ...residenceFor([], 2026), es: { status: "nonresident" as const }, source: "Синтетика" };
  const view = annualEstimate({ ...base, residence });
  assert.deepEqual([view.status, view.resultMinor], ["non_resident", null]);
});

test("год без шкал (2027) — не считается, объясняет", () => {
  const view = annualEstimate({ ...base, year: 2027, settings: defaultSettings(2027), residence: residenceFor([], 2027) });
  assert.deepEqual([view.status, view.cuotaMinor], ["unsupported", null]);
  assert.match(view.notes.join(" "), /Шкалы IRPF 2027 года не заведены/u);
});

test("отрицательный чистый доход — gastos 0, cuota 0, авансы к возврату", () => {
  const view = annualEstimate({ ...base, incomeMinor: "500000", expensesMinor: "1000000" });
  assert.deepEqual([view.allowanceMinor, view.baseMinor, view.cuotaMinor, view.resultMinor], ["0", "0", "0", "-281785"]);
});
