import assert from "node:assert/strict";
import { test } from "node:test";
import { centsOf, moneyRange, nextText, profileLines, windowText, yearRange } from "../../src/ui/radar/opportunity-model.ts";
import { profile } from "../radar/opportunity-fixture.ts";

const nb = " ";

test("слова возможностей: окно подачи, диапазоны, следующее окно, суммы анкеты", () => {
  assert.equal(windowText({ from: "2026-09-15", until: "2026-10-30" }), "с 15.09.2026 по 30.10.2026");
  assert.equal(windowText({ from: null, until: "2026-10-30" }), "до 30.10.2026");
  assert.equal(windowText({ from: null, until: null }), "сроки не указаны");
  assert.equal(moneyRange({ from: 2_000_000, to: 2_500_000 }), `20${nb}000–25${nb}000${nb}€`);
  assert.equal(yearRange({ from: 2020, to: 2025 }), "2020–2024");
  assert.equal(nextText({ from: "2027-09-15", until: "2027-10-30", opportunityId: null }), "Следующее окно: с 15.09.2027 по 30.10.2027");
  assert.equal(nextText(null), "Следующее окно неизвестно");
  assert.deepEqual([centsOf("1 137,5", "x"), centsOf("1137", "x"), centsOf("", "x")], ["113750", "113700", null]);
  assert.throws(() => centsOf("тысяча", "Платёж"), /Платёж: сумма в евро/u);
});

test("что увидит агент: строки профиля без точных сумм", () => {
  assert.deepEqual(profileLines(profile()), [
    ["Регион", "Каталония, провинция Barcelona, муниципалитет задан (название не передаётся)"],
    ["Домохозяйство", "2 чел., в браке"],
    ["Доход семьи", `20${nb}000–25${nb}000${nb}€ за 2025`],
    ["Владелец", "возраст 40–44, гражданство не ЕС, долгосрочное (TIE)"],
    ["Деятельность", `autónomo, IRPF: упрощённая прямая оценка, база 15${nb}000–20${nb}000${nb}€, оборот 25${nb}000–30${nb}000${nb}€, IVA: общий режим, резидент Испании`],
    ["Супруг(а)", "возраст 35–39, гражданство ЕС, регистрация гражданина ЕС"],
    ["Общая подача", "доступна"],
    ["Жильё", `аренда, договор 2020–2024, 1${nb}000–1${nb}250${nb}€ в месяц`],
    ["Учёба", `супруг(а): государственный вуз, Каталония, магистратура, с 2025/2026, 1${nb}000–2${nb}000${nb}€ в год`],
    ["Темы", "Учёба, Жильё"],
  ]);
});
