// The profile by years on synthetic figures: a year Ledger does not count gives no income (never 0–5 000 €), the
// owner's word fills it, foreign income left out is no data, autónomo and joint filing are today's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { matchConditions } from "../../src/core/radar/match.ts";
import type { Condition } from "../../src/core/radar/opportunity.ts";
import { agentProfile, type RadarCalculations } from "../../src/core/radar/profile.ts";
import { radarYear, type AnnualFacts } from "../../src/core/radar/years.ts";
import { questionnaire } from "./opportunity-fixture.ts";

const statuses = (rows: { status: string; missing: string | null }[]) => rows.map(row => [row.status, row.missing]);
const income = (op: "lte" | "gte", value: string, incomeYear: number | null, fact: Condition["fact"] = "household_income"): Condition =>
  ({ text: `${fact} ${op} ${value}`, fact, op, value, who: null, members: null, region: null, incomeYear });

/** «IRPF»'s view of 2025 as Ledger gives it for a year of the art. 93 regime: no scales, empty figures. */
const annual2025: AnnualFacts = { status: "unsupported", baseMinor: "0", incomeMinor: "0", expensesMinor: "0", residence: { country: "ES" },
  filing: { available: false, selected: "individual", individual: { baseMinor: "0" } }, foreign: { state: "off" } };
/** 2026 counted to date: own base 23 456,78 €, turnover 31 234,56 €, joint chosen (base 20 056,78 €). */
const annual2026: AnnualFacts = { status: "estimated", baseMinor: "2005678", incomeMinor: "3123456", expensesMinor: "778900", residence: { country: "ES" },
  filing: { available: true, selected: "joint", individual: { baseMinor: "2345678" } }, foreign: { state: "off" } };
const family = { marriedOn: "2024-04-20", spouseResident: true, spouseIncomeMinor: "0", children: [] };

function build(over: { annual2026?: AnnualFacts; startsOn?: string | null; income?: { year: number; minor: string } | null; today?: string } = {}) {
  const startsOn = over.startsOn === undefined ? "2026-06-02" : over.startsOn;
  const calculations: RadarCalculations = {
    activity: startsOn === null ? null : { startsOn, method: "simplified" }, vatRegime: "general",
    previous: radarYear({ year: 2025, annual: annual2025, ownData: false, activityStartsOn: startsOn }),
    current: radarYear({ year: 2026, annual: over.annual2026 ?? annual2026, ownData: true, activityStartsOn: startsOn }),
  };
  return agentProfile({ questionnaire: questionnaire({ income: over.income ?? null }), family, calculations, rentMonthlyMinor: null,
    today: over.today ?? "2026-12-05" });
}

test("(а) год в режиме ст. 93 без расчёта: доход null с причиной; «доход ≤ 25 293 €» за 2025 — нет данных, не «выполнено»", () => {
  const profile = build();
  assert.deepEqual(profile.income.previous, { year: 2025, state: "complete", householdIncome: null, irpfBase: null, turnover: null,
    missing: "2025: особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет", foreignNotIncluded: false });
  assert.deepEqual(statuses(matchConditions([income("lte", "2529300", 2025), income("lte", "2529300", 2025, "irpf_base"),
    income("lte", "2529300", null)], profile)), [
    ["unknown", "доход семьи за 2025 год введите в анкете"],
    ["unknown", "база IRPF за 2025 год: 2025: особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет"],
    ["unknown", "не указан год дохода"],
  ]);
  // Today's year is an estimate: below the threshold to date is not «met» while the year goes on.
  assert.deepEqual(profile.income.current, { year: 2026, state: "estimate", householdIncome: { from: 2_000_000, to: 2_500_000, source: "ledger" },
    irpfBase: { from: 2_000_000, to: 2_500_000 }, turnover: { from: 3_000_000, to: 3_500_000 }, missing: null, foreignNotIncluded: false });
  assert.deepEqual(statuses(matchConditions([income("lte", "2529300", 2026), income("gte", "1500000", 2026, "turnover"),
    income("lte", "2529300", 2024)], profile)), [
    ["unknown", "доход семьи за 2026 год — оценка: год не завершён"],
    ["met", null],
    ["unknown", "доход за 2024 год: в профиле только 2025 и 2026"],
  ]);
});

test("(б) autónomo с июня текущего года: autonomo true, «с 2026», в 2025 — не autónomo и особый режим", () => {
  const profile = build();
  assert.deepEqual([profile.owner.autonomo, profile.owner.autonomoSince, profile.owner.irpfMethod, profile.owner.vatRegime, profile.owner.taxResidence],
    [true, 2026, "simplified", "general", "ES"]);
  assert.deepEqual(profile.owner.previousYear, { year: 2025, autonomo: false, regime: "article93", taxResidence: "ES" });
  assert.equal(JSON.stringify(profile).includes("2026-06-02"), false);
  // Before the start: not autónomo, no method; without an IRPF profile — unknown.
  assert.deepEqual([build({ today: "2026-05-30" }).owner.autonomo, build({ today: "2026-05-30" }).owner.irpfMethod], [false, null]);
  assert.deepEqual(matchConditions([{ ...income("lte", "1", null), fact: "autonomo", op: "eq", value: "yes" }], build({ startsOn: null }))
    .map(row => [row.status, row.missing]), [["unknown", "autónomo: профиль IRPF в «Налоговом планировании» не заведён"]]);
});

test("(в) общая подача выбрана для текущего года — в профиле общая за этот год", () => {
  assert.deepEqual(build().jointFiling, { year: 2026, available: true, selected: "joint" });
});

test("(г) доход прошлого года из анкеты 27 000 €: диапазон 25 000–30 000; «≤ 25 293» — пересекает порог, «≤ 35 000» — выполнено", () => {
  const profile = build({ income: { year: 2025, minor: "2700000" } });
  assert.deepEqual(profile.income.previous.householdIncome, { from: 2_500_000, to: 3_000_000, source: "owner" });
  assert.equal(JSON.stringify(profile).includes("2700000"), false);
  assert.deepEqual(statuses(matchConditions([income("lte", "2529300", 2025), income("lte", "3500000", 2025)], profile)), [
    ["unknown", "доход семьи: диапазон пересекает порог"],
    ["met", null],
  ]);
  // The owner's word for a year Ledger counts does not replace Ledger's figures.
  assert.equal(build({ income: { year: 2026, minor: "100000" } }).income.current.householdIncome?.source, "ledger");
});

test("(д) зарубежный доход есть и не включён: признак без сумм, условие по доходу — нет данных", () => {
  const profile = build({ annual2026: { ...annual2026, foreign: { state: "counted", included: false } } });
  assert.equal(profile.income.current.foreignNotIncluded, true);
  assert.deepEqual(statuses(matchConditions([income("gte", "1000000", 2026), income("gte", "1000000", 2026, "irpf_base")], profile)), [
    ["unknown", "зарубежный доход не учтён"],
    ["unknown", "зарубежный доход не учтён"],
  ]);
  const included = build({ annual2026: { ...annual2026, foreign: { state: "counted", included: true } } });
  assert.deepEqual(statuses(matchConditions([income("gte", "1000000", 2026)], included)), [["unknown", "доход семьи за 2026 год — оценка: год не завершён"]]);
});

test("(е) страж: без исходного расчёта ни одно поле профиля не равно диапазону от нуля", () => {
  const uncounted = (year: number) => radarYear({ year, annual: null, ownData: false, activityStartsOn: null });
  const empty = { status: "estimated" as const, baseMinor: "0", incomeMinor: "0", expensesMinor: "0", residence: { country: "ES" as const },
    filing: { available: false, selected: "individual" as const, individual: { baseMinor: "0" } }, foreign: { state: "off" as const } };
  const cases: RadarCalculations[] = [
    { activity: null, vatRegime: null, previous: uncounted(2025), current: uncounted(2026) },
    { activity: null, vatRegime: null, previous: radarYear({ year: 2025, annual: annual2025, ownData: false, activityStartsOn: null }),
      current: radarYear({ year: 2026, annual: { ...empty, status: "unsupported" }, ownData: true, activityStartsOn: null }) },
    // Estimated, but not of the year's own data; estimated, but before the activity began; abroad.
    { activity: null, vatRegime: null, previous: radarYear({ year: 2025, annual: empty, ownData: false, activityStartsOn: null }),
      current: radarYear({ year: 2026, annual: empty, ownData: true, activityStartsOn: "2027-01-01" }) },
    { activity: null, vatRegime: null, previous: radarYear({ year: 2027, annual: empty, ownData: false, activityStartsOn: null }),
      current: radarYear({ year: 2026, annual: { ...empty, status: "non_resident" }, ownData: true, activityStartsOn: null }) },
    // The year's own estimate with no operation at all (nothing earned, nothing spent): no figures, not 0–5 000 €.
    { activity: { startsOn: "2026-06-02", method: "simplified" }, vatRegime: null,
      previous: radarYear({ year: 2025, annual: annual2025, ownData: false, activityStartsOn: "2026-06-02" }),
      current: radarYear({ year: 2026, annual: empty, ownData: true, activityStartsOn: "2026-06-02" }) },
  ];
  const zeroRanges: string[] = [];
  const walk = (value: unknown, path: string) => {
    if (value && typeof value === "object") {
      const row = value as Record<string, unknown>;
      if (row.from === 0) zeroRanges.push(path);
      for (const [key, item] of Object.entries(row)) walk(item, `${path}.${key}`);
    }
  };
  for (const [index, calculations] of cases.entries()) {
    walk(agentProfile({ questionnaire: questionnaire(), family, calculations, rentMonthlyMinor: null, today: "2026-12-05" }), `case ${index}`);
  }
  assert.deepEqual(zeroRanges, []);
  assert.deepEqual(cases.flatMap(row => [row.previous.reason, row.current.reason]), [
    "2025: расчёт года не прочитан", "2026: расчёт года не прочитан",
    "2025: особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет", "2026: шкал IRPF года в Ledger нет, расчёта нет",
    "2025: особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет", "2026: деятельности autónomo не было, расчёта в Ledger нет",
    "2027: данных года в Ledger нет", "2026: не налоговый резидент Испании, расчёта в Ledger нет",
    "2025: особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет", "2026: операций года в Ledger нет",
  ]);
});
