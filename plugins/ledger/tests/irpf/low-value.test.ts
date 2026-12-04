import assert from "node:assert/strict";
import { test } from "node:test";
import { depreciationOf, type FixedAsset } from "../../src/core/irpf/assets.ts";
import { checkRule, closedThrough, freezeClosed, lawRules, ruleFor, type LowValueRule } from "../../src/core/irpf/low-value.ts";

const asset = (id: string, costMinor: string, inServiceOn: string, extra: Partial<FixedAsset> = {}): FixedAsset => ({ id, title: id,
  group: "information", inServiceOn, costMinor, isNew: true, source: null, review: "needs_review", ...extra });
const owner600: LowValueRule = { id: "own-600", from: "2027-01-01", appliedFrom: null, unitLimitMinor: "60000", annualCapMinor: "2500000",
  source: "Синтетика: решение владельца", setBy: "owner" };
const byId = (rows: ReturnType<typeof depreciationOf>) => rows.map(row => [row.asset.id, row.method, row.yearMinor]);

test("закон: с 2015-01-01 — 300 € за единицу, 25 000 € в год (LIS 12.3.e, BOE-A-2014-12328); правило — по дате ввода", () => {
  assert.deepEqual(lawRules, [{ id: "law-2015-01-01", from: "2015-01-01", appliedFrom: null, unitLimitMinor: "30000", annualCapMinor: "2500000",
    source: "LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)", setBy: "law" }]);
  assert.equal(ruleFor([...lawRules, owner600], "2026-12-31").unitLimitMinor, "30000");
  assert.equal(ruleFor([...lawRules, owner600], "2027-01-01").unitLimitMinor, "60000");
});

test("250 € 2026 — сразу; 450 € — амортизация 26 %; б/у 250 € — амортизация", () => {
  const rows = depreciationOf([asset("a250", "25000", "2026-07-01"), asset("a450", "45000", "2026-07-01"),
    asset("used", "25000", "2026-07-01", { isNew: false })], 2026, null, lawRules);
  // 450 × 26 % × 184/365 = 58,98; 250 × 26 % × 184/365 = 32,77.
  assert.deepEqual(byId(rows), [["a250", "free", "25000"], ["a450", "table", "5898"], ["used", "table", "3277"]]);
  assert.equal(rows[0].note, "Списано сразу, escaso valor: до 300,00 € за единицу, с 01.01.2015 (LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)).");
  assert.equal(rows[2].note, "Б/у: libertad de amortización ст. 12.3.e LIS только для новых — по таблице.");
});

test("версия владельца 600 € с 2027-01-01: средства 2026 не меняются; 450 € в 2027 — сразу", () => {
  const assets = [asset("a250", "25000", "2026-07-01"), asset("a450", "45000", "2026-07-01"), asset("b450", "45000", "2027-03-01")];
  const of2026 = (rules: readonly LowValueRule[]) => byId(depreciationOf(assets, 2026, null, rules)).slice(0, 2);
  assert.deepEqual(of2026([...lawRules, owner600]), [["a250", "free", "25000"], ["a450", "table", "5898"]]);
  assert.deepEqual(of2026([...lawRules, owner600]), of2026(lawRules));
  assert.deepEqual(byId(depreciationOf(assets, 2027, null, [...lawRules, owner600])).at(-1), ["b450", "free", "45000"]);
  assert.deepEqual(byId(depreciationOf(assets, 2027, null, lawRules)).at(-1), ["b450", "table", "9809"]);
});

test("лимит 25 000 € в год: сверх лимита — по таблице, с пояснением", () => {
  const many = Array.from({ length: 84 }, (_, index) => asset(`c${String(index).padStart(2, "0")}`, "30000", "2026-10-01", { group: "tools" }));
  const rows = depreciationOf(many, 2026, null, lawRules);
  assert.equal(rows.filter(row => row.method === "free").length, 83);
  assert.deepEqual([rows.at(-1)!.method, rows.at(-1)!.yearMinor, rows.at(-1)!.note],
    ["table", "2268", "Сверх годового лимита escaso valor 25 000,00 € — по таблице."]);
});

test("закрытый период: поданная 130 за 3T 2026 — версию с 2026-06-01 не сохранить без «применить с даты» ≥ 01.10.2026", () => {
  const closed = closedThrough({ declarations: [{ model: "130", year: 2026, quarter: 3 }, { model: "303", year: 2026, quarter: 4 }], closedYears: [] });
  assert.equal(closed, "2026-09-30");
  const early: LowValueRule = { ...owner600, from: "2026-06-01" };
  assert.deepEqual(checkRule(early, closed, null), { ok: false, firstOpenDay: "2026-10-01",
    reason: "Период по 30.09.2026 закрыт (поданы декларации): версия с 01.06.2026 изменила бы его вычеты. Укажите «применить с даты» не раньше 01.10.2026." });
  assert.deepEqual(checkRule({ ...early, appliedFrom: "2026-09-15" }, closed, null).ok, false);
  assert.deepEqual(checkRule({ ...early, appliedFrom: "2026-10-01" }, closed, null), { ok: true, firstOpenDay: "2026-10-01", reason: null });
  assert.equal(checkRule(owner600, closed, null).ok, true);
  // Applied from 01.10: an asset of August keeps the law, one of October takes 600 €.
  const applied = { ...early, appliedFrom: "2026-10-01" };
  assert.equal(ruleFor([...lawRules, applied], "2026-08-01").unitLimitMinor, "30000");
  assert.equal(ruleFor([...lawRules, applied], "2026-10-01").unitLimitMinor, "60000");
  // A filed 100 or a year the owner closed closes the whole year.
  assert.equal(closedThrough({ declarations: [{ model: "100", year: 2025, quarter: null }], closedYears: [2026] }), "2026-12-31");
  assert.equal(closedThrough({ declarations: [], closedYears: [] }), null);
});

test("снимок решения: средство закрытого периода хранит «сразу / по таблице» и не меняется от любых версий", () => {
  const frozen = freezeClosed([asset("a450", "45000", "2026-07-01"), asset("late", "45000", "2026-11-01")], lawRules, "2026-09-30", "2026-12-04");
  assert.deepEqual(frozen.map(row => [row.id, row.writeOff?.method ?? null]), [["a450", "table"], ["late", null]]);
  assert.deepEqual(frozen[0].writeOff, { method: "table", unitLimitMinor: "30000", ruleFrom: "2015-01-01",
    source: "LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)", frozenOn: "2026-12-04" });
  // Even a (wrongly) wider rule from 2026 leaves the frozen one by the table.
  const wide: LowValueRule = { ...owner600, from: "2026-01-01" };
  assert.deepEqual(byId(depreciationOf(frozen, 2026, null, [...lawRules, wide])), [["a450", "table", "5898"], ["late", "free", "45000"]]);
});

test("нижняя граница версии владельца: без закрытых периодов — не раньше начала деятельности; порог > 0", () => {
  assert.deepEqual(checkRule({ ...owner600, from: "2015-01-01" }, null, "2026-06-02"), { ok: false, firstOpenDay: "2026-06-02",
    reason: "Версия владельца не может начинаться раньше 02.06.2026 (начало деятельности или первый открытый день): прошлое по закону не переписывается." });
  assert.equal(checkRule({ ...owner600, from: "2026-06-02" }, null, "2026-06-02").ok, true);
  assert.equal(checkRule({ ...owner600, unitLimitMinor: "0" }, null, "2026-06-02").ok, false);
  assert.equal(checkRule({ ...owner600, unitLimitMinor: "0" }, null, "2026-06-02").reason, "Порог за единицу и годовой лимит — больше нуля.");
});

test("лимит 25 000 €: при одной дате ввода — по порядку добавления в реестр, не по id", () => {
  const early = Array.from({ length: 83 }, (_, index) => asset(`m${String(index).padStart(2, "0")}`, "30000", "2026-10-01",
    { group: "tools", addedAt: `2026-10-02T10:${String(index).padStart(2, "0")}:00.000Z` }));
  const first = asset("Z-first", "30000", "2026-10-01", { group: "tools", addedAt: "2026-10-01T09:00:00.000Z" });
  const last = asset("A-last", "30000", "2026-10-01", { group: "tools", addedAt: "2026-10-03T09:00:00.000Z" });
  const rows = new Map(depreciationOf([...early, first, last], 2026, null, lawRules).map(row => [row.asset.id, row.method]));
  // Z-first and m00…m81 fill 83 × 300 = 24 900 €; m82 and A-last are over the cap.
  assert.deepEqual([rows.get("Z-first"), rows.get("m81"), rows.get("m82"), rows.get("A-last")], ["free", "free", "table", "table"]);
});
