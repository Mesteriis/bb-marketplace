// Texts of the goals and the forecast: states, progress, months and the scenario form. Spain (EUR) and Russia (RUB)
// apart: every figure is shown in its own currency.
import type { RegionForecastView } from "../../core/forecast/contract.ts";
import type { GoalViewWire } from "../../core/goals/contract.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";
import { parseSum } from "./model.ts";

export const goalStateText: Record<GoalViewWire["state"], string> = {
  reached: "Достигнута", overdue: "Срок прошёл", behind: "Отстаёт", on_track: "Идёт по плану",
};
export const goalStateTone: Record<GoalViewWire["state"], "success" | "warning" | "error" | undefined> = {
  reached: "success", overdue: "error", behind: "warning", on_track: undefined,
};

/** Whole percent saved of the goal, 0–100; `null` — no sum or no balance. */
export function goalPercent(goal: Pick<GoalViewWire, "savedMinor" | "targetMinor">) {
  if (goal.savedMinor === null || goal.targetMinor === null || goal.targetMinor === "0") return null;
  const value = Number(BigInt(goal.savedMinor) * 100n / BigInt(goal.targetMinor));
  return value > 100 ? 100 : value;
}

/** «Накоплено 1 500,00 € из 6 000,00 €» or why it is unknown. */
export function goalSavedText(goal: GoalViewWire) {
  const target = goal.targetMinor === null ? "сумма не считается" : amount(goal.targetMinor, goal.currency);
  return goal.savedMinor === null ? `Накоплено — нет данных · цель ${target}` : `Накоплено ${amount(goal.savedMinor, goal.currency)} из ${target}`;
}

/** «Взнос 650,00 € в месяц (расчётный) · срок 30.06.2027». */
export function goalPlanText(goal: GoalViewWire) {
  const parts = [goal.contribution === null ? "Взнос не задан"
    : goal.state === "reached" ? "Взнос не нужен"
    : `Взнос ${amount(goal.contribution.minor, goal.currency)} в месяц${goal.contribution.source === "computed" ? " (расчётный)" : ""}`,
  goal.deadline ? `срок ${formatDay(goal.deadline)}` : "без срока"];
  if (goal.kind === "cushion" && goal.cushion) {
    parts.push(`${goal.cushionMonths} мес. × (обязательные ${amount(goal.cushion.mandatoryMinor, goal.currency)} + бюджет ${amount(goal.cushion.budgetMinor, goal.currency)})`);
  }
  return parts.join(" · ");
}

const monthNames = ["янв", "фев", "мар", "апр", "май", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
/** «янв 2027». */
export const monthShort = (month: string) => `${monthNames[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;

/** A signed sum: «−856,40 €»; `null` — «нет данных». */
export const signedAmount = (minor: string | null, currency: string) => minor === null ? "нет данных" : amount(minor, currency);

/** The forecast's first dip in words; `null` — none. */
export function dipText(forecast: Pick<RegionForecastView, "firstDip" | "currency">) {
  return forecast.firstDip ? `Провал с ${monthShort(forecast.firstDip.month)}: ${amount(forecast.firstDip.endMinor, forecast.currency)}` : null;
}

export type ScenarioForm = { incomeMode: "none" | "percent" | "sum"; incomeValue: string; incomeFrom: string; oneOffMonth: string; oneOffSum: string;
  oneOffLabel: string; goal: string; goalSum: string;
  /** An exchange a month: rubles leaving Russia and euros coming to Spain, each typed in its own currency. */
  exchangeRub: string; exchangeEur: string };
export const emptyScenario = (month: string): ScenarioForm => ({ incomeMode: "none", incomeValue: "", incomeFrom: month, oneOffMonth: month,
  oneOffSum: "", oneOffLabel: "", goal: "", goalSum: "", exchangeRub: "", exchangeEur: "" });

/** The scenario the form describes, or the first error in words. Nothing at all — `null` (no scenario). */
export function scenarioOf(region: "ES" | "RU", form: ScenarioForm):
  { scenario: { region: "ES" | "RU"; income: { from: string; percent: number | null; minor: string | null } | null;
    oneOff: { month: string; minor: string; label: string } | null; goal: { id: string; minor: string } | null;
    exchange: { RU: string | null; ES: string | null } | null } | null; error: string | null } {
  let income = null;
  if (form.incomeMode === "percent") {
    const percent = Number(form.incomeValue.replace(/[\s%+]/gu, "").replace("−", "-"));
    if (!/^[−+-]?\s*\d{1,3}\s*%?$/u.test(form.incomeValue.trim()) || !Number.isInteger(percent) || percent < -100 || percent > 500 || percent === 0) {
      return { scenario: null, error: "Процент — целое число от −100 до 500, например −20." };
    }
    income = { from: form.incomeFrom, percent, minor: null };
  } else if (form.incomeMode === "sum") {
    const text = form.incomeValue.trim();
    const negative = /^[−-]/u.test(text);
    const minor = parseSum(text.replace(/^[−+-]/u, ""));
    if (!minor) return { scenario: null, error: "Сумма в месяц, например 500 или −500." };
    income = { from: form.incomeFrom, percent: null, minor: negative ? `-${minor}` : minor };
  }
  let oneOff = null;
  if (form.oneOffSum.trim()) {
    const minor = parseSum(form.oneOffSum);
    if (!minor) return { scenario: null, error: "Разовая трата — сумма больше нуля." };
    oneOff = { month: form.oneOffMonth, minor, label: form.oneOffLabel.trim() || "разовая трата" };
  }
  let goal = null;
  if (form.goal) {
    const minor = form.goalSum.trim() === "" || form.goalSum.trim() === "0" ? "0" : parseSum(form.goalSum);
    if (minor === null) return { scenario: null, error: "Взнос — сумма или 0." };
    goal = { id: form.goal, minor };
  }
  const exchangeOf = (text: string) => !text.trim() ? null : text.trim() === "0" ? "0" : parseSum(text);
  const rub = exchangeOf(form.exchangeRub);
  const eur = exchangeOf(form.exchangeEur);
  if ((form.exchangeRub.trim() && rub === null) || (form.exchangeEur.trim() && eur === null)) {
    return { scenario: null, error: "Обмен в месяц — сумма или 0, например 120000 ₽ и 1300 €." };
  }
  const exchange = rub === null && eur === null ? null : { RU: rub, ES: eur };
  if (!income && !oneOff && !goal && !exchange) return { scenario: null, error: null };
  return { scenario: { region, income, oneOff, goal, exchange }, error: null };
}
