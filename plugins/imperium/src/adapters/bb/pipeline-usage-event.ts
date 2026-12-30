import { z } from "zod";
import { normalizedCounts, UsageInteger, type UsageEvent } from "../../core/context/measure/usage.ts";
import type { TransportsContext } from "./imperium-start.ts";

export const USAGE_TYPES = [
  "thread/tokenUsage/updated", "thread/contextWindowUsage/updated", "provider/modelFallback",
  "turn/started", "turn/completed", "system/thread/interrupted", "thread/context/cleared", "thread/compacted",
] as const;

type Sdk = TransportsContext["bb"]["sdk"];
type Row = Awaited<ReturnType<Sdk["threads"]["events"]["list"]>>[number];
type Mark = { seq: number; at: number };
const Id = z.string().min(1);
const Scope = z.discriminatedUnion("kind", [z.object({ kind: z.literal("thread") }), z.object({ kind: z.literal("turn"), turnId: Id })]);
const Tokens = z.object({ providerThreadId: Id, tokenUsage: z.object({ total: z.unknown(), last: z.unknown().optional() }) });
const Window = z.object({
  usedTokens: UsageInteger.nullish(), modelContextWindow: UsageInteger.nullish(), estimated: z.boolean(),
  snapshot: z.object({ model: Id.nullish(), estimated: z.boolean().optional() }).nullish(),
});

function tokenEvent(row: Row, provider: string, mark: Mark, turn: string | null): UsageEvent {
  const { providerThreadId: session, tokenUsage } = Tokens.parse(row.data);
  const total = normalizedCounts(provider, tokenUsage.total);
  if (total === null) return { ...mark, kind: "unknown_provider" };
  const last = tokenUsage.last == null ? null : normalizedCounts(provider, tokenUsage.last);
  return { ...mark, kind: "tokens", session, turn, total, last };
}

function windowEvent(row: Row, mark: Mark): UsageEvent {
  const { contextWindowUsage: w } = z.object({ contextWindowUsage: Window }).parse(row.data);
  return { ...mark, kind: "window", used: w.usedTokens ?? null, capacity: w.modelContextWindow ?? null,
    estimated: w.estimated || w.snapshot?.estimated === true, model: w.snapshot?.model ?? null };
}

const TurnEnd = z.object({ status: z.enum(["completed", "failed", "interrupted"]), providerThreadId: Id.nullable() });

function turnEvent(row: Extract<Row, { type: "turn/started" | "turn/completed" }>, mark: Mark, turn: string | null): UsageEvent {
  if (row.type === "turn/started") {
    const session = Id.parse(row.data?.providerThreadId);
    return turn === null ? { ...mark, kind: "missing" } : { ...mark, kind: "start", turn, session };
  }
  const { status, providerThreadId: session } = TurnEnd.parse(row.data);
  if (status !== "completed") return { ...mark, kind: "interrupt" };
  return turn === null || session === null ? { ...mark, kind: "missing" } : { ...mark, kind: "end", turn, session };
}

export function usageEvent(row: Row, provider: string, mark: Mark): UsageEvent {
  const scope = Scope.parse(row.scope);
  const turn = scope.kind === "turn" ? scope.turnId : null;
  switch (row.type) {
    case "thread/tokenUsage/updated": return tokenEvent(row, provider, mark, turn);
    case "thread/contextWindowUsage/updated": return windowEvent(row, mark);
    case "provider/modelFallback": return { ...mark, kind: "model", original: Id.parse(row.data?.originalModel), fallback: Id.parse(row.data?.fallbackModel) };
    case "turn/started": case "turn/completed": return turnEvent(row, mark, turn);
    case "system/thread/interrupted": return { ...mark, kind: "interrupt" };
    case "thread/context/cleared": return { ...mark, kind: "clear" };
    case "thread/compacted": return { ...mark, kind: "compact" };
    default: return { ...mark, kind: "invalid_reading" };
  }
}
