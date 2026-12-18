// The unfolded drill-down of a thread: its busiest processes, held still, with
// a kill action on the rows the thread's kill would target.
import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import type { KillPlanView, KillResultView, rpcContract } from "../lib/contract";
import type { ThreadEntry } from "../hooks/use-steady-list";
import { bytesText } from "../lib/labels";
import { cpuText } from "../lib/present";
import { cn } from "../lib/utils";
import { ACTIONS_COLUMN, CPU_COLUMN, MEM_COLUMN, TOUCH } from "./popover-columns";
import { Icon } from "./ui/icon";

type ThreadProcess = NonNullable<ThreadEntry["top"]>[number];

/** How a drill-down row the user killed ended: signalled, or already gone. */
export type EndedAs = "killed" | "gone";

/** `current` plus the processes a kill plan's result ended, by key. */
export function endedAfter(current: ReadonlyMap<string, EndedAs>, plan: KillPlanView, result: KillResultView): ReadonlyMap<string, EndedAs> {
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
export function ProcessList({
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
