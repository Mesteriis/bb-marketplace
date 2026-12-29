import type { StarAmount } from "../core/contract.ts";
import type { TelegramLanguage } from "./i18n/index.tsx";

/** Суммы, балансы и счётчики рядом с ними пишутся по языку интерфейса. Округление задаёт вызывающий. */
export const formatAmount = (value: number, locale: TelegramLanguage, maximumFractionDigits = 3) =>
  new Intl.NumberFormat(locale, { maximumFractionDigits }).format(value);

/** Точная сумма в звёздах: дробь берётся из nanostars строкой, без потерь double. */
export function formatStarAmount({ stars, nanostars }: StarAmount, locale: TelegramLanguage) {
  const whole = formatAmount(stars === 0 && nanostars < 0 ? -0 : stars, locale);
  const fraction = String(Math.abs(nanostars)).padStart(9, "0").replace(/0+$/, "");
  return fraction ? `${whole}${locale === "ru" ? "," : "."}${fraction}` : whole;
}

/** Значение для поля ввода: тот же десятичный знак, без разделителей тысяч, чтобы поле читалось обратно. */
export const amountInput = (value: number, locale: TelegramLanguage) =>
  locale === "ru" ? String(value).replace(".", ",") : String(value);
