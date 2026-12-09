// Words and small rules of the «Личные финансы» screen.
import type { Category } from "../../core/personal/categories.ts";
import type { PersonalOperation } from "../../core/personal/contract.ts";
import type { Sphere } from "../../core/personal/label.ts";
import type { Rule } from "../../core/personal/rules.ts";
import { amount } from "../kit/money.ts";

export const sphereLabels: Record<Sphere, string> = {
  personal: "Личное", business: "Autónomo", employment: "Трудовой договор", transfer: "Перевод между своими",
  excluded: "Не учитывать", exchange: "Обмен валюты",
};
export const settableSpheres = ["personal", "business", "employment", "excluded", "exchange"] as const;
export const sourceLabels: Record<PersonalOperation["source"], string> = {
  transfer: "подтверждённый перевод", owner: "размечено вручную", exchange: "по сделке обмена", rule: "по правилу", zenmoney: "подсказка ZenMoney", default: "по умолчанию",
};
export const regionLabels = { ES: "Испания", RU: "Россия" } as const;
export const noCategory = "Без категории";

export function categoryName(categories: readonly Category[], id: string | null) {
  if (id === null) return noCategory;
  return categories.find(row => row.id === id)?.name ?? id;
}

/**
 * A starting substring for «Создать правило»: the merchant part of a BBVA concept («Pago con tarjeta · Café Síntesis ·
 * Tarjeta •• 1111» → «Café Síntesis»), without masked numbers, dates and long digit runs.
 */
export function suggestedText(description: string) {
  const parts = description.split(" · ").map(part => part.trim()).filter(Boolean);
  const chosen = parts.length > 1 ? parts[1] : parts[0] ?? "";
  const cleaned = chosen.replace(/••\s*\d+/gu, " ").replace(/\d{2}[./-]\d{2}([./-]\d{2,4})?/gu, " ")
    .replace(/\d{4,}/gu, " ").replace(/\s+/gu, " ").trim();
  return (cleaned || chosen).slice(0, 60);
}

/** «Подстрока «MERCADONA» · списание · от 10,00» for the rules list. */
export function conditionText(rule: Rule, accountTitle: (id: string) => string) {
  const parts = [rule.match.kind === "pattern" ? `Шаблон «${rule.match.text}»` : `Содержит «${rule.match.text}»`];
  if (rule.account) parts.push(accountTitle(rule.account));
  if (rule.sign) parts.push(rule.sign === "debit" ? "списание" : "поступление");
  if (rule.currency) parts.push(rule.currency);
  const bound = (minor: string) => amount(minor, rule.currency ?? "").trim();
  if (rule.minMinor) parts.push(`от ${bound(rule.minMinor)}`);
  if (rule.maxMinor) parts.push(`до ${bound(rule.maxMinor)}`);
  return parts.join(" · ");
}

export function actionText(rule: Pick<Rule, "action">, categories: readonly Category[]) {
  return [rule.action.sphere ? sphereLabels[rule.action.sphere] : null,
    rule.action.category ? categoryName(categories, rule.action.category) : null].filter(Boolean).join(" · ");
}

/** A month against an earlier figure: «+12 %»; nothing to compare with an empty month. */
export function change(now: string, before: string) {
  const a = BigInt(now);
  const b = BigInt(before);
  if (b === 0n) return null;
  const percent = Number((a - b) * 1000n / b) / 10;
  return `${percent > 0 ? "+" : percent < 0 ? "−" : ""}${Math.abs(Math.round(percent))} %`;
}

/** The last 24 months, newest first, for the month filter. */
export function recentMonths(today: string, count = 24) {
  const [year, month] = today.slice(0, 7).split("-").map(Number);
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 1 - index, 1));
    return date.toISOString().slice(0, 7);
  });
}
