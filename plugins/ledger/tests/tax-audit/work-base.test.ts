// Review A of the tax audit, finding 1: art. 20 LIRPF (wording of RDL 4/2024) — «el rendimiento neto del trabajo será el
// resultante de minorar el rendimiento íntegro en los gastos previstos en las letras a), b), c), d) y e) del artículo
// 19.2»: the reduction's scale reads the work income before the 2 000 € of art. 19.2.f, which is deducted on its own;
// the balance is never negative. A foreign salary has no expenses a)–e) in Ledger. Base = salary − 2 000 − reduction,
// counted by hand from the norm (7 302 € to 14 852 €; − 1,75 × excess to 17 673,52 €; 2 364,34 − 1,14 × excess to
// 19 747,50 €; 0 above). Resident of Catalonia, individual, no activity income. Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";

const residence = { year: 2026, es: { status: "resident" }, ru: { status: "nonresident", daysInRussia: null }, source: "Синтетика: решение владельца",
  review: "needs_review", includeForeign: true, foreignCredit: "none" };

const cases: [string, string, string][] = [
  // 8 000 − 2 000 − 7 302 < 0 → 0.
  ["8 000 €: остаток не отрицательный", "800000", "0"],
  // 10 000 − 2 000 − 7 302 = 698.
  ["10 000 €: первый участок", "1000000", "69800"],
  // 14 852 − 2 000 − 7 302 = 5 550.
  ["14 852 €: граница", "1485200", "555000"],
  // 7 302 − 1,75 × 1 148 = 5 293; 16 000 − 2 000 − 5 293 = 8 707.
  ["16 000 €: наклон 1,75", "1600000", "870700"],
  // 7 302 − 1,75 × 2 821,52 = 2 364,34; 17 673,52 − 2 000 − 2 364,34 = 13 309,18.
  ["17 673,52 €: граница", "1767352", "1330918"],
  // 2 364,34 − 1,14 × 326,48 = 1 992,15; 18 000 − 2 000 − 1 992,15 = 14 007,85.
  ["18 000 €: наклон 1,14", "1800000", "1400785"],
  // From 19 747,50 no reduction: 17 747,50.
  ["19 747,50 €: граница", "1974750", "1774750"],
  // 21 000 − 2 000 = 19 000.
  ["21 000 €: выше шкалы", "2100000", "1900000"],
  // 12 500 − 2 000 − 7 302 = 3 198 (item 2 of the audit, unchanged).
  ["12 500 €: пункт 2 аудита", "1250000", "319800"],
];

for (const [name, salary, base] of cases) test(`ревью A, находка 1 (ст. 20 LIRPF от дохода до 2 000 € ст. 19.2.f): зарплата ${name} → база ${base}`, async t => {
  const s = await settlementStand(t, [], "2026-12-10T10:00:00Z");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), foreign: { incomeMinor: salary, taxMinor: "0", source: "Синтетика: ЭКОС" } });
  await s.call("irpf.saveResidence", residence);
  assert.equal((await s.call("irpf.annual", { year: 2026 })).foreign.baseWithMinor, base);
});
