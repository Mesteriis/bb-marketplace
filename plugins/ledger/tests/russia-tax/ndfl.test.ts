// Rates: НК РФ ст. 224 п. 1 (resident, from 2025: 13 % to 2 400 000 ₽, 15 % to 5 000 000, 18 % to 20 000 000, 20 % to
// 50 000 000, 22 % above) and п. 3.1 (a non-resident working remotely under an employment contract with a Russian
// organisation — income from sources in Russia, ст. 208 п. 1 пп. 6.2 — the same scale), п. 3 (other non-residents 30 %).
// Checked 2026-12-04 against FNS materials (nalog.gov.ru, «Ставки НДФЛ 2025») and professional press; see
// src/core/russia-tax/README.md.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ndflYear, type NdflMonth } from "../../src/core/russia-tax/ndfl.ts";
import { ndflRules, progressiveTax } from "../../src/core/russia-tax/rules.ts";

const months = (accrued: string, ndfl: string, count = 12): NdflMonth[] => Array.from({ length: count }, (_, index) => ({
  month: `2026-${String(index + 1).padStart(2, "0")}`, accruedMinor: accrued, ndflMinor: ndfl, document: `doc-${index + 1}` }));

test("шкала 2025+: 3 600 000 ₽ — 2 400 000 × 13 % + 1 200 000 × 15 % = 492 000 ₽; пороги 5, 20, 50 млн", () => {
  const scale = ndflRules(2026)!.resident;
  assert.equal(progressiveTax(scale, 360_000_000n), 49_200_000n);
  assert.equal(progressiveTax(scale, 240_000_000n), 31_200_000n);
  // 312 000 + 390 000 + 2 700 000 + 6 000 000 + 22 % × 10 000 000 = 11 602 000.
  assert.equal(progressiveTax(scale, 6_000_000_000n), 1_160_200_000n);
  assert.equal(ndflRules(2024), null);
});

test("нерезидент РФ, дистанционная работа на российскую организацию: 3 600 000 ₽ → 492 000; удержано столько же → 0", () => {
  const view = ndflYear({ year: 2026, today: "2027-01-15", status: "nonresident", remote: true, months: months("30000000", "4100000") });
  assert.deepEqual([view.baseMinor, view.taxMinor, view.withheldMinor, view.differenceMinor, view.complete, view.currency],
    ["360000000", "49200000", "49200000", "0", true, "RUB"]);
  assert.equal(view.rule, "Нерезидент, дистанционная работа по трудовому договору с российской организацией: шкала ст. 224 п. 3.1 НК РФ (13–22 %).");
  assert.equal(view.deductionsAvailable, false);
});

test("удержано на 12 000 ₽ меньше → доплата 12 000 ₽; больше → возврат", () => {
  const rows = months("30000000", "4100000");
  rows[11] = { ...rows[11], ndflMinor: "2900000" };
  const short = ndflYear({ year: 2026, today: "2027-01-15", status: "nonresident", remote: true, months: rows });
  assert.deepEqual([short.withheldMinor, short.differenceMinor, short.result], ["48000000", "1200000", "доплата"]);
  rows[11] = { ...rows[11], ndflMinor: "5100000" };
  assert.deepEqual([ndflYear({ year: 2026, today: "2027-01-15", status: "nonresident", remote: true, months: rows }).result], ["возврат"]);
});

test("резидент — та же шкала и вычеты 3-НДФЛ доступны; прочий нерезидент — 30 %", () => {
  const resident = ndflYear({ year: 2026, today: "2027-01-15", status: "resident", remote: true, months: months("30000000", "4100000") });
  assert.deepEqual([resident.taxMinor, resident.deductionsAvailable], ["49200000", true]);
  const other = ndflYear({ year: 2026, today: "2027-01-15", status: "nonresident", remote: false, months: months("30000000", "4100000") });
  assert.deepEqual([other.taxMinor, other.rule], ["108000000", "Нерезидент, доход не от дистанционной работы на российскую организацию: 30 % (ст. 224 п. 3 НК РФ)."]);
});

test("нет листка за месяц → «нет данных», итог неполный; нераспознанный листок — тоже", () => {
  const rows = months("30000000", "4100000", 11);
  const view = ndflYear({ year: 2026, today: "2027-01-15", status: "nonresident", remote: true, months: rows });
  assert.deepEqual(view.months.map(row => row.state).slice(-2), ["ok", "missing"]);
  assert.equal(view.complete, false);
  assert.deepEqual(view.issues, ["Нет данных за месяцы: 12.2026 — итог неполный."]);
  const unread = ndflYear({ year: 2026, today: "2026-12-04", status: "nonresident", remote: true,
    months: [...months("30000000", "4100000", 10), { month: "2026-11", accruedMinor: null, ndflMinor: null, document: "doc-11" }] });
  // Through the last closed month (November on 04.12.2026): November's payslip is not read.
  assert.deepEqual(unread.months.map(row => [row.month, row.state]).slice(-2), [["2026-10", "ok"], ["2026-11", "unrecognized"]]);
  assert.equal(unread.complete, false);
});

test("год без правил — не считается", () => {
  const view = ndflYear({ year: 2024, today: "2025-02-01", status: "nonresident", remote: true, months: [] });
  assert.deepEqual([view.taxMinor, view.issues], [null, ["Правила НДФЛ 2024 года не заведены: налог не считается."]]);
});
