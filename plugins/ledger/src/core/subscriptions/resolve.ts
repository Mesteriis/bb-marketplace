// The owner's subscriptions: what is found in the debits with his decisions on top, and the ones he added himself.
import { textMatcher } from "../personal/rules.ts";
import { addPeriods } from "./dates.ts";
import { defaultsOf, detect, eligible, listOrder, measure } from "./detect.ts";
import type { Charge, Decision, DetectedDecision, ManualDecision, Subscription } from "./model.ts";

export type { Decision } from "./model.ts";

const refOf = (row: { account: string; id: string }) => JSON.stringify([row.account, row.id]);
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byDate = (a: Charge, b: Charge) => compare(a.date, b.date) || compare(a.account, b.account) || compare(a.id, b.id);

/** Rolls a date forward by whole periods until it is today or later. */
function rolled(date: string, period: Subscription["period"], today: string) {
  let step = 0;
  let next = date;
  while (next < today && step < 5000) next = addPeriods(date, period, ++step);
  return next;
}

/** The debits a manual subscription's template takes: matching description, and its account and currency if set. */
function claimed(decision: ManualDecision, charges: readonly Charge[]) {
  if (!decision.match) return [];
  const test = textMatcher(decision.match);
  return charges.filter(row => eligible(row) && row.currency === decision.currency
    && (!decision.account || row.account === decision.account) && test(row.description));
}

function manualView(decision: ManualDecision, rows: Charge[], today: string): Subscription {
  const operations = [...rows].sort(byDate);
  const measured = operations.length ? measure(operations, decision.period, today) : null;
  const nextDate = measured?.nextDate ?? rolled(decision.nextDate, decision.period, today);
  return {
    id: decision.id, origin: "manual", title: decision.title, key: null, currency: decision.currency, region: decision.region,
    period: decision.period, sphere: decision.sphere, category: decision.category,
    amount: measured?.amount ?? { kind: "stable" }, expectedMinor: decision.minor,
    lastDate: measured?.lastDate ?? null, lastMinor: measured?.lastMinor ?? null, nextDate,
    state: decision.cancelled ? "cancelled" : measured?.state ?? "active",
    priceRise: measured?.priceRise ?? false, priceHistory: measured?.priceHistory ?? [], total12mMinor: measured?.total12mMinor ?? "0",
    hidden: Boolean(decision.hidden), cancelledOn: decision.cancelled ?? null,
    edited: ["title", "period", "minor", "sphere", "category"], operations,
  };
}

/** A found subscription with the owner's fields over the found ones, its merged subscriptions' charges included. */
function detectedView(found: Subscription, decision: DetectedDecision | undefined, absorbed: readonly Subscription[], today: string) {
  if (!decision) return found;
  const operations = [...found.operations, ...absorbed.flatMap(row => row.operations)].sort(byDate);
  const period = decision.period ?? found.period;
  const measured = measure(operations, period, today);
  const defaults = defaultsOf(operations);
  const edited: Subscription["edited"] = [];
  if (decision.title !== undefined) edited.push("title");
  if (decision.period !== undefined) edited.push("period");
  if (decision.minor !== undefined) edited.push("minor");
  if (decision.sphere !== undefined) edited.push("sphere");
  if (decision.category !== undefined) edited.push("category");
  return {
    ...found, ...measured, id: decision.id, period,
    title: decision.title ?? found.title,
    expectedMinor: decision.minor ?? measured.lastMinor,
    sphere: decision.sphere ?? defaults.sphere,
    category: decision.category !== undefined ? decision.category : defaults.category,
    state: decision.cancelled ? "cancelled" as const : measured.state,
    hidden: Boolean(decision.hidden), cancelledOn: decision.cancelled ?? null, edited, operations,
  };
}

/**
 * Found subscriptions and the owner's decisions. A decision keeps to the found subscription with its id, or else to the
 * one that shares most of its operations (the id moves when older statements arrive); the subscription keeps the
 * decision's id. Debits a manual template takes are not searched for subscriptions.
 */
export function resolveSubscriptions(charges: readonly Charge[], decisions: readonly Decision[], today: string,
  options: { excludedCategories?: ReadonlySet<string> } = {}): Subscription[] {
  const manual = decisions.filter((row): row is ManualDecision => row.kind === "manual");
  const taken = new Map(manual.map(row => [row.id, claimed(row, charges)]));
  const claimedRefs = new Set([...taken.values()].flatMap(rows => rows.map(refOf)));
  const found = detect(claimedRefs.size ? charges.filter(row => !claimedRefs.has(refOf(row))) : charges, today, options);

  const byId = new Map(found.map(row => [row.id, row]));
  const detectedDecisions = decisions.filter((row): row is DetectedDecision => row.kind === "detected");
  const decisionById = new Map(detectedDecisions.map(row => [row.id, row]));
  const foundOf = new Map<string, Subscription>();
  const used = new Set<Subscription>();
  // Decisions whose id is still found first, then the rest by overlap of operations.
  for (const decision of detectedDecisions) {
    const same = byId.get(decision.id);
    if (same && !used.has(same)) {
      foundOf.set(decision.id, same);
      used.add(same);
    }
  }
  for (const decision of detectedDecisions) {
    if (foundOf.has(decision.id)) continue;
    const refs = new Set(decision.operations.map(([account, id]) => refOf({ account, id })));
    let best: Subscription | undefined;
    let overlap = 0;
    for (const row of found) {
      if (used.has(row)) continue;
      const shared = row.operations.filter(item => refs.has(refOf(item))).length;
      if (shared > overlap) {
        best = row;
        overlap = shared;
      }
    }
    if (best) {
      foundOf.set(decision.id, best);
      used.add(best);
    }
  }

  const absorbed = new Map<string, Subscription[]>();
  const mergedAway = new Set<Subscription>();
  for (const [id, row] of foundOf) {
    const decision = decisionById.get(id)!;
    if (!decision.mergedInto || !foundOf.has(decision.mergedInto) || decision.mergedInto === decision.id) continue;
    absorbed.set(decision.mergedInto, [...absorbed.get(decision.mergedInto) ?? [], row]);
    mergedAway.add(row);
  }
  const decisionOf = new Map([...foundOf].map(([id, row]) => [row, decisionById.get(id)!]));
  const result: Subscription[] = [];
  for (const row of found) {
    if (mergedAway.has(row)) continue;
    const decision = decisionOf.get(row);
    result.push(detectedView(row, decision, decision ? absorbed.get(decision.id) ?? [] : [], today));
  }
  for (const decision of manual) result.push(manualView(decision, taken.get(decision.id) ?? [], today));
  return result.sort(listOrder);
}
