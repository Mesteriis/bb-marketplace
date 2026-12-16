// The core's ThreadsPort on the BB SDK.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import type { ThreadInfo, ThreadsPort } from "../../core/transfer-ports.ts";
import { readDigestEntries } from "./events.ts";

type Sdk = BbPluginApi["sdk"];

const PAGE = 200;
const NO_ENVIRONMENT = "У треда нет окружения: перенос невозможен.";
const CASCADE_UNKNOWN = "Не удалось определить, какие треды заберёт архивация.";

function isTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { name, code, message } = error as { name?: unknown; code?: unknown; message?: unknown };
  return (
    name === "TimeoutError" ||
    code === "timeout" ||
    (typeof message === "string" && /time(d)?[ -]?out/i.test(message))
  );
}

async function listIds(sdk: Sdk, filter: { parentThreadId: string } | { environmentId: string }): Promise<string[]> {
  const ids: string[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await sdk.threads.list({ ...filter, includeHidden: true, limit: PAGE, offset });
    ids.push(...page.map((thread) => thread.id));
    if (page.length < PAGE) return ids;
  }
}

const WAIT_SLICE_MS = 30_000;
const NOT_PLACED = "Не удалось определить позицию в журнале треда: задание не отправлено.";
const QUEUED_REMOVED = "Задание не стартовало: тред поставил его в очередь. Оно убрано из очереди, повторите перенос позже.";
const QUEUED_STUCK =
  "Задание не стартовало: тред поставил его в очередь, убрать не удалось. Задание осталось в очереди старого треда.";

// A wait that returns sooner than this without an answer is followed by a pause of this length.
const MIN_WAIT_MS = 1000;

export function createThreadsPort(
  sdk: Sdk,
  options: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): ThreadsPort {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  // Newest event seq of a thread just before the prompt was sent: the asked turn completes after it.
  const askedAfter = new Map<string, number>();
  const status = async (threadId: string) => (await sdk.threads.get({ threadId })).status;

  // The turn started by our prompt is the first `turn/completed` after the recorded seq.
  async function waitTurn(threadId: string, afterSeq: number, timeoutMs: number): Promise<"idle" | "failed" | "timeout"> {
    const deadline = now() + timeoutMs;
    for (let left = timeoutMs; left > 0; left = deadline - now()) {
      const startedAt = now();
      const row = await sdk.threads.events.wait({
        threadId,
        type: "turn/completed",
        afterSeq: String(afterSeq),
        waitMs: String(Math.min(left, WAIT_SLICE_MS)),
      });
      if (row !== null && row.type === "turn/completed") return row.data.status === "failed" ? "failed" : "idle";
      // An expired wait that came back early must not turn the loop into a busy poll.
      if (now() - startedAt < MIN_WAIT_MS) await sleep(MIN_WAIT_MS);
    }
    return "timeout";
  }

  return {
    async get(threadId): Promise<ThreadInfo> {
      const thread = await sdk.threads.get({ threadId });
      if (thread.environmentId === null) throw new Error(NO_ENVIRONMENT);
      const [options, location] = await Promise.all([
        sdk.threads.defaultExecutionOptions({ threadId }),
        sdk.threads.storageLocation({ threadId }),
      ]);
      return {
        id: thread.id,
        title: thread.title ?? thread.titleFallback ?? "Без названия",
        busy: thread.status !== "idle" && thread.status !== "error",
        failed: thread.status === "error",
        projectId: thread.projectId,
        environmentId: thread.environmentId,
        providerId: thread.providerId,
        model: options?.model ?? null,
        parentThreadId: thread.parentThreadId,
        sectionId: thread.sectionId,
        hostId: location.hostId,
        storageRoot: location.storageRootPath,
      };
    },

    async sendPrompt(threadId, text) {
      let before: number;
      try {
        before = (await sdk.threads.timeline({ threadId, summaryOnly: "true", segmentLimit: "1" })).maxSeq;
      } catch {
        throw new Error(NOT_PLACED);
      }
      const sent = await sdk.threads.send({ threadId, mode: "start", input: [{ type: "text", text, mentions: [] }] });
      if (sent.delivery !== "sent") {
        // A queued prompt would start later, on its own, next to the new thread: take it back or say it stays.
        try {
          await sdk.threads.queuedMessages.delete({ threadId, queuedMessageId: sent.queuedMessage.id });
        } catch {
          throw new Error(QUEUED_STUCK);
        }
        throw new Error(QUEUED_REMOVED);
      }
      askedAfter.set(threadId, before);
    },

    // The declarations only show a result with `matched: true`; how an expired wait ends (a
    // rejection or a result without `matched`) is not in the package, so both end in a status check.
    async waitIdle(threadId, timeoutMs) {
      const after = askedAfter.get(threadId);
      if (after !== undefined) {
        askedAfter.delete(threadId);
        return waitTurn(threadId, after, timeoutMs);
      }
      // Whether `wait` returns at once for a thread that is already idle is not in the declarations.
      const initial = await status(threadId);
      if (initial === "idle") return "idle";
      if (initial === "error") return "failed";
      let matched = false;
      try {
        const result: { matched?: boolean } = await sdk.threads.wait({ threadId, status: "idle", timeoutMs });
        matched = result.matched === true;
      } catch (error) {
        if (!isTimeout(error)) throw error;
      }
      const current = await status(threadId);
      if (current === "idle") return "idle";
      if (current === "error") return "failed";
      return matched ? "idle" : "timeout";
    },

    // The thread may stay `stopping` when the machine does not confirm; the core then waits up to
    // 30 seconds for it to settle and fails the transfer instead of spawning next to a live agent.
    async stop(threadId) {
      await sdk.threads.stop({ threadId });
    },

    async spawn(args) {
      const spawned = await sdk.threads.spawn({
        environment: { type: "reuse", environmentId: args.environmentId },
        projectId: args.projectId,
        providerId: args.providerId,
        ...(args.model === null ? {} : { model: args.model }),
        title: args.title,
        prompt: args.prompt,
        ...(args.parentThreadId === null ? {} : { parentThreadId: args.parentThreadId }),
        ...(args.sectionId === null ? {} : { sectionId: args.sectionId }),
      });
      return { threadId: spawned.id };
    },

    children: (threadId) => listIds(sdk, { parentThreadId: threadId }),

    async reparent(childId, parentId) {
      await sdk.threads.update({ threadId: childId, parentThreadId: parentId });
    },

    environmentThreads: (environmentId) => listIds(sdk, { environmentId }),

    async archiveCascade(threadId) {
      const result = await sdk.threads.experimental_listCascade({ threadIds: [threadId], action: "archive" });
      const entry = result.threads.find((item) => item.threadId === threadId);
      if (entry === undefined) throw new Error(CASCADE_UNKNOWN);
      return entry.cascadeThreadIds;
    },

    async archive(threadId) {
      await sdk.threads.archive({ threadId });
    },

    digestEntries: (threadId) => readDigestEntries(sdk, threadId),
  };
}
