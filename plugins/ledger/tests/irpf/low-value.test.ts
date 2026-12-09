import assert from "node:assert/strict";
import { test } from "node:test";
import { depreciationOf, type FixedAsset } from "../../src/core/irpf/assets.ts";
import { checkRule, describeRule, freezeClosed, frozenConflicts, lawRules, lowValueRule, chooseRule, conflictOf, type LowValueRule } from "../../src/core/irpf/low-value.ts";
import { thresholdClosed } from "../../src/core/periods/state.ts";

const asset = (id: string, costMinor: string, inServiceOn: string, extra: Partial<FixedAsset> = {}): FixedAsset => ({ id, title: id,
  group: "information", inServiceOn, costMinor, isNew: true, source: null, review: "needs_review", ...extra });
const owner600: LowValueRule = { id: "own-600", scope: "date", from: "2027-01-01", until: null, appliedFrom: null, unitLimitMinor: "60000", annualCapMinor: "2500000",
  source: "Синтетика: решение владельца", setBy: "owner",
  priority: 1, priorityBasis: "Синтетика: решение владельца после письма gestoría", sphere: { groups: null, condition: "new" } };
const ruleOn = (rules: readonly LowValueRule[], date: string) => chooseRule(rules, { inServiceOn: date, group: "information", isNew: true }).rule ?? lawRules[0];
const byId = (rows: ReturnType<typeof depreciationOf>) => rows.map(row => [row.asset.id, row.method, row.yearMinor]);

test("закон: с 2015-01-01 — 300 € за единицу, 25 000 € в год (LIS 12.3.e, BOE-A-2014-12328); правило — по дате ввода", () => {
  assert.deepEqual(lawRules, [{ id: "law-2015-01-01", scope: "period", from: "2015-01-01", until: null, appliedFrom: null, unitLimitMinor: "30000", annualCapMinor: "2500000",
    source: "LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)", setBy: "law",
    priority: 0, priorityBasis: "общая норма LIS 12.3.e", sphere: { groups: null, condition: "new" } }]);
  assert.equal(ruleOn([...lawRules, owner600], "2026-12-31").unitLimitMinor, "30000");
  assert.equal(ruleOn([...lawRules, owner600], "2027-01-01").unitLimitMinor, "60000");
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
  const closed = thresholdClosed({ filings: [{ model: "130", year: 2026, quarter: 3 }, { model: "303", year: 2026, quarter: 4 }], archive: [], closedYears: [] });
  assert.equal(closed, "2026-09-30");
  const early: LowValueRule = { ...owner600, from: "2026-06-01" };
  assert.deepEqual(checkRule(early, closed, null), { ok: false, firstOpenDay: "2026-10-01",
    reason: "Период по 30.09.2026 закрыт (поданы декларации): версия с 01.06.2026 изменила бы его вычеты. Укажите «применить с даты» не раньше 01.10.2026." });
  assert.deepEqual(checkRule({ ...early, appliedFrom: "2026-09-15" }, closed, null).ok, false);
  assert.deepEqual(checkRule({ ...early, appliedFrom: "2026-10-01" }, closed, null), { ok: true, firstOpenDay: "2026-10-01", reason: null });
  assert.equal(checkRule(owner600, closed, null).ok, true);
  // Applied from 01.10: an asset of August keeps the law, one of October takes 600 €.
  const applied = { ...early, appliedFrom: "2026-10-01" };
  assert.equal(ruleOn([...lawRules, applied], "2026-08-01").unitLimitMinor, "30000");
  assert.equal(ruleOn([...lawRules, applied], "2026-10-01").unitLimitMinor, "60000");
  // A filed 100 or a year the owner closed closes the whole year.
  assert.equal(thresholdClosed({ filings: [], archive: [{ model: "100", year: 2025, quarter: null }], closedYears: [{ year: 2026 }] }), "2026-12-31");
  assert.equal(thresholdClosed({ filings: [], archive: [], closedYears: [] }), null);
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

const rule = (id: string, scope: "date" | "period", from: string, until: string | null, unit: string): LowValueRule => ({ id, scope, from, until,
  appliedFrom: null, unitLimitMinor: unit, annualCapMinor: "2500000", source: `Синтетика ${id}`, setBy: "owner", priority: 1,
  priorityBasis: `Синтетика ${id}`, sphere: { groups: null, condition: "new" } });
const methodOf = (rules: readonly LowValueRule[], cost: string, date: string) =>
  depreciationOf([asset("x", cost, date)], Number(date.slice(0, 4)), null, rules)[0].method;

test("по налоговому периоду: версия на 2027 год 600 € — 450 € от 15.03.2027 сразу, от 20.12.2026 по таблице", () => {
  const period2027 = rule("p27", "period", "2027-01-01", null, "60000");
  assert.equal(methodOf([...lawRules, period2027], "45000", "2027-03-15"), "free");
  assert.equal(methodOf([...lawRules, period2027], "45000", "2026-12-20"), "table");
});

test("по дате: версия с 01.07.2027 600 € — 450 € от 01.06.2027 по таблице, от 01.07.2027 сразу", () => {
  const date = rule("d27", "date", "2027-07-01", null, "60000");
  assert.equal(methodOf([...lawRules, date], "45000", "2027-06-01"), "table");
  assert.equal(methodOf([...lawRules, date], "45000", "2027-07-01"), "free");
});

test("временная версия только на период 2026 — в 2027 снова закон; временная по датам — после окончания тоже", () => {
  const only2026 = rule("t26", "period", "2026-01-01", "2026-12-31", "60000");
  assert.equal(methodOf([...lawRules, only2026], "45000", "2026-11-01"), "free");
  assert.equal(methodOf([...lawRules, only2026], "45000", "2027-01-02"), "table");
  assert.equal(ruleOn([...lawRules, only2026], "2027-01-02").id, "law-2015-01-01");
  const summer = rule("s27", "date", "2027-06-01", "2027-08-31", "60000");
  assert.deepEqual(["2027-07-15", "2027-09-01"].map(date => methodOf([...lawRules, summer], "45000", date)), ["free", "table"]);
});

test("lex specialis: специальная для группы information 600 € (p10) с более ранней датой главнее общей; furniture — 300 €", () => {
  const special: LowValueRule = { ...rule("sp", "date", "2026-01-01", null, "60000"), priority: 10,
    priorityBasis: "lex specialis: синтетическая норма для equipos informáticos", sphere: { groups: ["information"], condition: "new" } };
  const general: LowValueRule = { ...rule("gen", "date", "2027-01-01", null, "40000"), priority: 5, priorityBasis: "Синтетика: общая версия" };
  const rules = [...lawRules, special, general];
  const pick = (group: "information" | "furniture", date: string) => chooseRule(rules, { inServiceOn: date, group, isNew: true });
  assert.deepEqual([pick("information", "2027-03-15").rule?.id, pick("furniture", "2027-03-15").rule?.id, pick("furniture", "2026-06-01").rule?.id],
    ["sp", "gen", "law-2015-01-01"]);
  // A later version of a lower priority does not outrank: information in 2027 stays with 600 €.
  assert.deepEqual(pick("information", "2027-03-15").overridden.map(row => row.id), ["law-2015-01-01", "gen"]);
  const assets = [asset("pc", "55000", "2027-03-15"), asset("desk", "55000", "2027-03-15", { group: "furniture" })];
  assert.deepEqual(depreciationOf(assets, 2027, null, rules).map(row => [row.asset.id, row.method]), [["pc", "free"], ["desk", "table"]]);
  const card = depreciationOf(assets, 2027, null, rules)[0];
  assert.equal(card.rule, "версия владельца 600,00 € за единицу, по дате ввода с 01.01.2026; приоритет 10 (lex specialis: синтетическая норма для equipos informáticos)");
  assert.deepEqual(card.overridden, ["закон 300,00 € за единицу, по налоговым периодам с 2015; приоритет 0 (общая норма LIS 12.3.e)",
    "версия владельца 400,00 € за единицу, по дате ввода с 01.01.2027; приоритет 5 (Синтетика: общая версия)"]);
  assert.equal(describeRule(rule("t", "period", "2026-01-01", "2026-12-31", "60000")), "версия владельца 600,00 € за единицу, по налоговому периоду 2026");
});

test("одинаковый приоритет при пересечении — конфликт: при сохранении отказ, существующий — на средстве и без выбора", () => {
  const a = { ...rule("a", "date", "2027-01-01", null, "60000"), priority: 3 };
  const b = { ...rule("b", "period", "2027-01-01", "2027-12-31", "50000"), priority: 3 };
  assert.match(conflictOf(b, [...lawRules, a]) ?? "", /^Конфликт: версия владельца 600,00 € за единицу, по дате ввода с 01\.01\.2027 с тем же приоритетом 3/u);
  // No meeting: another group, or the days do not overlap, or new against used.
  assert.equal(conflictOf({ ...b, sphere: { groups: ["tools"], condition: "new" } }, [...lawRules, { ...a, sphere: { groups: ["information"], condition: "new" } }]), null);
  assert.equal(conflictOf({ ...b, from: "2026-01-01", until: "2026-12-31" }, [...lawRules, a]), null);
  assert.equal(conflictOf({ ...b, sphere: { groups: null, condition: "used" } }, [...lawRules, a]), null);
  assert.notEqual(conflictOf({ ...rule("z", "date", "2026-06-01", null, "60000"), priority: 0 }, lawRules), null);
  // A conflict already stored: shown on the asset, by the table, no silent choice.
  const [row] = depreciationOf([asset("pc", "45000", "2027-03-15")], 2027, null, [...lawRules, a, b]);
  assert.deepEqual([row.method, row.conflict, row.rule], ["table", true, null]);
  assert.match(row.note ?? "", /Конфликт версий порога с одинаковым приоритетом 3/u);
});

test("сфера «б/у»: версия для б/у с приоритетом списывает б/у сразу; закон б/у не касается", () => {
  const used = { ...rule("u", "date", "2026-01-01", null, "30000"), priority: 2, sphere: { groups: null, condition: "used" as const } };
  assert.deepEqual(depreciationOf([asset("u1", "25000", "2026-07-01", { isNew: false })], 2026, null, [...lawRules, used]).map(row => row.method), ["free"]);
  assert.deepEqual(depreciationOf([asset("u1", "25000", "2026-07-01", { isNew: false })], 2026, null, lawRules).map(row => [row.method, row.note]),
    [["table", "Б/у: libertad de amortización ст. 12.3.e LIS только для новых — по таблице."]]);
});

test("закрытые периоды: версия по периоду 2026 при закрытом 3T — только с периода 2027; по дате — с первого открытого дня", () => {
  const period2026 = rule("p26", "period", "2026-01-01", null, "60000");
  assert.deepEqual(checkRule(period2026, "2026-09-30", null), { ok: false, firstOpenDay: "2027-01-01",
    reason: "Период по 30.09.2026 закрыт (поданы декларации): версия по налоговому периоду 2026 изменила бы его вычеты. Укажите «применить с налогового периода» не раньше 2027." });
  assert.equal(checkRule({ ...period2026, appliedFrom: "2027-01-01" }, "2026-09-30", null).ok, true);
  assert.equal(checkRule(rule("p27", "period", "2027-01-01", null, "60000"), "2026-09-30", null).ok, true);
  assert.equal(checkRule(rule("d", "date", "2026-10-01", null, "60000"), "2026-09-30", null).ok, true);
  // A period version is whole years: from 1 January, until 31 December.
  assert.equal(lowValueRule.safeParse(rule("bad", "period", "2027-03-01", null, "60000")).success, false);
  assert.equal(lowValueRule.safeParse(rule("bad", "period", "2027-01-01", "2027-06-30", "60000")).success, false);
  assert.equal(lowValueRule.safeParse(rule("bad", "date", "2027-03-01", "2027-02-01", "60000")).success, false);
});

test("закрытие при конфликте: снимок «по таблице» с честным основанием; суммы в евро; б/у без версии — тоже честно", () => {
  const information = { groups: ["information" as const], condition: "new" as const };
  const a = { ...rule("a", "date", "2026-01-01", null, "60000"), priority: 3, sphere: information };
  const b = { ...rule("b", "date", "2026-02-01", null, "50000"), priority: 3, sphere: information };
  const assets = [asset("pc", "45000", "2026-03-01"), asset("used", "25000", "2026-03-02", { isNew: false }),
    asset("ok", "25000", "2026-03-03", { group: "tools" })];
  const frozen = freezeClosed(assets, [...lawRules, a, b], "2026-03-31", "2026-12-04");
  assert.deepEqual(frozen.map(row => row.writeOff), [
    { method: "table", unitLimitMinor: null, ruleFrom: null, source: "конфликт версий порога с приоритетом 3 — по таблице", frozenOn: "2026-12-04" },
    { method: "table", unitLimitMinor: null, ruleFrom: null, source: "ни одна версия не действует (б/у) — по таблице", frozenOn: "2026-12-04" },
    { method: "free", unitLimitMinor: "30000", ruleFrom: "2015-01-01", source: "LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)", frozenOn: "2026-12-04" },
  ]);
  const rows = depreciationOf(frozen, 2026, null, lawRules);
  assert.deepEqual(rows.map(row => row.rule), [
    "зафиксировано при закрытии периода: конфликт версий порога с приоритетом 3 — по таблице",
    "зафиксировано при закрытии периода: ни одна версия не действует (б/у) — по таблице",
    "зафиксировано при закрытии периода: до 300,00 € за единицу, LIS ст. 12.3.e (Ley 27/2014, BOE-A-2014-12328)",
  ]);
  assert.deepEqual(frozenConflicts(assets, [...lawRules, a, b], "2026-03-31").map(row => row.id), ["pc"]);
});

test("окончание версии владельца: не внутри закрытого периода, не раньше начала, не позже прежнего конца, у периода — 31 декабря", async () => {
  const { checkEnd, lawRules: law } = await import("../../src/core/irpf/low-value.ts");
  const owner = { ...law[0], id: "v-1", setBy: "owner" as const, scope: "date" as const, from: "2026-03-01", until: null, priority: 1, priorityBasis: "своя" };
  assert.deepEqual(checkEnd(owner, "2026-09-30", "2026-06-30"), { ok: true, reason: null });
  assert.deepEqual(checkEnd(owner, "2026-05-31", "2026-06-30"), { ok: false,
    reason: "Период по 30.06.2026 закрыт (поданы декларации): окончание раньше изменило бы его вычеты. Укажите день не раньше 30.06.2026." });
  assert.deepEqual(checkEnd(owner, "2026-02-01", null), { ok: false, reason: "Версия начинается 01.03.2026: окончание не раньше начала." });
  assert.deepEqual(checkEnd({ ...owner, until: "2026-12-31" }, "2027-01-31", null), { ok: false, reason: "Версия уже заканчивается 31.12.2026." });
  assert.deepEqual(checkEnd({ ...owner, scope: "period", from: "2027-01-01" }, "2027-06-30", null),
    { ok: false, reason: "Налоговый период IRPF — календарный год: конец 31 декабря." });
  assert.deepEqual(checkEnd(law[0], "2030-12-31", null), { ok: false, reason: "Версия закона задана в коде: её окончание — правка расчёта." });
});
