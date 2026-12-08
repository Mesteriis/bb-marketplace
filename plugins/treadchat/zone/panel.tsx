// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/app.tsx (the ViewTab)
// The side-panel tab "Waiting for you": one view of the thread, one item at a
// time as the banner's rows pick it, with the item's buttons, draft, evidence,
// design review and question. A button on a row acts at once; a question's
// answer is only staged into the composer draft.
import { useCallback, useEffect, useState } from "react";
import { useBbNavigate, useRpc, type ExperimentalThreadActionTabProps } from "@get-bb/plugin-sdk/app";
import { ComposerBridge } from "../ui/ComposerBridge";
import { AnswerQuestion } from "./answer-question";
import { restoreStateOf, withoutRemoved, zoneRows } from "./banner-logic";
import { toast } from "sonner";
import { UNDO_MS, ZONE_TEXT } from "./strings";
import type { rpcContract } from "./contract";
import { setFocus, useFocus } from "./focus";
import { ListPanel } from "./list-panel";
import { viewIdFrom } from "./panel-tab";
import type { Item } from "./schema";
import { viewFor, type StoredView } from "./store";
import { reportFailure, useZoneViews } from "./use-zone";
import { firstOpenItem, nextOpenItem, ViewPanel } from "./view-panel";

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

  const wanted = viewIdFrom(params) ?? focus?.viewId ?? null;
  const rows = zoneRows(views, threadId);
  // The view the tab was opened with, else the one holding the newest waiting row.
  const original = views.find((view) => view.id === wanted) ?? views.find((view) => view.id === rows[0]?.view.id);
  const stored = original === undefined ? undefined : withoutRemoved(viewFor(original, threadId));
  const focusHere = stored && focus?.viewId === stored.id ? focus : undefined;
  const shownItem = focusHere?.itemId ?? (stored ? (firstOpenItem(stored, threadId)?.id ?? null) : null);
  const imageUrl = useReviewImages(stored, shownItem);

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

  if (stored === undefined) {
    return <div className="px-4 py-6 text-sm text-muted-foreground">Nothing is waiting for you in this thread.</div>;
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

  if (stored.view.layout === "list") {
    return (
      <ListPanel
        stored={stored}
        busyItem={busyItem}
        onRun={(item, index, draft) => void act(item, rpc.call("zone_action", { viewId: stored.id, itemId: item.id, index, ...(draft === undefined ? {} : { draft }) }))}
        onRemove={(item) => void remove(item)}
      />
    );
  }

  return (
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
    />
  );
}
