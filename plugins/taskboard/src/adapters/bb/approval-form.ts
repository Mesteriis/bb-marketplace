import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { WRITE_APPROVAL_RENDERER, WRITE_APPROVAL_TIMEOUT_MS, type ApprovalPayload } from "../../core/index.ts";

/** One approval form per thread: the composer shows a single pending form. */
export function createThreadLease() {
  const busy = new Set<string>();
  const acquire = (threadId: string): (() => void) | undefined => {
    if (busy.has(threadId)) return undefined;
    busy.add(threadId);
    return () => { busy.delete(threadId); };
  };
  return Object.assign(acquire, { isBusy: (threadId: string) => busy.has(threadId) });
}
export type ThreadLease = ReturnType<typeof createThreadLease>;

/** Shows the owner the exact content in a BB form in the thread and waits for the answer. */
export function askOwner(bb: BbPluginApi, threadId: string, title: string, payload: ApprovalPayload, signal: AbortSignal) {
  return bb.ui.requestInput({
    threadId, rendererId: WRITE_APPROVAL_RENDERER, title, timeoutMs: WRITE_APPROVAL_TIMEOUT_MS, payload,
    describeSubmission: () => ({ title: "Reviewed " + title.replace(/^Approve /, "") }),
  }, { signal });
}
