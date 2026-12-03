// Finding subscriptions in the owner's debits: the same payee and currency, charged again and again on a schedule.
import { payeeWords } from "../text/payee.ts";
import { addPeriods, dayNumber, daysBetween, periods, periodsDay } from "./dates.ts";
import type { Charge, Period, Region, Subscription, SubscriptionSphere } from "./model.ts";

export type { Charge } from "./model.ts";

/** Words with three digits or more (references, dates, card tails) never tell two payees apart. */
const numbered = /\d.*\d.*\d/u;

/**
 * The payee of a description: its distinctive name — the first name word (transliterated and brought to one spelling by
 * `payeeWords`), or a known abbreviation's whole name — and the kinds of place it names. Tails that vary («Amsterdam NL»,
 * «g.co/helppay», «Plus» against «+»), card masks, numbers, dates, cities and words about how it was paid do not split a
 * subscription: several subscriptions of one payee are told apart by amount and day, not by the key. Null without a name.
 */
export function payeeKey(description: string): string | null {
  const { names, whole, kinds } = payeeWords(description);
  const name = names.find(word => !numbered.test(word)) ?? whole[0];
  if (!name) return null;
  return [name, ...[...kinds].sort()].join(" ");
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
function fits(rows: readonly Charge[], period: Period, strict = false) {
  const { tolerance, average, minimum } = periods[period];
  if (rows.length < minimum) return false;
  const first = rows[0].date;
  const firstDay = dayNumber(first);
  let previous = 0;
  let gaps = 0;
  let low = 0;
  let high = 0;
  for (let index = 1; index < rows.length; index++) {
    const current = dayNumber(rows[index].date);
    // A week: every step is 7 ± 1 days, not only the schedule from the first charge.
    if (period === "week" && Math.abs(current - dayNumber(rows[index - 1].date) - 7) > 1) return false;
    const step = Math.round((current - firstDay) / average);
    if (step <= previous) return false;
    if (step - previous > 1) gaps++;
    previous = step;
    const offset = current - periodsDay(first, period, step);
    low = Math.min(low, offset);
    high = Math.max(high, offset);
    if (high - low > 2 * tolerance) return false;
  }
  // A week has no missed steps: a weekly habit with gaps is shopping, not a subscription.
  return period === "week" || strict ? gaps === 0 : gaps <= Math.floor((rows.length - 1) / 4);
}

const order: readonly Period[] = ["week", "month", "quarter", "year"];
const busyOrder: readonly Period[] = ["week", "month"];
/** Every amount within `percent` of the median. */
function stableAmounts(rows: readonly Charge[], percent: bigint) {
  const sorted = rows.map(row => BigInt(absolute(row.minor))).sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
  const median = sorted[Math.floor((sorted.length - 1) / 2)];
  return sorted.every(value => (value > median ? value - median : median - value) * 100n <= median * percent);
}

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
  // A category stands for the subscription when more than half of its charges have it: one hand-labelled charge does not.
  const common = majority(rows.flatMap(row => row.category ? [row.category] : []), null);
  const category = common !== null && rows.filter(row => row.category === common).length * 2 > rows.length ? common : null;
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
  const doubleCharges = [...new Set(rows.filter((row, index) => index > 0 && rows[index - 1].date === row.date).map(row => row.date))];
  const since = addPeriods(today, "year", -1);
  const total = rows.reduce((sum, row) => row.date > since && row.date <= today ? sum + BigInt(absolute(row.minor)) : sum, 0n);
  return {
    amount, lastDate, lastMinor: last.toString(), nextDate, priceHistory, priceRise, total12mMinor: total.toString(), doubleCharges,
    state: stateOf(lastDate, nextDate, period, today),
  };
}

/** Active; «possibly cancelled» past the next date and its tolerance; «likely cancelled» after three periods without one. */
export function stateOf(lastDate: string, nextDate: string, period: Period, today: string) {
  if (daysBetween(addPeriods(lastDate, period, 3), today) > periods[period].tolerance) return "likely_cancelled" as const;
  return overdue(nextDate, period, today) ? "maybe_cancelled" as const : "active" as const;
}

/** No charge for longer than the period and its tolerance. */
export const overdue = (nextDate: string, period: Period, today: string) => daysBetween(nextDate, today) > periods[period].tolerance;

/** A run may stray from the median of its amounts by this many percent (a price in USD charged in EUR). */
const amountTolerance = 15;
type Item = { row: Charge; day: number; size: number; order: number };
/** Sizes in lanes of 7,5 % (log scale): charges within 15 % of each other are at most two lanes apart. */
const laneStep = Math.log(1.075);
const laneOf = (size: number) => Math.floor(Math.log(Math.max(size, 1)) / laneStep);
function firstIndex(days: readonly number[], value: number) {
  let low = 0;
  let high = days.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (days[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}
/** The group's charges by size lane, each lane in day order. */
function lanesOf(items: readonly Item[]) {
  const lanes = new Map<number, { items: Item[]; days: number[] }>();
  for (const item of items) {
    const lane = laneOf(item.size);
    const found = lanes.get(lane) ?? { items: [], days: [] };
    found.items.push(item);
    found.days.push(item.day);
    lanes.set(lane, found);
  }
  return lanes;
}
const near = (size: number, reference: number) => Math.abs(size - reference) * 100 <= reference * amountTolerance;
/** A payee with more charges than this per month is busy (a supermarket, a café, a marketplace). */
const busyPerMonth = 2;
/** At a busy payee a run needs half a year of charges without a gap. */
const denseMinimum = 6;
const empty: ReadonlySet<Item> = new Set();
const medianOf = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/**
 * Runs of one payee and currency on one period. From each charge not yet taken, the run looks for the next charge one
 * (or, skipping a missed one, two) periods after its first, inside a band of twice the tolerance around the schedule and
 * within 15 % of its median amount; the closest one joins. Several subscriptions of one payee on different days and
 * amounts become separate runs; a purchase that fits no schedule stays alone. A run where other charges of the same size
 * crowd its days is a habit (a bakery every morning), not a subscription.
 */
function runs(items: readonly Item[], period: Period, taken: Set<Item>, habitual: Set<Item>,
  valid: (run: readonly Item[], strict: boolean) => boolean,
  dense: boolean) {
  const { tolerance, minimum } = periods[period];
  // A week needs a steady price (±2 %): only such charges are linked, instead of building long runs to throw away.
  const percent = period === "week" ? 2 : amountTolerance;
  const close = (size: number, reference: number) => Math.abs(size - reference) * 100 <= reference * percent;
  const lanes = lanesOf(items);
  /** Charges within 15 % of `reference` from day `from` to day `to`, in lanes of neighbouring sizes; `visit` stops on true. */
  const scan = (reference: number, from: number, to: number, visit: (item: Item) => boolean | void, link = false) => {
    const lane = laneOf(reference);
    for (let index = lane - 2; index <= lane + 2; index++) {
      const found = lanes.get(index);
      if (!found) continue;
      for (let at = firstIndex(found.days, from); at < found.items.length && found.days[at] <= to; at++) {
        const item = found.items[at];
        if ((link ? close(item.size, reference) : near(item.size, reference)) && visit(item) === true) return;
      }
    }
  };
  /**
   * Look-alikes of a charge: other charges of about its amount (within the run's 15 %) less than half a period away —
   * a run could not be told apart from them (weekly shopping seen month by month, a marketplace's frequent 4,99).
   * A charge on the very same day is another seat or plan, not a look-alike. Counting stops past `limit`.
   */
  const reach = Math.floor(periods[period].average / 2);
  const crowd = (item: Item, reference: number, run: ReadonlySet<Item>, limit = Infinity) => {
    let count = 0;
    scan(reference, item.day - reach, item.day + reach, other => other.day !== item.day && !run.has(other) && ++count > limit);
    return count;
  };
  const found: Item[][] = [];
  for (const start of items) {
    // Crowded at a shorter period's tolerance is crowded at every longer one: remembered across periods.
    if (taken.has(start) || habitual.has(start)) continue;
    // A busy payee (a supermarket) starts no run from a purchase with look-alikes around it.
    if (crowd(start, start.size, empty, 1) > (dense ? 0 : 1)) {
      habitual.add(start);
      continue;
    }
    const run = [start];
    const members = new Set([start]);
    let step = 0;
    let low = 0;
    let high = 0;
    for (;;) {
      const reference = medianOf(run.map(item => item.size));
      let best: { item: Item; step: number; offset: number; score: number } | undefined;
      for (const ahead of period === "week" ? [1] : [1, 2]) {
        const target = periodsDay(start.row.date, period, step + ahead);
        const from = target + high - 2 * tolerance;
        const to = target + low + 2 * tolerance;
        scan(reference, from, to, item => {
          if (taken.has(item) || members.has(item)) return;
          const offset = item.day - target;
          const score = Math.abs(offset - (low + high) / 2) + Math.abs(item.size - reference) / reference * 10;
          // Ties go to the earlier charge, as a scan by day would.
          if (!best || score < best.score || (score === best.score && item.order < best.item.order)) {
            best = { item, step: step + ahead, offset, score };
          }
        }, true);
        if (best) break;
      }
      if (!best) break;
      run.push(best.item);
      members.add(best.item);
      step = best.step;
      low = Math.min(low, best.offset);
      high = Math.max(high, best.offset);
    }
    if (run.length < (dense ? Math.max(minimum, denseMinimum) : minimum)) continue;
    // A short run — under half a year — needs a steady price: three purchases a month apart are not a subscription.
    if (run.length < denseMinimum && !stableAmounts(run.map(item => item.row), 5n)) continue;
    const reference = medianOf(run.map(item => item.size));
    // Charges with look-alikes around them: none, or — at a quiet payee, four charges at least of a steady price (180 € a
    // month beside separate payments of about 187 €) — at most half of them.
    const crowded = run.filter(item => crowd(item, reference, members, 0) > 0).length;
    const steady = !dense && period !== "year" && run.length >= 4 && stableAmounts(run.map(item => item.row), 5n)
      && crowded * 2 <= run.length;
    // A run that fails the period's checks leaves its charges free for the next start and the next period.
    if ((crowded > 0 && !steady) || !valid(run, dense)) continue;
    for (const item of run) taken.add(item);
    found.push(run);
  }
  return found;
}

/**
 * Runs of one period where one starts a period or two after the other ends: one subscription whose price changed by
 * more than the run allows (a plan moved from 20 € to 30 €).
 */
function joined(found: Item[][], period: Period) {
  const { tolerance } = periods[period];
  const sorted = [...found].sort((a, b) => a[0].day - b[0].day);
  const result: Item[][] = [];
  for (const run of sorted) {
    const before = result.find(earlier => {
      const last = earlier[earlier.length - 1];
      return last.day < run[0].day && [1, 2].some(ahead =>
        Math.abs(run[0].day - periodsDay(last.row.date, period, ahead)) <= 2 * tolerance);
    });
    if (before) before.push(...run);
    else result.push(run);
  }
  return result;
}

/** Categories that are spending habits, not subscriptions: proposed only when the owner adds one himself. */
export const habitCategories: ReadonlySet<string> = new Set(["groceries", "cafe", "transport", "cash"]);
/**
 * Not a subscription whatever its regularity: a credit card paid off, money sent to people (Bizum, a transfer, a transfer
 * by phone number or SBP, to another contract) and prepaid cards topped up — rent or a taxi driver paid by transfer too.
 */
const notSubscription = new RegExp([
  "adeudo mensual( de)? tarjeta", "pago (de )?tarjeta de cr[eé]dito", "погашени", "перевод на карту", "card repayment",
  "bizum", "transferencia (realizada|emitida|enviada|inmediata)", "перевод по номеру телефона", "сбп",
  "internal transfer to contract", "recarga de tarjetas? prepago", "transferencia a ", "alquiler", "перевод между счетами",
  "top-?up", "пополнени",
].join("|"), "iu");

/**
 * Subscriptions found in the debits as they are, without the owner's decisions. Runs whose charges mostly stand in a
 * habit category (and `excludedCategories`, e.g. the owner's «Табак») are not proposed.
 */
export function detect(charges: readonly Charge[], today: string, options: { excludedCategories?: ReadonlySet<string> } = {}): Subscription[] {
  const excluded = new Set([...habitCategories, ...options.excludedCategories ?? []]);
  const groups = new Map<string, Item[]>();
  const keys = new Map<string, string | null>();
  // Thousands of charges share a few hundred dates.
  const dayOf = new Map<string, number>();
  for (const row of charges) {
    if (!eligible(row)) continue;
    // One look per distinct description: transfers to people and top-ups have no key.
    let key = keys.get(row.description);
    if (key === undefined) {
      key = notSubscription.test(row.description) ? null : payeeKey(row.description);
      keys.set(row.description, key);
    }
    if (key === null) continue;
    const group = `${key}\u0000${row.currency}`;
    // `eligible` keeps debits only: the amount is the minor units after the minus.
    let day = dayOf.get(row.date);
    if (day === undefined) {
      day = dayNumber(row.date);
      dayOf.set(row.date, day);
    }
    const item = { row, day, size: Number(row.minor.slice(1)), order: 0 };
    const list = groups.get(group);
    if (list) list.push(item);
    else groups.set(group, [item]);
  }
  const found: Subscription[] = [];
  for (const [group, items] of groups) {
    if (items.length < 2) continue;
    const key = group.slice(0, group.indexOf("\u0000"));
    // The sort is stable: charges of one day keep the order they came in (the same input gives the same runs).
    items.sort((a, b) => a.day - b.day);
    items.forEach((item, index) => { item.order = index; });
    const validRows = (rows: readonly Charge[], period: Period, dense = false) =>
      rows.length >= (dense ? Math.max(periods[period].minimum, denseMinimum) : periods[period].minimum) && fits(rows, period, dense)
      && (period !== "week" || stableAmounts(rows, 2n));
    const accepted: { rows: Charge[]; period: Period; doubles: Charge[] }[] = [];
    // A payee charged once a period on a steady day is one subscription whatever its amounts (a utility bill).
    const all = items.map(item => item.row);
    // Under half a year of charges, their amounts must agree within the run's 15 %.
    const whole = order.find(period => validRows(all, period) && (all.length >= denseMinimum || stableAmounts(all, 15n)));
    if (whole) accepted.push({ rows: all, period: whole, doubles: [] });
    else {
      // Busy: more days with a purchase than two a month (several plans charged on one day do not make a payee busy).
      const months = (items[items.length - 1].day - items[0].day) / periods.month.average + 1;
      const dense = new Set(items.map(item => item.day)).size > busyPerMonth * months;
      const taken = new Set<Item>();
      const habitual = new Set<Item>();
      // At a busy payee a quarter or a year apart always has look-alikes: only weeks and months are searched there.
      for (const period of dense ? busyOrder : order) {
        const valid = (run: readonly Item[], strict = false) => validRows(run.map(item => item.row).sort(byDate), period, strict);
        for (const run of joined(runs(items, period, taken, habitual, valid, dense), period)) {
          const schedule = run.map(item => item.row).sort(byDate);
          if (!fits(schedule, period)) continue;
          // A second charge of about the same amount on a day of the run is a double charge of this subscription.
          const reference = medianOf(run.map(item => item.size));
          const onDays = new Set(run.map(item => item.day));
          const doubles = items.filter(item => !taken.has(item) && onDays.has(item.day) && near(item.size, reference));
          for (const item of doubles) taken.add(item);
          accepted.push({ rows: schedule, period, doubles: doubles.map(item => item.row) });
        }
      }
    }
    for (const { rows: schedule, period, doubles } of accepted) {
      const defaults = defaultsOf(schedule);
      if (defaults.category !== null && excluded.has(defaults.category)) continue;
      const rows = [...schedule, ...doubles].sort(byDate);
      const latest = rows[rows.length - 1];
      const measured = measure(rows, period, today);
      found.push({
        id: `d-${shortHash(JSON.stringify([key, latest.currency, rows[0].account, rows[0].id]))}`,
        origin: "detected", title: titleOf(latest.description), key, currency: latest.currency, region: defaults.region, period,
        sphere: defaults.sphere, category: defaults.category, expectedMinor: measured.lastMinor, ...measured,
        hidden: false, cancelledOn: null, afterCancel: 0, parts: [], edited: [], orphan: false, operations: rows,
      });
    }
  }
  return found.sort(listOrder);
}
