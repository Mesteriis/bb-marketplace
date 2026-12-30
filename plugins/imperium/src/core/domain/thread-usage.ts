import { z } from "zod";

export const UsageInteger = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const Count = UsageInteger.nullable();
const Counts = z.object({ input: Count, cacheWrite: Count, cacheRead: Count, output: Count, total: Count });
export type UsageCounts = z.output<typeof Counts>;

const Stamp = z.object({ seq: UsageInteger, at: UsageInteger });
export const Reading = Stamp.extend({
  session: z.string().min(1), turn: z.string().nonempty().nullable(), total: Counts, last: Counts.nullable(),
});
export const Window = Stamp.extend({ used: Count, capacity: Count, estimated: z.boolean(), model: z.string().nullable() });
export const Model = Stamp.extend({ original: z.string(), fallback: z.string() });
const Turn = Stamp.extend({ turn: z.string(), counts: Counts });
const Boundary = z.object({ session: z.string(), total: Counts });
const Active = z.object({ turn: z.string(), session: z.string(), base: Counts.nullable() });
const Gap = z.enum(["missing", "reset", "session_changed", "model_changed", "interrupted", "cleared", "unknown_provider", "invalid_reading"]);
export type UsageGap = z.output<typeof Gap>;

export const UsageSnapshotSchema = z.object({
  v: z.literal(1), threadId: z.string().min(1), cursor: UsageInteger, at: Count,
  tokens: Reading.nullable(), window: Window.nullable(), model: Model.nullable(),
  active: Active.nullable(), boundary: Boundary.nullable(), turns: z.array(Turn).max(20), gaps: z.array(Gap),
});
export type UsageSnapshot = z.output<typeof UsageSnapshotSchema>;

export const emptyUsage = (threadId: string): UsageSnapshot => ({
  v: 1, threadId, cursor: 0, at: null, tokens: null, window: null, model: null, active: null, boundary: null, turns: [], gaps: [],
});

export function newTokens(counts: UsageCounts): number | null {
  const { input, cacheWrite, output } = counts;
  if (input === null || cacheWrite === null || output === null) return null;
  const sum = input + cacheWrite + output;
  return Number.isSafeInteger(sum) ? sum : null;
}

export function windowPercent(window: UsageSnapshot["window"]): number | null {
  if (window === null || window.estimated || window.used === null || window.capacity === null || window.capacity === 0) return null;
  return window.used / window.capacity * 100;
}
