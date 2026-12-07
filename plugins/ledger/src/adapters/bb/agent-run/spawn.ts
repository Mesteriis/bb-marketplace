// What every Ledger agent run shares (the radar's runs and main chat, the contract review): the thread opened by
// `threads.spawn` with the provider and model given explicitly (without that provenance BB takes the project's defaults),
// in BB's personal project with a personal workspace (personal.ts: no worktree, no checkout of a repository), hidden unless the owner shows the threads; the start given one minute — a thread BB opens after
// that is stopped, so a hung start never blocks a run; the answer of an agent tool and the role a thread was spawned for.
import type { BbPluginApi } from "@get-bb/plugin-sdk";

/** BB answers a thread start in seconds; past this the run fails and is free again. */
export const spawnTimeoutMs = 60_000;

/** `projectId` — BB's personal project (personal.ts); BB refuses a personal workspace in any other project. */
export type AgentThreadRequest = { projectId: string; providerId: string; model: string; prompt: string; title: string; hidden: boolean;
  pluginMetadata: Record<string, unknown>;
  /** A subthread of this thread for history; its outcomes never wake the parent. */
  parentThreadId?: string | null };

export async function spawnAgentThread(sdk: BbPluginApi["sdk"], request: AgentThreadRequest) {
  const thread = await sdk.threads.spawn({
    projectId: request.projectId, providerId: request.providerId, model: request.model, prompt: request.prompt, title: request.title,
    environment: { type: "host", workspace: { type: "personal" } }, pluginMetadata: request.pluginMetadata as never,
    visibility: request.hidden ? "hidden" : "visible",
    executionInputSources: { providerId: "explicit", model: "explicit" },
    ...request.parentThreadId ? { parentThreadId: request.parentThreadId, parentNotifications: "off" as const } : {},
  });
  return { threadId: thread.id };
}

export type SpawnOutcome = { kind: "thread"; threadId: string } | { kind: "failed"; error: unknown } | { kind: "timeout" };

/** The start against the clock; a thread that opens after the timeout is stopped. */
export async function spawnWithin(started: Promise<{ threadId: string }>, deps: { delay(ms: number): Promise<void>; stop(threadId: string): Promise<void> },
  timeoutMs = spawnTimeoutMs): Promise<SpawnOutcome> {
  const outcome = await Promise.race([
    started.then(value => ({ kind: "thread" as const, threadId: value.threadId }), (error: unknown) => ({ kind: "failed" as const, error })),
    deps.delay(timeoutMs).then(() => ({ kind: "timeout" as const })),
  ]);
  if (outcome.kind === "timeout") void started.then(value => deps.stop(value.threadId), () => undefined).catch(() => undefined);
  return outcome;
}

export type ToolAnswer = { ok: boolean; text: string };
/** An agent tool's result: a refusal is an error the agent reads and acts on. */
export const toolResult = ({ ok, text }: ToolAnswer) => ok ? text : { isError: true, content: [{ type: "text" as const, text }] };

/** The role a thread was spawned for under `key` of its plugin metadata (untrusted: it only decides which tool is offered). */
export const metadataRole = (metadata: { readonly [key: string]: unknown }, key: string) => {
  const own = metadata[key];
  return own && typeof own === "object" && "role" in own ? (own as { role: unknown }).role : null;
};

/** The requestId of a tool call, read before the arguments are checked. */
export const requestIdOf = (input: unknown) => input !== null && typeof input === "object" && "requestId" in input
  && typeof input.requestId === "string" ? input.requestId : null;
export const refusedArguments = (error: string) => `Аргументы не приняты: ${error.replace(/\.$/u, "")}. Исправьте и вызовите инструмент снова.`;
