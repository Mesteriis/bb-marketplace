// Finding subscriptions in the owner's debits: the same payee and currency, charged again and again on a schedule.
import { payeeWords } from "../text/payee.ts";
import { addPeriods, daysBetween, periods } from "./dates.ts";
import type { Charge, Period, Region, Subscription, SubscriptionSphere } from "./model.ts";

export type { Charge } from "./model.ts";

/** Words with three digits or more (references, dates, card tails) never tell two payees apart. */
const numbered = /\d.*\d.*\d/u;

/**
 * The payee of a description: its first three name words in order and the kinds of place it names. Card masks, numbers,
 * dates, cities and words about how it was paid drop out; null when no name is left.
 */
export function payeeKey(description: string): string | null {
  const { names, kinds } = payeeWords(description);
  const kept = names.filter(word => !numbered.test(word)).slice(0, 3);
  if (!kept.length) return null;
  return [...kept, ...[...kinds].sort()].join(" ");
}

/**
 * The first part of the latest description that names a payee («Pago con tarjeta · MERCADONA · Tarjeta •• 1111» →
 * «MERCADONA»), without the card mask: what the owner reads as the name.
 */
export function titleOf(description: string) {
  const parts = description.split(" · ").map(part => part.replace(/•+\s*\d+/gu, "").replace(/\s+/gu, " ").trim()).filter(Boolean);
  const named = parts.find(part => payeeKey(part) !== null) ?? parts[0];
  return (named || description.trim()).slice(0, 120);
}

/** A short stable id: two FNV-1a passes over the text (the core has no crypto). */
export function shortHash(text: string) {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x5bd1e995) >>> 0;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

const absolute = (minor: string) => minor.replace(/^-/u, "");
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byDate = (a: Charge, b: Charge) => compare(a.date, b.date) || compare(a.account, b.account) || compare(a.id, b.id);

/** Title, then currency, then the cheaper tariff first, then id: two tariffs of one payee keep their places. */
export function listOrder(a: Subscription, b: Subscription) {
  const minor = BigInt(a.expectedMinor) - BigInt(b.expectedMinor);
  return a.title.localeCompare(b.title, "ru") || compare(a.currency, b.currency) || (minor < 0n ? -1 : minor > 0n ? 1 : 0)
    || compare(a.id, b.id);
}

/** Debits that may be a subscription's: not a transfer between own accounts, not «не учитывать». */
export const eligible = (row: Charge) => row.minor.startsWith("-") && row.minor !== "-0"
  && row.sphere !== "transfer" && row.sphere !== "excluded";

/** Each charge's step from the first, when the charges keep to the period's schedule; otherwise null. */
function fits(rows: readonly Charge[], period: Period) {
  const { tolerance, average, minimum } = periods[period];
  if (rows.length < minimum) return false;
  const first = rows[0].date;
  let previous = 0;
  let gaps = 0;
  let low = 0;
  let high = 0;
  for (let index = 1; index < rows.length; index++) {
    const days = daysBetween(first, rows[index].date);
    const step = Math.round(days / average);
    if (step <= previous) return false;
    if (step - previous > 1) gaps++;
    previous = step;
    const offset = daysBetween(addPeriods(first, period, step), rows[index].date);
    low = Math.min(low, offset);
    high = Math.max(high, offset);
    if (high - low > 2 * tolerance) return false;
  }
  return gaps <= Math.floor((rows.length - 1) / 4);
}

const order: readonly Period[] = ["week", "month", "quarter", "year"];
/** Spread of the amounts within a fifth of their median. */
function stableAmounts(rows: readonly Charge[]) {
  const sorted = rows.map(row => BigInt(absolute(row.minor))).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const median = sorted[Math.floor((sorted.length - 1) / 2)];
  return (sorted[sorted.length - 1] - sorted[0]) * 100n <= median * 20n;
}

/** The shortest period the charges keep to; a week only with a steady amount (weekly shopping is not a subscription). */
export const periodOf = (rows: readonly Charge[]) =>
  order.find(period => fits(rows, period) && (period !== "week" || stableAmounts(rows))) ?? null;

function majority<T extends string>(values: readonly T[], fallback: T | null) {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? fallback;
}

/** Defaults from the charges' own labels: the sphere most of them have, the commonest category, the region. */
export function defaultsOf(rows: readonly Charge[]) {
  const business = rows.filter(row => row.sphere === "business").length;
  const personal = rows.filter(row => row.sphere !== "business").length;
  const sphere: SubscriptionSphere = business > personal ? "business" : "personal";
  const category = majority(rows.flatMap(row => row.category ? [row.category] : []), null);
  const ru = rows.filter(row => row.region === "RU").length;
  const region: Region = ru > rows.length - ru ? "RU" : "ES";
  return { sphere, category, region };
}

/**
 * Amounts, prices and dates of a run of charges (sorted by date) on a period: the amount's kind, the last charge, the
 * next date and the state it implies, price changes and the sum of the last twelve months.
 */
export function measure(rows: readonly Charge[], period: Period, today: string) {
  const amounts = rows.map(row => BigInt(absolute(row.minor)));
  const sorted = [...amounts].sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const median = sorted[Math.floor((sorted.length - 1) / 2)];
  const spread = sorted[sorted.length - 1] - sorted[0];
  const first = amounts[0];
  const last = amounts[amounts.length - 1];
  const amount = spread * 100n <= median * 20n ? { kind: "stable" as const }
    : { kind: "variable" as const, trend: last > first ? "up" as const : last < first ? "down" as const : "flat" as const };
  const priceHistory: { date: string; fromMinor: string; toMinor: string }[] = [];
  let held = 1;
  let heldBefore = 0;
  for (let index = 1; index < amounts.length; index++) {
    if (amounts[index] === amounts[index - 1]) {
      held++;
      continue;
    }
    priceHistory.push({ date: rows[index].date, fromMinor: amounts[index - 1].toString(), toMinor: amounts[index].toString() });
    heldBefore = held;
    held = 1;
  }
  const lastChange = priceHistory[priceHistory.length - 1];
  // A rise counts when a price that held at least twice went up, not when a varying bill moves.
  const priceRise = Boolean(lastChange && BigInt(lastChange.toMinor) > BigInt(lastChange.fromMinor) && heldBefore >= 2);
  const lastDate = rows[rows.length - 1].date;
  const nextDate = addPeriods(lastDate, period, 1);
  const since = addPeriods(today, "year", -1);
  const total = rows.reduce((sum, row) => row.date > since && row.date <= today ? sum + BigInt(absolute(row.minor)) : sum, 0n);
  return {
    amount, lastDate, lastMinor: last.toString(), nextDate, priceHistory, priceRise, total12mMinor: total.toString(),
    state: overdue(nextDate, period, today) ? "maybe_cancelled" as const : "active" as const,
  };
}

/** No charge for longer than the period and its tolerance. */
export const overdue = (nextDate: string, period: Period, today: string) => daysBetween(nextDate, today) > periods[period].tolerance;

/**
 * Tariffs of one payee and currency: amounts chained in order of size split where the next is more than half again the
 * last; tariffs that never run at the same time are one subscription whose price changed.
 */
function tariffs(rows: readonly Charge[]) {
  // Minor units of a charge fit a double exactly far beyond any real price; the sort runs on numbers.
  const sized = rows.map(row => ({ row, size: Number(absolute(row.minor)) }))
    .sort((a, b) => a.size - b.size || byDate(a.row, b.row));
  const chains: Charge[][] = [];
  let previous = -1;
  for (const { row, size } of sized) {
    if (previous >= 0 && size * 2 <= previous * 3) chains[chains.length - 1].push(row);
    else chains.push([row]);
    previous = size;
  }
  const spans = chains.map(chain => [...chain].sort(byDate)).sort((a, b) => byDate(a[0], b[0]));
  const merged: Charge[][] = [];
  for (const span of spans) {
    const before = merged[merged.length - 1];
    if (before && before[before.length - 1].date < span[0].date) merged[merged.length - 1] = [...before, ...span];
    else merged.push(span);
  }
  return merged;
}

/** Subscriptions found in the debits as they are, without the owner's decisions. */
export function detect(charges: readonly Charge[], today: string): Subscription[] {
  const groups = new Map<string, Charge[]>();
  const keys = new Map<string, string | null>();
  for (const row of charges) {
    if (!eligible(row)) continue;
    let key = keys.get(row.description);
    if (key === undefined) {
      key = payeeKey(row.description);
      keys.set(row.description, key);
    }
    if (key === null) continue;
    const group = `${key}\u0000${row.currency}`;
    const list = groups.get(group);
    if (list) list.push(row);
    else groups.set(group, [row]);
  }
  const found: Subscription[] = [];
  for (const [group, rows] of groups) {
    if (rows.length < 2) continue;
    const key = group.slice(0, group.indexOf("\u0000"));
    for (const run of tariffs(rows)) {
      const period = periodOf(run);
      if (!period) continue;
      const latest = run[run.length - 1];
      const measured = measure(run, period, today);
      const defaults = defaultsOf(run);
      found.push({
        id: `d-${shortHash(JSON.stringify([key, latest.currency, run[0].account, run[0].id]))}`,
        origin: "detected", title: titleOf(latest.description), key, currency: latest.currency, region: defaults.region, period,
        sphere: defaults.sphere, category: defaults.category, expectedMinor: measured.lastMinor, ...measured,
        hidden: false, cancelledOn: null, edited: [], operations: run,
      });
    }
  }
  return found.sort(listOrder);
}
