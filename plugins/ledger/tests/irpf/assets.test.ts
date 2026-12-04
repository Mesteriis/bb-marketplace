import assert from "node:assert/strict";
import { test } from "node:test";
import { assetGroups, depreciationOf, depreciationThrough, type FixedAsset } from "../../src/core/irpf/assets.ts";

const laptop: FixedAsset = { id: "a1", title: "Ноутбук (синтетика)", group: "information", inServiceOn: "2026-07-01", costMinor: "150000",
  isNew: true, source: null, review: "needs_review" };

test("tabla simplificada: группа 5 — 26 %, 10 лет; группа 2 — 10 %, 20 лет", () => {
  assert.deepEqual([assetGroups.information.ratePercent, assetGroups.information.maxYears], [26, 10]);
  assert.deepEqual([assetGroups.furniture.ratePercent, assetGroups.furniture.maxYears], [10, 20]);
  assert.deepEqual([assetGroups.tools.ratePercent, assetGroups.tools.maxYears], [30, 8]);
});

test("ноутбук 1 500 € с 01.07.2026, группа 5 → 2026: 1 500 × 26 % × 184/365 = 196,60 €, не расход целиком", () => {
  const [row] = depreciationOf([laptop], 2026);
  assert.deepEqual([row.yearMinor, row.method, row.daysInYear, row.daysInService], ["19660", "table", 365, 184]);
});

test("следующие годы: 2027 — 390,00 полный год, последний — остаток; всего ровно стоимость", () => {
  const years = [2026, 2027, 2028, 2029, 2030, 2031].map(year => depreciationOf([laptop], year)[0].yearMinor);
  assert.deepEqual(years, ["19660", "39000", "39000", "39000", "13340", "0"]);
  assert.equal(years.reduce((sum, value) => sum + BigInt(value), 0n), 150000n);
});

test("на дату: конец III квартала 2026 — 92 дня; до ввода — 0", () => {
  assert.equal(depreciationThrough([laptop], "2026-09-30").minor, 9830n);
  assert.equal(depreciationThrough([laptop], "2026-06-30").minor, 0n);
  assert.equal(depreciationThrough([laptop], "2026-12-31").minor, 19660n);
});

test("малоценное новое до 300 € — целиком в году ввода (ст. 12.3.e LIS); б/у — по таблице", () => {
  const mouse: FixedAsset = { ...laptop, id: "m", costMinor: "30000", inServiceOn: "2026-10-01" };
  assert.deepEqual(depreciationOf([mouse], 2026).map(row => [row.yearMinor, row.method]), [["30000", "free"]]);
  assert.equal(depreciationThrough([mouse], "2026-09-30").minor, 0n);
  assert.equal(depreciationThrough([mouse], "2026-10-01").minor, 30000n);
  assert.deepEqual(depreciationOf([mouse], 2027).map(row => row.yearMinor), ["0"]);
  const used = { ...mouse, isNew: false };
  // 300 × 26 % × 92/365 = 19,66
  assert.deepEqual(depreciationOf([used], 2026).map(row => [row.yearMinor, row.method]), [["1966", "table"]]);
});

test("лимит 25 000 € в год на малоценные: сверх лимита — по таблице", () => {
  const many = Array.from({ length: 84 }, (_, index): FixedAsset => ({ ...laptop, id: `c${String(index).padStart(2, "0")}`, costMinor: "30000",
    inServiceOn: "2026-10-01", group: "tools" }));
  const rows = depreciationOf(many, 2026);
  assert.equal(rows.filter(row => row.method === "free").length, 83);
  // The 84th: 300 × 30 % × 92/365 = 22,68
  assert.deepEqual([rows.at(-1)!.method, rows.at(-1)!.yearMinor], ["table", "2268"]);
});
