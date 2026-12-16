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

export function createThreadsPort(sdk: Sdk): ThreadsPort {
  const status = async (threadId: string) => (await sdk.threads.get({ threadId })).status;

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
      await sdk.threads.send({ threadId, mode: "start", input: [{ type: "text", text, mentions: [] }] });
    },

    // The declarations only show a result with `matched: true`; how an expired wait ends (a
    // rejection or a result without `matched`) is not in the package, so both end in a status check.
    async waitIdle(threadId, timeoutMs) {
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

    // The thread may stay `stopping` when the machine does not confirm; the transfer goes on regardless.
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
