// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/app.tsx (the ViewTab)
// The side-panel tab "Waiting for you": by default a feed of what is unanswered (titles only, no
// answer forms; see feed-panel.tsx). An item the zone above the composer cannot answer (a design
// pick, a draft, a list of tasks, evidence, a long question) opens here as one view of the thread
// with its buttons, draft, evidence, design review and question. A button on a row acts at once; a
// question's answer is only staged into the composer draft.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useBbNavigate, useRpc, type ExperimentalThreadActionTabProps } from "@get-bb/plugin-sdk/app";
import { ComposerBridge } from "../ui/ComposerBridge";
import { AnswerQuestion } from "./answer-question";
import { answersInZone, feedRows, restoreStateOf, rowKey, withoutRemoved, type ZoneRow } from "./banner-logic";
import { FeedPanel } from "./feed-panel";
import { selectRow, setTabOpen } from "./tab-state";
import { toast } from "sonner";
import { UNDO_MS, ZONE_TEXT } from "./strings";
import type { rpcContract } from "./contract";
import { setFocus, useFocus } from "./focus";
import { ListPanel } from "./list-panel";
import { viewIdFrom } from "./panel-tab";
import type { Item } from "./schema";
import { viewFor, type StoredView } from "./store";
import { reportFailure, useZoneViews } from "./use-zone";
import { nextOpenItem, ViewPanel } from "./view-panel";

/** A visual review's images, fetched once per view and item as the panel shows them. */
function useReviewImages(stored: StoredView | undefined, itemId: string | null) {
  const rpc = useRpc<typeof rpcContract>();
  const [urls, setUrls] = useState<Record<string, string | null>>({});
  const item = stored && itemId ? stored.view.sections.flatMap((section) => section.items).find((candidate) => candidate.id === itemId) : undefined;
  // Keyed on the publish time too, so a republish with new images fetches again.
  const prefix = stored && item ? `${stored.id}@${stored.publishedAt}:${item.id}:` : null;
  const count = item?.variations.length ?? 0;
  useEffect(() => {
    if (!stored || !item || prefix === null) return;
    item.variations.forEach((_, index) => {
      const key = prefix + index;
      rpc.call("zone_image", { viewId: stored.id, itemId: item.id, index }).then(
        ({ dataUrl }) => setUrls((current) => (key in current ? current : { ...current, [key]: dataUrl })),
        () => setUrls((current) => ({ ...current, [key]: null })),
      );
    });
    // The prefix names the view, its publish and the item.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rpc, prefix, count]);
  return useCallback((forItem: string, index: number) => (prefix !== null && forItem === itemId ? urls[prefix + index] : undefined), [urls, prefix, itemId]);
}

export function ZonePanel(props: Pick<ExperimentalThreadActionTabProps, "threadId" | "params">) {
  return (
    <>
      <ComposerBridge />
      <ZonePanelBody {...props} />
    </>
  );
}

function ZonePanelBody({ threadId, params }: Pick<ExperimentalThreadActionTabProps, "threadId" | "params">) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const focus = useFocus(threadId);
  const { views, replace } = useZoneViews(threadId);
  const [busyItem, setBusyItem] = useState<string | null>(null);

  const wanted = focus?.viewId ?? viewIdFrom(params);
  const rows = feedRows(views, threadId);
  // A full view opens only for an item picked in the feed (or by the zone's panel button) that the zone cannot answer.
  const picked = focus?.itemId == null ? undefined : rows.find((row) => row.view.id === wanted && row.item.id === focus.itemId);
  const original = picked === undefined ? undefined : views.find((view) => view.id === picked.view.id);
  const stored = original === undefined ? undefined : withoutRemoved(viewFor(original, threadId));
  const focusHere = stored && focus?.viewId === stored.id ? focus : undefined;
  const shownItem = focusHere?.itemId ?? null;
  const imageUrl = useReviewImages(stored, shownItem);
  const openInZone = (row: ZoneRow) => {
    setTabOpen(threadId, true);
    selectRow(threadId, rowKey(row));
  };

  const act = useCallback(
    (item: Item, call: Promise<StoredView>) => {
      setBusyItem(item.id);
      return call
        .then((updated) => {
          replace(updated);
          const result = updated.items[item.id]?.result;
          if (result?.error !== undefined) reportFailure(new Error(result.error));
          return updated;
        }, reportFailure)
        .finally(() => setBusyItem(null));
    },
    [replace],
  );

  if (stored === undefined || picked === undefined || answersInZone(picked, threadId)) {
    return (
      <FeedPanel
        rows={rows}
        threadId={threadId}
        onOpenInZone={openInZone}
        onOpenInPanel={(row) => setFocus(threadId, { viewId: row.view.id, itemId: row.item.id })}
      />
    );
  }

  const remove = (item: Item) =>
    act(item, rpc.call("zone_remove", { viewId: stored.id, itemId: item.id })).then((updated) => {
      // Removing moves on to the next open item.
      const next = updated ? nextOpenItem(viewFor(updated, threadId), item.id, threadId) : null;
      if (next) setFocus(threadId, { viewId: stored.id, itemId: next.id });
      if (updated === undefined) return;
      const ref = { viewId: stored.id, itemId: item.id };
      const was = restoreStateOf(stored.items[item.id]?.state ?? "open");
      toast(ZONE_TEXT.removed, {
        duration: UNDO_MS,
        action: { label: ZONE_TEXT.undo, onClick: () => rpc.call("zone_restore", { ...ref, state: was }).then(replace, reportFailure) },
      });
    });

  const back = (
    <button
      type="button"
      onClick={() => setFocus(threadId, { viewId: stored.id, itemId: null })}
      className="mx-4 mt-3 self-start text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      ← {ZONE_TEXT.backToFeed}
    </button>
  );
  const withBack = (body: ReactNode) => (
    <div className="flex h-full min-h-0 flex-col">
      {back}
      <div className="min-h-0 flex-1">{body}</div>
    </div>
  );

  if (stored.view.layout === "list") {
    return withBack(
      <ListPanel
        stored={stored}
        busyItem={busyItem}
        onRun={(item, index, draft) => void act(item, rpc.call("zone_action", { viewId: stored.id, itemId: item.id, index, ...(draft === undefined ? {} : { draft }) }))}
        onRemove={(item) => void remove(item)}
      />,
    );
  }

  return withBack(
    <ViewPanel
      stored={stored}
      busyItem={busyItem}
      focusItemId={focusHere?.itemId ?? null}
      currentThreadId={threadId}
      imageUrl={imageUrl}
      onGoToThread={(id) => navigate.toThread(id)}
      onSubmitReview={(item, feedback) => void act(item, rpc.call("zone_feedback", { viewId: stored.id, itemId: item.id, ...feedback }))}
      onRun={(item, index, draft, note) =>
        void act(
          item,
          rpc.call("zone_action", {
            viewId: stored.id,
            itemId: item.id,
            index,
            ...(draft === undefined ? {} : { draft }),
            ...(note === undefined ? {} : { note }),
          }),
        )
      }
      onRemove={(item) => void remove(item)}
      onOpenItem={(item) => setFocus(threadId, { viewId: stored.id, itemId: item.id })}
      renderQuestion={(item) => (
        <AnswerQuestion threadId={threadId} stored={stored} item={item} state={stored.items[item.id]?.state ?? "open"} onUpdated={replace} />
      )}
    />,
  );
}
