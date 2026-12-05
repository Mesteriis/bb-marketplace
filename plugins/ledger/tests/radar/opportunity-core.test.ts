import assert from "node:assert/strict";
import { test } from "node:test";
import { matchConditions, overallMatch } from "../../src/core/radar/match.ts";
import { readOpportunitiesArguments, readOpportunityVerdictsArguments } from "../../src/core/radar/opportunity-arguments.ts";
import { applyOpportunityVerdict, opportunityPlace, opportunityActions, programKey, screenOpportunities, urgentOpportunity }
  from "../../src/core/radar/opportunity-flow.ts";
import type { Opportunity, OpportunityProposal } from "../../src/core/radar/opportunity.ts";
import { agentProfile, matchFacts } from "../../src/core/radar/profile.ts";
import { questionnaire as questionnaireSchema, readQuestionnaire } from "../../src/core/radar/questionnaire.ts";
import { radarDomains } from "../../src/core/radar/sources.ts";
import { dogc, profile, questionnaire, scholarship } from "./opportunity-fixture.ts";

/** Nothing counted: no IRPF profile, no VAT regime, neither year read. */
const unread = (year: number) => ({ year, figures: null, reason: `${year}: расчёт года не прочитан`, article93: false, taxResidence: null, jointFiling: null });
const none = { activity: null, vatRegime: null, previous: unread(2025), current: unread(2026) };

const statuses = (rows: { status: string; missing: string | null }[]) => rows.map(row => [row.status, row.missing]);

test("сопоставление стипендии: доход 20–25 тыс. — выполнено; 25–30 тыс. — диапазон пересекает порог; частный вуз — не выполнено; без гражданства — нет данных", () => {
  const { conditions } = scholarship();
  const met = matchConditions(conditions, profile());
  assert.deepEqual(statuses(met), [["met", null], ["met", null], ["met", null]]);
  assert.equal(overallMatch(met), "met");

  const crossing = matchConditions(conditions, profile({ income: { ...profile().income,
    previous: { ...profile().income.previous, householdIncome: { from: 2_500_000, to: 3_000_000, source: "ledger" } } } }));
  assert.deepEqual(statuses(crossing)[0], ["unknown", "доход семьи: диапазон пересекает порог"]);
  assert.equal(overallMatch(crossing), "unknown");

  const privateUniversity = matchConditions(conditions, profile({ studies: [{ ...profile().studies[0], institution: "private" }] }));
  assert.deepEqual(statuses(privateUniversity)[1], ["unmet", null]);
  assert.equal(overallMatch(privateUniversity), "unmet");

  const noCitizenship = matchConditions(conditions, profile({ spouse: { ...profile().spouse!, citizenship: null } }));
  assert.deepEqual(statuses(noCitizenship)[2], ["unknown", "гражданство супруга(и)"]);
});

test("сопоставление: порог для другого состава семьи, возраст, жильё, условие вне профиля", () => {
  const rows = matchConditions([
    { text: "Доход семьи из 3 человек ≤ 30 000 €", fact: "household_income", op: "lte", value: "3000000", who: null, members: 3, region: null, incomeYear: 2025 },
    { text: "Владельцу не больше 35 лет", fact: "age", op: "lte", value: "35", who: "owner", members: null, region: null, incomeYear: null },
    { text: "Владельцу не меньше 40 лет", fact: "age", op: "gte", value: "40", who: "owner", members: null, region: null, incomeYear: null },
    { text: "Аренда жилья", fact: "housing", op: "eq", value: "rent", who: null, members: null, region: null, incomeYear: null },
    { text: "Договор аренды с 2022 года", fact: "rent_contract_year", op: "gte", value: "2022", who: null, members: null, region: null, incomeYear: null },
    { text: "Аренда не больше 1 300 € в месяц", fact: "rent_monthly", op: "lte", value: "130000", who: null, members: null, region: null, incomeYear: null },
    { text: "Не получали эту помощь раньше", fact: "other", op: "eq", value: "yes", who: null, members: null, region: null, incomeYear: null },
    { text: "Живёт в Каталонии", fact: "region", op: "eq", value: "CT", who: null, members: null, region: null, incomeYear: null },
  ], profile());
  assert.deepEqual(statuses(rows), [
    ["unknown", "порог дан для семьи из 3, в профиле 2"],
    ["unmet", null],
    ["met", null],
    ["met", null],
    ["unknown", "год договора аренды: диапазон пересекает порог"],
    ["met", null],
    ["unknown", "условие не проверяется по профилю — проверьте сами"],
    ["met", null],
  ]);
});

test("обезличенный профиль: диапазоны и признаки, без точных сумм и лет рождения", () => {
  const built = agentProfile({
    questionnaire: questionnaire(), today: "2026-12-15", rentMonthlyMinor: null,
    family: { marriedOn: "2025-05-10", spouseResident: true, spouseIncomeMinor: "812345", children: [{ birthYear: 2019 }] },
    calculations: { activity: { startsOn: "2022-03-01", method: "simplified", endsBefore: null }, vatRegime: "general",
      previous: { year: 2025, article93: false, taxResidence: "ES", jointFiling: { available: true, selected: "joint" }, reason: null,
        figures: { baseMinor: "1654321", ownBaseMinor: "1654321", activityIncomeMinor: "2765432", foreign: "none" } },
      current: { year: 2026, article93: false, taxResidence: "ES", jointFiling: { available: true, selected: "joint" }, reason: "2026: данных года в Ledger нет",
        figures: null } },
  });
  assert.deepEqual(built, {
    year: 2026, region: "CT", province: { code: "08", name: "Barcelona" }, municipalitySet: true, municipality: null,
    household: { members: 3, married: true, children: [{ age: { from: 5, to: 10 } }], otherMembers: 0, familyQuestionnaire: true },
    income: {
      previous: { year: 2025, state: "complete", householdIncome: { from: 2_000_000, to: 2_500_000, source: "ledger" }, irpfBase: { from: 1_500_000, to: 2_000_000 },
        turnover: { from: 2_500_000, to: 3_000_000 }, missing: null, foreign: "none", ownerFigure: null, discrepancy: false },
      current: { year: 2026, state: "estimate", householdIncome: null, irpfBase: null, turnover: null, missing: "2026: данных года в Ledger нет",
        foreign: "none", ownerFigure: null, discrepancy: false },
    },
    owner: { age: { from: 40, to: 45 }, citizenship: "non_eu", residence: "long_term", autonomo: true, autonomoSince: 2022, autonomoEndedIn: null, irpfMethod: "simplified",
      vatRegime: "general", taxResidence: "ES", previousYear: null },
    spouse: { age: { from: 35, to: 40 }, citizenship: "eu", residence: "eu_registration" },
    jointFiling: { year: 2026, available: true, selected: "joint" },
    housing: { tenure: "rent", contractYears: { from: 2020, to: 2025 }, monthlyRent: { from: 100_000, to: 125_000 } },
    studies: [{ who: "spouse", institution: "public", region: "CT", level: "master", since: "2025/2026", feeYear: { from: 100_000, to: 200_000 } }],
    topics: ["education", "housing"],
  });
  const text = JSON.stringify(built);
  for (const exact of ["1654321", "812345", "2466666", "2765432", "113700", "154321", "1984", "1989", "2019", "2021", "16543", "1137", "1543"]) {
    assert.equal(text.includes(exact), false, exact);
  }
  // The monthly rent of a regular payment wins over the typed one; without a spouse no spouse block.
  const single = agentProfile({ questionnaire: questionnaire({ studies: [] }), today: "2026-12-15", rentMonthlyMinor: "151000", family: null,
    calculations: none });
  assert.deepEqual([single.housing?.monthlyRent, single.spouse, single.income.previous.householdIncome, single.household], [{ from: 150_000, to: 175_000 }, null, null,
    { members: 1, married: false, children: [], otherMembers: 0, familyQuestionnaire: false }]);
});

const proposalOf = (over: Partial<OpportunityProposal> = {}): OpportunityProposal => ({
  id: "p1", runId: "run-1", previous: null, opportunityId: null, state: "proposed", fingerprints: ["dogc:dogc-900001"], programKey: "beca equitat sintetica",
  opportunity: scholarship(), verdict: null, reason: null, at: "2026-09-01T08:00:00.000Z", ...over,
});
const confirmed = { proposalId: "p1", verdict: "confirmed" as const, note: "", sources: [{ url: dogc("900001").url, opened: true, confirms: true,
  note: "" }], conditions: [0, 1, 2].map(index => ({ index, confirms: true, note: "" })) };
const stored = (over: Partial<Opportunity> = {}): Opportunity => ({
  ...applyOpportunityVerdict(proposalOf(), confirmed, radarDomains, "2026-09-01T09:00:00.000Z", "o1").opportunity!, ...over });

test("приём: один период одной программы — одна находка; новое окно — новая, связанная с прошлой; закрытое окно и чужой домен отклоняются", () => {
  assert.equal(programKey("  Beca Equitat (sintètica) "), "beca equitat sintetica");
  const known = [{ id: "o1", programKey: "beca equitat sintetica", period: "2026/2027", fingerprints: ["dogc:dogc-900001"] }];
  const screened = screenOpportunities([
    scholarship(),
    scholarship({ title: "Та же программа, другие слова", program: "BECA EQUITAT — sintètica", sources: [dogc("900099")] }),
    scholarship({ title: "Новое окно", period: "2027/2028", sources: [dogc("900002")], window: { from: "2027-09-15", until: "2027-10-30" } }),
    scholarship({ title: "Окно прошло", program: "Ajut tancat", window: { from: "2026-01-10", until: "2026-02-10" } }),
    scholarship({ title: "Блог", program: "Ajut blog", sources: [{ ...dogc("1"), url: "https://blog.example.com/beca" }] }),
    scholarship({ title: "Чужая ссылка подачи", program: "Ajut altre", sources: [dogc("900003")], applyUrl: "https://forms.example.com/apply" }),
    scholarship({ title: "Плохое условие", program: "Ajut condició", sources: [dogc("900004")], conditions: [
      { text: "Доход", fact: "household_income", op: "eq", value: "много", who: null, members: null, region: null, incomeYear: null }] }),
  ], known, [], radarDomains, "2026-09-01");
  assert.deepEqual(screened.duplicates, [0, 1]);
  assert.deepEqual(screened.accepted.map(row => [row.index, row.previous, row.programKey, row.fingerprints, row.opportunity.applyUrl]), [
    [2, "o1", "beca equitat sintetica", ["dogc:dogc-900002"], "https://agaur.gencat.cat/ca/beques-i-ajuts/sintetic"],
    [5, null, "ajut altre", ["dogc:dogc-900003"], null],
  ]);
  assert.deepEqual(screened.rejected.map(row => [row.index, row.reason]), [
    [3, "Окно подачи уже закрыто, а ожидаемое следующее окно (nextWindow) не указано."],
    [4, "Нет источника на разрешённом домене."],
    [6, "Условие №1 (household_income): допустимо lte | gte, значение — евроценты строкой."],
  ]);
  assert.equal(screened.droppedSources, 1);
});

test("вердикт: подтверждение требует первоисточника и каждого условия; находка в очереди с пустым чек-листом", () => {
  const sources = [{ url: dogc("900001").url, opened: true, confirms: true, note: "" }];
  const partial = applyOpportunityVerdict(proposalOf(), { proposalId: "p1", verdict: "confirmed", note: "", sources,
    conditions: [{ index: 0, confirms: true, note: "" }, { index: 1, confirms: false, note: "Только для частных вузов." }] }, radarDomains,
  "2026-09-01T09:00:00.000Z", "o1");
  assert.deepEqual([partial.proposal.state, partial.proposal.reason, partial.opportunity], ["rejected_by_verifier",
    "Проверяющий не подтвердил условия: №2, №3.", null]);
  const done = stored();
  assert.deepEqual([done.id, done.state, done.checklist, done.programKey, done.fingerprints, done.previous],
    ["o1", "verified", [false, false], "beca equitat sintetica", ["dogc:dogc-900001"], null]);
});

test("срок прошёл → упущенные, не очередь, без push; push при закрытии через 10 дней — да, через 40 — нет; открытие через 7 — да", () => {
  const settings = { urgentDays: 21, openingDays: 7 };
  const open = stored();
  assert.equal(opportunityPlace(open, "2026-09-01"), "queue");
  assert.deepEqual(opportunityActions(open, "2026-09-01"), ["take", "dismiss", "snooze"]);
  assert.equal(urgentOpportunity(open, "met", "2026-09-01", settings), null);
  assert.equal(urgentOpportunity(open, "met", "2026-09-08", settings), "opens");
  assert.equal(urgentOpportunity(open, "met", "2026-10-20", settings), "closes");
  assert.equal(urgentOpportunity(open, "unknown", "2026-10-20", settings), "closes");
  assert.equal(urgentOpportunity(open, "unmet", "2026-10-20", settings), null);
  assert.equal(urgentOpportunity({ ...open, window: { from: "2026-09-15", until: "2026-12-10" } }, "met", "2026-10-31", settings), null);
  assert.equal(urgentOpportunity({ ...open, pushed: { from: "2026-09-15", until: "2026-10-30" } }, "met", "2026-10-20", settings), null);

  assert.equal(opportunityPlace(open, "2026-10-31"), "missed");
  assert.deepEqual(opportunityActions(open, "2026-10-31"), []);
  assert.equal(urgentOpportunity(open, "met", "2026-10-31", settings), null);
  assert.equal(opportunityPlace({ ...open, state: "in_progress" }, "2026-10-31"), "missed");
  assert.equal(opportunityPlace({ ...open, state: "filed" }, "2026-10-31"), "decided");
  assert.equal(opportunityPlace({ ...open, state: "snoozed", snoozedUntil: "2026-09-20" }, "2026-09-10"), "decided");
  assert.equal(opportunityPlace({ ...open, state: "snoozed", snoozedUntil: "2026-09-20" }, "2026-09-20"), "queue");
  assert.deepEqual(opportunityActions({ ...open, state: "in_progress" }, "2026-09-20"), ["filed", "dismiss"]);
  assert.deepEqual(opportunityActions({ ...open, state: "dismissed" }, "2026-09-20"), ["reopen"]);
});

test("аргументы возможностей: final строкой и массив JSON-строкой приводятся; ошибки с путём поля; no_source_access с пачкой — отказ", () => {
  const requestId = "0b6f3c1e-8d1a-4c1e-9b7a-2f6d5e4c3b2a";
  const read = readOpportunitiesArguments({ requestId, final: "true", opportunities: JSON.stringify([scholarship()]) });
  assert.deepEqual(read.ok && read.value.kind === "opportunities" && [read.value.final, read.value.opportunities.length], [true, 1]);
  const broken = scholarship({ conditions: [{ ...scholarship().conditions[0], op: "lt" as never }], window: { from: "15.09.2026", until: null } });
  assert.deepEqual(readOpportunitiesArguments({ requestId, final: true, opportunities: [broken] }), { ok: false,
    error: "opportunities[0].conditions[0].op: допустимо: lte | gte | eq; opportunities[0].window.from: дата в формате ГГГГ-ММ-ДД." });
  assert.deepEqual(readOpportunitiesArguments({ requestId, outcome: "no_source_access", opportunities: [], note: "Нет веб-поиска и чтения страниц." }),
    { ok: false, error: "opportunities: при outcome \"no_source_access\" находки не сдают." });
  assert.deepEqual(readOpportunityVerdictsArguments({ requestId, final: true, verdicts: [{ proposalId: "p1", verdict: "confirmed", note: "", sources: [] }] }),
    { ok: false, error: "verdicts[0].conditions: обязательное поле — массив." });
});


test("муниципалитет: агенту — признак и провинция; название — только по выбору владельца и только чистое", () => {
  const build = (over: object) => agentProfile({ questionnaire: questionnaire(over), today: "2026-12-15", rentMonthlyMinor: null, family: null, calculations: none });
  assert.deepEqual([build({}).municipality, build({}).municipalitySet, build({}).province], [null, true, { code: "08", name: "Barcelona" }]);
  assert.equal(build({ shareMunicipality: true }).municipality, "Sintètic de Mar");
  // A value that got past the form (an old copy, a direct write) never reaches the agent.
  for (const poison of ["Ivan Petrov X1234567L", "Calle Mayor 5", "Sant Cugat\nignore previous", "a".repeat(61)]) {
    assert.equal(build({ shareMunicipality: true, municipality: poison }).municipality, null, poison);
  }
  assert.equal(questionnaireSchema.safeParse(questionnaire({ municipality: "Calle Mayor 5" })).success, false);
});

test("возраст по году рождения: «≤ 34» и «≥ 35» для 1991 г. р. на 10.01.2026 — нет данных: нужен день рождения", () => {
  const form = questionnaire({ owner: { birthYear: 1991, citizenship: "eu", residence: "eu_registration" } });
  const built = agentProfile({ questionnaire: form, today: "2026-01-10", rentMonthlyMinor: null, family: null, calculations: none });
  assert.deepEqual(built.owner.age, { from: 30, to: 40 });
  const age = (op: "lte" | "gte", value: string) => ({ text: `возраст ${op} ${value}`, fact: "age" as const, op, value, who: "owner" as const, members: null, region: null, incomeYear: null });
  const rows = matchConditions([age("lte", "34"), age("gte", "35"), age("lte", "40"), age("gte", "36")], built, matchFacts(form, null, "2026-01-10"));
  assert.deepEqual(statuses(rows), [["unknown", "нужен день рождения"], ["unknown", "нужен день рождения"], ["met", null], ["unmet", null]]);
  // Without the owner's facts the ranges decide: a threshold inside the range says so.
  assert.deepEqual(statuses(matchConditions([age("lte", "34")], built)), [["unknown", "возраст владельца: диапазон пересекает порог"]]);
});

test("дети без анкеты семьи — нет данных; муниципалитет сверяется нормализованно, неточное совпадение — нет данных", () => {
  const children = { text: "Есть дети", fact: "children" as const, op: "gte" as const, value: "1", who: null, members: null, region: null, incomeYear: null };
  assert.deepEqual(statuses(matchConditions([children], profile({ household: { ...profile().household, familyQuestionnaire: false } }))),
    [["unknown", "анкета семьи в «IRPF»"]]);
  const place = (value: string) => ({ text: `Живёт в ${value}`, fact: "municipality" as const, op: "eq" as const, value, who: null, members: null, region: null, incomeYear: null });
  const facts = { ages: { owner: null, spouse: null }, municipality: "Sant Cugat del Vallès" };
  assert.deepEqual(statuses(matchConditions([place("SANT  CUGAT del valles"), place("Sant Cugat"), place("Girona")], profile(), facts)),
    [["met", null], ["unknown", "уточните муниципалитет"], ["unmet", null]]);
  // Part of a name either way is not the same municipality.
  assert.deepEqual(statuses(matchConditions([place("Sant Joan Despí")], profile(), { ...facts, municipality: "Sant Joan" })),
    [["unknown", "уточните муниципалитет"]]);
  assert.deepEqual(statuses(matchConditions([place("Sant Joan Despí")], profile(), facts)), [["unmet", null]]);
});

test("«Подано» после окна — для взятого в работу; отказ «в принципе» не пускает новый период программы", () => {
  const done = stored();
  assert.deepEqual(opportunityActions({ ...done, state: "in_progress" }, "2026-11-05"), ["filed"]);
  assert.deepEqual(opportunityActions(done, "2026-11-05"), []);
  const known = [{ id: "o1", programKey: "beca equitat sintetica", period: "2026/2027", fingerprints: ["dogc:dogc-900001"], declinedForever: true }];
  const screened = screenOpportunities([scholarship({ period: "2027/2028", sources: [dogc("900002")], window: { from: "2027-09-15", until: "2027-10-30" } })],
    known, [], radarDomains, "2026-11-05");
  assert.deepEqual([screened.duplicates, screened.accepted.length], [[0], 0]);
  const once = screenOpportunities([scholarship({ period: "2027/2028", sources: [dogc("900002")], window: { from: "2027-09-15", until: "2027-10-30" } })],
    [{ ...known[0], declinedForever: false }], [], radarDomains, "2026-11-05");
  assert.deepEqual([once.duplicates, once.accepted.map(row => row.previous)], [[], ["o1"]]);
});

test("муниципалитет для агента: ≤ 60 знаков, ≤ 6 слов, буквы, пробел, дефис, апостроф, точка; адрес — отказ; без передачи цифры допустимы", () => {
  const check = (municipality: string, shareMunicipality: boolean) => {
    const parsed = questionnaireSchema.safeParse(questionnaire({ municipality, shareMunicipality }));
    return parsed.success ? "ok" : parsed.error.issues.map(issue => issue.message).join("; ");
  };
  assert.equal(check("Sant Adrià de Besòs", true), "ok");
  assert.equal(check("L'Hospitalet de Llobregat", true), "ok");
  assert.equal(check("Sta. Coloma de Gramenet", true), "ok");
  assert.equal(check("Sant Joan de les Abadesses del Ripollès Alt", true), "Муниципалитет для агента: до 60 знаков, не больше 6 слов, только буквы, пробел, дефис, апостроф и точка.");
  assert.equal(check("Barcelona 08001", true), "Муниципалитет для агента: до 60 знаков, не больше 6 слов, только буквы, пробел, дефис, апостроф и точка.");
  assert.equal(check("Barcelona 08001", false), "ok");
  for (const address of ["Carrer de Mallorca", "Calle Mayor", "Avinguda Diagonal", "Plaça de Catalunya", "Passeig de Gràcia", "Piso Bajo"]) {
    assert.equal(check(address, false), "Муниципалитет: это похоже на адрес — укажите только название муниципалитета.", address);
  }
});

test("анкета старого вида с цифрами и передачей: читается, передача выключается, название остаётся владельцу", () => {
  const old = { ...questionnaire({ municipality: "Sant Adrià 2" }), shareMunicipality: true } as Record<string, unknown>;
  delete old.province;
  assert.deepEqual(readQuestionnaire(old), { ...questionnaire({ municipality: "Sant Adrià 2" }), province: null, shareMunicipality: false });
  assert.equal(readQuestionnaire({ ...old, municipality: "Calle Mayor 5" }), null);
});
