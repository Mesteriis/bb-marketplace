import assert from "node:assert/strict";
import { test } from "node:test";
import { annualEstimate, type AnnualInput } from "../../src/core/irpf/annual.ts";
import { filingFor, jointReduction, type FamilyStatus } from "../../src/core/irpf/family.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { residenceFor } from "../../src/core/spain-tax/residence.ts";

const family: FamilyStatus = { marriedOn: "2025-05-10", spouseResident: true, spouseIncomeMinor: "0", children: [] };

test("ст. 84.2.3.º: 3 400 € сначала из общей базы без отрицательной, остаток — из базы сбережений", () => {
  assert.deepEqual(jointReduction(3_000_000n, 0n), { generalMinor: 2_660_000n, savingsMinor: 0n, unusedMinor: 0n });
  assert.deepEqual(jointReduction(200_000n, 500_000n), { generalMinor: 0n, savingsMinor: 360_000n, unusedMinor: 0n });
  assert.deepEqual(jointReduction(100_000n, 100_000n), { generalMinor: 0n, savingsMinor: 0n, unusedMinor: 140_000n });
});

test("вариант года: 2025 — режим ст. 93, общая недоступна; 2026 — общая по умолчанию; без брака на 31.12 — недоступна", () => {
  assert.deepEqual(filingFor(2025, family, null), { available: false, selected: "individual",
    reason: "Общая подача недоступна в годы режима ст. 93 LIRPF (2023–2025, модель 151) — ждёт бухгалтера." });
  assert.deepEqual(filingFor(2026, family, null), { available: true, selected: "joint", reason: null });
  assert.deepEqual(filingFor(2026, family, "individual"), { available: true, selected: "individual", reason: null });
  assert.deepEqual(filingFor(2026, { ...family, marriedOn: "2027-01-15" }, null),
    { available: false, selected: "individual", reason: "По анкете на 31.12.2026 брака нет: общая подача не предлагается." });
  assert.deepEqual(filingFor(2026, { ...family, marriedOn: "2026-12-31" }, null).selected, "joint");
  assert.deepEqual(filingFor(2026, { ...family, spouseResident: false }, null),
    { available: false, selected: "individual", reason: "По анкете супруг(а) не налоговый резидент Испании: общая подача не предлагается." });
  // No questionnaire: individual, and an invitation to fill it in; nothing changes by itself after an update.
  assert.deepEqual(filingFor(2026, null, null), { available: false, selected: "individual", reason: "Общая подача: заполните анкету семьи." });
  assert.deepEqual(filingFor(2026, null, "joint"), { available: false, selected: "individual", reason: "Общая подача: заполните анкету семьи." });
});

// Net 30 000 € under the normal method (no allowance), nothing filed: the result is the cuota.
const input: AnnualInput = {
  year: 2026, residence: residenceFor([], 2026), settings: defaultSettings(2026), method: "normal",
  incomeMinor: "3000000", expensesMinor: "0", quarters: [],
};

test("общая база 30 000 €: база 26 600 €, минимум 5 550 € в обоих вариантах; итог 6 183,25 € против 5 129,25 €, разница 1 054 €", () => {
  // By hand from the 2026 scales: State 1 182,75 + 930 + 1 470 = 3 582,75 − 527,25 = 3 055,50; Catalonia 1 187,50 + 1 187,50
  // + 1 280 = 3 655 − 527,25 = 3 127,75 → 6 183,25. Joint on 26 600: State 1 182,75 + 930 + 960 − 527,25 = 2 545,50;
  // Catalonia 1 187,50 + 1 187,50 + 736 − 527,25 = 2 583,75 → 5 129,25.
  const joint = annualEstimate({ ...input, filing: { family, selected: null } });
  assert.equal(joint.filing.selected, "joint");
  assert.deepEqual([joint.filing.individual.baseMinor, joint.filing.individual.minimumMinor, joint.filing.individual.cuotaMinor,
    joint.filing.individual.resultMinor], ["3000000", "555000", "618325", "618325"]);
  assert.deepEqual(joint.filing.joint && [joint.filing.joint.baseMinor, joint.filing.joint.minimumMinor, joint.filing.joint.cuotaMinor,
    joint.filing.joint.resultMinor, joint.filing.joint.reductionMinor], ["2660000", "555000", "512925", "512925", "340000"]);
  assert.equal(joint.filing.differenceMinor, "-105400");
  assert.deepEqual([joint.baseMinor, joint.minimumMinor, joint.cuotaMinor, joint.resultMinor], ["2660000", "555000", "512925", "512925"]);
  assert.ok(joint.lines.some(line => line.key === "joint" && line.minor === "340000"));
  const individual = annualEstimate({ ...input, filing: { family, selected: "individual" } });
  assert.deepEqual([individual.filing.selected, individual.baseMinor, individual.resultMinor], ["individual", "3000000", "618325"]);
});

test("общая база 2 000 €: после уменьшения 0, сбережений в оценке нет — остаток уменьшения 1 400 € не использован", () => {
  const view = annualEstimate({ ...input, incomeMinor: "200000", filing: { family, selected: null } });
  assert.deepEqual(view.filing.joint && [view.filing.joint.baseMinor, view.filing.joint.unusedMinor, view.filing.joint.cuotaMinor], ["0", "140000", "0"]);
});

test("без анкеты итог 2026 тот же, что у 8efa84d1: 30 000 € → 6 183,25 € (снято кодом 8efa84d1 на том же входе)", () => {
  const view = annualEstimate({ ...input, filing: { family: null, selected: null } });
  assert.deepEqual([view.filing.available, view.filing.selected, view.filing.joint, view.baseMinor, view.cuotaMinor, view.resultMinor],
    [false, "individual", null, "3000000", "618325", "618325"]);
  assert.equal(view.lines.some(line => line.key === "joint"), false);
});

test("2025 (режим ст. 93): только индивидуальная, вариант «общая» не считается", () => {
  const view = annualEstimate({ ...input, year: 2025, filing: { family, selected: "joint" } });
  assert.deepEqual([view.filing.available, view.filing.selected, view.filing.joint], [false, "individual", null]);
});

test("индивидуальный вариант при базе меньше 3 400 € — без заметки об уменьшении (как 8efa84d1); признак выбора владельца", () => {
  const view = annualEstimate({ ...input, incomeMinor: "200000", filing: { family, selected: "individual" } });
  assert.equal(view.notes.some(note => note.includes("3 400")), false);
  assert.equal(view.filing.chosen, true);
  assert.equal(annualEstimate({ ...input, filing: { family, selected: null } }).filing.chosen, false);
});
