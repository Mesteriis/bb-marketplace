// Cleanup on the page: check what could go, tick rows, confirm, see what
// happened to each. Nothing is removed without the list on screen, and the
// server removes a ticked row only if it is still the one listed.
import { useCallback, useId, useMemo, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import type { CleanupOutcomeView, CleanupPlanView, CleanupRowView, rpcContract } from "../lib/contract";
import { KIND_TITLES } from "../src/adapters/bb/cleanup-text";
import { diskText, summedBytes } from "../src/core/cleanup-plan";

const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

type Phase = "idle" | "checking" | "listed" | "confirming" | "removing" | "done";

function resultLine(row: CleanupRowView, outcome: CleanupOutcomeView): { text: string; tone: "ok" | "bad" | "muted" } | null {
  const result = outcome.results.find((entry) => entry.id === row.id);
  if (result !== undefined) {
    if (result.ok && row.kind === "finished-subthreads") return { text: "archived", tone: "ok" };
    return result.ok
      ? { text: result.detail === null ? "removed" : `removed · ${result.detail}`, tone: "ok" }
      : { text: `not removed${result.detail === null ? "" : ` · ${result.detail}`}`, tone: "bad" };
  }
  if (outcome.stale.includes(row.id)) return { text: "changed since it was listed; left alone", tone: "muted" };
  return null;
}

export function CleanupSection() {
  const rpc = useRpc<typeof rpcContract>();
  const [phase, setPhase] = useState<Phase>("idle");
  const [plan, setPlan] = useState<CleanupPlanView | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [outcome, setOutcome] = useState<CleanupOutcomeView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(() => {
    setPhase("checking");
    setError(null);
    setOutcome(null);
    rpc.call("cleanupPlan").then(
      (next) => {
        setPlan(next);
        setSelected(new Set(next.reports.flatMap((report) => report.rows).filter((row) => row.preselected && row.skipped === null).map((row) => row.id)));
        setPhase("listed");
      },
      (cause: unknown) => {
        setError(errorText(cause));
        setPhase(plan === null ? "idle" : "listed");
      },
    );
  }, [rpc, plan]);

  const rows = useMemo(() => plan?.reports.flatMap((report) => report.rows) ?? [], [plan]);
  const chosen = rows.filter((row) => selected.has(row.id));
  const chosenBytes = summedBytes(chosen);

  const remove = () => {
    if (plan === null) return;
    setPhase("removing");
    rpc.call("cleanupApply", { planId: plan.planId, rowIds: chosen.map((row) => row.id) }).then(
      (next) => {
        setOutcome(next);
        setPhase("done");
      },
      (cause: unknown) => {
        setError(errorText(cause));
        setPhase("listed");
      },
    );
  };

  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const locked = phase === "confirming" || phase === "removing" || phase === "done";
  const images = chosen.filter((row) => row.kind === "docker-images").length;
  // Image sizes overlap, so they stay out of the figure and are counted instead.
  const freed = chosenBytes > 0 ? `, up to ${diskText(chosenBytes)}${images > 0 ? " plus the images" : ""}` : "";
  const amount = `${chosen.length} ${chosen.length === 1 ? "item" : "items"}${freed}`;

  return (
    <section id="makosh-pepel-cleanup" className="scroll-mt-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">Cleanup</h2>
        <Button variant="outline" size="sm" onClick={check} disabled={phase === "checking" || phase === "removing"}>
          {phase === "checking" ? "Checking…" : plan === null ? "Check what can be removed" : "Check again"}
        </Button>
      </div>

      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}

      {plan === null ? (
        <p className="max-w-prose text-xs leading-relaxed text-muted-foreground">
          Lists Docker's build cache and the images no container uses, the terminals, work processes and agent runtimes
          of threads idle for a while, and stored files BB found removable. Nothing is removed until you tick rows and
          confirm. Docker volumes are never touched.
        </p>
      ) : (
        <div className="divide-y divide-border rounded-lg border border-border bg-card text-xs">
          {plan.reports.length === 0 ? <p className="p-3 text-muted-foreground">Nothing can be checked here.</p> : null}
          {plan.reports.map((report) => {
            const size = summedBytes(report.rows);
            return (
              <div key={report.kind} className="space-y-1.5 p-3">
                <h3 className="flex items-baseline gap-2 font-medium text-foreground">
                  <span className="min-w-0 flex-1">{KIND_TITLES[report.kind]}</span>
                  {size > 0 ? <span className="tabular-nums text-muted-foreground">{diskText(size)}</span> : null}
                </h3>
                {report.note === undefined ? null : <p className="text-muted-foreground">{report.note}</p>}
                {report.unavailable !== null ? (
                  <p className="text-muted-foreground">{report.unavailable}</p>
                ) : report.rows.length === 0 ? (
                  <p className="text-muted-foreground">Nothing to remove.</p>
                ) : (
                  <ul className="space-y-1">
                    {report.rows.map((row) => (
                      <CleanupRow
                        key={row.id}
                        row={row}
                        checked={selected.has(row.id)}
                        disabled={locked || row.skipped !== null}
                        onChange={(on) => toggle(row.id, on)}
                        result={outcome === null ? null : resultLine(row, outcome)}
                      />
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}

      {plan === null || rows.length === 0 ? null : phase === "done" && outcome !== null ? (
        <p role="status" className="text-xs text-foreground">
          {outcome.expired
            ? "That list was older than two minutes or already used, so nothing was removed. Check again."
            : `${outcome.results.filter((result) => result.ok).length} removed, ${outcome.results.filter((result) => !result.ok).length} not removed, ${outcome.stale.length} left alone because they changed.`}
        </p>
      ) : phase === "confirming" || phase === "removing" ? (
        <div role="alertdialog" aria-label="Confirm removal" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 p-3 text-xs">
          <p className="min-w-0 flex-1 text-foreground">Remove {amount}? This cannot be undone.</p>
          <Button variant="destructive" size="sm" onClick={remove} disabled={phase === "removing"}>
            {phase === "removing" ? "Removing…" : "Remove"}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setPhase("listed")} disabled={phase === "removing"}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button size="sm" onClick={() => setPhase("confirming")} disabled={chosen.length === 0 || phase !== "listed"}>
            Remove selected…
          </Button>
          <span className="text-muted-foreground tabular-nums">{chosen.length === 0 ? "Nothing ticked." : amount}</span>
        </div>
      )}

      <FreeMemory />
    </section>
  );
}

function CleanupRow({
  row,
  checked,
  disabled,
  onChange,
  result,
}: {
  row: CleanupRowView;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  result: { text: string; tone: "ok" | "bad" | "muted" } | null;
}) {
  const id = useId();
  return (
    <li className="flex items-start gap-2">
      <Checkbox id={id} className="mt-0.5" checked={checked} disabled={disabled} onCheckedChange={(next) => onChange(next === true)} />
      <label htmlFor={id} className="min-w-0 flex-1">
        <span className="break-words text-foreground">{row.title}</span>
        {row.skipped !== null ? (
          <span className="block text-muted-foreground">Skipped: {row.skipped}</span>
        ) : row.detail === null ? null : (
          <span className="block text-muted-foreground">{row.detail}</span>
        )}
        {result === null ? null : (
          <span
            className={cn(
              "block",
              result.tone === "ok" ? "text-foreground" : result.tone === "bad" ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {result.text}
          </span>
        )}
      </label>
      {row.bytes === null ? null : <span className="shrink-0 tabular-nums text-muted-foreground">{diskText(row.bytes)}</span>}
    </li>
  );
}

/** PEPEL's "free memory": its own preview first, then the steps it marked, for real. */
function FreeMemory() {
  const rpc = useRpc<typeof rpcContract>();
  const [preview, setPreview] = useState<{ available: boolean; text: string } | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const run = <T,>(call: Promise<T>, done: (value: T) => void) => {
    setBusy(true);
    call.then(done, (cause: unknown) => setResult({ ok: false, text: errorText(cause) })).finally(() => setBusy(false));
  };

  return (
    <div className="space-y-2 border-t border-border pt-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 text-muted-foreground">
          Free memory: PEPEL picks the steps and lists them first. It may stop helpers that closed applications left
          behind, suspend quiet agent sessions and flush the file cache. Free now runs the steps it marked [x].
        </p>
        {preview?.available === true && result === null ? (
          <>
            <Button size="sm" disabled={busy} onClick={() => run(rpc.call("memoryFreeApply"), setResult)}>
              {busy ? "Freeing…" : "Free now"}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPreview(null)}>
              Cancel
            </Button>
          </>
        ) : (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              setResult(null);
              run(rpc.call("memoryFreePreview"), setPreview);
            }}
          >
            {busy ? "Asking PEPEL…" : "Free memory…"}
          </Button>
        )}
      </div>
      {result !== null ? (
        <pre role="status" className={cn("overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-2", result.ok ? "text-foreground" : "text-destructive")}>
          {result.text}
        </pre>
      ) : preview === null ? null : (
        <pre className={cn("overflow-x-auto whitespace-pre-wrap rounded-md bg-muted p-2", preview.available ? "text-foreground" : "text-muted-foreground")}>
          {preview.text}
        </pre>
      )}
    </div>
  );
}
