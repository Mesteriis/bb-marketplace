import { newTokens, windowPercent, type UsageGap, type UsageSnapshot } from "../../domain/thread-usage.ts";
import type { UsageFact, UsageFacts } from "../../storage/pipeline-usage-read.ts";
import type { AttemptView } from "./pipeline-attempts.ts";

type ThreadRef = NonNullable<AttemptView["threadRef"]>;
export type UsageReason = UsageGap | "no_measurement" | "no_thread" | "no_main" | "no_turns" | "shared_thread" | "unavailable" | "partial_counts";

export interface UsageTotals {
  readonly knownTokens: number | null;
  readonly newTokens: number | null;
  readonly cacheRead: number | null;
  readonly measured: number;
  readonly sources: number;
  readonly incomplete: boolean;
  readonly reasons: readonly UsageReason[];
  readonly observedAt: number | null;
}

export interface UsageReading {
  readonly knownTokens: number | null;
  readonly newTokens: number | null;
  readonly cacheRead: number | null;
  readonly cacheWrite: number | null;
  readonly observedAt: number | null;
  readonly reasons: readonly UsageReason[];
  readonly model: string | null;
  readonly fallback: { readonly original: string; readonly fallback: string } | null;
  readonly "window": { readonly used: number | null; readonly capacity: number | null; readonly percent: number | null; readonly estimated: boolean } | null;
  readonly measuredTurns: number;
  readonly turnCoverageUnknown: boolean;
}

export type MeasuredAttempt = AttemptView & {
  readonly reading: UsageReading;
  readonly unusual: boolean;
  readonly comparison?: { readonly median: number; readonly samples: number };
  readonly roleTitle?: string;
};
type MainUsage = { readonly threadId: string | null; readonly threadRef: ThreadRef | null; readonly reading: UsageReading };
type Group = UsageTotals & { readonly key: string; readonly label: string };

export interface RunUsage {
  readonly total: UsageTotals;
  readonly attempts: UsageTotals;
  readonly mains: { readonly total: UsageTotals; readonly rows: readonly MainUsage[] };
  readonly stages: readonly Group[];
  readonly cards: readonly Group[];
  readonly roles: readonly Group[];
  readonly models: readonly Group[];
  readonly largest: readonly string[];
}

interface Measurement {
  readonly reading: UsageReading;
}

const noReading = (reason: UsageReason): UsageReading => ({
  knownTokens: null, newTokens: null, cacheRead: null, cacheWrite: null, observedAt: null, reasons: [reason],
  model: null, fallback: null, window: null, measuredTurns: 0, turnCoverageUnknown: false,
});

function windowOf(window: UsageSnapshot["window"]): UsageReading["window"] {
  if (window === null) return null;
  const { used, capacity, estimated } = window;
  return { used, capacity, estimated, percent: windowPercent(window) };
}

function reasonsOf(saved: UsageFact, snapshot: UsageSnapshot, empty: UsageReason): UsageReason[] {
  const reasons = new Set<UsageReason>(snapshot.gaps);
  if (saved.unavailable) reasons.add("unavailable");
  const counts = snapshot.tokens?.total;
  if (counts === undefined) {
    if (reasons.size === 0) reasons.add(empty);
  } else if (counts.total === null || newTokens(counts) === null || counts.cacheRead === null) {
    reasons.add("partial_counts");
  }
  return [...reasons];
}

function hasUnprovedTurns(snapshot: UsageSnapshot): boolean {
  return snapshot.tokens !== null && (snapshot.turns.length === 0 || snapshot.active !== null || snapshot.gaps.length > 0);
}

function latestOf(snapshot: UsageSnapshot): number | null {
  const values = [snapshot.at, snapshot.tokens?.at, snapshot.window?.at, snapshot.model?.at];
  const known = values.flatMap((at) => at ?? []);
  return known.length === 0 ? null : Math.max(...known);
}

function readingOf(saved: UsageFact | undefined, empty: UsageReason): UsageReading {
  if (saved?.shared) return noReading("shared_thread");
  if (saved == null || saved.snapshot === null) return noReading(saved?.unavailable ? "unavailable" : empty);
  const { snapshot } = saved;
  const counts = snapshot.tokens?.total;
  return {
    knownTokens: counts?.total ?? null, newTokens: counts === undefined ? null : newTokens(counts),
    cacheRead: counts?.cacheRead ?? null, cacheWrite: counts?.cacheWrite ?? null,
    observedAt: latestOf(snapshot), reasons: reasonsOf(saved, snapshot, empty),
    model: snapshot.window?.model ?? null, fallback: snapshot.model && { original: snapshot.model.original, fallback: snapshot.model.fallback },
    window: windowOf(snapshot.window), measuredTurns: snapshot.turns.length, turnCoverageUnknown: hasUnprovedTurns(snapshot),
  };
}

function sum(readings: readonly UsageReading[], field: "knownTokens" | "newTokens" | "cacheRead"): number | null {
  const known = readings.flatMap((reading) => reading[field] ?? []);
  if (known.length === 0) return null;
  const value = known.reduce((a, b) => a + b, 0);
  return Number.isSafeInteger(value) ? value : null;
}

function totals(rows: readonly Measurement[]): UsageTotals {
  const readings = rows.map(({ reading }) => reading);
  const measured = readings.filter(({ knownTokens }) => knownTokens !== null).length;
  const reasons = [...new Set(readings.flatMap(({ reasons }) => reasons))];
  const knownTokens = sum(readings, "knownTokens");
  const newTotal = sum(readings, "newTokens");
  const cacheRead = sum(readings, "cacheRead");
  if (measured > 0 && (knownTokens === null || newTotal === null || cacheRead === null) && !reasons.includes("partial_counts")) reasons.push("partial_counts");
  return {
    knownTokens, newTokens: newTotal, cacheRead, measured, sources: readings.length, incomplete: reasons.length > 0,
    reasons, observedAt: readings.reduce<number | null>((latest, { observedAt }) => observedAt === null ? latest : Math.max(latest ?? 0, observedAt), null),
  };
}

function groups(rows: readonly MeasuredAttempt[], group: (row: MeasuredAttempt) => { key: string; label: string } | null): Group[] {
  const bins = new Map<string, { label: string; rows: MeasuredAttempt[] }>();
  for (const row of rows) {
    const id = group(row);
    if (id === null) continue;
    const bin = bins.get(id.key) ?? { label: id.label, rows: [] };
    bin.rows.push(row);
    bins.set(id.key, bin);
  }
  return [...bins].map(([key, { label, rows }]) => ({ key, label, ...totals(rows) }))
    .sort((a, b) => (b.newTokens ?? -1) - (a.newTokens ?? -1));
}

function comparisonKey(row: MeasuredAttempt): string | null {
  const { reading, state, roleId, stageKey, provider, model } = row;
  const actual = reading.model ?? model;
  if (state !== "finished" || reading.reasons.length > 0 || reading.newTokens === null || !roleId || !provider || !actual) return null;
  return JSON.stringify([stageKey, roleId, provider, actual]);
}

function unusual(rows: readonly MeasuredAttempt[]): ReadonlyMap<string, NonNullable<MeasuredAttempt["comparison"]>> {
  const bins = new Map<string, MeasuredAttempt[]>();
  for (const row of rows) {
    const key = comparisonKey(row);
    if (key === null) continue;
    const comparable = bins.get(key) ?? [];
    comparable.push(row);
    bins.set(key, comparable);
  }
  const found = new Map<string, NonNullable<MeasuredAttempt["comparison"]>>();
  for (const bin of bins.values()) {
    if (bin.length < 8) continue;
    bin.sort((a, b) => a.reading.newTokens! - b.reading.newTokens!);
    const middle = Math.floor(bin.length / 2);
    const high = bin[middle]!.reading.newTokens!;
    const low = bin[Math.floor((bin.length - 1) / 2)]!.reading.newTokens!;
    const median = low + (high - low) / 2;
    if (median <= 0) continue;
    for (const row of bin) if (row.reading.newTokens! / 2 >= median) found.set(row.attemptId, { median, samples: bin.length });
  }
  return found;
}

function mainRows(facts: UsageFacts, main: ThreadRef | null, nodeId: string | undefined): MainUsage[] {
  const rows = facts.mains.map((row) => ({
    threadId: row.threadId, threadRef: nodeId === undefined ? null : { nodeId, threadId: row.threadId },
    reading: readingOf(row, row.snapshot?.cursor === 0 ? "no_turns" : "no_measurement"),
  }));
  if (main !== null && !rows.some(({ threadId }) => threadId === main.threadId)) {
    rows.push({ threadId: main.threadId, threadRef: main, reading: noReading("no_measurement") });
  }
  return main === null ? [...rows, { threadId: null, threadRef: null, reading: noReading("no_main") }] : rows;
}

function measuredAttempts(history: readonly AttemptView[], facts: UsageFacts, roles: ReadonlyMap<string, string>) {
  return history.map((row): MeasuredAttempt => {
    const source = facts.attempts.get(row.attemptId);
    const roleTitle = row.roleId === null ? undefined : roles.get(row.roleId) ?? "Роль удалена";
    return { ...row, round: source?.round ?? row.round, unusual: false, ...(roleTitle === undefined ? {} : { roleTitle }),
      reading: row.threadRef === null ? noReading("no_thread") : readingOf(source, "no_measurement") };
  });
}

function roleGroup(row: MeasuredAttempt) {
  const kind = row.kind === "verify" ? "Проверка" : row.kind === "conflict" ? "Конфликт" : "Автор";
  return { key: JSON.stringify([kind, row.roleId]), label: row.roleTitle ?? kind };
}

function modelGroup(row: MeasuredAttempt) {
  const model = row.reading.fallback ? "Несколько моделей" : row.reading.model ?? row.model ?? "Модель неизвестна";
  return { key: JSON.stringify([row.provider, model]), label: row.provider ? `${row.provider} · ${model}` : model };
}

export function buildUsage(history: readonly AttemptView[], facts: UsageFacts, main: ThreadRef | null, roles: ReadonlyMap<string, string>, nodeId = main?.nodeId, cardTitles?: ReadonlyMap<string, string>) {
  const measured = measuredAttempts(history, facts, roles);
  const outliers = unusual(measured);
  const attempts = measured.map((row) => {
    const comparison = outliers.get(row.attemptId);
    return comparison === undefined ? row : { ...row, unusual: true, comparison };
  });
  const mains = mainRows(facts, main, nodeId);
  const largest = attempts.filter(({ reading }) => reading.newTokens !== null)
    .sort((a, b) => b.reading.newTokens! - a.reading.newTokens!).map(({ attemptId }) => attemptId);
  const usage: RunUsage = {
    total: totals([...attempts, ...mains]), attempts: totals(attempts), mains: { total: totals(mains), rows: mains },
    cards: groups(attempts, ({ cardId }) => cardId === null ? null : { key: cardId, label: cardTitles?.get(cardId) ?? cardId }),
    stages: groups(attempts, ({ stageKey }) => ({ key: stageKey, label: stageKey })),
    roles: groups(attempts, roleGroup), models: groups(attempts, modelGroup), largest,
  };
  return { usage, attempts };
}


export function usageCards<C extends { cardId: string }, A extends AttemptView>(cards: readonly C[], attempts: readonly A[], summary: RunUsage | null) {
  const byCard = new Map<string, A[]>();
  for (const row of attempts) {
    if (row.cardId === null) continue;
    const own = byCard.get(row.cardId) ?? [];
    own.push(row);
    byCard.set(row.cardId, own);
  }
  const sums = new Map(summary?.cards.map((group) => [group.key, group]));
  return cards.map((card) => ({
    ...card, attempts: byCard.get(card.cardId) ?? [], usage: summary === null ? null : sums.get(card.cardId) ?? totals([]),
  }));
}
