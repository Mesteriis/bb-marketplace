// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/server.ts (the RPC handlers)
// What the zone's UI calls: the views a thread has, one button, a dismissal,
// and the staged-answer bookkeeping that lets an answer ride in the composer
// draft until the owner sends it.
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { readInRoot, threadRoots } from "../data-source";
import { rpcContract } from "./contract.js";
import { APPROVE_TEXT, changesText, ownAnswerText } from "./review-rules.js";
import { PAGE_SIZE, turnReview } from "./turn-files.js";
import { isListed } from "./listing.js";
import type { Zone } from "./service.js";
import type { StoredView } from "./store.js";

export function registerZoneRpc(bb: BbPluginApi, zone: Zone): void {
  const { store } = zone;

  /** Staging an answer again (the owner edited the draft) updates what is staged. */
  function stage(viewId: number, itemId: string, draft: string): StoredView {
    const stored = zone.requireView(viewId);
    zone.findItem(stored, itemId);
    const result = { label: "Answer in draft", at: zone.now(), draft };
    const moved = store().stage(stored.threadId, viewId, itemId, result, zone.now());
    if (moved.stored === null) throw new Error(`No item ${itemId} in view ${viewId}.`);
    if (!moved.changed) {
      if (moved.previous !== "staged") throw new Error(`Item ${itemId} is ${moved.previous}, not waiting for an answer.`);
      store().setItem(viewId, itemId, { state: "staged", result }, zone.now());
    }
    const updated = zone.requireView(viewId);
    zone.changed(updated);
    return updated;
  }

  function unstage(viewId: number, itemId: string): StoredView {
    const stored = zone.requireView(viewId);
    zone.findItem(stored, itemId);
    const moved = store().reopen(stored.threadId, viewId, itemId, zone.now());
    const updated = zone.requireView(viewId);
    if (moved.changed) zone.changed(updated);
    return updated;
  }

  bb.rpc.register(rpcContract, {
    // A thread's own views first, then the ones whose items show in it.
    // A hidden view is left out unless an answer for it sits in the owner's draft: the client reads that as "still there".
    zone_list: ({ threadId }) => ({ views: [...store().forThread(threadId), ...store().linkedTo(threadId)].filter(isListed) }),
    zone_get: ({ viewId }) => store().get(viewId),
    zone_action: ({ viewId, itemId, index, draft, note }) => zone.runAction(viewId, itemId, index, draft, note),
    zone_dismiss: ({ viewId, itemId, dismissed }) => zone.dismiss(viewId, itemId, dismissed),
    zone_remove: ({ viewId, itemId }) => zone.remove(viewId, itemId),
    zone_restore: ({ viewId, itemId, state }) => zone.restore(viewId, itemId, state),
    zone_stage: ({ viewId, itemId, draft }) => stage(viewId, itemId, draft),
    zone_unstage: ({ viewId, itemId }) => unstage(viewId, itemId),
    zone_answered: ({ items }) => {
      const touched = new Map<number, StoredView>();
      for (const { viewId, itemId } of items) {
        // An item or view withdrawn or republished since the owner's draft was written is skipped; the rest are answered.
        const stored = store().get(viewId);
        if (stored === null || !stored.view.sections.some((section) => section.items.some((item) => item.id === itemId))) continue;
        // An item already answered, dismissed or withdrawn stays as it is.
        store().markAnswered(stored.threadId, viewId, itemId, zone.now());
        zone.waits.release(stored.threadId, viewId, itemId, "answered-in-zone");
        touched.set(viewId, stored);
      }
      const views = [...touched.keys()].map((viewId) => zone.requireView(viewId));
      for (const view of views) zone.changed(view);
      return { views };
    },
    zone_image: ({ viewId, itemId, index }) => {
      const image = store().image(viewId, itemId, index);
      return { dataUrl: image === null ? null : `data:${image.mime};base64,${Buffer.from(image.data).toString("base64")}` };
    },
    zone_turn_review: ({ threadId, turnId }) =>
      turnReview(
        {
          list: ({ types, order, afterSeq, beforeSeq }) =>
            bb.sdk.threads.events.list({
              threadId,
              types: types as never,
              order,
              limit: String(PAGE_SIZE),
              ...(afterSeq === undefined ? {} : { afterSeq }),
              ...(beforeSeq === undefined ? {} : { beforeSeq }),
            }) as Promise<unknown[]>,
          // A thread whose workspace cannot be found shows the changed files by name only.
          roots: () => threadRoots(bb, threadId).catch(() => ({ workspace: null, storage: null })),
          read: (attempt, maxBytes) => readInRoot(bb, attempt, maxBytes),
        },
        turnId,
      ),
    zone_turn_send: async ({ threadId, kind, text }) => {
      const message = kind === "approve" ? APPROVE_TEXT : kind === "changes" ? changesText(text ?? "") : ownAnswerText(text ?? "");
      if (message === null) throw new Error(kind === "changes" ? "Write what to change before Request changes." : "Write an answer first.");
      // "auto" starts a turn in an idle thread and joins a running one, as typing into it would.
      await bb.sdk.threads.send({ threadId, mode: "auto", input: [{ type: "text", text: message, mentions: [] }] });
      return { text: message };
    },
    zone_feedback: ({ viewId, itemId, pick, notes, overall }) => zone.submitReview(viewId, itemId, { pick, notes, overall }),
  });
}
