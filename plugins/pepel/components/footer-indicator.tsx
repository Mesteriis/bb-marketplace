// The always-visible Hotspot indicator in the app sidebar footer, and the
// popover it opens.
//
// BB's footer slot draws only a fixed icon, so the indicator is mounted the
// way other live footer readouts are (usage-tracker): an app overlay keeps one
// <li> in the footer's menu row, re-attaching it when BB re-renders the
// sidebar, and portals React into it (see footer-slot). The <li> carries this
// plugin's scope attributes so its Tailwind classes apply. The server decides
// every kill; this file only shows a plan and returns the plan id it was given.
import { FooterPill } from "@/components/footer-pill";
import { LimitHero } from "@/components/limit-hero";
import { escapeBelongsToDraft } from "../src/core/limit-draft";
import { MainThreadsBlock } from "@/components/main-threads";
import { type LimitState, useLimit } from "@/hooks/use-limit";
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useBbNavigate, useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import type { KillPlanView, Overview, rpcContract } from "../lib/contract";
import { type FooterHeat, type FooterLine, type FooterMetric, STACK_SPACE, fitFooter, footerView } from "../lib/footer";
import { pct } from "../lib/present";
import { RUNNING_CHANGED, SAMPLED } from "../lib/signals";
import { mainsOutside, threadsHint } from "../src/core/limit-text";
import { partitionThreads } from "../src/core/thread-partition";
import { buildSlots, pillLayout, placesUsed } from "../src/core/slots";
import { cn } from "../lib/utils";
import { type StatusState, useStatus } from "../hooks/use-status";
import { useListHold, useNoShrink, useSteadyThreads } from "../hooks/use-steady-list";
import { ErrorNote, FlameIcon, HEAT_ICON } from "./heat";
import { MetricsRow } from "./metrics";
import { KillConfirm } from "./kill-confirm";
import { MonitorButton, useOpenMonitor } from "./monitor-button";
import { ICON_AND_GAP, STACK_PX, closeSidebarDrawer, textWidth, useFooterSlot, useTextBox } from "./footer-slot";
import { ACTIONS_COLUMN, ALERT_TEXT, CPU_COLUMN, LIST_FLOOR, MEM_COLUMN, TOUCH } from "./popover-columns";
import { type EndedAs, endedAfter } from "./process-list";
import { BbTotal, Empty, EpisodeRow, FreeSlotRow, QuietSlotRow } from "./slot-rows";
import { ThreadRow } from "./thread-row";
import { WaitingList } from "./waiting-list";
import { Button } from "./ui/button";
import { Icon } from "./ui/icon";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The pill's left edge when the flame does not fit: the same colours as the flame. */
const HEAT_EDGE: Record<FooterHeat | "calm", string> = {
  calm: "border-muted-foreground/50",
  Busy: "border-[var(--warning)]",
  Warm: "border-[var(--warning)]",
  Hot: "border-destructive",
};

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
  // The pill counts places: a heavy subthread takes two.
  const running = placesUsed(limit.status?.running ?? null);
  const subthreads = limit.status?.running?.length ?? null;
  const hostLimit = limit.status?.available === true ? limit.status.limit : null;
  // The two-line readout when the row has room for it; the text line when it does not, or before the first sample.
  const layout = status?.latest == null ? "text" : pillLayout((box?.width ?? Number.POSITIVE_INFINITY) + ICON_AND_GAP);
  const threadsNote =
    running === null || subthreads === null
      ? ""
      : `\n${threadsHint(subthreads, hostLimit, mainsOutside(limit.status?.families ?? null), running)}`;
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
        // An Escape pressed in the open limit field cancels that edit, not the popover.
        onEscapeKeyDown={(event) => {
          if (escapeBelongsToDraft(event.target as Element | null)) event.preventDefault();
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
  // The main threads block keeps the most rows it has shown, so the popover does not jump when a main thread ends its turn.
  const mainRows = Math.min(part.mains?.length ?? 0, 3);
  const [heldRows, setHeldRows] = useState(0);
  const heldMainRows = Math.max(heldRows, mainRows);
  useEffect(() => {
    setHeldRows((held) => Math.max(held, mainRows));
  }, [mainRows]);
  const { sampledRunning, quietRunning, restBusy, restIdle } = part;
  const weightById = new Map((limit.status?.running ?? []).map((thread) => [thread.threadId, thread.weight] as const));
  const slots = buildSlots(
    limit.status?.available === true ? limit.status.limit : null,
    [
      ...sampledRunning.map((row) => ({ threadId: row.thread.threadId, title: row.thread.title })),
      ...quietRunning,
    ].map((row) => ({ ...row, weight: weightById.get(row.threadId) ?? 1 })),
  );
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
        <div data-pepel-area="hero" className="shrink-0 space-y-3 p-4 pb-3">
          {state.error !== null && status === null ? (
            <ErrorNote title="Can't read Hotspot right now" detail={state.error} onRetry={state.retry} />
          ) : (
            <>
              <LimitHero state={limit} />
            </>
          )}
        </div>

        {latest === null ? null : (
          <section {...hold.handlers} data-pepel-area="column" className="flex min-h-0 flex-1 flex-col overflow-hidden border-t border-border pt-3 pb-1.5">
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
            <div data-pepel-area="places" className="min-h-18 shrink-[100000] overflow-y-auto px-4 pt-1 max-md:pointer-coarse:min-h-24">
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
            <WaitingList
              queue={limit.status?.queue ?? null}
              onOpen={(threadId) => {
                close();
                navigate.toThread(threadId);
              }}
            />
            {/* Shrink factors (places 100000, Waiting 10, this 1) make the places list give up height first, then Waiting, then this; their sum stays above 1, or flexbox would apply only part of the shortfall. Its height is held at the most rows it has shown (up to three) as a flex basis, not a minimum: it holds while there is room and gives way, down to its floor, when there is not. */}
            <div
              data-pepel-area="mains"
              style={{ "--rows": heldMainRows } as CSSProperties}
              className={cn(
                "flex min-h-0 shrink-[1] flex-col overflow-hidden",
                heldMainRows > 0 &&
                  "min-h-[74px] basis-[calc(1.625rem+var(--rows)*3rem)] max-md:pointer-coarse:min-h-[86px] max-md:pointer-coarse:basis-[calc(1.625rem+var(--rows)*3.75rem)]",
              )}
            >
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
          <section data-pepel-area="metrics" className="shrink-0 space-y-2 border-t border-border px-4 py-3">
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
          <section data-pepel-area="episode" className="shrink-0 border-t border-border px-2 py-1.5">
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

        <div data-pepel-area="footer" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border px-4 py-2.5 text-xs">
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
