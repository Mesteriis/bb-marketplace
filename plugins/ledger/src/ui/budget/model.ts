// Text of «Бюджет»: statuses, ranges, pace and the owner's sums typed in euros or roubles.
import type { RegionBudgetView } from "../../core/budget/contract.ts";
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export type MandatoryRowView = RegionBudgetView["mandatory"]["rows"][number];
export type CategoryBudgetView = RegionBudgetView["categories"][number];

export const regionTitles = { ES: "Испания", RU: "Россия" } as const;
export const statusText = { paid: "оплачено", expected: "ожидается", overdue: "просрочено", decision: "по решению", review: "требует сверки" } as const;
export const statusTone = { paid: "success", expected: undefined, overdue: "error", decision: "warning", review: "warning" } as const;

/** `28.12 · ожидается · 1 150–1 400 €`. */
export function mandatoryDetail(row: MandatoryRowView) {
  const parts = [row.date ? formatDay(row.date).slice(0, 5) : null, statusText[row.status]];
  if (row.minMinor && row.maxMinor) parts.push(`диапазон ${amount(row.minMinor, row.currency).replace(/\s\S+$/u, "")}–${amount(row.maxMinor, row.currency)}`);
  if (row.review) parts.push("оценка, ждёт бухгалтера");
  return parts.filter(Boolean).join(" · ");
}

/** «450 из 600 €» and the share for the bar, capped at 100. */
export function planText(row: CategoryBudgetView, currency: string) {
  return `${amount(row.factMinor, currency)} из ${amount(row.limitMinor, currency)}`;
}
export function share(row: Pick<CategoryBudgetView, "factMinor" | "limitMinor">) {
  const limit = BigInt(row.limitMinor);
  if (limit <= 0n) return 0;
  const fact = BigInt(row.factMinor);
  if (fact <= 0n) return 0;
  return Math.min(100, Number(fact * 100n / limit));
}

/** «Осталось 150 €» or «Перерасход 50 €». */
export function leftText(row: CategoryBudgetView, currency: string) {
  return row.leftMinor.startsWith("-") ? `Перерасход ${amount(row.leftMinor.slice(1), currency)}` : `Осталось ${amount(row.leftMinor, currency)}`;
}

/** «К 15-му ожидалось 300 € · перерасход темпа 150 €»; nothing on a month ahead. */
export function paceText(row: CategoryBudgetView, currency: string, day: number, days: number) {
  if (day === 0) return "Месяц ещё не начался.";
  const head = day >= days ? `За месяц план ${amount(row.limitMinor, currency)}` : `К ${day}-му ожидалось ${amount(row.expectedToDateMinor, currency)}`;
  return row.paceOverMinor === "0" ? `${head} · в темпе` : `${head} · перерасход темпа ${amount(row.paceOverMinor, currency)}`;
}

/**
 * The owner's sum: «600», «600,50», «1 200.5» → minor units; `null` — not a sum. `allowZero` accepts a zero balance.
 */
export function parseSum(text: string, allowZero = false): string | null {
  const plain = text.replace(/[\s €₽]/gu, "").replace(",", ".");
  const match = /^([0-9]{1,15})(?:\.([0-9]{1,2}))?$/u.exec(plain);
  if (!match) return null;
  const minor = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0"));
  if (minor === 0n && !allowZero) return null;
  return minor.toString();
}

/** A minor sum as the owner types it back: «480» or «480,50». */
export function sumInput(minor: string) {
  const value = BigInt(minor);
  const cents = value % 100n;
  return cents === 0n ? (value / 100n).toString() : `${value / 100n},${cents.toString().padStart(2, "0")}`;
}

/** Free money of the month: «Свободно» or «Не хватает», with its tone. */
export function freeFigure(region: Pick<RegionBudgetView, "freeMinor" | "currency">) {
  const short = region.freeMinor.startsWith("-");
  return { label: short ? "Не хватает" : "Остаётся свободным", value: amount(short ? region.freeMinor.slice(1) : region.freeMinor, region.currency),
    tone: short ? "error" as const : "success" as const };
}
