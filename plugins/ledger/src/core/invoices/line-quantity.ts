// Quantity and unit price of an invoice line (form 2, item 3 of its task; RD 1619/2012 art. 6.1.f asks for the
// description of the operations and the unit price without tax where it can be given). Both are optional and go
// together; a line without them prints as before (1 × its sum), and a line of the month's calculation carries neither.
// The rule: quantity × unit price, rounded half up to the currency's minor unit, equals the line's sum exactly.
// Quantity: up to 3 decimals; unit price: up to 4 (an hourly rate of 45.5, a price of 0.3333 per unit).
import { z } from "zod";
import type { DocumentLanguage } from "./print-document.ts";

// The schema takes any short text: what a value must be is said by `quantityRefusal`, line by line and by its reason
// (review 1 of the form: a zero, a minus, a decimal too many, a long unit — not «Данные не прошли проверку»).
// The limits here only keep the request small; a unit of spaces and a value too long are refused by `quantityRefusal`
// with their reason (small slice 9, item 2).
export const lineQuantity = z.strictObject({
  value: z.string().max(2000),
  /** As the owner writes it: «h», «días», «ud.» — printed after the number. */
  unit: z.string().trim().max(2000).optional(),
});
export type LineQuantity = z.output<typeof lineQuantity>;
export const unitPrice = z.string().max(2000);
const quantityForm = /^(0|[1-9][0-9]*)(\.[0-9]{1,3})?$/u;
const priceForm = /^(0|[1-9][0-9]*)(\.[0-9]{1,4})?$/u;

/** The minor units of a currency (as print-document.ts counts them). */
const places = (currency: string) => currency === "JPY" ? 0 : 2;

/** A decimal as an integer and its scale: «7.5» → 75n, 1. */
function scaled(value: string): [bigint, number] {
  const [whole, fraction = ""] = value.split(".");
  return [BigInt(`${whole}${fraction}`), fraction.length];
}

/** quantity × unit price in the currency's minor units, half up. */
export function lineAmountMinor(quantity: string, price: string, currency: string): bigint {
  const [q, qs] = scaled(quantity);
  const [p, ps] = scaled(price);
  const drop = qs + ps - places(currency);
  if (drop <= 0) return q * p * 10n ** BigInt(-drop);
  const divisor = 10n ** BigInt(drop);
  const product = q * p;
  return product / divisor + (product % divisor * 2n >= divisor ? 1n : 0n);
}

const russianMoney = (minor: bigint, currency: string) => {
  const digits = minor.toString().padStart(places(currency) + 1, "0");
  return places(currency) ? `${digits.slice(0, -places(currency))},${digits.slice(-places(currency))} ${currency}` : `${digits} ${currency}`;
};

/** A refused value as the refusal quotes it: up to 40 signs, longer ones cut with «…» (a value may be 2 000 signs long). */
const quoted = (value: string) => [...value].length > 40 ? `${[...value].slice(0, 40).join("")}…` : value;

type QuantityLine = { minor: string; quantity?: LineQuantity; unitPrice?: string; calculation?: unknown };

/** Why the line's quantity and price may not stand (the line's number from 1), or null. */
export function quantityRefusal(line: QuantityLine, index: number, currency: string): string | null {
  const number = index + 1;
  if (!line.quantity && line.unitPrice === undefined) return null;
  if (line.calculation) return `Строка ${number} — расчёт месяца: она печатается как прежде, количество и цену за единицу у неё не указывают.`;
  if (!line.quantity || line.unitPrice === undefined) return `Строка ${number}: укажите и количество, и цену за единицу без налога — или ни того, ни другого.`;
  const { value, unit } = line.quantity;
  if (!quantityForm.test(value)) return `Строка ${number}: количество — положительное число, не больше трёх знаков после запятой (введено «${quoted(value)}»).`;
  if (!/[1-9]/u.test(value)) return `Строка ${number}: количество больше нуля.`;
  if (value.split(".")[0]!.length > 9) return `Строка ${number}: количество — не больше 999999999,999.`;
  if (unit !== undefined && !unit) return `Строка ${number}: единица количества пустая — уберите её или впишите («h», «días», «ud.»).`;
  if (unit && [...unit].length > 20) return `Строка ${number}: единица количества — не длиннее 20 знаков (введено ${[...unit].length}).`;
  if (!priceForm.test(line.unitPrice)) return `Строка ${number}: цена за единицу — число не меньше нуля, не больше четырёх знаков после запятой (введено «${quoted(line.unitPrice)}»).`;
  if (line.unitPrice.split(".")[0]!.length > 12) return `Строка ${number}: цена за единицу — не больше 999999999999,9999.`;
  const amount = lineAmountMinor(line.quantity.value, line.unitPrice, currency);
  if (amount === BigInt(line.minor)) return null;
  const quantity = `${line.quantity.value.replace(".", ",")}${line.quantity.unit ? ` ${line.quantity.unit}` : ""}`;
  const [whole, fraction = ""] = line.unitPrice.split(".");
  const price = `${whole},${fraction.padEnd(Math.max(2, fraction.length), "0")} ${currency}`;
  return `Строка ${number}: ${quantity} × ${price} = ${russianMoney(amount, currency)}, а сумма строки — ${russianMoney(BigInt(line.minor), currency)}. `
    + "Исправьте количество, цену или сумму.";
}

const grouped = (whole: string, language: DocumentLanguage) => whole.replace(/\B(?=(\d{3})+(?!\d))/gu, language === "es" ? "." : ",");
const point = (language: DocumentLanguage) => language === "es" ? "," : ".";

/** The quantity as the document prints it: «7,5 h», «1,250». */
export function quantityText(quantity: LineQuantity, language: DocumentLanguage) {
  const [whole, fraction] = quantity.value.split(".");
  return `${grouped(whole!, language)}${fraction ? `${point(language)}${fraction}` : ""}${quantity.unit ? ` ${quantity.unit}` : ""}`;
}

/** The unit price as the document prints it: at least the currency's decimals, more when it has them. */
export function unitPriceText(price: string, currency: string, language: DocumentLanguage) {
  const [whole, fraction = ""] = price.split(".");
  const digits = fraction.padEnd(Math.max(places(currency), fraction.length), "0");
  return `${grouped(whole!, language)}${digits ? `${point(language)}${digits}` : ""} ${currency}`;
}
