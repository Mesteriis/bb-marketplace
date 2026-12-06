// Tax audit № 9–10 (LIRPF art. 32.3, 48, 58, 61, 84): the joint base integrates a loss of the activity; the minimum for
// children and the 20 % reduction of a new activity are the owner's word of the year (not set — as before, with a warning).
import assert from "node:assert/strict";
import { test } from "node:test";
import { annualEstimate, type AnnualInput } from "../../src/core/irpf/annual.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { residenceFor } from "../../src/core/spain-tax/residence.ts";

const married = { marriedOn: "2015-06-01", spouseResident: true, spouseIncomeMinor: "0", children: [] as { birthYear: number }[] };
const input = (over: Partial<AnnualInput>): AnnualInput => ({ year: 2026, residence: residenceFor([], 2026), settings: defaultSettings(2026),
  method: "normal", incomeMinor: "0", expensesMinor: "0", quarters: [], ...over });
const line = (view: ReturnType<typeof annualEstimate>, key: string) => view.lines.find(row => row.key === key)?.minor;

test("E: своя деятельность −10 000 €, доход супруга 30 000 € — совместная база 16 600 € (убыток интегрируется, ст. 48)", () => {
  const view = annualEstimate(input({ expensesMinor: "1000000", filing: { family: { ...married, spouseIncomeMinor: "3000000" }, selected: "joint" } }));
  assert.equal(view.filing.joint?.baseMinor, "1660000");
  assert.equal(view.baseMinor, "1660000");
  // Individual: no negative base.
  assert.equal(view.filing.individual.baseMinor, "0");
});

test("E (ст. 32.3): выручка 40 000, расходы 10 000, gastos 3 000 — «да»: база 21 600, cuota 3 593,25; не задано — 27 000 и предупреждение", () => {
  const base = { method: "simplified" as const, incomeMinor: "4000000", expensesMinor: "1000000", activityStart: "2026-02-01" };
  const yes = annualEstimate(input({ ...base, settings: { ...defaultSettings(2026), startReduction: "yes" } }));
  assert.deepEqual([yes.baseMinor, yes.cuotaMinor, line(yes, "start")], ["2160000", "359325", "540000"]);
  const unset = annualEstimate(input(base));
  assert.deepEqual([unset.baseMinor, unset.cuotaMinor], ["2700000", "525325"]);
  assert.ok(unset.notes.some(note => note.startsWith("Уменьшение 20 % при начале деятельности (ст. 32.3 LIRPF) не применяется: условия не подтверждены. При выполнении база меньше на 5 400,00 €")));
  const no = annualEstimate(input({ ...base, settings: { ...defaultSettings(2026), startReduction: "no" } }));
  assert.equal(no.baseMinor, "2700000");
  assert.equal(no.notes.some(note => note.startsWith("Уменьшение 20 %")), false);
  // Started two years before: no warning.
  assert.equal(annualEstimate(input({ ...base, activityStart: "2024-03-01" })).notes.some(note => note.startsWith("Уменьшение 20 %")), false);
});

test("ст. 32.3: уменьшение не больше 20 % от 100 000 € — 20 000 € при чистом доходе 150 000 €", () => {
  const view = annualEstimate(input({ incomeMinor: "15000000", activityStart: "2026-01-10", settings: { ...defaultSettings(2026), startReduction: "yes" } }));
  assert.deepEqual([line(view, "start"), view.baseMinor], ["2000000", "13000000"]);
});

test("ст. 58: ребёнок 2016 г. р. — 2 400 €; второй 2025 г. р. — 2 700 + 2 800 (до трёх лет); общая подача — полностью, индивидуальная при супруге-резиденте — пополам", () => {
  const family = { ...married, spouseIncomeMinor: "3000000", children: [{ birthYear: 2025 }, { birthYear: 2016 }] };
  const settings = { ...defaultSettings(2026), childrenMinimum: "yes" as const };
  const joint = annualEstimate(input({ incomeMinor: "4000000", settings, filing: { family, selected: "joint" } }));
  // 5 550 + 2 400 + 2 700 + 2 800 = 13 450.
  assert.equal(joint.filing.joint?.minimumMinor, "1345000");
  assert.equal(joint.minimumMinor, "1345000");
  // Individual: the children's part split with the resident spouse (art. 61.1.ª): 5 550 + 7 900 / 2 = 9 500.
  assert.equal(joint.filing.individual.minimumMinor, "950000");
  const unset = annualEstimate(input({ incomeMinor: "4000000", filing: { family, selected: "joint" } }));
  assert.equal(unset.minimumMinor, "555000");
  assert.ok(unset.notes.some(note => note.startsWith("Минимум по детям (ст. 58 LIRPF) не применяется: условия не подтверждены. При выполнении — 7 900,00 €")));
  // 25 years old at 31.12: not counted (only with a disability — the accountant's word).
  const grown = annualEstimate(input({ incomeMinor: "4000000", settings, filing: { family: { ...family, children: [{ birthYear: 2001 }] }, selected: "joint" } }));
  assert.equal(grown.minimumMinor, "555000");
});
