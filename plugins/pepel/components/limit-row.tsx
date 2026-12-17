// The host's thread limit in the popover and on the page: what it is, why it
// last moved, the Auto switch, and a hold for a few hours.
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { LimitState } from "@/hooks/use-limit";
import { clockText } from "@/lib/present";
import { cn } from "@/lib/utils";
import type { LimitChangeView } from "../lib/contract";
import { changeLine, limitLabel } from "../src/core/limit-text";

const HOURS = [1, 2, 4, 8] as const;

export function LimitRow({ state }: { state: LimitState }) {
  const { status, error, busy } = state;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [hours, setHours] = useState<(typeof HOURS)[number]>(2);
  const autoId = useId();
  const limitId = useId();

  if (status === null) {
    return error === null ? null : (
      <p role="alert" className="text-xs text-destructive">
        Can't read the thread limit: {error}
      </p>
    );
  }

  const wanted = Number(draft);
  const valid =
    draft.trim() !== "" && Number.isInteger(wanted) && wanted >= 0 && status.automatic !== null && wanted <= status.automatic;

  return (
    <div className="space-y-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <p className="min-w-0 flex-1 font-medium text-foreground tabular-nums">{limitLabel(status, clockText)}</p>
        {status.available ? (
          <>
            <label htmlFor={autoId} className="flex items-center gap-1.5 text-muted-foreground">
              <Checkbox
                id={autoId}
                checked={status.auto}
                disabled={busy}
                onCheckedChange={(checked) => state.setAuto(checked === true)}
              />
              Auto
            </label>
            {status.hold !== null ? (
              <Button variant="outline" size="sm" disabled={busy} onClick={state.release}>
                Release
              </Button>
            ) : editing ? null : (
              <Button
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  setDraft(String(status.limit ?? ""));
                  setEditing(true);
                }}
              >
                Hold…
              </Button>
            )}
          </>
        ) : null}
      </div>

      {editing && status.hold === null ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (!valid) return;
            state.hold(wanted, hours);
            setEditing(false);
          }}
        >
          <label htmlFor={limitId} className="text-muted-foreground">
            Keep at
          </label>
          <Input
            id={limitId}
            type="number"
            inputMode="numeric"
            min={0}
            max={status.automatic ?? undefined}
            step={1}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            className="h-7 w-16 tabular-nums"
            aria-invalid={!valid}
          />
          <span className="text-muted-foreground">for</span>
          <div role="radiogroup" aria-label="Hours" className="flex overflow-hidden rounded-md border border-border">
            {HOURS.map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={hours === option}
                onClick={() => setHours(option)}
                className={cn(
                  "px-2 py-1 tabular-nums focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                  hours === option ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option} h
              </button>
            ))}
          </div>
          <Button type="submit" size="sm" disabled={!valid || busy}>
            Hold
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
            Cancel
          </Button>
          {valid ? null : (
            <p role="alert" className="basis-full text-destructive">
              A whole number from 0 to {status.automatic ?? "the host's automatic limit"}.
            </p>
          )}
        </form>
      ) : null}

      {!status.available ? (
        <p className="text-muted-foreground">BB did not report this host's limit. With several hosts, set limitHostId.</p>
      ) : status.last === null ? (
        <p className="text-muted-foreground">
          No change yet. The rule keeps it within {status.min}–{status.max}.
        </p>
      ) : (
        <p className="text-muted-foreground tabular-nums">Last change: {changeLine(status.last, clockText)}</p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

/** The latest limit changes, newest first, for the page. */
export function LimitJournal({ changes, clock }: { changes: readonly LimitChangeView[]; clock: (at: number) => string }) {
  if (changes.length === 0) {
    return <p className="text-xs text-muted-foreground">No thread-limit changes in this window.</p>;
  }
  return (
    <ul className="divide-y divide-border rounded-lg border border-border bg-card text-xs">
      {changes.slice(0, 30).map((change) => (
        <li key={`${change.at}-${change.from}-${change.to}`} className="flex items-baseline gap-3 px-3 py-1.5 tabular-nums">
          <span className="w-14 shrink-0 font-medium text-foreground">
            {change.from} → {change.to}
          </span>
          <span className="min-w-0 flex-1 text-muted-foreground">{changeLine(change, clock)}</span>
        </li>
      ))}
    </ul>
  );
}
