// Usage on the page: who uses what in BB. A snapshot is taken when the user
// asks; the page shows the last one until then. Stack samples and exports are
// started here only: agents can read them, not take them.
import { type ReactNode, useCallback, useEffect, useId, useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { StackSampleView, UsageSnapshotView, UsageView, rpcContract } from "../lib/contract";
import { clockText, dayClockText } from "../lib/present";
import { ROLE_TITLES } from "../src/core/usage-processes";
import { bytesText, deltaText, durationText, tokensText } from "../src/core/usage-text";

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));
const DASH = "–";
/** Plugins and threads shown before "Show all". */
const SHORT_LIST = 10;
/** A thread's wrapper started with the app's runtime, not BB itself: no stack sample is offered. */
const NOT_SAMPLED = new Set(["other"]);

type PluginRow = NonNullable<UsageSnapshotView["plugins"]>[number];
type ThreadRow = UsageSnapshotView["threads"][number];
type Busy = "collect" | "export" | { samplePid: number } | null;

const th = "px-2 py-1.5 text-left font-medium text-muted-foreground first:pl-3 last:pr-3";
const td = "px-2 py-1.5 align-top first:pl-3 last:pr-3";
const num = "text-right tabular-nums whitespace-nowrap";

function Table({ caption, head, children }: { caption: string; head: readonly { label: string; numeric?: boolean }[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-border bg-card">
      <table className="w-full min-w-[34rem] border-collapse text-xs">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border">
            {head.map((column) => (
              <th key={column.label} scope="col" className={cn(th, column.numeric ? "text-right" : null)}>
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">{children}</tbody>
      </table>
    </div>
  );
}

function ShowAll({ total, open, onToggle, what }: { total: number; open: boolean; onToggle: () => void; what: string }) {
  if (total <= SHORT_LIST) return null;
  return (
    <Button variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground" aria-expanded={open} onClick={onToggle}>
      {open ? `Show the top ${SHORT_LIST}` : `Show all ${total} ${what}`}
    </Button>
  );
}

function ContextCell({ thread }: { thread: ThreadRow }) {
  const context = thread.context;
  if (context === null || context.usedTokens === null) return <span className="text-muted-foreground">{DASH}</span>;
  if (context.percent === null || context.windowTokens === null) return <span className="tabular-nums">{context.estimated ? "≈ " : ""}{tokensText(context.usedTokens)}</span>;
  const nearCompact = context.compactAtTokens !== null && context.usedTokens >= context.compactAtTokens * 0.9;
  const high = context.percent >= 80 || nearCompact;
  return (
    <div className="min-w-28">
      <div className="flex items-baseline justify-between gap-2 tabular-nums">
        <span className={high ? "font-medium text-foreground" : undefined}>
          {context.estimated ? "≈ " : ""}
          {Number(context.percent.toFixed(1))} %
        </span>
        <span className="text-muted-foreground">
          {tokensText(context.usedTokens)} of {tokensText(context.windowTokens)}
        </span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-muted" aria-hidden="true">
        <div className={cn("h-full rounded-full", high ? "bg-destructive" : "bg-foreground/50")} style={{ width: `${Math.min(100, context.percent)}%` }} />
      </div>
      {context.compactAtTokens === null ? null : (
        <div className="mt-0.5 text-muted-foreground">compacts at {tokensText(context.compactAtTokens)}</div>
      )}
    </div>
  );
}

function StackCard({ sample }: { sample: StackSampleView }) {
  const total = sample.busySamples + sample.waitingSamples;
  return (
    <details className="rounded-lg border border-border bg-card text-xs">
      <summary className="cursor-pointer px-3 py-2 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
        <span className="font-medium text-foreground">{ROLE_TITLES[sample.role]}</span>
        <span className="text-muted-foreground">
          {" "}
          · {sample.seconds} s at {dayClockText(sample.at, Date.now())} · {sample.busySamples} of {total} samples found a thread working
        </span>
      </summary>
      <div className="overflow-x-auto border-t border-border">
        <table className="w-full min-w-[30rem] border-collapse">
          <caption className="sr-only">Where the threads of {ROLE_TITLES[sample.role]} were, most samples first</caption>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className={th}>Function</th>
              <th scope="col" className={th}>Library</th>
              <th scope="col" className={cn(th, "text-right")}>Samples</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {sample.top.map((row, index) => (
              <tr key={`${row.symbol}:${index}`} className={row.waiting ? "text-muted-foreground" : undefined}>
                <td className={cn(td, "break-all font-mono")}>
                  {row.symbol}
                  {row.waiting ? <span className="ml-2 font-sans">waiting</span> : null}
                </td>
                <td className={cn(td, "whitespace-nowrap")}>{row.library ?? DASH}</td>
                <td className={cn(td, num)}>{row.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="break-all border-t border-border px-3 py-2 text-muted-foreground">Full report: {sample.path}</p>
    </details>
  );
}

export function UsageSection() {
  const rpc = useRpc<typeof rpcContract>();
  const titlesId = useId();
  const [view, setView] = useState<UsageView | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<{ markdown: string; json: string } | null>(null);
  const [sampled, setSampled] = useState<string | null>(null);
  const [titles, setTitles] = useState(false);
  const [recent, setRecent] = useState(true);
  const [allPlugins, setAllPlugins] = useState(false);
  const [allThreads, setAllThreads] = useState(false);

  useEffect(() => {
    let live = true;
    rpc.call("usageLatest").then(
      (next) => {
        if (live) setView((current) => current ?? next);
      },
      (cause: unknown) => {
        if (live) setError(errorText(cause));
      },
    );
    return () => {
      live = false;
    };
  }, [rpc]);

  const start = useCallback((what: Busy) => {
    setBusy(what);
    setError(null);
  }, []);
  const fail = (cause: unknown) => setError(errorText(cause));
  const done = () => setBusy(null);

  const collect = () => {
    start("collect");
    rpc.call("usageCollect").then(setView, fail).finally(done);
  };
  const exportFiles = () => {
    start("export");
    rpc.call("usageExport", { titles }).then(setFiles, fail).finally(done);
  };
  const sample = (pid: number) => {
    start({ samplePid: pid });
    setSampled(null);
    rpc
      .call("usageSample", { pid })
      .then((result) => {
        if (!result.ok) return setError(result.error);
        setSampled(ROLE_TITLES[result.sample.role]);
        return rpc.call("usageLatest").then(setView);
      })
      .catch(fail)
      .finally(done);
  };

  const snapshot = view?.snapshot ?? null;
  const hasGrowth = snapshot?.plugins?.some((plugin) => plugin.delta !== null) ?? false;
  const plugins = useMemo<PluginRow[]>(() => {
    const rows = snapshot?.plugins ?? [];
    if (!recent || !hasGrowth) return rows;
    return [...rows].sort((a, b) => (b.delta?.totalMs ?? -1) - (a.delta?.totalMs ?? -1) || b.totalMs - a.totalMs);
  }, [snapshot, recent, hasGrowth]);
  const samplingPid = busy !== null && typeof busy === "object" ? busy.samplePid : null;
  // Said aloud by a screen reader: the region stays mounted and only its text changes.
  const announcement =
    samplingPid !== null ? "Sampling stacks for 10 seconds." : busy === "collect" ? "Collecting usage." : busy === "export" ? "Writing files."
      : sampled !== null ? `Stack sample of ${sampled} is listed under the table.` : "";

  return (
    <section id="makosh-pepel-usage" className="scroll-mt-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">
          Usage
          {snapshot === null ? null : (
            <span className="ml-2 font-normal text-muted-foreground">as of {dayClockText(snapshot.at, Date.now())}</span>
          )}
        </h2>
        <Button variant="outline" size="sm" onClick={collect} disabled={busy !== null}>
          {busy === "collect" ? "Collecting…" : snapshot === null ? "Collect" : "Collect again"}
        </Button>
      </div>

      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {snapshot === null ? (
        <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
          Shows who uses what in BB: its own processes, each plugin's handler time, and each recently active thread's
          CPU, memory, tokens and context. Nothing is read until you press Collect; a second snapshot adds what each
          plugin did in between.
        </p>
      ) : (
        <div className="space-y-4">
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">BB processes</h3>
            {snapshot.processes.length === 0 ? (
              <p className="text-xs text-muted-foreground">No BB process was found on this machine.</p>
            ) : (
              <Table
                caption="BB's own processes by role"
                head={[{ label: "Role" }, { label: "Processes", numeric: true }, { label: "CPU, one core = 100 %", numeric: true }, { label: "Memory", numeric: true }, { label: "CPU time", numeric: true }, { label: "Stacks" }]}
              >
                {snapshot.processes.map((row) => (
                  <tr key={row.role}>
                    <th scope="row" className={cn(td, "text-left font-medium text-foreground")}>{ROLE_TITLES[row.role]}</th>
                    <td className={cn(td, num)}>{row.count}</td>
                    <td className={cn(td, num)}>{row.cpuPercent} %</td>
                    <td className={cn(td, num)}>{bytesText(row.rssBytes)}</td>
                    <td className={cn(td, num)}>{row.cpuMs === null ? DASH : durationText(row.cpuMs)}</td>
                    <td className={cn(td, "py-1")}>
                      {NOT_SAMPLED.has(row.role) ? null : (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-6 px-2 text-xs"
                          disabled={busy !== null}
                          aria-label={`Sample the stacks of ${ROLE_TITLES[row.role]} for 10 seconds`}
                          onClick={() => sample(row.topPid)}
                        >
                          {samplingPid === row.topPid ? "Sampling, 10 s…" : "Sample 10 s"}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
              CPU is each process's recent average. A stack sample looks at the role's busiest process from outside for
              ten seconds; the process is neither stopped nor restarted.
            </p>
            {view === null || view.stacks.length === 0 ? null : (
              <div className="space-y-2">
                {view.stacks.map((stack) => (
                  <StackCard key={`${stack.at}:${stack.pid}`} sample={stack} />
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-foreground">Plugins</h3>
              {hasGrowth ? (
                <div role="group" aria-label="Order plugins by" className="flex gap-1">
                  <Button variant={recent ? "secondary" : "ghost"} size="sm" className="h-6 px-2 text-xs" aria-pressed={recent} onClick={() => setRecent(true)}>
                    Since {snapshot.previousAt == null ? "before" : clockText(snapshot.previousAt)}
                  </Button>
                  <Button variant={recent ? "ghost" : "secondary"} size="sm" className="h-6 px-2 text-xs" aria-pressed={!recent} onClick={() => setRecent(false)}>
                    Since BB started
                  </Button>
                </div>
              ) : null}
            </div>
            {snapshot.plugins === null ? (
              <p className="text-xs text-muted-foreground">BB's plugin list could not be read.</p>
            ) : plugins.length === 0 ? (
              <p className="text-xs text-muted-foreground">No plugin has handled a call yet.</p>
            ) : (
              <Table
                caption="Plugins by handler time"
                head={[{ label: "Plugin" }, { label: "Calls", numeric: true }, { label: "Time", numeric: true }, { label: "Average", numeric: true }, { label: "Longest", numeric: true }, { label: "Errors", numeric: true }, { label: "Since previous snapshot" }]}
              >
                {(allPlugins ? plugins : plugins.slice(0, SHORT_LIST)).map((plugin) => (
                  <tr key={plugin.id}>
                    <th scope="row" className={cn(td, "text-left font-normal")}>
                      <span className="font-medium text-foreground">{plugin.name}</span>
                      {plugin.name === plugin.id ? null : <span className="ml-1.5 text-muted-foreground">{plugin.id}</span>}
                    </th>
                    <td className={cn(td, num)}>{plugin.count}</td>
                    <td className={cn(td, num)}>{durationText(plugin.totalMs)}</td>
                    <td className={cn(td, num)}>{durationText(plugin.averageMs)}</td>
                    <td className={cn(td, num)}>{durationText(plugin.maxMs)}</td>
                    <td className={cn(td, num, plugin.errorCount > 0 ? "text-destructive" : "text-muted-foreground")}>{plugin.errorCount}</td>
                    <td className={cn(td, "whitespace-nowrap", plugin.delta === null || plugin.delta.count === 0 ? "text-muted-foreground" : null)}>
                      {deltaText(plugin.delta)}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            <ShowAll total={plugins.length} open={allPlugins} onToggle={() => setAllPlugins((open) => !open)} what="plugins" />
            <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
              Time is how long callers waited for the plugin's server handlers since BB's server started, not processor
              time: a plugin that waits on the network reads high.
            </p>
          </div>

          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-foreground">Threads</h3>
            {snapshot.threads.length === 0 ? (
              <p className="text-xs text-muted-foreground">No thread has been active in the last day.</p>
            ) : (
              <Table
                caption="Recently active threads"
                head={[{ label: "Thread" }, { label: "CPU, % of the Mac", numeric: true }, { label: "Memory", numeric: true }, { label: "Tokens", numeric: true }, { label: "Cached input", numeric: true }, { label: "Output", numeric: true }, { label: "Last turn", numeric: true }, { label: "Context" }]}
              >
                {(allThreads ? snapshot.threads : snapshot.threads.slice(0, SHORT_LIST)).map((thread) => (
                  <tr key={thread.threadId}>
                    <th scope="row" className={cn(td, "max-w-56 text-left font-normal")}>
                      <span className="line-clamp-2 font-medium text-foreground">{thread.title ?? thread.threadId}</span>
                    </th>
                    <td className={cn(td, num)}>{thread.cpu === null ? DASH : `${Math.round(thread.cpu * 10) / 10} %`}</td>
                    <td className={cn(td, num)}>{thread.memBytes === null ? DASH : bytesText(thread.memBytes)}</td>
                    <td className={cn(td, num)}>{thread.tokens === null ? DASH : tokensText(thread.tokens.totalTokens)}</td>
                    <td className={cn(td, num)}>{thread.tokens === null ? DASH : tokensText(thread.tokens.cachedInputTokens)}</td>
                    <td className={cn(td, num)}>{thread.tokens === null ? DASH : tokensText(thread.tokens.outputTokens)}</td>
                    <td className={cn(td, num)}>{thread.tokens === null ? DASH : tokensText(thread.tokens.lastTurnTokens)}</td>
                    <td className={td}>
                      <ContextCell thread={thread} />
                    </td>
                  </tr>
                ))}
              </Table>
            )}
            <ShowAll total={snapshot.threads.length} open={allThreads} onToggle={() => setAllThreads((open) => !open)} what="threads" />
            {snapshot.notes.map((note) => (
              <p key={note} className="max-w-prose text-xs leading-relaxed text-muted-foreground">
                {note}
              </p>
            ))}
          </div>

          <div className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <Button variant="outline" size="sm" onClick={exportFiles} disabled={busy !== null}>
                {busy === "export" ? "Writing…" : "Export to files"}
              </Button>
              <div className="flex items-center gap-2">
                <Checkbox id={titlesId} checked={titles} onCheckedChange={(checked) => setTitles(checked === true)} />
                <label htmlFor={titlesId} className="cursor-pointer text-foreground">
                  Include thread titles
                </label>
              </div>
            </div>
            <p className="max-w-prose leading-relaxed text-muted-foreground">
              Writes this snapshot and the stack samples as Markdown and JSON on this Mac, to send to BB's developers.
              Threads are named by id unless you tick the box; command lines and paths are never written.
            </p>
            <p role="status" aria-live="polite" className="break-all text-foreground">
              {files === null ? null : (
                <>
                  Written: {files.markdown}
                  <br />
                  and {files.json}
                </>
              )}
            </p>
          </div>
        </div>
      )}
    </section>
  );
}
