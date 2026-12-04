// Finding subscriptions in the owner's debits: the same payee and currency, charged again and again on a schedule.
import { neutralSpheres } from "../personal/label.ts";
import { payeeWords } from "../text/payee.ts";
import { addPeriods, dayNumber, daysBetween, periods, periodsDay, scheduleOf } from "./dates.ts";
import type { Charge, Period, Region, Subscription, SubscriptionSphere } from "./model.ts";

export type { Charge } from "./model.ts";

/** Words with three digits or more (references, dates, card tails) never tell two payees apart. */
const numbered = /\d.*\d.*\d/u;

/** Words that name a product of a payee: «Amazon Prime» is not an Amazon purchase, «Google One» is not Google Play. */
const productWords = new Set(["prime", "one", "plus", "premium", "pro", "subscription", "subscr", "sub", "suscripcion", "membership",
  "family", "pass", "music", "cloud", "storage"]);
/** Spellings of a product word transliteration gives («Плюс» → plyus). */
const productAliases: Record<string, string> = { plyus: "plus", premium: "premium", prem: "premium" };

/**
 * The payee of a description: its distinctive name — the payee's first name word (transliterated and brought to one
 * spelling by `payeeWords`, or a known abbreviation's whole name), then its product word if it names one («amazon prime»,
 * «google one», «disney plus»; «+» reads as «plus»), then the kinds of place. Tails that vary («Amsterdam NL»,
 * «g.co/helppay»), card masks, numbers, dates, cities and words about how it was paid do not split a subscription;
 * several subscriptions of one payee are told apart by amount and day. Null without a name.
 */
export function payeeKey(description: string): string | null {
  const parts = payeeParts(description);
  return parts && [parts.brand, ...parts.product ? [parts.product] : [], ...parts.kinds].join(" ");
}

/** The payee's brand: the first name word of a description or a title; null without a name. */
export const payeeBrand = (description: string) => payeeParts(description)?.brand ?? null;

/** The payee's brand, product word and kinds of place; null without a name. */
function payeeParts(description: string) {
  const { names, whole, kinds } = payeeWords(description.replace(/\+/gu, " plus "));
  const kept = names.filter(word => !numbered.test(word));
  const brand = kept[0] ?? whole[0];
  if (!brand) return null;
  const product = kept.slice(1).map(word => productAliases[word] ?? word).find(word => productWords.has(word));
  return { brand, product, kinds: [...kinds].sort() };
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
  && !neutralSpheres.has(row.sphere);

/** Each charge's step from the first, when the charges keep to the period's schedule; otherwise null. */
function fits(rows: readonly Charge[], period: Period, strict = false) {
  const { tolerance, average, minimum } = periods[period];
  if (rows.length < minimum) return false;
  const first = rows[0].date;
  const firstDay = dayNumber(first);
  const at = scheduleOf(first, period);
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
    const offset = current - at(step);
    low = Math.min(low, offset);
    high = Math.max(high, offset);
    if (high - low > 2 * tolerance) return false;
  }
  // A week has no missed steps: a weekly habit with gaps is shopping, not a subscription.
  return period === "week" || strict ? gaps === 0 : gaps <= Math.floor((rows.length - 1) / 4);
}

const order: readonly Period[] = ["week", "month", "quarter", "year"];
/** At a busy payee only months: a weekly «subscription» there is a habit (a café's 1,80); the owner may add one himself. */
const busyOrder: readonly Period[] = ["month"];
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
/** `name` — the payee key with the product word («amazon prime»): it splits a busy brand into its products. */
type Item = { row: Charge; day: number; size: number; order: number; name: string };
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
type Lanes = { first: number; lanes: ({ items: Item[]; days: number[] } | undefined)[]; days: number[] };
/** The group's charges by size lane, each lane in day order; an array from the smallest lane. */
function lanesOf(items: readonly Item[]): Lanes {
  let first = Infinity;
  for (const item of items) first = Math.min(first, laneOf(item.size));
  const lanes: Lanes["lanes"] = [];
  for (const item of items) {
    const index = laneOf(item.size) - first;
    const found = lanes[index] ?? (lanes[index] = { items: [], days: [] });
    found.items.push(item);
    found.days.push(item.day);
  }
  return { first, lanes, days: items.map(item => item.day) };
}
const near = (size: number, reference: number) => Math.abs(size - reference) * 100 <= reference * amountTolerance;
/** A payee with more charges than this per month is busy (a supermarket, a café, a marketplace). */
const busyPerMonth = 2;
/** A run at a busy payee needs four charges without a gap to be shown at all («Похоже»). */
const busyMinimum = 4;
/** Half a year of charges: enough for «Подписка» where the evidence is otherwise thin. */
const confident = 6;
const empty: ReadonlySet<Item> = new Set();
const medianOf = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/**
 * Runs of one payee and currency on one period. From each charge not yet taken, the run looks for the next charge one
 * (or, skipping a missed one, two) periods after its first, inside a band of twice the tolerance around the schedule and
 * within 15 % of its median amount; the closest one joins. Several subscriptions of one payee on different days and
 * amounts become separate runs; a purchase that fits no schedule stays alone. A run where other charges of the same size
 * crowd its days is a habit (a bakery every morning), not a subscription.
 */
function runs(items: readonly Item[], lanes: Lanes, period: Period, taken: Set<Item>, habitual: Set<Item>,
  valid: (run: readonly Item[], strict: boolean) => boolean,
  dense: boolean, product: boolean) {
  const { tolerance, minimum } = periods[period];
  // A week needs a steady price (±2 %): only such charges are linked, instead of building long runs to throw away. At a
  // busy payee a run is a fixed price (±2 %) too: a price change there continues it as a tail (below) or joins two runs.
  const percent = period === "week" || dense ? 2 : amountTolerance;
  // A run with a fixed price (three charges within 2 %) takes the next one within 5 % only: a purchase of a near amount
  // does not stick to it; a price rise starts a run of its own, joined afterwards.
  let fixed = false;
  const close = (size: number, reference: number) =>
    Math.abs(size - reference) * 100 <= reference * (fixed ? Math.min(percent, 5) : percent);
  /**
   * Look-alikes count within 15 % — at a busy payee within 2 %, the same price: a neighbouring subscription of a near
   * amount (8,55 beside 9,62) is no look-alike there, a purchase of the very price is.
   */
  const lookalike = dense ? (size: number, reference: number) => Math.abs(size - reference) * 100 <= reference * 2 : near;
  /** Charges within 15 % of `reference` from day `from` to day `to`, in lanes of neighbouring sizes; `visit` stops on true. */
  const scan = (reference: number, from: number, to: number, visit: (item: Item) => boolean | void, link = false, wide = false) => {
    const lane = laneOf(reference) - lanes.first;
    // Lanes are 7,5 % wide: within 2 % the next lane on each side is enough, within 15 % two.
    const span = (link ? percent : dense && !wide ? 2 : amountTolerance) <= 5 ? 1 : 2;
    for (let index = Math.max(lane - span, 0); index <= lane + span && index < lanes.lanes.length; index++) {
      const found = lanes.lanes[index];
      if (!found) continue;
      for (let at = firstIndex(found.days, from); at < found.items.length && found.days[at] <= to; at++) {
        const item = found.items[at];
        if ((link ? close(item.size, reference) : wide ? near(item.size, reference) : lookalike(item.size, reference))
          && visit(item) === true) return;
      }
    }
  };
  /**
   * Look-alikes of a charge: other charges of about its amount (within the run's 15 %) less than half a period away —
   * a run could not be told apart from them (weekly shopping seen month by month, a marketplace's frequent 4,99).
   * A charge on the very same day is another seat or plan, not a look-alike. Counting stops past `limit`.
   */
  // At a busy payee the habit is judged over half a month around each charge, whatever the period: a café's weekly 1,80.
  const reach = Math.max(Math.floor(periods[period].average / 2), dense ? 15 : 0);
  const crowd = (item: Item, reference: number, run: ReadonlySet<Item>, limit = Infinity, wide = false) => {
    let count = 0;
    scan(reference, item.day - reach, item.day + reach, other => other.day !== item.day && !run.has(other) && ++count > limit, false, wide);
    return count;
  };
  const found: { run: Item[]; tier: Tier }[] = [];
  for (const start of items) {
    // Crowded at a shorter period's tolerance is crowded at every longer one: remembered across periods.
    if (taken.has(start) || habitual.has(start)) continue;
    // No run starts from a purchase with look-alikes all around it (a supermarket's day-to-day buying).
    // A start with look-alikes within 15 % on both sides is a purchase among purchases: the run, if any, is picked up from
    // its next charge (a cheap cut for a supermarket's thousands of purchases).
    if (crowd(start, start.size, empty, 1, true) > 1) {
      habitual.add(start);
      continue;
    }
    const run = [start];
    const members = new Set([start]);
    const at = scheduleOf(start.row.date, period);
    let step = 0;
    let low = 0;
    let high = 0;
    for (;;) {
      // A busy payee's run is a fixed price: its first charge is the reference, no median to recount at every step.
      const reference = dense ? start.size : medianOf(run.map(item => item.size));
      fixed = run.length >= 3 && (dense || run.every(item => Math.abs(item.size - reference) * 100 <= reference * 2));
      let best: { item: Item; step: number; offset: number; score: number } | undefined;
      for (const ahead of period === "week" ? [1] : [1, 2]) {
        const target = at(step + ahead);
        // Within the tolerance of the schedule's middle so far, and the whole run within two tolerances.
        const middle = (low + high) / 2;
        const from = Math.max(target + high - 2 * tolerance, Math.ceil(target + middle - tolerance));
        const to = Math.min(target + low + 2 * tolerance, Math.floor(target + middle + tolerance));
        scan(reference, from, to, item => {
          if (taken.has(item) || members.has(item)) return;
          const offset = item.day - target;
          // A day off the schedule costs a point, 10 % off the amount four: a purchase of another amount near the day
          // does not take the place of the subscription's own charge.
          const score = Math.abs(offset - (low + high) / 2) + Math.abs(item.size - reference) / reference * 40;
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
    if (run.length < (dense ? Math.max(minimum, busyMinimum) : minimum) || !valid(run, dense)) continue;
    const rows = run.map(item => item.row);
    const reference = medianOf(run.map(item => item.size));
    // Charges with look-alikes around them (about the same amount on another day less than half a period away).
    const crowded = run.filter(item => crowd(item, reference, members, 0) > 0).length;
    let tier = tierOf({ rows, crowded, dense, product, period });
    // A run with no tier leaves its charges free for the next start and the next period.
    if (!tier) continue;
    if (fixed && period !== "week") {
      const before = run.length;
      // A fixed price that changed by more than the link allows (36,37 → 41,72): the run goes on with the new price when it
      // holds on the same schedule for two charges at least; a single purchase of another amount is no price change.
      const extend = () => {
        const tail: Item[] = [];
        const base = medianOf(run.map(member => member.size));
        let tailStep = step;
        let tailLow = low;
        let tailHigh = high;
        let price = 0;
        for (;;) {
          let pick: { item: Item; step: number; offset: number; score: number } | undefined;
          for (const ahead of [1, 2]) {
            const target = at(tailStep + ahead);
            const from = target + tailHigh - 2 * tolerance;
            const to = target + tailLow + 2 * tolerance;
            for (let index = firstIndex(lanes.days, from); index < items.length && lanes.days[index] <= to; index++) {
              const item = items[index];
              if (taken.has(item) || members.has(item) || tail.includes(item)) continue;
              const fits = price ? Math.abs(item.size - price) * 100 <= price * 2
                : Math.abs(item.size - base) * 100 <= base * 25 && Math.abs(item.size - base) * 100 > base * 5;
              if (!fits) continue;
              const offset = item.day - target;
              const score = Math.abs(offset - (tailLow + tailHigh) / 2);
              if (!pick || score < pick.score) pick = { item, step: tailStep + ahead, offset, score };
            }
            if (pick) break;
          }
          if (!pick) break;
          tail.push(pick.item);
          price = price || pick.item.size;
          tailStep = pick.step;
          tailLow = Math.min(tailLow, pick.offset);
          tailHigh = Math.max(tailHigh, pick.offset);
        }
        if (tail.length >= 2) {
          for (const item of tail) {
            run.push(item);
            members.add(item);
          }
          step = tailStep;
          low = tailLow;
          high = tailHigh;
        }
      };
      extend();
      if (run.length > before) {
        // The longer run is judged again (each charge against its own price); one that breaks the schedule drops the tail.
        const crowdedNow = run.filter(item => crowd(item, item.size, members, 0) > 0).length;
        const longer = valid(run, dense) ? tierOf({ rows: run.map(item => item.row), crowded: crowdedNow, dense, product, period }) : null;
        if (longer) tier = longer;
        else for (const item of run.splice(before)) members.delete(item);
      }
    }
    for (const item of run) taken.add(item);
    found.push({ run, tier });
  }
  return found;
}

type Tier = "high" | "medium";

/** The amounts change by more than 2 % at most once: a fixed price, or one price change. */
function onePrice(rows: readonly Charge[]) {
  let changes = 0;
  for (let index = 1; index < rows.length; index++) {
    const before = Number(rows[index - 1].minor.slice(1));
    if (Math.abs(Number(rows[index].minor.slice(1)) - before) * 100 > before * 2 && ++changes > 1) return false;
  }
  return true;
}

/**
 * How sure the run is a subscription. «Подписка» (`high`): at a quiet payee — no look-alikes and, under half a year, a
 * steady price (±5 %), or four charges and more of a steady price with look-alikes around half of them at most (180 € a
 * month beside separate payments of about 187 €); at a busy payee — half a year of charges, look-alikes around a quarter
 * of them at most (the same 8,99 bought on another day is noise), and a fixed price with one change at most or a product
 * word in the name («prime», «one»). «Похоже» (`medium`): look-alikes around half the charges at most. Otherwise none.
 */
function tierOf({ rows, crowded, dense, product, period }: { rows: readonly Charge[]; crowded: number; dense: boolean; product: boolean;
  period: Period }): Tier | null {
  const length = rows.length;
  if (dense) {
    if (length >= confident && crowded * 4 <= length && (product || onePrice(rows))) return "high";
    return crowded * 2 <= length ? "medium" : null;
  }
  if (crowded === 0 && (length >= confident || stableAmounts(rows, 5n))) return "high";
  if (period !== "year" && length >= 4 && stableAmounts(rows, 5n) && crowded * 2 <= length) return "high";
  return crowded * 2 <= length ? "medium" : null;
}

/**
 * Runs of one period where one starts a period or two after the other ends: one subscription whose price changed by
 * more than the run allows (a plan moved from 20 € to 30 €).
 */
function joined(found: readonly { run: Item[]; tier: Tier }[], period: Period) {
  const { tolerance } = periods[period];
  const sorted = [...found].sort((a, b) => a.run[0].day - b.run[0].day);
  const result: { run: Item[]; tier: Tier }[] = [];
  for (const next of sorted) {
    const before = result.find(earlier => {
      const last = earlier.run[earlier.run.length - 1];
      if (!(last.day < next.run[0].day && [1, 2].some(ahead =>
        Math.abs(next.run[0].day - periodsDay(last.row.date, period, ahead)) <= 2 * tolerance))) return false;
      // Joined only if the whole still keeps the schedule: a plan that ended and another one with a wandering day stay
      // two subscriptions (the first one as history).
      return fits([...earlier.run, ...next.run].map(item => item.row), period);
    });
    if (before) {
      before.run.push(...next.run);
      if (next.tier === "high") before.tier = "high";
    } else result.push({ run: [...next.run], tier: next.tier });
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
  "internal transfer to contract", "recarga de tarjetas? prepago", "transferencia a ", "traspaso", "перевод между счетами",
  "top-?up", "пополнени",
].join("|"), "iu");

/**
 * Subscriptions found in the debits as they are, without the owner's decisions. Runs whose charges mostly stand in a
 * habit category (and `excludedCategories`, e.g. the owner's «Табак») are not proposed.
 */
export function detect(charges: readonly Charge[], today: string, options: { excludedCategories?: ReadonlySet<string> } = {}): Subscription[] {
  const excluded = new Set([...habitCategories, ...options.excludedCategories ?? []]);
  const groups = new Map<string, Item[]>();
  // One look per currency and distinct description: its group, or null (transfers to people, top-ups, no name).
  const groupOf = new Map<string, Map<string, { list: Item[]; name: string } | null>>();
  // Thousands of charges share a few hundred dates.
  const dayOf = new Map<string, number>();
  for (const row of charges) {
    if (!eligible(row)) continue;
    let byDescription = groupOf.get(row.currency);
    if (!byDescription) groupOf.set(row.currency, byDescription = new Map());
    let found = byDescription.get(row.description);
    if (found === undefined) {
      // Grouped by brand: «SPOTIFY P1234» and «Spotify Premium», «Яндекс» and «Яндекс Плюс» are one payee; a busy brand
      // is split by its products below (Amazon Prime apart from the purchases).
      const parts = notSubscription.test(row.description) ? null : payeeParts(row.description);
      if (parts === null) found = null;
      else {
        const group = `${[parts.brand, ...parts.kinds].join(" ")}\u0000${row.currency}`;
        const list = groups.get(group) ?? [];
        groups.set(group, list);
        found = { list, name: [parts.brand, ...parts.product ? [parts.product] : [], ...parts.kinds].join(" ") };
      }
      byDescription.set(row.description, found);
    }
    if (found === null) continue;
    // `eligible` keeps debits only: the amount is the minor units after the minus.
    let day = dayOf.get(row.date);
    if (day === undefined) {
      day = dayNumber(row.date);
      dayOf.set(row.date, day);
    }
    found.list.push({ row, day, size: Number(row.minor.slice(1)), order: 0, name: found.name });
  }
  const result: Subscription[] = [];
  const busy = (items: readonly Item[]) => {
    const months = (items[items.length - 1].day - items[0].day) / periods.month.average + 1;
    return new Set(items.map(item => item.day)).size > busyPerMonth * months;
  };
  const queue = [...groups].map(([group, items]) => ({ key: group.slice(0, group.indexOf("\u0000")), items, split: false }));
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { items } = next;
    let { key } = next;
    if (items.length < 2) continue;
    // The sort is stable: charges of one day keep the order they came in (the same input gives the same runs).
    // By day, then in the order they came (the same input gives the same runs): a numeric sort of day and index.
    const keys = new Float64Array(items.length);
    for (let index = 0; index < items.length; index++) keys[index] = items[index].day * 1_048_576 + index;
    keys.sort();
    const ordered = Array.from(keys, key => items[key % 1_048_576]);
    for (let index = 0; index < ordered.length; index++) {
      items[index] = ordered[index];
      items[index].order = index;
    }
    const names = new Set(items.map(item => item.name));
    // A busy brand with several products is searched product by product (Amazon Prime among the Amazon purchases).
    if (!next.split && names.size > 1 && busy(items)) {
      for (const name of names) queue.push({ key: name, items: items.filter(item => item.name === name), split: true });
      continue;
    }
    // The product word counts when the whole group carries it.
    if (names.size === 1) key = [...names][0];
    const validRows = (rows: readonly Charge[], period: Period, dense = false) =>
      rows.length >= (dense ? Math.max(periods[period].minimum, busyMinimum) : periods[period].minimum) && fits(rows, period, dense)
      && (period !== "week" || stableAmounts(rows, 2n));
    const accepted: { rows: Charge[]; period: Period; doubles: Charge[]; tier: Tier }[] = [];
    // A payee charged once a period on a steady day is one subscription whatever its amounts (a utility bill).
    const all = items.map(item => item.row);
    // Under half a year of charges, their amounts must agree within the run's 15 %.
    const whole = order.find(period => validRows(all, period) && (all.length >= confident || stableAmounts(all, 15n)));
    if (whole) accepted.push({ rows: all, period: whole, doubles: [], tier: "high" });
    else {
      // Busy: more days with a purchase than two a month (several plans charged on one day do not make a payee busy).
      const dense = busy(items);
      // Built once per payee: every period's search looks charges up by size lane.
      const lanes = lanesOf(items);
      const taken = new Set<Item>();
      const habitual = new Set<Item>();
      // At a busy payee only months are searched (see `busyOrder`).
      for (const period of dense ? busyOrder : order) {
        const valid = (run: readonly Item[], strict = false) => validRows(run.map(item => item.row).sort(byDate), period, strict);
        for (const { run, tier } of joined(runs(items, lanes, period, taken, habitual, valid, dense, key.includes(" ")), period)) {
          const schedule = run.map(item => item.row).sort(byDate);
          if (!fits(schedule, period)) continue;
          // A second charge of about the same amount on a day of the run is a double charge of this subscription.
          const reference = medianOf(run.map(item => item.size));
          const onDays = new Set(run.map(item => item.day));
          // A double charge is the same amount again (±2 %), not another purchase that day.
          const doubles = items.filter(item => !taken.has(item) && onDays.has(item.day)
            && Math.abs(item.size - reference) * 100 <= reference * 2);
          for (const item of doubles) taken.add(item);
          accepted.push({ rows: schedule, period, doubles: doubles.map(item => item.row), tier });
        }
      }
    }
    for (const { rows: schedule, period, doubles, tier } of accepted) {
      const defaults = defaultsOf(schedule);
      if (defaults.category !== null && excluded.has(defaults.category)) continue;
      const rows = [...schedule, ...doubles].sort(byDate);
      const latest = rows[rows.length - 1];
      const measured = measure(rows, period, today);
      result.push({
        id: `d-${shortHash(JSON.stringify([key, latest.currency, rows[0].account, rows[0].id]))}`,
        origin: "detected", title: titleOf(latest.description), key, currency: latest.currency, region: defaults.region, period,
        sphere: defaults.sphere, category: defaults.category, expectedMinor: measured.lastMinor, ...measured,
        hidden: false, cancelledOn: null, afterCancel: 0, parts: [], edited: [], orphan: false, confidence: tier, reimbursedBy: null,
        clientGone: false, duplicateOf: null,
        operations: rows,
      });
    }
  }
  return result.sort(listOrder);
}
