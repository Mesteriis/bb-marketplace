// The profile by years on synthetic figures: a year Ledger does not count gives no income (never 0–5 000 €), the
// owner's word fills it, foreign income left out is no data, autónomo and joint filing are today's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { matchConditions } from "../../src/core/radar/match.ts";
import type { Condition } from "../../src/core/radar/opportunity.ts";
import { DatabaseSync } from "node:sqlite";
import type { FamilyStatus } from "../../src/core/irpf/family.ts";
import { radarCalculations } from "../../src/adapters/bb/radar/calculations.ts";
import { agentProfile, type RadarCalculations } from "../../src/core/radar/profile.ts";
import { radarYear, type AnnualFacts, type RadarYear } from "../../src/core/radar/years.ts";
import { profileGaps, profileLines } from "../../src/ui/radar/opportunity-model.ts";
import { questionnaire } from "./opportunity-fixture.ts";

const nb = "\u00a0";
const statuses = (rows: { status: string; missing: string | null }[]) => rows.map(row => [row.status, row.missing]);
const income = (op: "lte" | "gte", value: string, incomeYear: number | null, fact: Condition["fact"] = "household_income"): Condition =>
  ({ text: `${fact} ${op} ${value}`, fact, op, value, who: null, members: null, region: null, incomeYear });

/** «IRPF»'s view of 2025 as Ledger gives it for a year of the art. 93 regime: no scales, empty figures. */
const annual2025: AnnualFacts = { status: "unsupported", baseMinor: "0", incomeMinor: "0", expensesMinor: "0", residence: { country: "ES" },
  filing: { available: false, selected: "individual", individual: { baseMinor: "0" } }, foreign: { state: "off" } };
/** 2026 counted to date: own base 23 456,78 €, turnover 31 234,56 €, joint chosen (base 20 056,78 €). */
const annual2026: AnnualFacts = { status: "estimated", baseMinor: "2005678", incomeMinor: "3123456", expensesMinor: "778900", residence: { country: "ES" },
  filing: { available: true, selected: "joint", individual: { baseMinor: "2345678" } }, foreign: { state: "off" } };
const family: FamilyStatus = { marriedOn: "2024-04-20", spouseResident: true, spouseIncomeMinor: "0", children: [] };

function build(over: { annual2026?: AnnualFacts; startsOn?: string | null; income?: { year: number; minor: string } | null; today?: string } = {}) {
  const startsOn = over.startsOn === undefined ? "2026-06-02" : over.startsOn;
  const calculations: RadarCalculations = {
    activity: startsOn === null ? null : { startsOn, method: "simplified", endsBefore: null }, vatRegime: "general",
    previous: radarYear({ year: 2025, annual: annual2025, ownData: false, activity: startsOn === null ? null : { startsOn, endsBefore: null } }),
    current: radarYear({ year: 2026, annual: over.annual2026 ?? annual2026, ownData: true, activity: startsOn === null ? null : { startsOn, endsBefore: null } }),
  };
  return agentProfile({ questionnaire: questionnaire({ income: over.income ?? null }), family, calculations, rentMonthlyMinor: null,
    today: over.today ?? "2026-12-05" });
}

test("(а) год в режиме ст. 93 без расчёта: доход null с причиной; «доход ≤ 25 293 €» за 2025 — нет данных, не «выполнено»", () => {
  const profile = build();
  assert.deepEqual(profile.income.previous, { year: 2025, state: "complete", householdIncome: null, irpfBase: null, turnover: null,
    missing: "2025: особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет", foreign: "none", ownerFigure: null, discrepancy: false });
  assert.deepEqual(statuses(matchConditions([income("lte", "2529300", 2025), income("lte", "2529300", 2025, "irpf_base"),
    income("lte", "2529300", null)], profile)), [
    ["unknown", "доход семьи за 2025 год введите в анкете"],
    ["unknown", "база IRPF за 2025 год: 2025: особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет"],
    ["unknown", "не указан год дохода"],
  ]);
  // Today's year is an estimate: below the threshold to date is not «met» while the year goes on.
  assert.deepEqual(profile.income.current, { year: 2026, state: "estimate", householdIncome: { from: 2_000_000, to: 2_500_000, source: "ledger" },
    irpfBase: { from: 2_000_000, to: 2_500_000 }, turnover: { from: 3_000_000, to: 3_500_000 }, missing: null, foreign: "none", ownerFigure: null, discrepancy: false });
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
  const russia = { state: "counted" as const, complete: true, workNetMinor: "1800000", baseWithMinor: "3805678" };
  const profile = build({ annual2026: { ...annual2026, foreign: { ...russia, included: false } } });
  assert.equal(profile.income.current.foreign, "excluded");
  assert.equal(JSON.stringify(profile).includes("1800000"), false);
  assert.deepEqual(statuses(matchConditions([income("gte", "1000000", 2026), income("gte", "1000000", 2026, "irpf_base")], profile)), [
    ["unknown", "зарубежный доход не учтён"],
    ["unknown", "зарубежный доход не учтён"],
  ]);
  const included = build({ annual2026: { ...annual2026, foreign: { ...russia, included: true } } });
  assert.deepEqual(statuses(matchConditions([income("gte", "1000000", 2026)], included)), [["unknown", "доход семьи за 2026 год — оценка: год не завершён"]]);
});

test("(е) страж: без исходного расчёта ни одно поле профиля не равно диапазону от нуля", () => {
  const uncounted = (year: number) => radarYear({ year, annual: null, ownData: false, activity: null });
  const empty = { status: "estimated" as const, baseMinor: "0", incomeMinor: "0", expensesMinor: "0", residence: { country: "ES" as const },
    filing: { available: false, selected: "individual" as const, individual: { baseMinor: "0" } }, foreign: { state: "off" as const } };
  const cases: RadarCalculations[] = [
    { activity: null, vatRegime: null, previous: uncounted(2025), current: uncounted(2026) },
    { activity: null, vatRegime: null, previous: radarYear({ year: 2025, annual: annual2025, ownData: false, activity: null }),
      current: radarYear({ year: 2026, annual: { ...empty, status: "unsupported" }, ownData: true, activity: null }) },
    // Estimated, but not of the year's own data; estimated, but before the activity began; abroad.
    { activity: null, vatRegime: null, previous: radarYear({ year: 2025, annual: empty, ownData: false, activity: null }),
      current: radarYear({ year: 2026, annual: empty, ownData: true, activity: { startsOn: "2027-01-01", endsBefore: null } }) },
    { activity: null, vatRegime: null, previous: radarYear({ year: 2027, annual: empty, ownData: false, activity: null }),
      current: radarYear({ year: 2026, annual: { ...empty, status: "non_resident" }, ownData: true, activity: null }) },
    // The year's own estimate with no operation at all (nothing earned, nothing spent): no figures, not 0–5 000 €.
    { activity: { startsOn: "2026-06-02", method: "simplified", endsBefore: null }, vatRegime: null,
      previous: radarYear({ year: 2025, annual: annual2025, ownData: false, activity: { startsOn: "2026-06-02", endsBefore: null } }),
      current: radarYear({ year: 2026, annual: empty, ownData: true, activity: { startsOn: "2026-06-02", endsBefore: null } }) },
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

/** A counted year built directly (a synthetic ordinary year, complete on 05.12.2026). */
const counted = (figures: Partial<NonNullable<RadarYear["figures"]>> = {}): RadarYear => ({ year: 2025, article93: false, taxResidence: "ES",
  jointFiling: { available: true, selected: "individual" }, reason: null,
  figures: { baseMinor: "3100000", ownBaseMinor: "3100000", activityIncomeMinor: "4000000", foreign: "none", ...figures } });
const withYears = (previous: RadarYear, over: { family?: typeof family | null; income?: { year: number; minor: string } | null } = {}) =>
  agentProfile({ questionnaire: questionnaire({ income: over.income ?? null }), family: over.family === undefined ? family : over.family,
    rentMonthlyMinor: null, today: "2026-12-05",
    calculations: { activity: null, vatRegime: null, previous, current: radarYear({ year: 2026, annual: null, ownData: false, activity: null }) } });

test("доход из России включён: в доходе семьи и базе; база 27 000, с Россией 45 000 → 45 000–50 000; «≤ 30 000 за 2026» — не выполнено", () => {
  const annual: AnnualFacts = { ...annual2026, baseMinor: "2700000", filing: { available: false, selected: "individual", individual: { baseMinor: "2700000" } },
    foreign: { state: "counted", included: true, complete: true, workNetMinor: "1800000", baseWithMinor: "4500000" } };
  const profile = build({ annual2026: annual });
  assert.deepEqual([profile.income.current.householdIncome, profile.income.current.irpfBase, profile.income.current.foreign],
    [{ from: 4_500_000, to: 5_000_000, source: "ledger" }, { from: 4_500_000, to: 5_000_000 }, "included"]);
  assert.deepEqual(statuses(matchConditions([income("lte", "3000000", 2026), income("lte", "3000000", 2026, "irpf_base")], profile)),
    [["unmet", null], ["unmet", null]]);
});

test("кнопка «Учитывать в расчётах» включена, цифры России не введены → «зарубежный доход не учтён», условия по доходу — нет данных", () => {
  const profile = build({ annual2026: { ...annual2026, foreign: { state: "missing" } } });
  assert.equal(profile.income.current.foreign, "missing");
  assert.deepEqual(statuses(matchConditions([income("lte", "3000000", 2026), income("gte", "1000000", 2026, "irpf_base"),
    income("gte", "1000000", 2026, "turnover")], profile)), [
    ["unknown", "зарубежный доход не учтён"], ["unknown", "зарубежный доход не учтён"], ["met", null]]);
});

test("страж: «выполнено» по доходу — только если известны все составляющие дохода года; иначе «нет данных» с названием недостающего", () => {
  const rows: string[] = [];
  for (const foreign of ["none", "included", "incomplete", "excluded", "missing"] as const) {
    for (const known of [true, false]) {
      for (const disagree of [false, true]) {
        const profile = withYears(counted({ foreign }), { family: known ? family : null,
          income: disagree ? { year: 2025, minor: "9000000" } : { year: 2025, minor: "3200000" } });
        const [household, base] = matchConditions([income("lte", "900000000", 2025), income("lte", "900000000", 2025, "irpf_base")], profile);
        rows.push(`${foreign} ${known ? "семья" : "—"} ${disagree ? "расхождение" : "совпадает"}: ${household.status} ${household.missing ?? ""} | ${base.status} ${base.missing ?? ""}`);
      }
    }
  }
  assert.deepEqual(rows, [
    "none семья совпадает: met  | met ",
    "none семья расхождение: unknown расхождение анкеты и расчёта | unknown расхождение анкеты и расчёта",
    "none — совпадает: unknown доход супруга(и) неизвестен: анкета семьи в «IRPF» | met ",
    "none — расхождение: unknown расхождение анкеты и расчёта | unknown расхождение анкеты и расчёта",
    "included семья совпадает: met  | met ",
    "included семья расхождение: unknown расхождение анкеты и расчёта | unknown расхождение анкеты и расчёта",
    "included — совпадает: unknown доход супруга(и) неизвестен: анкета семьи в «IRPF» | met ",
    "included — расхождение: unknown расхождение анкеты и расчёта | unknown расхождение анкеты и расчёта",
    ...["incomplete", "excluded", "missing"].flatMap(foreign => {
      const text = foreign === "incomplete" ? "зарубежный доход учтён не полностью" : "зарубежный доход не учтён";
      return ["семья совпадает", "семья расхождение", "— совпадает", "— расхождение"].map(rest => `${foreign} ${rest}: unknown ${text} | unknown ${text}`);
    }),
  ]);
});

test("доход в анкете за год, который Ledger считает: расчёт главнее, обе цифры видны; 90 000 против 30–35 тыс. → нет данных: расхождение", () => {
  const profile = withYears(counted(), { income: { year: 2025, minor: "9000000" } });
  assert.deepEqual([profile.income.previous.householdIncome, profile.income.previous.ownerFigure, profile.income.previous.discrepancy],
    [{ from: 3_000_000, to: 3_500_000, source: "ledger" }, { from: 9_000_000, to: 9_500_000 }, true]);
  assert.deepEqual(statuses(matchConditions([income("gte", "1000000", 2025)], profile)), [["unknown", "расхождение анкеты и расчёта"]]);
  assert.equal(profileLines(profile)[2].text, `семья 30${nb}000–35${nb}000${nb}€, база IRPF 30${nb}000–35${nb}000${nb}€, оборот 40${nb}000–45${nb}000${nb}€, `
    + `в анкете указано 90${nb}000–95${nb}000${nb}€, Ledger считает 30${nb}000–35${nb}000${nb}€ — используется расчёт Ledger (расхождение больше 5 000 €: условия по доходу — нет данных)`);
  // Within one range: shown, no disagreement, Ledger's figure decides.
  const close = withYears(counted(), { income: { year: 2025, minor: "3500000" } });
  assert.deepEqual([close.income.previous.discrepancy, statuses(matchConditions([income("gte", "1000000", 2025)], close))], [false, [["met", null]]]);
});

test("прекращение деятельности: autonomo false, «прекращена в 2026»; год после прекращения — без расчёта", () => {
  const profile = agentProfile({ questionnaire: questionnaire(), family, rentMonthlyMinor: null, today: "2026-12-05",
    calculations: { activity: { startsOn: "2022-03-01", method: "simplified", endsBefore: "2026-09-01" }, vatRegime: null, previous: counted(),
      current: radarYear({ year: 2026, annual: annual2026, ownData: true, activity: { startsOn: "2022-03-01", endsBefore: "2026-09-01" } }) } });
  assert.deepEqual([profile.owner.autonomo, profile.owner.autonomoSince, profile.owner.autonomoEndedIn, profile.owner.irpfMethod, profile.owner.previousYear],
    [false, null, 2026, null, { year: 2025, autonomo: true, regime: "ordinary", taxResidence: "ES" }]);
  assert.equal(profileLines(profile)[5].text.startsWith("не autónomo: деятельность прекращена в 2026"), true);
  assert.equal(radarYear({ year: 2026, annual: annual2026, ownData: true, activity: { startsOn: "2022-03-01", endsBefore: "2026-01-01" } }).reason,
    "2026: деятельность autónomo прекращена до этого года, расчёта в Ledger нет");
});

test("отрицательная база — диапазон «ниже 0», без отрицательных чисел; «≤ порог» — выполнено только при известных составляющих", () => {
  const loss = withYears(counted({ baseMinor: "-250000", ownBaseMinor: "-250000" }), { family: { ...family, marriedOn: null } });
  assert.deepEqual([loss.income.previous.householdIncome, loss.income.previous.irpfBase], [{ from: null, to: 0, source: "ledger" }, { from: null, to: 0 }]);
  assert.equal(/-\d/u.test(JSON.stringify(loss)), false);
  assert.equal(profileLines(loss)[2].text.startsWith(`семья ниже 0${nb}€`), true);
  assert.deepEqual(statuses(matchConditions([income("lte", "1000000", 2025), income("gte", "1", 2025)], loss)), [["met", null], ["unmet", null]]);
  const unknownFamily = withYears(counted({ baseMinor: "-250000", ownBaseMinor: "-250000" }), { family: null });
  assert.deepEqual(statuses(matchConditions([income("lte", "1000000", 2025)], unknownFamily)), [["unknown", "доход супруга(и) неизвестен: анкета семьи в «IRPF»"]]);
});

test("«IRPF» завис: через тайм-аут год — «расчёт года не ответил», профиль собран, пробел виден перед поиском", async () => {
  const read = radarCalculations({ db: new DatabaseSync(":memory:") as never, today: () => "2026-12-05", timeoutMs: 20,
    annual: year => year === 2025 ? new Promise(() => undefined) : Promise.resolve({ ...annual2026, notes: [] } as never) });
  const calculations = await read();
  assert.deepEqual([calculations.previous.reason, calculations.current.reason], ["2025: расчёт года не ответил", null]);
  const profile = agentProfile({ questionnaire: questionnaire(), family, rentMonthlyMinor: null, today: "2026-12-05", calculations });
  assert.deepEqual(profileGaps(profile), ["расчёт 2025 года (не ответил)", "доход семьи за 2025 год"]);
});

test("анкета и расчёт Ledger по разные стороны порога — нет данных при любом расхождении; по одну сторону — решает", () => {
  const opposite = withYears(counted({ ownBaseMinor: "2400000" }), { income: { year: 2025, minor: "2800000" } });
  assert.equal(opposite.income.previous.discrepancy, false);
  assert.deepEqual(statuses(matchConditions([income("lte", "2529300", 2025)], opposite)),
    [["unknown", "анкета и расчёт Ledger расходятся относительно порога"]]);
  const same = withYears(counted({ ownBaseMinor: "2400000" }), { income: { year: 2025, minor: "2200000" } });
  assert.deepEqual(statuses(matchConditions([income("lte", "2529300", 2025), income("gte", "3000000", 2025)], same)),
    [["met", null], ["unmet", null]]);
});
