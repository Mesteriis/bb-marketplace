import { z } from "zod";

import { UsageInteger, Reading, Window, Model, type UsageCounts, type UsageGap, type UsageSnapshot } from "../../domain/thread-usage.ts";
export { emptyUsage, UsageInteger, newTokens, windowPercent, type UsageSnapshot } from "../../domain/thread-usage.ts";

type Mark = { readonly seq: number; readonly at: number };
type TurnEvent = Mark & { readonly kind: "start" | "end"; readonly session: string; readonly turn: string };
export type UsageEvent = TurnEvent
  | ({ kind: "tokens" } & z.output<typeof Reading>)
  | ({ kind: "window" } & z.output<typeof Window>)
  | ({ kind: "model" } & z.output<typeof Model>)
  | (Mark & { readonly kind: "clear" | "compact" | "interrupt" | "missing" | "unknown_provider" | "invalid_reading" });

const RawCounts = z.object({
  inputTokens: UsageInteger.optional(), cachedInputTokens: UsageInteger.optional(),
  cacheReadInputTokens: UsageInteger.optional(), cacheWriteInputTokens: UsageInteger.optional(),
  outputTokens: UsageInteger.optional(), reasoningOutputTokens: UsageInteger.optional(), totalTokens: UsageInteger.optional(),
});
type RawCounts = z.output<typeof RawCounts>;
const difference = (total: number | null, base: number | null): number | null =>
  total === null || base === null || total < base ? null : total - base;

function claudeCache(raw: RawCounts): Pick<UsageCounts, "cacheRead" | "cacheWrite"> {
  const aggregate = raw.cachedInputTokens ?? null;
  if (aggregate === 0) return { cacheRead: raw.cacheReadInputTokens ?? 0, cacheWrite: raw.cacheWriteInputTokens ?? 0 };
  return {
    cacheRead: raw.cacheReadInputTokens ?? difference(aggregate, raw.cacheWriteInputTokens ?? null),
    cacheWrite: raw.cacheWriteInputTokens ?? difference(aggregate, raw.cacheReadInputTokens ?? null),
  };
}

export function normalizedCounts(provider: string, value: unknown): UsageCounts | null {
  if (provider !== "claude-code" && provider !== "codex") return null;
  const raw = RawCounts.parse(value);
  const known = { output: raw.outputTokens ?? null, total: raw.totalTokens ?? null };
  if (provider === "claude-code") return { ...known, input: raw.inputTokens ?? null, ...claudeCache(raw) };
  const cacheRead = raw.cacheReadInputTokens ?? raw.cachedInputTokens ?? null;
  return { ...known, input: difference(raw.inputTokens ?? null, cacheRead), cacheRead, cacheWrite: raw.cacheWriteInputTokens ?? 0 };
}

const ZERO: UsageCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
const COUNT_KEYS = ["input", "cacheRead", "cacheWrite", "output", "total"] as const;

const addGap = (state: UsageSnapshot, gap: UsageGap): UsageSnapshot =>
  ({ ...state, gaps: state.gaps.includes(gap) ? state.gaps : [...state.gaps, gap] });

const discontinuity = (state: UsageSnapshot, gap: UsageGap): UsageSnapshot =>
  ({ ...addGap(state, gap), boundary: null, active: state.active === null ? null : { ...state.active, base: null } });

const comparable = (before: UsageCounts, after: UsageCounts): boolean =>
  COUNT_KEYS.every((key) => before[key] === null || after[key] === null || after[key]! >= before[key]!);

function replaceTokens(state: UsageSnapshot, point: z.output<typeof Reading>): UsageSnapshot {
  const previous = state.tokens;
  if (previous !== null && previous.session !== point.session) state = discontinuity(state, "session_changed");
  else if (previous !== null && !comparable(previous.total, point.total)) state = discontinuity(state, "reset");
  return { ...state, tokens: point };
}

function started(state: UsageSnapshot, { seq, session, turn }: TurnEvent): UsageSnapshot {
  if (state.active !== null) state = discontinuity(state, "missing");
  const base = state.boundary?.session === session ? state.boundary.total : seq === 1 ? ZERO : null;
  return { ...state, active: { turn, session, base } };
}

function delta(total: UsageCounts, base: UsageCounts): UsageCounts {
  return {
    input: difference(total.input, base.input), output: difference(total.output, base.output),
    cacheRead: difference(total.cacheRead, base.cacheRead), cacheWrite: difference(total.cacheWrite, base.cacheWrite),
    total: difference(total.total, base.total),
  };
}

function ended(state: UsageSnapshot, { session, turn, at, seq }: TurnEvent): UsageSnapshot {
  const { active, tokens } = state;
  if (active?.turn !== turn || active.session !== session || tokens?.turn !== turn || tokens.session !== session) {
    return { ...discontinuity(state, "missing"), active: null };
  }
  const boundary = { session, total: tokens.total };
  const counts = active.base === null ? null : delta(tokens.total, active.base);
  const turns = counts?.total == null ? state.turns : [...state.turns.slice(-19), { turn, counts, at, seq }];
  return { ...state, active: null, boundary, turns };
}

function loseBoundary(state: UsageSnapshot, kind: "interrupt" | "missing" | "clear" | "unknown_provider" | "invalid_reading"): UsageSnapshot {
  if (kind === "interrupt" || kind === "missing") {
    return { ...discontinuity(state, kind === "interrupt" ? "interrupted" : kind), active: null };
  }
  return discontinuity(state, kind === "clear" ? "cleared" : kind);
}

/** Сначала подтверждается новый seq, затем меняется только поле, которому принадлежит событие. */
export function advanceUsage(state: UsageSnapshot, event: UsageEvent): UsageSnapshot {
  if (event.seq <= state.cursor) return state;
  const { seq, at, kind, ...value } = event;
  const next = { ...state, cursor: seq, at: Math.max(state.at ?? 0, at) };
  switch (kind) {
    case "tokens": return replaceTokens(next, Reading.parse({ ...value, seq, at }));
    case "window": return { ...next, window: Window.parse({ ...value, seq, at }) };
    case "model": return { ...discontinuity(next, "model_changed"), model: Model.parse({ ...value, seq, at }) };
    case "start": return started(next, event);
    case "end": return ended(next, event);
    case "compact": return next;
    default: return loseBoundary(next, kind);
  }
}
