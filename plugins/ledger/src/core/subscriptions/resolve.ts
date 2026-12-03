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

const refsSet = (anchor: readonly (readonly [string, string])[]) => new Set(anchor.map(([account, id]) => JSON.stringify([account, id])));

/** Cancellation in force on `today`, and charges dated after the cancellation day. */
function cancellation(cancelled: string | undefined, operations: readonly Charge[], today: string) {
  return {
    cancelledNow: Boolean(cancelled && cancelled <= today),
    afterCancel: cancelled ? operations.filter(row => row.date > cancelled).length : 0,
  };
}

function manualView(decision: ManualDecision, rows: Charge[], today: string): Subscription {
  const operations = [...rows].sort(byDate);
  const measured = operations.length ? measure(operations, decision.period, today) : null;
  const nextDate = measured?.nextDate ?? rolled(decision.nextDate, decision.period, today);
  const { cancelledNow, afterCancel } = cancellation(decision.cancelled, operations, today);
  return {
    id: decision.id, origin: "manual", title: decision.title, key: null, currency: decision.currency, region: decision.region,
    period: decision.period, sphere: decision.sphere, category: decision.category,
    amount: measured?.amount ?? { kind: "stable" }, expectedMinor: decision.minor,
    lastDate: measured?.lastDate ?? null, lastMinor: measured?.lastMinor ?? null, nextDate,
    state: cancelledNow ? "cancelled" : measured?.state ?? "active",
    priceRise: measured?.priceRise ?? false, priceHistory: measured?.priceHistory ?? [], total12mMinor: measured?.total12mMinor ?? "0",
    doubleCharges: measured?.doubleCharges ?? [], hidden: Boolean(decision.hidden), cancelledOn: decision.cancelled ?? null,
    afterCancel, parts: [], orphan: false, confidence: "high", edited: ["title", "period", "minor", "sphere", "category"], operations,
  };
}

/** A found subscription with the owner's fields over the found ones, its merged parts' charges included. */
function detectedView(found: Subscription, decision: DetectedDecision, parts: readonly { part: string; found?: Subscription }[],
  today: string): Subscription {
  const absorbed = parts.flatMap(item => item.found ? [item.found] : []);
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
  const { cancelledNow, afterCancel } = cancellation(decision.cancelled, operations, today);
  return {
    ...found, ...measured, id: decision.id, period,
    title: decision.title ?? found.title,
    expectedMinor: decision.minor ?? measured.lastMinor,
    sphere: decision.sphere ?? defaults.sphere,
    category: decision.category !== undefined ? decision.category : defaults.category,
    state: cancelledNow ? "cancelled" : measured.state,
    hidden: Boolean(decision.hidden), cancelledOn: decision.cancelled ?? null, afterCancel, edited, operations,
    // The owner's «Да, подписка» outweighs the search; a merged part found sure makes the whole sure.
    confidence: decision.confirmed || found.confidence === "high" || absorbed.some(row => row.confidence === "high") ? "high" : "medium",
    parts: parts.map(item => ({ part: item.part, title: item.found?.title ?? "Операций нет", operations: item.found?.operations.length ?? 0 })),
  };
}

/**
 * A decision none of whose operations is found any more (deleted from ZenMoney, become transfers): it is not lost
 * silently but kept among the hidden ones, «операции не найдены», under what the owner saw when he decided.
 */
function orphanView(decision: DetectedDecision, today: string): Subscription {
  const seen = decision.seen ?? { title: "Подписка без операций", currency: "EUR", region: "ES" as const, period: "month" as const };
  return {
    id: decision.id, origin: "detected", title: decision.title ?? seen.title, key: null, currency: seen.currency, region: seen.region,
    period: decision.period ?? seen.period, sphere: decision.sphere ?? "personal", category: decision.category ?? null,
    amount: { kind: "stable" }, expectedMinor: decision.minor ?? "0", lastDate: null, lastMinor: null, nextDate: today,
    state: "likely_cancelled", priceRise: false, priceHistory: [], total12mMinor: "0", doubleCharges: [], hidden: true,
    cancelledOn: decision.cancelled ?? null, afterCancel: 0, parts: [], orphan: true, confidence: "high", edited: [], operations: [],
  };
}

/**
 * Found subscriptions and the owner's decisions. Every anchor (a decision's own and each merged part) claims the found
 * subscription sharing most of its operations, the largest overlaps first, each found subscription once: the computed id
 * plays no part, so older statements, renamed descriptions or another split of tariffs keep a decision where it was, and
 * a decision whose operations are gone is left out rather than carried to another subscription. A decided subscription
 * shows the decision's id. Debits a manual template takes are not searched for subscriptions.
 */
export function resolveSubscriptions(charges: readonly Charge[], decisions: readonly Decision[], today: string,
  options: { excludedCategories?: ReadonlySet<string> } = {}): Subscription[] {
  const manual = decisions.filter((row): row is ManualDecision => row.kind === "manual");
  const taken = new Map(manual.map(row => [row.id, claimed(row, charges)]));
  const claimedRefs = new Set([...taken.values()].flatMap(rows => rows.map(refOf)));
  const found = detect(claimedRefs.size ? charges.filter(row => !claimedRefs.has(refOf(row))) : charges, today, options);

  const owner = new Map<string, number>();
  found.forEach((row, index) => { for (const item of row.operations) owner.set(refOf(item), index); });
  const detectedDecisions = decisions.filter((row): row is DetectedDecision => row.kind === "detected");
  type Claim = { decision: DetectedDecision; part: string | null };
  const pairs: { claim: Claim; index: number; overlap: number; order: number }[] = [];
  let order = 0;
  const claim = (item: Claim, anchor: DetectedDecision["anchor"]) => {
    const counts = new Map<number, number>();
    for (const ref of refsSet(anchor)) {
      const index = owner.get(ref);
      if (index !== undefined) counts.set(index, (counts.get(index) ?? 0) + 1);
    }
    const position = order++;
    for (const [index, overlap] of counts) pairs.push({ claim: item, index, overlap, order: position });
  };
  for (const decision of detectedDecisions) {
    claim({ decision, part: null }, decision.anchor);
    for (const part of decision.merged ?? []) claim({ decision, part: part.from }, part.anchor);
  }
  pairs.sort((a, b) => b.overlap - a.overlap || a.order - b.order || a.index - b.index);
  const usedFound = new Set<number>();
  const usedClaim = new Set<string>();
  const assigned = new Map<string, Map<string | null, Subscription>>();
  for (const pair of pairs) {
    const key = JSON.stringify([pair.claim.decision.id, pair.claim.part]);
    if (usedFound.has(pair.index) || usedClaim.has(key)) continue;
    usedFound.add(pair.index);
    usedClaim.add(key);
    const parts = assigned.get(pair.claim.decision.id) ?? new Map<string | null, Subscription>();
    parts.set(pair.claim.part, found[pair.index]);
    assigned.set(pair.claim.decision.id, parts);
  }

  const decisionIds = new Set(decisions.map(row => row.id));
  const result: Subscription[] = [];
  found.forEach((row, index) => {
    if (usedFound.has(index)) return;
    // An undecided subscription never takes an id a decision already shows.
    let id = row.id;
    for (let suffix = 2; decisionIds.has(id); suffix++) id = `${row.id}-${suffix}`;
    result.push({ ...row, id });
  });
  for (const decision of detectedDecisions) {
    const parts = assigned.get(decision.id);
    if (!parts) {
      result.push(orphanView(decision, today));
      continue;
    }
    const base = parts.get(null) ?? [...parts.values()][0];
    const merged = (decision.merged ?? []).map(part => ({ part: part.from, found: parts.get(part.from) }))
      .filter(item => item.found !== base);
    result.push(detectedView(base, decision, merged, today));
  }
  for (const decision of manual) result.push(manualView(decision, taken.get(decision.id) ?? [], today));
  return result.sort(listOrder);
}
