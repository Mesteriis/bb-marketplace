// How «Банковские счета» say an account's current balance (owner's decision of 11.12.2026): the main figure, the statement
// and what came after it, and the check against ZenMoney. Words only, no markup.
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export type CurrentRow = {
  currency: string; source: "statement" | "zenmoney"; minor: string;
  statement: { on: string; minor: string } | null;
  after: { count: number; minor: string; lastOn: string | null; doubted: number };
  zenmoney: { minor: string; diffMinor: string; syncedAt: string | null; hold: number; lastOn: string | null } | null;
  debtMinor: string | null;
};
export type CurrentLines = { main: string; detail: string; check: { tone: "success" | "warning"; text: string } | null;
  /** «N операций ждут решения о дубле»: ZenMoney's operations not added while the owner's «дубль?» is open. */
  doubts: string | null };

/** «операция», «операции», «операций» after a count. */
export function operationsWord(count: number) {
  const tens = count % 100;
  const ones = count % 10;
  if (tens >= 11 && tens <= 14) return "операций";
  if (ones === 1) return "операция";
  if (ones >= 2 && ones <= 4) return "операции";
  return "операций";
}

const signed = (minor: string, currency: string) => (BigInt(minor) > 0n ? "+" : "") + amount(minor, currency);
/** «11.12 09:30» in the owner's time zone (the browser's; a test names one). */
function syncTime(iso: string, timeZone?: string) {
  const parts = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false, timeZone })
    .formatToParts(new Date(iso));
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return `${part("day")}.${part("month")} ${part("hour")}:${part("minute")}`;
}

/**
 * Why ZenMoney's balance may differ, when it is known (review of the slice): operations held there, or its last operation
 * a day or more older than the last sync (the bank's may not have reached it yet).
 */
function reason(zenmoney: NonNullable<CurrentRow["zenmoney"]>) {
  if (zenmoney.hold) return ` — в ZenMoney ${zenmoney.hold} ${operationsWord(zenmoney.hold)} на удержании`;
  if (zenmoney.lastOn && zenmoney.syncedAt && Date.parse(`${zenmoney.syncedAt.slice(0, 10)}T00:00:00Z`) - Date.parse(`${zenmoney.lastOn}T00:00:00Z`) >= 86_400_000) {
    return " — ZenMoney мог ещё не получить операции банка";
  }
  return "";
}

/** The main figure (a credit card's debt and limit), the line under it, and the check against ZenMoney. */
export function currentLines(row: CurrentRow, limitMinor: string | null, timeZone?: string): CurrentLines {
  const main = limitMinor !== null && row.debtMinor !== null
    ? `Долг ${amount(row.debtMinor, row.currency)} из ${amount(limitMinor, row.currency)}`
    : amount(row.minor, row.currency);
  const after = row.after.count
    ? `после неё ${row.after.count} ${operationsWord(row.after.count)} на ${signed(row.after.minor, row.currency)}`
    : "после неё операций нет";
  const detail = row.statement ? `по выписке на ${formatDay(row.statement.on)}: ${amount(row.statement.minor, row.currency)} · ${after}` : "по ZenMoney";
  const waiting = row.after.doubted;
  const doubts = waiting ? `${waiting} ${operationsWord(waiting)} ${waiting % 10 === 1 && waiting % 100 !== 11 ? "ждёт" : "ждут"} решения о дубле` : null;
  if (!row.zenmoney || row.source === "zenmoney") return { main, detail, check: null, doubts };
  const diff = BigInt(row.zenmoney.diffMinor);
  if (diff === 0n) {
    return { main, detail, doubts,
      check: { tone: "success", text: `сверено с ZenMoney${row.zenmoney.syncedAt ? `, ${syncTime(row.zenmoney.syncedAt, timeZone)}` : ""}` } };
  }
  return { main, detail, doubts, check: { tone: "warning",
    text: `расходится с ZenMoney на ${amount((diff < 0n ? -diff : diff).toString(), row.currency)} (в ZenMoney ${amount(row.zenmoney.minor, row.currency)})${reason(row.zenmoney)}` } };
}

/** An account the sync made: its operations come from the day it was made on (the earlier ones stay in ZenMoney). */
export const sinceText = (day: string) => `операции учитываются с ${formatDay(day)}`;
