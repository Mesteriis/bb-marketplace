/**
 * A thread's tokens and context, from the payloads of BB's
 * `thread/tokenUsage/updated` and `thread/contextWindowUsage/updated` events.
 */
import { z } from "zod";

const tokenEventSchema = z.object({
  tokenUsage: z.object({
    total: z.object({
      totalTokens: z.number(),
      inputTokens: z.number(),
      cachedInputTokens: z.number(),
      outputTokens: z.number(),
    }),
    last: z.object({ totalTokens: z.number() }),
  }),
});

const contextEventSchema = z.object({
  contextWindowUsage: z.object({
    estimated: z.boolean(),
    modelContextWindow: z.number().nullable(),
    usedTokens: z.number().nullable(),
    snapshot: z.object({ autoCompactAtTokens: z.number().nullable() }).optional(),
  }),
});

export interface TokenUsage {
  /** Since the thread started, as the provider counts them. */
  totalTokens: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /** The most recent turn, as BB reports it (`tokenUsage.last`). */
  lastTurnTokens: number;
}

export interface ContextUsage {
  usedTokens: number | null;
  windowTokens: number | null;
  /** Share of the window in use, 0–100; null when either figure is missing. */
  percent: number | null;
  /** Where the provider compacts the conversation by itself; null when it does not say. */
  compactAtTokens: number | null;
  estimated: boolean;
}

export function readTokenEvent(data: unknown): TokenUsage | null {
  const parsed = tokenEventSchema.safeParse(data);
  if (!parsed.success) return null;
  const { total, last } = parsed.data.tokenUsage;
  return {
    totalTokens: total.totalTokens,
    inputTokens: total.inputTokens,
    cachedInputTokens: total.cachedInputTokens,
    outputTokens: total.outputTokens,
    lastTurnTokens: last.totalTokens,
  };
}

export function readContextEvent(data: unknown): ContextUsage | null {
  const parsed = contextEventSchema.safeParse(data);
  if (!parsed.success) return null;
  const usage = parsed.data.contextWindowUsage;
  const known = usage.usedTokens !== null && usage.modelContextWindow !== null && usage.modelContextWindow > 0;
  return {
    usedTokens: usage.usedTokens,
    windowTokens: usage.modelContextWindow,
    percent: known ? Math.round(((usage.usedTokens as number) / (usage.modelContextWindow as number)) * 1000) / 10 : null,
    compactAtTokens: usage.snapshot?.autoCompactAtTokens ?? null,
    estimated: usage.estimated,
  };
}
