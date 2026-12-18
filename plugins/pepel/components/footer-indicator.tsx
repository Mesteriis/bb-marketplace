// The always-visible Hotspot indicator in the app sidebar footer, and the
// popover it opens.
//
// BB's footer slot draws only a fixed icon, so the indicator is mounted the
// way other live footer readouts are (usage-tracker): an app overlay keeps one
// <li> in the footer's menu row, re-attaching it when BB re-renders the
// sidebar, and portals React into it. The <li> carries this plugin's scope
// attributes so its Tailwind classes apply. The server decides every kill;
// this file only shows a plan and returns the plan id it was given.
import { FooterPill } from "@/components/footer-pill";
import { LimitHero } from "@/components/limit-hero";
import { MainThreadsBlock } from "@/components/main-threads";
import { type LimitState, useLimit } from "@/hooks/use-limit";
import { type FocusEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { Episode, KillPlanView, KillResultView, Overview, Status, rpcContract } from "../lib/contract";
import {
  type FooterHeat,
  type FooterLine,
  type FooterMetric,
  type MetricAlert,
  STACK_SPACE,
  fitFooter,
  footerView,
} from "../lib/footer";
import { bytesText, thermalLabel } from "../lib/labels";
import { usePortalScopeProps } from "../lib/portal-scope";
import { bbTotalTitle, cpuText, dayClockText, durationText, pct, threadMeta } from "../lib/present";
import { RUNNING_CHANGED, SAMPLED } from "../lib/signals";
import { emptyList, listRows, nextList } from "../lib/thread-list";
import { mainsOutside, threadsHint } from "../src/core/limit-text";
import { partitionThreads } from "../src/core/thread-partition";
import { buildSlots, pillLayout } from "../src/core/slots";
import { cn } from "../lib/utils";
import { type StatusState, useStatus } from "../hooks/use-status";
import { ErrorNote, FlameIcon, HEAT_ICON, thermalSwatch } from "./heat";
import { MetricsRow } from "./metrics";
import { KillConfirm } from "./kill-confirm";
import { MonitorButton, useOpenMonitor } from "./monitor-button";
import { Button } from "./ui/button";
import { Icon } from "./ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** Touch targets grow to 44px on a phone. */
const TOUCH = "max-md:pointer-coarse:h-11";

/** The first sidebar footer menu that is laid out (the desktop sidebar or the open drawer). */
function visibleFooterMenu(): HTMLElement | null {
  const footers = Array.from(document.querySelectorAll<HTMLElement>('[data-sidebar="footer"]'));
  const footer = footers.find((element) => element.getClientRects().length > 0) ?? footers[0] ?? null;
  return footer?.querySelector<HTMLElement>(':scope > [data-sidebar="menu"]') ?? null;
}

/**
 * One <li> kept in the footer's menu row for as long as the overlay is
 * mounted. Removed, and its observer and frame cancelled, on unmount.
 */
function useFooterSlot(): HTMLLIElement | null {
  const scope = usePortalScopeProps();
  const [slot, setSlot] = useState<HTMLLIElement | null>(null);
  const pluginId = scope["data-bb-plugin"];
  useEffect(() => {
    const item = document.createElement("li");
    item.setAttribute("data-sidebar", "menu-item");
    item.setAttribute("data-hotspot-footer", "");
    item.setAttribute("data-bb-plugin-root", "");
    if (pluginId !== undefined) item.setAttribute("data-bb-plugin", pluginId);
    // Basis 0: the readout takes the row's spare width and truncates, and
    // never makes BB's wrapping footer row spill onto a second line.
    item.style.flex = "1 1 0%";
    item.style.minWidth = "0";
    // Watch the footer's subtree and its parent's direct children. In the
    // list layout the parent also contains the live thread list, whose row
    // updates don't affect the slot. While the footer is missing, watch the
    // whole body. A slow check covers sidebar replacement and drawer changes.
    let frame = 0;
    let watched: Node | null = null;
    let watchedFooter: HTMLElement | null = null;
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(ensure);
    });
    function ensure() {
      frame = 0;
      if (!item.isConnected || item.getClientRects().length === 0) {
        const menu = visibleFooterMenu();
        if (menu !== null && item.parentElement !== menu) menu.appendChild(item);
      }
      const footer = item.isConnected ? item.closest<HTMLElement>('[data-sidebar="footer"]') : null;
      const target = footer?.parentElement ?? document.body;
      if (target !== watched || footer !== watchedFooter) {
        observer.disconnect();
        observer.observe(target, { childList: true, subtree: footer === null });
        if (footer !== null) observer.observe(footer, { childList: true, subtree: true });
        watched = target;
        watchedFooter = footer;
      }
    }
    ensure();
    const check = window.setInterval(() => {
      if (!item.isConnected || item.getClientRects().length === 0 || watched?.isConnected === false) ensure();
    }, 2_000);
    setSlot(item);
    return () => {
      observer.disconnect();
      window.clearInterval(check);
      if (frame !== 0) cancelAnimationFrame(frame);
      item.remove();
      setSlot(null);
    };
  }, [pluginId]);
  return slot;
}


/**
 * On a phone the footer lives in BB's sidebar drawer, which stays open when a
 * plugin navigates. Close it with BB's own sidebar toggle, and only when the
 * indicator really sits in an open drawer.
 */
function closeSidebarDrawer(from: Element) {
  if (from.closest('[data-sidebar="panel"][role="dialog"][data-state="open"]') === null) return;
  const toggle = Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label^="Toggle sidebar"]')).find(
    (button) => button.getClientRects().length > 0,
  );
  toggle?.click();
}

export const ALERT_TEXT: Record<Exclude<MetricAlert, null>, string> = {
  warn: "text-[var(--warning-text)]",
  hot: "text-destructive",
};

/** The pill's left edge when the flame does not fit: the same colours as the flame. */
const HEAT_EDGE: Record<FooterHeat | "calm", string> = {
  calm: "border-muted-foreground/50",
  Busy: "border-[var(--warning)]",
  Warm: "border-[var(--warning)]",
  Hot: "border-destructive",
};

/** The flame, its gap and a little slack, in px, beside the measured text. */
const ICON_AND_GAP = 14 + 4 + 1;
/** The stacked metrics' size, whatever size the footer around them uses (the phone drawer's is 14px). */
const STACK_PX = 11;

let measureContext: CanvasRenderingContext2D | null = null;
function textWidth(text: string, font: string): number {
  measureContext ??= document.createElement("canvas").getContext("2d");
  if (measureContext === null) return text.length * 7;
  measureContext.font = font;
  return measureContext.measureText(text).width;
}

interface TextBox {
  /** Pixels left for text beside the flame. */
  width: number;
  /** CSS fonts for the one-line readout and the stacked metrics. */
  line: string;
  stack: string;
}

/** The text width the button leaves beside the flame, and the fonts it draws in. */
function useTextBox(element: HTMLElement | null): TextBox | null {
  const [box, setBox] = useState<TextBox | null>(null);
  useEffect(() => {
    if (element === null) return;
    const update = () => {
      const style = getComputedStyle(element);
      const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      const width = element.clientWidth - padding - ICON_AND_GAP;
      // Measured at medium weight, the way a flagged number is drawn.
      const line = `500 ${style.fontSize} ${style.fontFamily}`;
      const stack = `500 ${STACK_PX}px ${style.fontFamily}`;
      setBox((previous) =>
        previous?.width === width && previous.line === line && previous.stack === stack ? previous : { width, line, stack },
      );
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    update();
    return () => observer.disconnect();
  }, [element]);
  return box;
}

function MetricText({ metric, stacked }: { metric: FooterMetric; stacked?: boolean }) {
  return (
    <span className="whitespace-nowrap">
      <span className="text-muted-foreground">{metric.label}</span>
      {stacked ? STACK_SPACE : " "}
      <span className={cn("text-sidebar-foreground", metric.alert !== null && cn("font-medium", ALERT_TEXT[metric.alert]))}>
        {metric.value}
      </span>
    </span>
  );
}

/**
 * `CPU 83% · MEM 62% · Home page…` on one line, or CPU over MEM on two short
 * lines. Labels quiet, numbers clear, colour only on a flagged number; the
 * flame beside it says the heat.
 */
function FooterText({ line }: { line: FooterLine }) {
  if (line.layout === "stack") {
    return (
      <span className="flex min-w-0 flex-col leading-3" style={{ fontSize: STACK_PX }}>
        {line.metrics.map((metric) => (
          <MetricText key={metric.label} metric={metric} stacked />
        ))}
      </span>
    );
  }
  const parts: ReactNode[] = [];
  for (const metric of line.metrics) parts.push(<MetricText key={metric.label} metric={metric} />);
  if (line.title !== null) parts.push(<span key="title">{line.title}</span>);
  return (
    <span className="min-w-0 truncate text-muted-foreground">
      {parts.map((part, index) => (
        <span key={index}>
          {index === 0 ? null : " · "}
          {part}
        </span>
      ))}
    </span>
  );
}

/** App overlay: mounts the indicator into the footer. */
export function FooterIndicator() {
  const slot = useFooterSlot();
  const state = useStatus();
  const { status } = state;
  const [open, setOpen] = useState(false);
  // The cell of the row: what is measured for room. The button inside is only as wide as what it shows.
  const [cell, setCell] = useState<HTMLDivElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const box = useTextBox(cell);
  const limit = useLimit();
  if (slot === null) return null;
  const view = footerView({
    latest: status?.latest ?? null,
    hot: status?.open != null,
    cpuThreshold: status?.cpuThreshold ?? 80,
  });
  const line = fitFooter(view, box?.width ?? Number.POSITIVE_INFINITY, (text, size) =>
    box === null ? 0 : textWidth(text, size === "stack" ? box.stack : box.line),
  );
  const running = limit.status?.running?.length ?? null;
  const hostLimit = limit.status?.available === true ? limit.status.limit : null;
  // The two-line readout when the row has room for it; the text line when it does not, or before the first sample.
  const layout = status?.latest == null ? "text" : pillLayout((box?.width ?? Number.POSITIVE_INFINITY) + ICON_AND_GAP);
  const threadsNote =
    running === null ? "" : `\n${threadsHint(running, hostLimit, mainsOutside(limit.status?.families ?? null))}`;
  const tooltip =
    state.error !== null && status === null ? `Hotspot: can't read the sampler (${state.error})` : `${view.tooltip}${threadsNote}`;
  return createPortal(
    // The cell keeps the side padding of the button, so the room measured beside the flame is the same.
    // It takes the row's spare width; the button sits at its right end, so that width is not left empty after it.
    <div ref={setCell} className="flex w-full min-w-0 justify-end px-1 text-xs max-md:pointer-coarse:px-0">
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          title={tooltip}
          aria-label={tooltip}
          data-testid="hotspot-footer-indicator"
          data-hotspot-line={layout === "text" ? `${line.layout}: ${line.text}` : `pill-${layout}`}
          className={cn(
            // On a phone the drawer leaves ~75px beside the other readouts: no padding, so both numbers still fit.
            "-mx-1 flex w-fit max-w-[calc(100%+0.5rem)] min-w-0 items-center gap-1.5 rounded-md px-1 text-xs tabular-nums outline-none hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring max-md:pointer-coarse:mx-0 max-md:pointer-coarse:max-w-full max-md:pointer-coarse:px-0",
            layout === "text" ? "h-8" : "h-10",
            // Without room for the flame, the pill's edge carries the heat.
            layout === "compact" && cn("border-l-2 pl-1.5", HEAT_EDGE[view.heat ?? "calm"]),
            TOUCH,
          )}
        >
          {layout === "compact" ? null : (
            <FlameIcon
              className={cn(
                "size-3.5",
                HEAT_ICON[view.heat ?? "calm"],
                view.tone === "idle" && "opacity-50",
              )}
            />
          )}
          {layout === "text" ? (
            <FooterText line={line} />
          ) : (
            <FooterPill
              running={running}
              limit={hostLimit}
              cpu={view.cpu}
              cpuPercent={status?.latest?.cpu ?? null}
              mem={view.mem}
              memPercent={status?.latest?.memory?.percent ?? null}
            />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={content}
        side="top"
        align="start"
        sideOffset={6}
        mobileTitle="Hotspot"
        // Focus the popover itself, not its first button: without a culprit
        // link that is a thread row, and focus there would freeze the list.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus({ preventScroll: true });
        }}
        className="w-[26rem] max-w-[calc(100vw-1rem)] p-0"
      >
        {open ? (
          <HotspotPopover
            state={state}
            limit={limit}
            close={() => {
              setOpen(false);
              closeSidebarDrawer(slot);
            }}
          />
        ) : null}
      </PopoverContent>
    </Popover>
    </div>,
    slot,
  );
}

function useOverview() {
  const rpc = useRpc<typeof rpcContract>();
  const [overview, setOverview] = useState<Overview | null>(null);
  const refetch = useCallback(() => {
    rpc.call("overview").then(setOverview, () => undefined);
  }, [rpc]);
  useEffect(refetch, [refetch]);
  useRealtime(SAMPLED, refetch);
  useRealtime(RUNNING_CHANGED, refetch);
  return { overview, refetch };
}

/**
 * The thread list as drawn: the reading's threads held steady by the list
 * rules, advanced once per reading. `frozen` is read when a reading
 * arrives; letting go takes effect at the next one.
 */
function useSteadyThreads(latest: Status["latest"], frozen: boolean) {
  const previous = useRef(emptyList<ThreadEntry>());
  const frozenNow = useRef(frozen);
  frozenNow.current = frozen;
  const list = useMemo(
    () => nextList(previous.current, latest?.threads ?? [], performance.now(), frozenNow.current),
    [latest],
  );
  useEffect(() => {
    previous.current = list;
  }, [list]);
  return listRows(list);
}

/** How long the list stays frozen after the pointer leaves it, so a pointer grazing its edge does not let it jump. */
const LEAVE_GRACE_MS = 800;

/**
 * Whether the pointer, or keyboard focus, is in the list. Mouse clicks focus
 * the popover's first button on open; only focus the user can see (keyboard
 * focus) counts.
 */
function useListHold() {
  const [pointer, setPointer] = useState(false);
  const [focus, setFocus] = useState(false);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (leave.current !== null) clearTimeout(leave.current);
  }, []);
  const handlers = {
    onPointerEnter: () => {
      if (leave.current !== null) clearTimeout(leave.current);
      leave.current = null;
      setPointer(true);
    },
    onPointerLeave: () => {
      if (leave.current !== null) clearTimeout(leave.current);
      leave.current = setTimeout(() => {
        leave.current = null;
        setPointer(false);
      }, LEAVE_GRACE_MS);
    },
    onFocus: (event: FocusEvent) => setFocus(event.target instanceof HTMLElement && event.target.matches(":focus-visible")),
    onBlur: (event: FocusEvent) => {
      if (!(event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))) setFocus(false);
    },
  };
  /** Lets go at once, for when the list is taken off screen: an unmounted list fires no leave or blur. */
  const release = useCallback(() => {
    if (leave.current !== null) clearTimeout(leave.current);
    leave.current = null;
    setPointer(false);
    setFocus(false);
  }, []);
  return { held: pointer || focus, handlers, release };
}

/**
 * Keeps an element from shrinking while it is mounted: its min-height
 * follows the tallest it has been. A new `reset` lets it shrink once, for a
 * change the user asked for.
 */
function useNoShrink(reset: unknown) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (element === null) return;
    element.style.minHeight = "";
    let tallest = 0;
    const observer = new ResizeObserver(() => {
      const height = element.offsetHeight;
      if (height <= tallest) return;
      tallest = height;
      element.style.minHeight = `${height}px`;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element, reset]);
  return setElement;
}

export function HotspotPopover({ state, limit, close }: { state: StatusState; limit: LimitState; close: () => void }) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const { overview, refetch } = useOverview();
  const [plan, setPlan] = useState<KillPlanView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // Drill-down rows this popover killed, by process key, and how they ended.
  const [ended, setEnded] = useState<ReadonlyMap<string, EndedAs>>(new Map());
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showIdle, setShowIdle] = useState(false);
  const { status } = state;
  const latest = status?.latest ?? null;
  // An unfolded row, or the pointer or keyboard focus in the list, freezes
  // it: numbers update in place and no row moves, joins or leaves, so the
  // row under the pointer and its Stop turn and Kill stay that thread's.
  const hold = useListHold();
  const { shown: busyThreads, folded: idleThreads } = useSteadyThreads(latest, hold.held || expanded !== null);
  // Hiding the idle threads may shrink the list; folding a row's actions
  // away leaves its room, so the rows above do not move after the click.
  const [idleHidden, setIdleHidden] = useState(0);
  const listRef = useNoShrink(idleHidden);
  // The main threads block keeps its tallest height too, so the popover does not shrink when a main thread ends its turn.
  const mainsRef = useNoShrink(0);
  const { open: openMonitor, busy: monitorBusy, error: monitorError } = useOpenMonitor();

  /** With `key`, one process of the thread (a drill-down row) and the targets it started. */
  const planKill = (threadId: string, key?: string) => {
    setBusy(`kill:${key ?? threadId}`);
    rpc
      .call("killPlan", key === undefined ? { threadId } : { threadId, process: key })
      .then(
        (next) => {
          // The confirmation covers the list: let it go. A thread's kill
          // folds its row away so it does not hold the list frozen on
          // return; one process's kill keeps the row open, so the user
          // comes back to the same drill-down with that row marked.
          hold.release();
          if (key === undefined) setExpanded(null);
          setPlan(next);
        },
        (error: unknown) => toast.error("Could not plan the kill", { description: errorText(error) }),
      )
      .finally(() => setBusy(null));
  };

  const stopTurn = (threadId: string, title: string) => {
    setBusy(`stop:${threadId}`);
    rpc
      .call("stopTurn", { threadId })
      .then(
        () => {
          toast.success(`Stopped the turn in ${title}`);
          refetch();
        },
        (error: unknown) => toast.error("Could not stop the turn", { description: errorText(error) }),
      )
      .finally(() => setBusy(null));
  };

  // A thread already mid-turn can climb into the list between stored
  // samples: ask again which shown threads run a turn when the set changes.
  const shownIds = (latest?.threads ?? []).map((thread) => thread.threadId).sort().join(" ");
  const fetchedFor = useRef(shownIds);
  useEffect(() => {
    if (shownIds === fetchedFor.current) return;
    fetchedFor.current = shownIds;
    refetch();
  }, [shownIds, refetch]);

  const confirm =
    plan === null ? null : (
      <KillConfirm
        plan={plan}
        onDone={(result) => {
          hold.release();
          setPlan(null);
          if (result !== null) setEnded((current) => endedAfter(current, plan, result));
        }}
      />
    );

  // A place under the limit belongs to a thread that runs a turn, however
  // little CPU it uses: those rows lead the list, numbered. The limit's own
  // list names them all; the overview covers the reading's top threads while
  // that list loads.
  const runningIds = new Set((limit.status?.running ?? []).map((thread) => thread.threadId));
  const runsTurn = (threadId: string) =>
    limit.status?.running != null ? runningIds.has(threadId) : overview?.running[threadId] === true;
  const part = partitionThreads({
    busy: busyThreads,
    idle: idleThreads,
    running: limit.status?.running ?? null,
    mains: limit.status?.families ?? null,
    runsTurn,
  });
  const { sampledRunning, quietRunning, restBusy, restIdle } = part;
  const slots = buildSlots(limit.status?.available === true ? limit.status.limit : null, [
    ...sampledRunning.map((row) => ({ threadId: row.thread.threadId, title: row.thread.title })),
    ...quietRunning,
  ]);
  const slotOf = new Map(slots.rows.map((row) => [row.threadId, row] as const));
  const rest = showIdle ? [...restBusy, ...restIdle] : restBusy;
  const cpuThreshold = status?.cpuThreshold ?? 80;
  const others = latest?.procs.filter((proc) => proc.cpu >= 1).slice(0, 3) ?? [];
  // Header columns follow the rows above the main threads; the empty text also waits for the main threads.
  const nothingListed = part.listed + slots.freeShown === 0;
  const nothingAtAll = part.empty && slots.freeShown === 0;
  const threadRow = ({ thread, present }: (typeof busyThreads)[number]) => (
    <ThreadRow
      key={thread.threadId}
      thread={thread}
      present={present}
      slot={slotOf.get(thread.threadId) ?? null}
      running={overview === null ? null : runsTurn(thread.threadId)}
      hot={present && thread.cpu >= cpuThreshold}
      expanded={expanded === thread.threadId}
      onToggle={() => setExpanded((current) => (current === thread.threadId ? null : thread.threadId))}
      onOpen={() => {
        close();
        navigate.toThread(thread.threadId);
      }}
      busy={busy}
      allowKill={overview?.allowKill === true}
      onStop={stopTurn}
      onKill={planKill}
      ended={ended}
      confirming={plan !== null}
    />
  );

  // Only the thread list scrolls: the verdict and numbers above it and the
  // hot spells below stay in view however many threads there are. The
  // phone drawer allows 92dvh, less its handle.
  // The confirmation covers the list without unmounting it, so an unfolded
  // drill-down keeps its fixed rows for the user's return.
  return (
    <>
      {confirm}
      <div
        className={cn("flex max-h-[min(40rem,80dvh)] flex-col text-sm max-md:max-h-[calc(92dvh-3rem)]", plan !== null && "hidden")}
      >
        <div className="shrink-0 space-y-3 p-4 pb-3">
          {state.error !== null && status === null ? (
            <ErrorNote title="Can't read Hotspot right now" detail={state.error} onRetry={state.retry} />
          ) : (
            <>
              <LimitHero state={limit} />
            </>
          )}
        </div>

        {latest === null ? null : (
          <section {...hold.handlers} className="flex min-h-0 flex-1 flex-col border-t border-border pt-3 pb-1.5">
            {/*
              The header row carries BB's total in the rows' own CPU and
              memory columns, so the total costs no height; the rows below
              read as parts of it.
            */}
            <div className="flex shrink-0 items-baseline gap-3 px-4 text-xs font-medium text-muted-foreground">
              <h3 className="min-w-0 flex-1 truncate">Threads</h3>
              {latest.bb == null ? (
                nothingListed ? null : (
                  <>
                    <span className={CPU_COLUMN}>CPU</span>
                    <span className={MEM_COLUMN}>Memory</span>
                    <span aria-hidden="true" className={ACTIONS_COLUMN} />
                  </>
                )
              ) : (
                <BbTotal bb={latest.bb} />
              )}
            </div>
            <div className="min-h-0 overflow-y-auto px-4 pt-1">
              {/*
                The popover hangs from the footer, so any change in its height
                moves everything above the change. The list keeps room for
                three lines and the outside-BB line, and never shrinks while
                open, except when the user hides the idle threads.
              */}
              <div ref={listRef} className={LIST_FLOOR}>
                {nothingAtAll ? (
                  <Empty>No BB thread is running or using the CPU.</Empty>
                ) : (
                  <ul>
                    {sampledRunning.map(threadRow)}
                    {quietRunning.map((thread) => (
                      <QuietSlotRow
                        key={thread.threadId}
                        slot={slotOf.get(thread.threadId) ?? null}
                        title={thread.title ?? thread.threadId}
                        onOpen={() => {
                          close();
                          navigate.toThread(thread.threadId);
                        }}
                      />
                    ))}
                    {Array.from({ length: slots.freeShown }, (_, index) => (
                      <FreeSlotRow key={`free-${index}`} slot={slots.occupied + index + 1} />
                    ))}
                    {slots.freeHidden === 0 ? null : (
                      <li className="flex h-6 items-center pl-2 text-xs text-muted-foreground tabular-nums">
                        +{slots.freeHidden} more free
                      </li>
                    )}
                    {rest.length === 0 ? null : (
                      <li className="pt-2 pb-0.5 pl-2 text-xs text-muted-foreground">No turn running</li>
                    )}
                    {rest.map(threadRow)}
                  </ul>
                )}
                {restIdle.length === 0 ? null : (
                  <button
                    type="button"
                    aria-expanded={showIdle}
                    onClick={() => {
                      // An unfolded idle row folds away with the others.
                      if (showIdle && restIdle.some((row) => row.thread.threadId === expanded)) setExpanded(null);
                      if (showIdle) setIdleHidden((count) => count + 1);
                      setShowIdle(!showIdle);
                    }}
                    className={cn(
                      "-mx-2 flex h-8 w-[calc(100%+1rem)] items-center gap-1.5 rounded-md px-2 text-left text-xs text-muted-foreground outline-none hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
                      TOUCH,
                    )}
                  >
                    <Icon name="ChevronRight" className={cn("size-3.5 transition-transform", showIdle && "rotate-90")} />
                    {showIdle
                      ? `Hide ${restIdle.length === 1 ? "the idle thread" : "idle threads"}`
                      : `${restIdle.length} idle thread${restIdle.length === 1 ? "" : "s"}`}
                  </button>
                )}
              </div>
            </div>
            <div ref={mainsRef}>
              <MainThreadsBlock
                mains={part.mains}
                families={limit.status?.families ?? null}
                limit={limit}
                onOpen={(threadId) => {
                  close();
                  navigate.toThread(threadId);
                }}
              />
            </div>
          </section>
        )}

        {latest === null ? null : (
          <section className="shrink-0 space-y-2 border-t border-border px-4 py-3">
            <MetricsRow status={status} size="sheet" lead="usage" />
            {monitorError !== null ? (
              <p role="alert" title={monitorError} className="truncate text-xs text-destructive">
                {monitorError}
              </p>
            ) : others.length === 0 ? null : (
              <p className="truncate text-xs tabular-nums text-muted-foreground">
                Also busy outside BB: {others.map((proc) => `${proc.name} ${pct(proc.cpu)}`).join(" · ")}
              </p>
            )}
          </section>
        )}

        {overview === null || overview.episodes.length === 0 ? null : (
          <section className="shrink-0 border-t border-border px-2 py-1.5">
            <ul>
              <EpisodeRow
                episode={overview.episodes[0]}
                onOpen={() => {
                  close();
                  navigate.toPluginPanel("makosh-pepel", { subPath: `episode/${overview.episodes[0].id}` });
                }}
              />
            </ul>
          </section>
        )}

        <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-2.5 text-xs">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              close();
              navigate.toPluginPanel("makosh-pepel", { subPath: "cleanup" });
            }}
          >
            <Icon name="BrushCleaning" fallback="Trash2" className="size-3.5" />
            Clean up…
          </Button>
          <span className="min-w-0 flex-1" />
          {status?.monitor == null ? null : (
            <MonitorButton monitor={status.monitor} onOpen={openMonitor} busy={monitorBusy} className="px-1 py-1" />
          )}
          <button
            type="button"
            onClick={() => {
              close();
              navigate.toPluginPanel("makosh-pepel");
            }}
            className="flex shrink-0 items-center gap-1 rounded-md px-1 py-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:min-h-11"
          >
            <Icon name="History" fallback="Clock" className="size-3.5" />
            Full history
          </button>
        </div>
      </div>
    </>
  );
}

type ThreadEntry = NonNullable<Status["latest"]>["threads"][number];

/** `BB total  23%  3.1 GB`, the figures in the CPU and memory columns; the split is in the tooltip. */
function BbTotal({ bb }: { bb: NonNullable<NonNullable<Status["latest"]>["bb"]> }) {
  const title = bbTotalTitle(bb);
  return (
    <>
      <span title={title} className="shrink-0 font-normal">
        BB total
      </span>
      <span title={title} className={cn(CPU_COLUMN, "tabular-nums text-foreground")}>
        {cpuText(bb.cpu)}
      </span>
      <span title={title} className={cn(MEM_COLUMN, "tabular-nums text-foreground")}>
        {bytesText(bb.memBytes)}
      </span>
      <span aria-hidden="true" className={ACTIONS_COLUMN} />
    </>
  );
}

/**
 * One line per thread: the title opens it, then CPU, memory and a "…"
 * toggle. The toggle unfolds the rest in place (processes, whether a turn
 * runs, Stop turn and Kill processes…), so the rare actions cost no space
 * until asked for and Kill stays one step further away than Open.
 */
/** The numbered place a running thread holds; amber when the limit dropped below it. */
function SlotBadge({ slot, over }: { slot: number; over: boolean }) {
  return (
    <span
      title={over ? "Running above the limit; it finishes its turn" : `Place ${slot} under the limit`}
      className={cn(
        "grid size-[18px] shrink-0 place-items-center rounded-[5px] text-[11px] leading-none font-bold tabular-nums",
        over ? "bg-[var(--warning)] text-background" : "bg-primary text-primary-foreground",
      )}
    >
      {slot}
    </span>
  );
}

/** A running thread the reading left out: it holds a place but its CPU and memory are not known. */
function QuietSlotRow({ slot, title, onOpen }: { slot: { slot: number; over: boolean } | null; title: string; onOpen: () => void }) {
  return (
    <li className="-mx-2 my-0.5 flex items-center gap-3 rounded-md bg-muted/40 pl-2">
      <button
        type="button"
        onClick={onOpen}
        title={`${title}\nRunning a turn; not among the busiest threads in the latest reading`}
        className={cn(
          "group flex h-8 min-w-0 flex-1 items-center gap-2 rounded-sm text-left font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
          TOUCH,
        )}
      >
        {slot === null ? null : <SlotBadge slot={slot.slot} over={slot.over} />}
        <span className="truncate decoration-muted-foreground/60 underline-offset-4 group-hover:underline">{title}</span>
      </button>
      <span className={cn(CPU_COLUMN, "text-muted-foreground")}>—</span>
      <span className={cn(MEM_COLUMN, "text-muted-foreground")}>—</span>
      <span aria-hidden="true" className={ACTIONS_COLUMN} />
    </li>
  );
}

/** A place under the limit nobody holds. */
function FreeSlotRow({ slot }: { slot: number }) {
  return (
    <li className="-mx-2 my-0.5 flex h-7 items-center gap-2 rounded-md border border-dashed border-border pl-2 text-xs text-muted-foreground">
      <span className="grid size-[18px] shrink-0 place-items-center rounded-[5px] bg-muted text-[11px] leading-none tabular-nums">
        {slot}
      </span>
      free
    </li>
  );
}

function ThreadRow({
  thread,
  present,
  slot = null,
  running,
  hot,
  expanded,
  onToggle,
  onOpen,
  busy,
  allowKill,
  onStop,
  onKill,
  ended,
  confirming,
}: {
  thread: ThreadEntry;
  /** False when the latest reading left this thread out: CPU is unknown, memory is the last seen. */
  present: boolean;
  /** The place under the limit this thread holds while it runs a turn. */
  slot?: { slot: number; over: boolean } | null;
  /** Null while the overview loads. */
  running: boolean | null;
  hot: boolean;
  expanded: boolean;
  onToggle: () => void;
  onOpen: () => void;
  busy: string | null;
  allowKill: boolean;
  onStop: (threadId: string, title: string) => void;
  /** The thread's work, or with `key` one of its processes. */
  onKill: (threadId: string, key?: string) => void;
  ended: ReadonlyMap<string, EndedAs>;
  /** A kill confirmation covers the list. */
  confirming: boolean;
}) {
  const title = thread.title ?? thread.threadId;
  const meta = threadMeta(thread.processes, running);
  const panelId = `hotspot-actions-${thread.threadId}`;
  // The meta line in the panel says why Stop turn is off ("no turn running").
  const metaId = `hotspot-meta-${thread.threadId}`;
  return (
    <li className={cn("-mx-2 rounded-md", slot !== null && "my-0.5", expanded ? "bg-muted/60" : slot !== null && "bg-muted/40")}>
      <div className="flex items-center gap-3 pr-0 pl-2">
        <button
          type="button"
          onClick={onOpen}
          title={`${title}\n${meta}`}
          className={cn(
            "group flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-sm text-left font-medium text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
            TOUCH,
          )}
        >
          {slot === null ? null : <SlotBadge slot={slot.slot} over={slot.over} />}
          <span className="truncate decoration-muted-foreground/60 underline-offset-4 group-hover:underline">{title}</span>
          {/* The badge already says it runs; without one, a phone's row has no room for the tag. */}
          {slot === null && running === true ? (
            <span className="shrink-0 text-xs font-normal text-muted-foreground max-sm:sr-only">· running</span>
          ) : null}
        </button>
        <span
          title={present ? undefined : "Not in the latest reading"}
          className={cn(CPU_COLUMN, "font-medium tabular-nums", present ? "text-foreground" : "text-muted-foreground", hot && ALERT_TEXT.hot)}
        >
          {present ? cpuText(thread.cpu) : "—"}
        </span>
        <span className={cn(MEM_COLUMN, "tabular-nums", present ? "text-foreground" : "text-muted-foreground")}>
          {thread.memBytes === null ? "—" : bytesText(thread.memBytes)}
        </span>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls={panelId}
          aria-label={`Actions for ${title}`}
          title="Stop turn or kill processes"
          className={cn(
            ACTIONS_COLUMN,
            "grid h-8 place-items-center rounded-md text-muted-foreground outline-none hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-expanded:text-foreground",
            TOUCH,
          )}
        >
          <Icon name="MoreHorizontal" className="size-4" />
        </button>
      </div>
      {expanded ? (
        <ProcessList
          thread={thread}
          present={present}
          allowKill={allowKill}
          busy={busy}
          ended={ended}
          confirming={confirming}
          onKill={(key) => onKill(thread.threadId, key)}
        />
      ) : null}
      {expanded ? (
        <div id={panelId} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-2 pb-2">
          <p id={metaId} className="min-w-0 basis-full truncate text-xs text-muted-foreground sm:basis-0 sm:flex-1">
            {meta}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className={cn("h-7 px-2.5", TOUCH)}
              disabled={running !== true || busy !== null}
              aria-describedby={metaId}
              onClick={() => onStop(thread.threadId, title)}
            >
              {busy === `stop:${thread.threadId}` ? "Stopping…" : "Stop turn"}
            </Button>
            {allowKill ? (
              <Button
                size="sm"
                variant="ghost"
                className={cn("h-7 px-2 text-muted-foreground hover:text-destructive", TOUCH)}
                data-kill-thread={thread.threadId}
                disabled={busy !== null}
                onClick={() => onKill(thread.threadId)}
              >
                {busy === `kill:${thread.threadId}` ? "Checking…" : "Kill processes…"}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </li>
  );
}

type ThreadProcess = NonNullable<ThreadEntry["top"]>[number];

/** How a drill-down row the user killed ended: signalled, or already gone. */
type EndedAs = "killed" | "gone";

/** `current` plus the processes a kill plan's result ended, by key. */
function endedAfter(current: ReadonlyMap<string, EndedAs>, plan: KillPlanView, result: KillResultView): ReadonlyMap<string, EndedAs> {
  const next = new Map(current);
  const keys = new Map(plan.targets.map((target) => [target.pid, target.key] as const));
  for (const outcome of result.outcomes) {
    const key = keys.get(outcome.pid);
    if (key == null) continue;
    if (outcome.result === "terminated" || outcome.result === "killed") next.set(key, "killed");
    if (outcome.result === "gone") next.set(key, "gone");
  }
  return next;
}

/**
 * An unfolded row's busiest processes, in the list's CPU and memory
 * columns. Like the list around it, it holds still while unfolded: the
 * processes and their order are the first ones seen after unfolding, and
 * only the numbers change. One that leaves the reading keeps its row with
 * CPU "—" and its last memory; one the user killed from here says so.
 *
 * A row the thread's kill would target has its own kill action in the
 * actions column; the server narrows the thread's plan to it, so nothing the
 * thread's kill spares can be offered or hit. Which rows those are is asked
 * on unfolding and again when a confirmation opened here closes, never on
 * the live readings. Focus then goes back to the action that opened it, or,
 * when that row has none any more, to the row's Kill processes… or "…".
 */
function ProcessList({
  thread,
  present,
  allowKill,
  busy,
  ended,
  confirming,
  onKill,
}: {
  thread: ThreadEntry;
  present: boolean;
  allowKill: boolean;
  busy: string | null;
  ended: ReadonlyMap<string, EndedAs>;
  confirming: boolean;
  onKill: (key: string) => void;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const top = thread.top ?? [];
  // Fixed on the first render that has processes: a reading from before a
  // reload, or a stored sample, carries none.
  const [pids, setPids] = useState<number[] | null>(null);
  if (pids === null && top.length > 0) setPids(top.map((proc) => proc.pid));
  const lastSeen = useRef(new Map<number, ThreadProcess>());
  for (const proc of top) lastSeen.current.set(proc.pid, proc);
  const inReading = new Set(present ? top.map((proc) => proc.pid) : []);
  const [killable, setKillable] = useState<ReadonlySet<string>>(new Set());
  // Bumped when a confirmation opened here closes; `asked` is the last one answered.
  const [ask, setAsk] = useState(0);
  const [asked, setAsked] = useState(-1);
  useEffect(() => {
    if (!allowKill) return;
    let live = true;
    const settle = (keys: ReadonlySet<string> | null) => {
      if (!live) return;
      if (keys !== null) setKillable(keys);
      setAsked(ask);
    };
    rpc.call("killTargets", { threadId: thread.threadId }).then(
      ({ keys }) => settle(new Set(keys)),
      () => settle(null),
    );
    return () => {
      live = false;
    };
  }, [rpc, allowKill, thread.threadId, ask]);

  const list = useRef<HTMLUListElement>(null);
  // The key of the action whose confirmation is open.
  const opened = useRef<string | null>(null);
  const returnFocus = useCallback(() => {
    const key = opened.current;
    const row = list.current?.closest("li");
    if (key === null || row == null) return;
    const target =
      list.current?.querySelector<HTMLElement>(`[data-kill-key="${CSS.escape(key)}"]:not(:disabled)`) ??
      row.querySelector<HTMLElement>("[data-kill-thread]:not(:disabled)") ??
      row.querySelector<HTMLElement>("button[aria-controls]");
    target?.focus();
  }, []);
  const wasConfirming = useRef(confirming);
  useEffect(() => {
    if (wasConfirming.current && !confirming && opened.current !== null) {
      returnFocus();
      setAsk((count) => count + 1);
    }
    wasConfirming.current = confirming;
  }, [confirming, returnFocus]);
  // The fresh answer may take the focused action away: move on if it did.
  useEffect(() => {
    if (asked !== ask || opened.current === null) return;
    if (!list.current?.closest("li")?.contains(document.activeElement)) returnFocus();
    opened.current = null;
  }, [asked, ask, returnFocus]);

  if (pids === null) return null;
  return (
    <ul ref={list} aria-label={`Busiest processes in ${thread.title ?? thread.threadId}`} className="pb-1">
      {pids.map((pid) => {
        const proc = lastSeen.current.get(pid);
        if (proc === undefined) return null;
        const end = proc.key === null ? undefined : ended.get(proc.key);
        const live = inReading.has(pid) && end === undefined;
        const key = allowKill && end === undefined && proc.key !== null && killable.has(proc.key) ? proc.key : null;
        const state = end === "killed" ? "\nKilled" : end === "gone" ? "\nHad already exited" : live ? "" : "\nNot in the latest reading";
        return (
          <li
            key={pid}
            title={`${proc.name} (pid ${pid})${state}`}
            // Under a finger the kill action needs 44px; every row keeps that
            // height whether or not it has the action, so none shifts.
            className={cn("flex h-6 items-center gap-3 pl-2 text-xs tabular-nums", allowKill && TOUCH)}
          >
            <span className={cn("min-w-0 flex-1 truncate pl-3 text-muted-foreground", end !== undefined && "line-through")}>
              {proc.name}
            </span>
            <span className={cn(CPU_COLUMN, live ? "text-foreground" : "text-muted-foreground")}>
              {end ?? (live ? cpuText(proc.cpu) : "—")}
            </span>
            <span className={cn(MEM_COLUMN, "text-muted-foreground")}>{bytesText(proc.memBytes)}</span>
            {key === null ? (
              <span aria-hidden="true" className={ACTIONS_COLUMN} />
            ) : (
              <button
                type="button"
                onClick={() => {
                  opened.current = key;
                  onKill(key);
                }}
                disabled={busy !== null}
                data-kill-key={key}
                aria-label={`Kill ${proc.name} (pid ${pid})…`}
                title={`Kill ${proc.name} (pid ${pid})…`}
                className={cn(
                  ACTIONS_COLUMN,
                  "grid h-6 place-items-center rounded-md text-muted-foreground outline-none hover:bg-state-hover hover:text-destructive focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
                  busy === `kill:${key}` && "animate-pulse",
                  TOUCH,
                )}
              >
                <Icon name="X" className="size-3.5" />
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function EpisodeRow({ episode, onOpen }: { episode: Episode; onOpen: () => void }) {
  const top = episode.culprits[0] ?? null;
  const now = Date.now();
  const end = episode.endAt ?? episode.lastHotAt;
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs outline-none hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:h-11"
      >
        <span className="shrink-0 tabular-nums text-foreground">
          {dayClockText(episode.startAt, now)} ·{" "}
          {episode.endAt === null ? <span className="text-destructive">still hot</span> : durationText(end - episode.startAt)}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">
          {top === null ? "No BB thread to blame" : (top.title ?? top.threadId)}
        </span>
        <span className="flex shrink-0 items-center gap-1.5 text-muted-foreground">
          <span aria-hidden="true" className={cn("size-2 rounded-sm", thermalSwatch(episode.peakThermal))} />
          {thermalLabel(episode.peakThermal)}
        </span>
        <Icon name="ChevronRight" className="size-3.5 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
}

/** Right-aligned number columns in the threads list, headed in the section title row. */
const CPU_COLUMN = "w-10 shrink-0 text-right";
const MEM_COLUMN = "w-16 shrink-0 text-right";
/** The "…" toggle; 44px wide under a finger. */
const ACTIONS_COLUMN = "w-8 shrink-0 max-md:pointer-coarse:w-11";
/** Room for three lines (rows or the idle fold), 32px each or 44px under a finger, and the outside-BB line. */
const LIST_FLOOR = "min-h-30 max-md:pointer-coarse:min-h-39";
function Empty({ children }: { children: ReactNode }) {
  return <p className="py-2 text-xs text-muted-foreground">{children}</p>;
}
