// Words and small rules of the «Подписки» screen.
import type { Period, SubscriptionState, SubscriptionView } from "../../core/subscriptions/model.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export const periodLabels: Record<Period, string> = { week: "Неделя", month: "Месяц", quarter: "Квартал", year: "Год" };
export const stateLabels: Record<SubscriptionState, string> = {
  active: "Активна", maybe_cancelled: "Возможно отменена", likely_cancelled: "Вероятно отменена", cancelled: "Отменена",
};
export const subscriptionSphereLabels = { personal: "Личное", business: "Autónomo" } as const;
export const regionTitles = { ES: "Испания", RU: "Россия" } as const;

/** «20,00 €», «меняется: 31,40 € ↑» for a varying bill. */
export function expectedText(row: Pick<SubscriptionView, "expectedMinor" | "currency" | "amount">) {
  const sum = amount(row.expectedMinor, row.currency);
  if (row.amount.kind === "stable") return sum;
  return `${sum} ${row.amount.trend === "up" ? "↑" : row.amount.trend === "down" ? "↓" : "≈"}`;
}

/** «Цена выросла 20,00 € → 22,00 € с 03.09.2026», or nothing. */
export function riseText(row: Pick<SubscriptionView, "priceRise" | "priceHistory" | "currency">) {
  const last = row.priceHistory[row.priceHistory.length - 1];
  if (!row.priceRise || !last) return null;
  return `Цена выросла ${amount(last.fromMinor, row.currency)} → ${amount(last.toMinor, row.currency)} с ${formatDay(last.date)}`;
}

export type ClientChoice = { id: string; name: string };

/** The registry client's name, the id when it is gone from the registry. */
export function clientName(clients: readonly ClientChoice[], id: string) {
  return clients.find(row => row.id === id)?.name ?? id;
}

/** A day of the month typed in a field: 1–31, or null. */
export function dayOf(text: string) {
  const value = Number(text.trim());
  return /^\d{1,2}$/u.test(text.trim()) && value >= 1 && value <= 31 ? value : null;
}

/** A tolerance in days typed in a field: 0–10, or null. */
export function toleranceOf(text: string) {
  const value = Number(text.trim());
  return /^\d{1,2}$/u.test(text.trim()) && value <= 10 ? value : null;
}

/** A positive amount typed as «20», «20,5» or «1 234,50» in minor units; null when it does not read. */
export function minorOf(text: string, places = 2) {
  const cleaned = text.replace(/[\s ]/gu, "").replace(",", ".");
  if (!/^\d{1,15}(\.\d{1,2})?$/u.test(cleaned)) return null;
  const [whole, fraction = ""] = cleaned.split(".");
  const minor = BigInt(whole) * 10n ** BigInt(places) + BigInt((fraction + "00").slice(0, places) || "0");
  return minor > 0n ? minor.toString() : null;
}

/** «20,00» for an amount field. */
export function majorText(minor: string, places = 2) {
  const value = BigInt(minor);
  const scale = 10n ** BigInt(places);
  return `${value / scale},${(value % scale).toString().padStart(places, "0")}`;
}
