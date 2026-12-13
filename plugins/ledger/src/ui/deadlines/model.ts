// «Сроки» (docs/specs/2026-12-13-ui-deadlines-design.md): the next thirty days on one axis — the advances of model 130,
// the subscriptions' charges, the last days to send a contract's notice, the radar's dates — by day, overdue first.
// Every sum is a server's answer in its own currency; nothing is added up.
import { formatDay } from "../kit/dates.ts";
import { amount } from "../kit/money.ts";

export const horizonDays = 30;
type Day = string;
export interface DeadlineSources {
  today: Day;
  /** The tax target of «Конверты» (Spain, model 130); `null` — not read: the other sources are listed all the same. */
  tax: { year: number; quarters: readonly { quarter: number; dueOn: Day; state: string; unpaidMinor: string | null }[];
    carryover: readonly { year: number; quarter: number; dueOn: Day; unpaidMinor: string; review?: true }[] } | null;
  subscriptions: readonly { subscriptionId: string; title: string; date: Day; minor: string; currency: string; state: string }[];
  contracts: readonly { contractId: string; clientId: string; clientName: string; reference: string; label: string; lastSendDay: Day }[];
  radar: readonly { on: Day; what: "effect" | "filing"; id: string; title: string }[];
}
export type DeadlineKind = "tax" | "subscription" | "contract" | "radar";
export interface DeadlineRow {
  key: string; kind: DeadlineKind; title: string; detail: string; value: string; tone: "error" | "warning" | "neutral";
  target: "tax" | "subscriptions" | "contracts" | "radar"; contractId?: string; clientId?: string;
}
/** `past` — a date gone by: a debt not paid, or a quarter the server cannot tell paid («требует сверки»). */
export interface DeadlineDay { day: Day | "past"; title: string; rows: DeadlineRow[] }

const roman = ["I", "II", "III", "IV"];
const weekdays = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
const dayNumber = (day: Day) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;
const daysText = (count: number) => {
  const last = count % 10, teen = count % 100 >= 11 && count % 100 <= 14;
  return `${String(count)} ${!teen && last === 1 ? "день" : !teen && last >= 2 && last <= 4 ? "дня" : "дней"}`;
};
function dayTitle(day: Day, today: Day) {
  const ahead = dayNumber(day) - dayNumber(today);
  const when = ahead === 0 ? "сегодня" : ahead === 1 ? "завтра" : `через ${daysText(ahead)}`;
  return `${weekdays[new Date(`${day}T00:00:00Z`).getUTCDay()]}, ${formatDay(day)} · ${when}`;
}
const order: Record<DeadlineKind, number> = { tax: 0, contract: 1, subscription: 2, radar: 3 };

export function deadlineDays(sources: DeadlineSources): DeadlineDay[] {
  const { today } = sources;
  const within = (day: Day) => day >= today && dayNumber(day) - dayNumber(today) <= horizonDays;
  const rows: { day: Day | "past"; row: DeadlineRow }[] = [];
  const tax = (year: number, quarter: number, dueOn: Day, unpaid: string | null, overdue: boolean, review: boolean): DeadlineRow => ({
    key: `tax:${String(year)}:${String(quarter)}`, kind: "tax", title: `Модель 130 · ${roman[quarter - 1]} квартал ${String(year)}`,
    detail: `срок ${formatDay(dueOn)} · ${review ? "требует сверки" : overdue ? "не внесено" : "оценка, ждёт бухгалтера"}`,
    // A debt the server says for sure is red; one it cannot tell paid («требует сверки») is not said as a debt.
    value: unpaid === null ? "нет данных" : amount(unpaid, "EUR"), tone: overdue && !review ? "error" : "warning", target: "tax",
  });
  const target = sources.tax;
  if (target) {
    for (const row of target.carryover) if (row.unpaidMinor !== "0") rows.push({ day: "past", row: tax(row.year, row.quarter, row.dueOn, row.unpaidMinor, true, row.review === true) });
    for (const row of target.quarters) {
      if (row.state === "paid" || row.state === "nothing" || row.state === "before_start" || row.unpaidMinor === "0") continue;
      const review = row.state === "review";
      if (row.state === "overdue" || (review && row.dueOn < today)) rows.push({ day: "past", row: tax(target.year, row.quarter, row.dueOn, row.unpaidMinor, true, review) });
      else if (within(row.dueOn)) rows.push({ day: row.dueOn, row: tax(target.year, row.quarter, row.dueOn, row.unpaidMinor, false, review) });
    }
  }
  for (const row of sources.contracts) if (within(row.lastSendDay)) rows.push({ day: row.lastSendDay, row: {
    key: `contract:${row.contractId}:${row.lastSendDay}`, kind: "contract", title: row.label, detail: `${row.clientName} · ${row.reference} · последний день отправки`,
    value: "", tone: "warning", target: "contracts", contractId: row.contractId, clientId: row.clientId } });
  for (const row of sources.subscriptions) if (within(row.date)) rows.push({ day: row.date, row: {
    key: `subscription:${row.subscriptionId}:${row.date}`, kind: "subscription", title: row.title,
    detail: `списание подписки${row.state === "maybe_cancelled" ? " · под вопросом" : ""}`, value: amount(row.minor, row.currency), tone: "neutral", target: "subscriptions" } });
  for (const row of sources.radar) if (within(row.on)) rows.push({ day: row.on, row: {
    key: `radar:${row.id}`, kind: "radar", title: row.title, detail: `радар · ${row.what === "effect" ? "вступает в силу" : "срок подачи"}`, value: "", tone: "neutral", target: "radar" } });
  const days = [...new Set(rows.map(row => row.day))].sort((a, b) => a === "past" ? -1 : b === "past" ? 1 : a.localeCompare(b));
  return days.map(day => ({ day, title: day === "past" ? "Срок прошёл" : dayTitle(day, today),
    rows: rows.filter(row => row.day === day).map(row => row.row).sort((a, b) => order[a.kind] - order[b.kind]) }));
}
