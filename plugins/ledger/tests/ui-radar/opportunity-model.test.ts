import assert from "node:assert/strict";
import { test } from "node:test";
import { centsOf, moneyRange, nextText, profileGaps, profileLines, windowText, yearRange } from "../../src/ui/radar/opportunity-model.ts";
import { profile } from "../radar/opportunity-fixture.ts";

const nb = " ";

test("слова возможностей: окно подачи, диапазоны, следующее окно, суммы анкеты", () => {
  assert.equal(windowText({ from: "2026-09-15", until: "2026-10-30" }), "с 15.09.2026 по 30.10.2026");
  assert.equal(windowText({ from: null, until: "2026-10-30" }), "до 30.10.2026");
  assert.equal(windowText({ from: null, until: null }), "сроки не указаны");
  assert.equal(moneyRange({ from: 2_000_000, to: 2_500_000 }), `20${nb}000–25${nb}000${nb}€`);
  assert.equal(yearRange({ from: 2020, to: 2025 }), "2020–2024");
  assert.equal(nextText({ from: "2027-09-15", until: "2027-10-30", estimated: false, opportunityId: null }), "Следующее окно: с 15.09.2027 по 30.10.2027");
  assert.equal(nextText({ from: "2027-09-01", until: "2027-10-31", estimated: true, opportunityId: null }),
    "Следующее окно: обычно сентябрь–октябрь 2027 (по прошлому году)");
  assert.equal(nextText(null), "Следующее окно неизвестно");
  assert.deepEqual([centsOf("1 137,5", "x"), centsOf("1137", "x"), centsOf("", "x")], ["113750", "113700", null]);
  assert.throws(() => centsOf("тысяча", "Платёж"), /Платёж: сумма в евро/u);
});

test("что увидит агент: строки профиля без точных сумм, у каждой — источник", () => {
  const line = (label: string, text: string, source: string) => ({ label, text, source });
  assert.deepEqual(profileLines(profile()), [
    line("Регион", "Каталония, провинция Barcelona, муниципалитет задан (название не передаётся)", "анкета"),
    line("Домохозяйство", "2 чел., в браке", "анкета семьи «IRPF» и анкета"),
    line("Доход за 2025", `семья 20${nb}000–25${nb}000${nb}€, база IRPF 15${nb}000–20${nb}000${nb}€, оборот 25${nb}000–30${nb}000${nb}€`, "расчёт Ledger за 2025"),
    line("Доход за 2026", "нет данных — данных года в Ledger нет", "нет данных"),
    line("Владелец", "возраст 40–44, гражданство не ЕС, долгосрочное (TIE)", "анкета"),
    line("Деятельность", "autónomo с 2021, IRPF: упрощённая прямая оценка, IVA: общий режим, резидент Испании", "«Налоговое планирование» и «IRPF»"),
    line("Супруг(а)", "возраст 35–39, гражданство ЕС, регистрация гражданина ЕС", "анкета"),
    line("Общая подача", "доступна, 2026: общая", "«IRPF» за 2026"),
    line("Жильё", `аренда, договор 2020–2024, 1${nb}000–1${nb}250${nb}€ в месяц`, "анкета"),
    line("Учёба", `супруг(а): государственный вуз, Каталония, магистратура, с 2025/2026, 1${nb}000–2${nb}000${nb}€ в год`, "анкета"),
    line("Темы", "Учёба, Жильё", "анкета"),
  ]);
  assert.deepEqual(profileGaps(profile()), []);
});

test("год без расчёта Ledger: доход со слов владельца, зарубежный доход не включён, статус прошлого года; пробелы перед поиском", () => {
  const base = profile();
  const view = profile({
    income: {
      previous: { year: 2025, state: "complete", householdIncome: { from: 2_500_000, to: 3_000_000, source: "owner" }, irpfBase: null, turnover: null,
        missing: "2025: особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет", foreign: "none", ownerFigure: null, discrepancy: false },
      current: { year: 2026, state: "estimate", householdIncome: { from: 2_000_000, to: 2_500_000, source: "ledger" }, irpfBase: { from: 2_000_000, to: 2_500_000 },
        turnover: { from: 3_000_000, to: 3_500_000 }, missing: null, foreign: "excluded", ownerFigure: null, discrepancy: false },
    },
    owner: { ...base.owner, autonomoSince: 2026, vatRegime: null, previousYear: { year: 2025, autonomo: false, regime: "article93", taxResidence: "ES" } },
  });
  const lines = profileLines(view);
  assert.deepEqual(lines.slice(2, 4), [
    { label: "Доход за 2025", text: `семья 25${nb}000–30${nb}000${nb}€ (со слов владельца), расчёта Ledger нет — особый режим ст. 93 LIRPF (модель 151), расчёта в Ledger нет`,
      source: "анкета" },
    { label: "Доход за 2026", text: `семья 20${nb}000–25${nb}000${nb}€, база IRPF 20${nb}000–25${nb}000${nb}€, оборот 30${nb}000–35${nb}000${nb}€, есть зарубежный доход, в расчёт не включён, оценка на сегодня, год не завершён`,
      source: "расчёт Ledger за 2026" },
  ]);
  assert.equal(lines[5].text, "autónomo с 2026, IRPF: упрощённая прямая оценка, IVA: нет данных, резидент Испании, в 2025: не autónomo, особый режим ст. 93, резидент Испании");
  const empty = profile({ income: { ...view.income, previous: { ...view.income.previous, householdIncome: null } },
    owner: { ...base.owner, citizenship: null, residence: null } });
  assert.deepEqual(profileGaps(empty), ["доход семьи за 2025 год", "гражданство", "вид резидентства"]);
});
