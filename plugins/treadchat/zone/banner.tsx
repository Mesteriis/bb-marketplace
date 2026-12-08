// Ported from Impromptu UI (MIT, Daniel Bachhuber): plugins/impromptu-ui/view/banner.tsx
// "Ждут ответа": everything the agent put in the zone for this thread, in one block above
// the composer, drawn as a tab of its own beside "Сообщение". Open: the list in groups at
// the left, the selected item with its fields at the right, and a bottom line saying how many
// answers go with the message. A short question is answered in place; anything longer opens
// in the side panel. Answers are staged into the draft, never sent: the owner sends with
// BB's own button. "Убрать" takes an item out for good, with a toast to take it back.
import { memo, useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { experimental_useAppPanel, useBbNavigate, useComposer, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { sheetFor } from "../ui/answerSheet";
import { ComposerBridge } from "../ui/ComposerBridge";
import { parseZoneBlock } from "../core/zone-answers";
import { answersInZone, answersLine, groupRows, isActive, listedRows, neighborKey, restoreStateOf, rowKey, tabMode, zoneRows, type ZoneRow } from "./banner-logic";
import type { rpcContract } from "./contract";
import { setFocus } from "./focus";
import { useZoneLifecycle } from "./lifecycle";
import { ZONE_TAB, ZONE_TITLE } from "./panel-tab";
import { UNDO_MS, ZONE_TEXT } from "./strings";
import { selectRow, setTabOpen, useTabState } from "./tab-state";
import { reportFailure, useZoneViews } from "./use-zone";
import { ZoneDetail } from "./zone-detail";
import { ZoneList } from "./zone-list";
import { ZoneTabs } from "./zone-tabs";

const noSubscription = () => () => undefined;

/** How many of the zone's answers sit in the thread's draft right now. */
function useStagedCount(threadId: string | null): number {
  const sheet = threadId === null ? null : sheetFor(threadId);
  return useSyncExternalStore(sheet === null ? noSubscription : sheet.subscribe, () => (sheet === null ? 0 : sheet.entriesOf("zone:").length));
}

/**
 * Only this function follows the composer (`useComposer` re-renders on every
 * draft change); it holds the thread id and nothing else, so a keystroke
 * does not reach the memoized body.
 */
export function ZoneBanner() {
  const composer = useComposer();
  const threadId = composer.scope.kind === "thread" ? composer.scope.threadId : null;
  // A staged answer the draft does not hold (its block never got written): told to the rows, as a string so the body only redraws when it changes.
  const missing = threadId === null ? "" : sheetFor(threadId).zoneBlocksMissingFrom(composer.draft.text).join("\n");
  const latest = useRef(composer);
  latest.current = composer;
  const focusComposer = useCallback(() => latest.current.focus(), []);
  return (
    <>
      <ComposerBridge />
      <ZoneBannerBody threadId={threadId} focusComposer={focusComposer} missing={missing} />
    </>
  );
}

const ZoneBannerBody = memo(function ZoneBannerBody({ threadId, focusComposer, missing }: { threadId: string | null; focusComposer: () => void; missing: string }) {
  const rpc = useRpc<typeof rpcContract>();
  const panel = experimental_useAppPanel();
  const navigate = useBbNavigate();
  const { views, loaded, replace } = useZoneViews(threadId);
  const { notes, dismissNote } = useZoneLifecycle(threadId, views, loaded, replace);
  const tab = useTabState(threadId);
  const staged = useStagedCount(threadId);
  const missingKeys = useMemo(() => new Set(missing === "" ? [] : missing.split("\n").flatMap((block) => parseZoneBlock(block) ?? []).map(({ viewId, itemId }) => `${viewId}:${itemId}`)), [missing]);
  const rows = useMemo(() => (threadId === null ? [] : zoneRows(views, threadId)), [views, threadId]);
  const groups = useMemo(() => groupRows(rows), [rows]);
  const listed = useMemo(() => listedRows(groups), [groups]);
  const listedRef = useRef(listed);
  listedRef.current = listed;
  const removing = useRef(new Set<string>());
  const mode = tabMode(rows, tab.open, Date.now());
  const selected = listed.find((row) => rowKey(row) === tab.selected) ?? listed[0] ?? null;
  const selectedKey = selected === null ? null : rowKey(selected);
  const selectedRef = useRef(selectedKey);
  selectedRef.current = selectedKey;

  // The callbacks stay the same between renders, so the list only draws again when its rows changed.
  const openPanel = useCallback(
    (row: ZoneRow) => {
      if (threadId === null) return;
      setFocus(threadId, { viewId: row.view.id, itemId: row.item.id });
      // The same params focus an open tab, which then shows the picked item.
      panel.openTab({ tab: ZONE_TAB, params: { viewId: row.view.id }, title: ZONE_TITLE });
    },
    [threadId, panel],
  );
  const select = useCallback((key: string) => threadId !== null && selectRow(threadId, key), [threadId]);
  const remove = useCallback(
    (row: ZoneRow) => {
      if (threadId === null) return;
      const key = rowKey(row);
      // A second press while the removal is out (auto-repeat, a double click) is the same removal.
      if (removing.current.has(key)) return;
      removing.current.add(key);
      const ref = { viewId: row.view.id, itemId: row.item.id };
      const next = neighborKey(listedRef.current, key);
      // The selection moves on only when the selected row is the one that went.
      if (selectedRef.current === key) selectRow(threadId, next);
      // With no row left to take the focus, it goes back to the message.
      if (next === null) focusComposer();
      rpc
        .call("zone_remove", ref)
        .then((updated) => {
          replace(updated);
          toast(ZONE_TEXT.removed, {
            duration: UNDO_MS,
            action: { label: ZONE_TEXT.undo, onClick: () => rpc.call("zone_restore", { ...ref, state: restoreStateOf(row.state) }).then(replace, reportFailure) },
          });
        }, reportFailure)
        .finally(() => removing.current.delete(key));
    },
    [threadId, rpc, replace, focusComposer],
  );
  const goToThread = useCallback((id: string) => navigate.toThread(id), [navigate]);

  // The server drops an answer from the draft when its item goes; the selection follows the rows.
  useEffect(() => {
    if (threadId !== null && selectedKey !== null && selectedKey !== tab.selected) selectRow(threadId, selectedKey);
  }, [threadId, selectedKey, tab.selected]);

  // Rendering nothing lets the host's card hide itself.
  // Folded, the zone draws nothing above the composer: the button in the action row is all there is.
  // Folded by the owner means empty (decision of 2026-12-08): a change note waits until the zone opens.
  // With nothing left because the agent withdrew it, a note still says where the staged answer went.
  const expanded = mode === "expanded";
  if (threadId === null || (!expanded && (notes.length === 0 || tab.open === false))) return null;
  const waiting = rows.filter((row) => isActive(row.state)).length;
  const fold = () => {
    setTabOpen(threadId, false);
    focusComposer();
  };

  return (
    <section
      aria-label={ZONE_TEXT.waiting}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded) return;
        event.preventDefault();
        event.stopPropagation();
        fold();
      }}
      className="overflow-hidden rounded-xl border border-border bg-card text-sm text-foreground"
    >
      {expanded ? (
        <ZoneTabs
          expanded={expanded}
          waiting={waiting}
          onMessage={fold}
          onWaiting={() => setTabOpen(threadId, true)}
          onOpenPanel={selected !== null && !answersInZone(selected, threadId) ? () => openPanel(selected) : null}
        />
      ) : null}
      {notes.map((note) => (
        <div key={note.block} role="status" className="flex items-center gap-2 border-b border-border px-3.5 py-1.5 text-xs last:border-b-0 text-muted-foreground">
          <span className="shrink-0">{note.kind === "changed" ? ZONE_TEXT.noteChanged : ZONE_TEXT.noteWithdrawn}</span>
          <span className="min-w-0 flex-1 truncate">{note.title === "" ? "" : `· ${note.title}`}</span>
          <button
            type="button"
            aria-label={ZONE_TEXT.hideNote}
            title={ZONE_TEXT.hideNote}
            onClick={() => dismissNote(note.block)}
            className="flex size-6 shrink-0 items-center justify-center rounded-md hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <Icon name="X" className="size-4" aria-hidden />
          </button>
        </div>
      ))}
      {expanded && selected !== null ? (
        <>
          <div className="grid min-h-[min(330px,45vh)] grid-cols-[minmax(144px,250px)_minmax(0,1fr)]">
            <ZoneList groups={groups} selected={selectedKey} missing={missingKeys} onSelect={select} onRemove={remove} />
            <ZoneDetail row={selected} threadId={threadId} onOpenPanel={openPanel} onGoToThread={goToThread} onUpdated={replace} />
          </div>
          <div className="flex items-center gap-2.5 border-t border-border px-3.5 py-2.5 text-[13px] text-muted-foreground">
            <span>{answersLine(staged)}</span>
            <span className="flex-1" />
            <Button size="sm" variant="ghost" onClick={() => remove(selected)}>
              <Icon name="Trash2" aria-hidden />
              {ZONE_TEXT.remove}
            </Button>
          </div>
        </>
      ) : null}
    </section>
  );
});
