import type { TrialEvidence } from "./profile-trial-runner.ts";
import { listInteractions } from "./threads.ts";
import { z } from "zod";
import type { PluginBbSdk } from "@get-bb/plugin-sdk";
import type { ProfileTrial, TrialUsage } from "../../core/domain/profile-trial.ts";
import { sha256Hex } from "../../core/storage/hash-chain.ts";

const TYPES = ["client/turn/requested", "client/turn/rejected", "turn/started", "turn/completed", "item/started",
  "item/completed", "provider/modelFallback", "thread/tokenUsage/updated"] as const;
const LIMIT = 100;
const Request = z.object({
  source: z.literal("spawn"), execution: z.object({ model: z.string() }),
  input: z.array(z.object({ type: z.literal("text"), text: z.string() })).length(1),
});
const Tokens = z.object({ tokenUsage: z.object({ total: z.object({ inputTokens: z.number().nonnegative(), outputTokens: z.number().nonnegative() }) }) });

type Event = Awaited<ReturnType<PluginBbSdk["threads"]["events"]["list"]>>[number];

function scopeId(event: Event): string | undefined {
  return event.scope.kind === "turn" ? event.scope.turnId : undefined;
}

function usageOf(rows: readonly Event[]): TrialUsage | undefined {
  const last = rows.filter((event) => event.type === "thread/tokenUsage/updated").at(-1);
  const total = Tokens.safeParse(last?.data).data?.tokenUsage.total;
  return total && { input: total.inputTokens, output: total.outputTokens };
}

function forbidden(event: Event): boolean {
  if (event.type !== "item/started" && event.type !== "item/completed") return false;
  return !(["agentMessage", "userMessage", "reasoning"] as readonly string[]).includes(event.data.item.type);
}

function completed(rows: readonly Event[], validModel: boolean): TrialEvidence {
  const end = rows.find((event) => event.type === "turn/completed");
  if (end === undefined) return { kind: "waiting" };
  const response = rows.filter((event) => event.type === "item/completed" && event.data.item.type === "agentMessage").at(-1);
  const text = response?.type === "item/completed" && response.data.item.type === "agentMessage" ? response.data.item.text : "";
  return { kind: "completed", response: text, validModel: validModel && end.data.status === "completed", endedAt: end.createdAt };
}

function firstRequest(rows: readonly Event[], threadId: string): { model: string; promptHash: string } | "foreign" | "unproven" {
  const requested = rows.filter((event) => event.type === "client/turn/requested");
  if (requested.length > 1 || rows.some((row) => row.threadId !== threadId)) return "foreign";
  if (requested.length === 0) return "unproven";
  const first = Request.safeParse(requested[0]!.data).data;
  return first === undefined ? "foreign" : { model: first.execution.model, promptHash: sha256Hex(first.input[0]!.text) };
}

function firstConclusion(rows: readonly Event[], sameModel: boolean): TrialEvidence {
  const turns = rows.filter((event) => event.type === "turn/started");
  if (turns.length > 1) return { kind: "foreign" };
  const start = turns[0];
  if (start === undefined) return rows.some((event) => event.type === "client/turn/rejected") ? { kind: "action" } : { kind: "waiting" };
  const turn = scopeId(start);
  if (turn === undefined) return { kind: "action" };
  const switched = rows.some((event) => event.type === "provider/modelFallback");
  return completed(rows.filter((event) => scopeId(event) === turn), sameModel && !switched);
}

async function observeFirstTurn(sdk: PluginBbSdk, threadId: string, rows: readonly Event[], sameModel: boolean): Promise<TrialEvidence> {
  if (rows.length >= LIMIT || rows.some(forbidden)) return { kind: "action" };
  const interactions = await listInteractions(sdk, threadId, AbortSignal.timeout(5_000));
  if (interactions.some(({ status }) => status === "pending" || status === "resolving")) return { kind: "action" };
  return firstConclusion(rows, sameModel);
}

/** Ответ связан с единственным запросом spawn и первым наблюдаемым ходом. */
export async function readTrialEvidence(sdk: PluginBbSdk, threadId: string, trial: ProfileTrial): Promise<TrialEvidence> {
  const rows = await sdk.threads.events.list({ threadId, types: [...TYPES], order: "asc", limit: LIMIT, signal: AbortSignal.timeout(5_000) });
  const first = firstRequest(rows, threadId);
  if (typeof first === "string") return { kind: first };
  if (first.promptHash !== trial.promptHash) return { kind: "foreign" };
  const seen = await observeFirstTurn(sdk, threadId, rows, first.model === trial.modelId);
  const usage = usageOf(rows);
  return usage === undefined || seen.kind === "foreign" ? seen : { ...seen, usage };
}
