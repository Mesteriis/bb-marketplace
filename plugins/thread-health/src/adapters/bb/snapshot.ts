// Builds the diagnosis input for one thread: turn statistics from the event
// tail, attachment weight from the Codex session file on the thread's machine.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { buildTurnStats } from "../../core/turn-stats.ts";
import type { AttachmentWeight, ThreadSnapshot } from "../../core/types.ts";
import { readTail } from "./events.ts";
import type { HostClient } from "./files-port.ts";

type Sdk = BbPluginApi["sdk"];

export const SCAN_TTL_MS = 60_000;
const SCAN_TIMEOUT_MS = 120_000;

interface Deps {
  sdk: Sdk;
  host: HostClient;
  codexHome(): Promise<string>;
  now(): number;
  ttlMs?: number;
}

export interface SnapshotBuilder {
  build(threadId: string): Promise<ThreadSnapshot>;
  clear(): void;
}

export function createSnapshotBuilder(deps: Deps): SnapshotBuilder {
  const ttl = deps.ttlMs ?? SCAN_TTL_MS;
  const cache = new Map<string, { at: number; weight: Promise<AttachmentWeight | null> }>();

  // Anything that goes wrong is "no data", never an error: the diagnosis still works without it.
  async function scan(threadId: string): Promise<AttachmentWeight | null> {
    try {
      const thread = await deps.sdk.threads.get({ threadId });
      if (thread.providerId !== "codex" || thread.environmentId === null) return null;
      const [identities, environment, codexHome] = await Promise.all([
        deps.sdk.threads.events.list({ threadId, types: ["thread/identity"], order: "desc", limit: "1" }),
        deps.sdk.environments.get({ environmentId: thread.environmentId }),
        deps.codexHome(),
      ]);
      const identity = identities[0];
      if (identity === undefined || identity.type !== "thread/identity") return null;
      const result = await deps.host.call(
        "scanSession",
        { sessionId: identity.data.providerThreadId, codexHome: codexHome === "" ? null : codexHome },
        { hostId: environment.hostId, timeoutMs: SCAN_TIMEOUT_MS },
      );
      return result.attachments;
    } catch {
      return null;
    }
  }

  function attachments(threadId: string): Promise<AttachmentWeight | null> {
    const cached = cache.get(threadId);
    if (cached !== undefined && deps.now() - cached.at < ttl) return cached.weight;
    const weight = scan(threadId);
    cache.set(threadId, { at: deps.now(), weight });
    return weight;
  }

  return {
    async build(threadId) {
      const [tail, weight] = await Promise.all([readTail(deps.sdk, threadId), attachments(threadId)]);
      const { turns, context } = buildTurnStats(tail);
      return { attachments: weight, turns, context };
    },
    clear() {
      cache.clear();
    },
  };
}
