// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/banner.tsx
// "Waiting for you": everything the agent put in the zone for this thread, in
// a compact list right above the composer. Open items come first, newest view
// first; answered and dismissed ones sink. A short question (one or two single
// or multi fields) is answered in the row; anything longer opens in the side
// panel. Dismiss is on every row. Answers are staged into the draft, never sent.
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { experimental_useAppPanel, useBbNavigate, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { ComposerBridge } from "../ui/ComposerBridge";
import { AnswerQuestion } from "./answer-question";
import { useZoneLifecycle } from "./lifecycle";
import { firstLine, isActive, zoneRows, type ZoneRow } from "./banner-logic";
import type { rpcContract } from "./contract";
import { setFocus } from "./focus";
import { ZONE_TAB, ZONE_TITLE } from "./panel-tab";
import { answersInPlace } from "./question-logic";
import { threadElsewhere } from "./schema";
import type { StoredView } from "./store";
import { reportFailure, useZoneViews } from "./use-zone";
import { TONE_CLASS } from "./view-panel";

/** The marker at a row's start: where the item stands. */
function marker(row: ZoneRow): { text: string; className: string; label: string } {
  switch (row.state) {
    case "done":
      return { text: "✓", className: "text-success", label: "Answered" };
    case "dismissed":
      return { text: "–", className: "text-muted-foreground", label: "Dismissed" };
    case "staged":
      return { text: "●", className: "text-foreground", label: "Answer in draft" };
    default:
      return { text: "○", className: "text-muted-foreground", label: "Open" };
  }
}

/** Rows beyond this many may be out of sight; where nothing can be measured, the cue assumes this many fit. */
export const ROWS_IN_VIEW = 5;

/**
 * How many rows lie below the visible part of the scrolling list. Measured
 * where the list has a size; where it has none (no layout), the rows past
 * ROWS_IN_VIEW count as hidden.
 */
function useRowsBelow(list: React.RefObject<HTMLDivElement | null>, rowCount: number): number {
  const [measured, setMeasured] = useState<number | null>(null);
  useEffect(() => {
    const element = list.current;
    if (element === null) return;
    const measure = () => {
      if (element.clientHeight === 0) return setMeasured(null);
      const bottom = element.scrollTop + element.clientHeight;
      const rows = Array.from(element.querySelectorAll<HTMLElement>("li[data-item]"));
      setMeasured(rows.filter((row) => row.offsetTop + row.offsetHeight > bottom + 1).length);
    };
    measure();
    // Layout is read once per frame, however many scroll or resize events came in it.
    let frame: number | null = null;
    const schedule = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        measure();
      });
    };
    element.addEventListener("scroll", schedule, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", schedule);
      observer?.disconnect();
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, [list, rowCount]);
  return measured ?? Math.max(0, rowCount - ROWS_IN_VIEW);
}

/**
 * Only this function follows the composer (`useComposer` re-renders on every
 * draft change); it holds the thread id and nothing else, so a keystroke
 * does not reach the memoized body.
 */
export function ZoneBanner() {
  const composer = useComposer();
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  return (
    <>
      <ComposerBridge />
      <ZoneBannerBody threadId={threadId} />
    </>
  );
}

const ZoneBannerBody = memo(function ZoneBannerBody({ threadId }: { threadId: string | null }) {
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const { views, loaded, replace } = useZoneViews(threadId);
  const { notes, dismissNote } = useZoneLifecycle(threadId, views, loaded, replace);
  const [collapsed, setCollapsed] = useState(false);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => (threadId === null ? [] : zoneRows(views, threadId)), [views, threadId]);
  const below = useRowsBelow(list, collapsed ? 0 : rows.length);

  // The callbacks stay the same between renders, so a memoized row only draws again when its own row changed.
  const openPanel = useCallback(
    (row: ZoneRow) => {
      if (threadId === null) return;
      setFocus(threadId, { viewId: row.view.id, itemId: row.item.id });
      // The same params focus an open tab, which then shows the picked item.
      panel.openTab({ tab: ZONE_TAB, params: { viewId: row.view.id }, title: ZONE_TITLE });
    },
    [threadId, panel],
  );
  const dismiss = useCallback(
    (row: ZoneRow, dismissed: boolean) => {
      rpc.call("zone_dismiss", { viewId: row.view.id, itemId: row.item.id, dismissed }).then(replace, reportFailure);
    },
    [rpc, replace],
  );
  const goToThread = useCallback((id: string) => navigate.toThread(id), [navigate]);

  // Rendering nothing lets the host's card hide itself.
  if (threadId === null || (rows.length === 0 && notes.length === 0)) return null;
  const waiting = rows.filter((row) => isActive(row.state)).length;
  const finished = rows.length - waiting;

  return (
    <section aria-label={ZONE_TITLE}>
      <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left" onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed} aria-controls={listId}>
        <span className="text-xs text-muted-foreground" aria-hidden>
          {collapsed ? "▸" : "▾"}
        </span>
        <span className="text-sm font-medium text-foreground">{ZONE_TITLE}</span>
        <span className="text-sm text-muted-foreground">{`· ${waiting === 0 ? "nothing left" : `${waiting} open`}${finished === 0 ? "" : ` · ${finished} done`}`}</span>
      </button>
      {/* The list scrolls with the keyboard; a fade and a count say when rows lie below. */}
      <div hidden={collapsed} className="relative border-t border-border">
        {notes.map((note) => (
          <div key={note.block} role="status" className="flex items-center gap-2 border-b border-border px-3 py-1.5 text-xs text-muted-foreground last:border-0">
            <span className="shrink-0">{note.kind === "changed" ? "The agent changed this question" : "The agent withdrew this question"}</span>
            <span className="min-w-0 flex-1 truncate">{note.title === "" ? "" : `· ${note.title}`}</span>
            <button
              type="button"
              aria-label="Dismiss note"
              title="Dismiss note"
              onClick={() => dismissNote(note.block)}
              className="flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <span aria-hidden>×</span>
            </button>
          </div>
        ))}
        <div
          ref={list}
          id={listId}
          role="region"
          aria-label="Waiting for you items"
          tabIndex={0}
          className="relative max-h-72 overflow-y-auto focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring min-[1100px]:max-h-[26rem]"
        >
          <ul>
            {rows.map((row) => (
              <Row
                key={`${row.view.id}:${row.item.id}`}
                row={row}
                threadId={threadId}
                onOpen={openPanel}
                onGoToThread={goToThread}
                onDismiss={dismiss}
                onUpdated={replace}
              />
            ))}
          </ul>
        </div>
        {below > 0 && !collapsed ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-8 items-end justify-center bg-gradient-to-t from-card to-transparent pb-1">
            <span className="rounded-full border border-border bg-card px-2 py-px text-[11px] text-muted-foreground">{`${below} more below`}</span>
          </div>
        ) : null}
      </div>
    </section>
  );
});

const Row = memo(function Row({
  row,
  threadId,
  onOpen,
  onGoToThread,
  onDismiss,
  onUpdated,
}: {
  row: ZoneRow;
  threadId: string;
  onOpen: (row: ZoneRow) => void;
  onGoToThread: (threadId: string) => void;
  onDismiss: (row: ZoneRow, dismissed: boolean) => void;
  onUpdated: (stored: StoredView) => void;
}) {
  const { item, state, view } = row;
  const mark = marker(row);
  const elsewhere = threadElsewhere(item, threadId);
  const inPlace = state !== "done" && state !== "dismissed" && answersInPlace(item);
  const summary = firstLine(item.summary);
  const result = view.items[item.id]?.result;
  return (
    <li data-item={`${view.id}:${item.id}`} className={cn("border-b border-border px-3 py-1.5 last:border-0", state === "dismissed" && "opacity-50")}>
      <div className="flex items-center gap-2">
        <span className={cn("w-3 shrink-0 text-center text-xs", mark.className)} role="img" aria-label={mark.label}>
          {mark.text}
        </span>
        <div className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-sm text-foreground">{item.title}</span>
            {item.badges.slice(0, 2).map((badge) => (
              <span key={badge.label} className={cn("shrink-0 rounded border px-1 text-[10px]", TONE_CLASS[badge.tone])}>
                {badge.label}
              </span>
            ))}
          </span>
          {inPlace || (summary === "" && state !== "done") ? null : (
            <span className="block truncate text-xs text-muted-foreground">{state === "done" && result !== null && result !== undefined ? result.label : summary}</span>
          )}
        </div>
        {elsewhere !== null ? (
          <Button size="sm" variant="ghost" className="h-6 shrink-0 px-2 text-xs" onClick={() => onGoToThread(elsewhere)}>
            Open thread
          </Button>
        ) : inPlace || state === "done" ? null : state === "dismissed" ? (
          <Button size="sm" variant="ghost" className="h-6 shrink-0 px-2 text-xs" onClick={() => onDismiss(row, false)}>
            Restore
          </Button>
        ) : (
          <button
            type="button"
            aria-label={`Review ${item.title}`}
            title="Open in the side panel"
            onClick={() => onOpen(row)}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Icon name="ChevronRight" className="size-4" aria-hidden />
          </button>
        )}
        {isActive(state) ? (
          <button
            type="button"
            aria-label={`Dismiss ${item.title}`}
            title="Dismiss"
            onClick={() => onDismiss(row, true)}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Icon name="Archive" className="size-4" aria-hidden />
          </button>
        ) : null}
      </div>
      {inPlace ? (
        <div className="pb-1 pl-5 pt-1">
          <AnswerQuestion threadId={threadId} stored={view} item={item} state={state} onUpdated={onUpdated} />
        </div>
      ) : null}
    </li>
  );
});
