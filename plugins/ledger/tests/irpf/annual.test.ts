import assert from "node:assert/strict";
import { test } from "node:test";
import { annualEstimate, type AnnualInput } from "../../src/core/irpf/annual.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { cuotaOf, scales2026 } from "../../src/core/irpf/scales.ts";
import { readResidence, residenceFor } from "../../src/core/spain-tax/residence.ts";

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

test("ЭКОС выключен — справочная строка рядом, основной итог тот же; включён — меняется только итог 100 и появляется зачёт ст. 80", () => {
  const settings = { ...defaultSettings(2026), foreign: { incomeMinor: "2000000", taxMinor: "260000", source: "Синтетика: справка 2-НДФЛ" } };
  const off = annualEstimate({ ...base, settings });
  assert.deepEqual([off.foreign.state, off.resultMinor, off.cuotaMinor], ["counted", "243540", "525325"]);
  assert.deepEqual(off.foreign.state === "counted" && [off.foreign.workNetMinor, off.foreign.baseWithMinor, off.foreign.cuotaWithMinor,
    off.foreign.creditMinor, off.foreign.extraMinor, off.foreign.resultWithMinor, off.foreign.included],
  ["1800000", "4500000", "1153625", "260000", "368300", "611840", false]);
  assert.equal(off.lines.some(line => line.key === "credit"), false);
  const residence = { ...residenceFor([], 2026), includeForeign: true, foreignCredit: "art80" as const };
  const on = annualEstimate({ ...base, settings, residence });
  assert.deepEqual([on.resultMinor, on.cuotaMinor, on.foreign.state === "counted" && on.foreign.included], ["611840", "525325", true]);
  assert.deepEqual(on.lines.slice(-3).map(line => [line.key, line.minor]), [["foreign", "628300"], ["credit", "260000"], ["result", "611840"]]);
  const missing = annualEstimate({ ...base, residence });
  assert.equal(missing.foreign.state, "missing");
  assert.equal(annualEstimate(base).foreign.state, "off");
});

test("ст. 80 LIRPF: российский налог больше испанского на этот доход → зачёт = испанский налог на этот доход", () => {
  const foreignWork = { incomeMinor: "2000000", taxMinor: "900000", source: "Листки и курс ЦБ РФ", complete: true };
  const view = annualEstimate({ ...base, foreignWork, residence: { ...residenceFor([], 2026), includeForeign: true, foreignCredit: "art80" } });
  // Art. 80.2 LIRPF: the average rate with two decimals — 11 536,25 / 45 000 = 25,6361 % → 25,64 %; × 18 000 = 4 615,20 < 9 000,00.
  assert.deepEqual(view.foreign.state === "counted" && [view.foreign.creditMinor, view.foreign.extraMinor], ["461520", "166780"]);
});

test("неполные данные России (нет листка за месяц) — включено: итог помечен неполным; выключено — основной итог без пометки", () => {
  const foreignWork = { incomeMinor: "2000000", taxMinor: "260000", source: "Листки и курс ЦБ РФ", complete: false };
  const on = annualEstimate({ ...base, foreignWork, residence: { ...residenceFor([], 2026), includeForeign: true, foreignCredit: "art80" } });
  // The switch on: the incomplete figures are said, then that it contradicts the owner's decision of 06.12.2026.
  assert.deepEqual([on.foreign.state === "counted" && on.foreign.complete, on.notes.slice(-2)],
    [false, ["Доход из России учтён не полностью (нет листков или курса) — итог неполный.",
      "Включён учёт дохода из России за 2026 — противоречит решению от 06.12.2026. Решение за владельцем: выключить — во вкладке «Россия и резидентство»."]]);
  const off = annualEstimate({ ...base, foreignWork });
  assert.deepEqual([off.resultMinor, off.notes.some(note => note.includes("не полностью"))], ["243540", false]);
});

test("договор Испания–Россия: два итога — с зачётом ст. 80 и без зачёта; включение — только с выбранным вариантом", () => {
  const settings = { ...defaultSettings(2026), foreign: { incomeMinor: "2000000", taxMinor: "260000", source: "Синтетика: справка 2-НДФЛ" } };
  const off = annualEstimate({ ...base, settings });
  // Without the credit: the whole extra cuota 11 536,25 − 5 253,25 = 6 283,00; the result 2 435,40 + 6 283,00 = 8 718,40.
  assert.deepEqual(off.foreign.state === "counted" && [off.foreign.resultWithMinor, off.foreign.noCredit.extraMinor, off.foreign.noCredit.resultMinor],
    ["611840", "628300", "871840"]);
  const none = annualEstimate({ ...base, settings, residence: { ...residenceFor([], 2026), includeForeign: true, foreignCredit: "none" } });
  assert.deepEqual([none.resultMinor, none.lines.slice(-3).map(line => [line.key, line.minor])],
    ["871840", [["foreign", "628300"], ["credit", "0"], ["result", "871840"]]]);
  // On without a chosen variant (a record of a development build): not counted, the main result stays.
  const unchosen = annualEstimate({ ...base, settings, residence: { ...residenceFor([], 2026), includeForeign: true, foreignCredit: null } });
  assert.equal(unchosen.resultMinor, "243540");
  // The record of 4373601e with «справочно» on: after reading, the main result does not change.
  const legacy = readResidence({ year: 2026, country: "ES", source: "Синтетика", review: "needs_review", includeForeign: true })!;
  assert.equal(annualEstimate({ ...base, settings, residence: residenceFor([legacy], 2026) }).resultMinor, "243540");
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
