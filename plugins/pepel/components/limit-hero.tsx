// The head of the popover: how many threads run against the limit, the limit
// itself with a stepper and the Auto switch, where it sits between the rule's
// bounds, and why it last moved.
import { useId } from "react";
import { Icon } from "@/components/ui/icon";
import { Switch } from "@/components/ui/switch";
import { type LimitState, STEP_HOLD_HOURS } from "@/hooks/use-limit";
import { clockText } from "@/lib/present";
import { cn } from "@/lib/utils";
import { changeSentence, subthreadsWord } from "../src/core/limit-text";
import { markLabel, scaleMarks, stepTarget } from "../src/core/slots";

const STEP_BUTTON =
  "grid size-7 place-items-center rounded-md text-muted-foreground outline-none hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 max-md:pointer-coarse:size-11";

export function LimitHero({ state }: { state: LimitState }) {
  const { status, error, busy } = state;
  const autoId = useId();

  if (status === null) {
    return error === null ? (
      <div className="h-24" aria-hidden="true" />
    ) : (
      <p role="alert" className="text-xs text-destructive">
        Can't read the thread limit: {error}
      </p>
    );
  }

  const running = status.running?.length ?? null;
  const scale = scaleMarks(status);
  const held = status.hold;

  return (
    <div className="space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-2xl leading-none font-semibold tabular-nums text-foreground">
            {running ?? "—"}
            <span className="text-base font-medium text-muted-foreground">
              {status.available && status.limit !== null ? ` of ${status.limit}` : ""}
            </span>
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {subthreadsWord(running ?? 0, status.available ? status.limit : null)}
          </p>
        </div>
        {status.available && status.limit !== null ? (
          <div className="flex shrink-0 items-center gap-3">
            <div role="group" aria-label="Subthread limit" className="flex items-center rounded-md border border-border">
              <button
                type="button"
                aria-label="Lower the limit by one"
                title={`Lower the limit and hold it for ${STEP_HOLD_HOURS} hours`}
                disabled={busy || stepTarget(status.limit, -1, status.automatic) === null}
                onClick={() => state.step(-1)}
                className={STEP_BUTTON}
              >
                <Icon name="Minus" fallback="ChevronDown" className="size-3.5" />
              </button>
              <output aria-live="polite" className="min-w-6 text-center text-sm font-semibold tabular-nums text-foreground">
                {status.limit}
              </output>
              <button
                type="button"
                aria-label="Raise the limit by one"
                title={`Raise the limit and hold it for ${STEP_HOLD_HOURS} hours`}
                disabled={busy || stepTarget(status.limit, 1, status.automatic) === null}
                onClick={() => state.step(1)}
                className={STEP_BUTTON}
              >
                <Icon name="Plus" fallback="ChevronUp" className="size-3.5" />
              </button>
            </div>
            <label htmlFor={autoId} className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <Switch id={autoId} checked={status.auto} disabled={busy} onCheckedChange={state.setAuto} />
              Auto
            </label>
          </div>
        ) : null}
      </div>

      {scale === null ? null : (
        <div
          className="relative pb-4"
          role="img"
          aria-label={`Limit ${status.limit} of ${status.automatic}; the rule keeps it within ${status.min} to ${status.max}`}
        >
          <div className="h-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary" style={{ width: `${scale.fill}%` }} />
          </div>
          {scale.marks.map((mark) => (
            <span
              key={mark.value}
              title={`${markLabel(mark.kind)}: ${mark.value}`}
              aria-label={`${markLabel(mark.kind)}: ${mark.value}`}
              className={cn(
                "absolute top-0 flex flex-col text-[10px] leading-none tabular-nums text-muted-foreground",
                mark.at === 100 ? "right-0 items-end" : "-translate-x-1/2 items-center",
              )}
              style={mark.at === 100 ? undefined : { left: `${mark.at}%` }}
            >
              <span className="h-2 w-px bg-border" />
              <span className="mt-0.5">{mark.value}</span>
            </span>
          ))}
        </div>
      )}

      {!status.available ? (
        <p className="text-xs text-muted-foreground">BB did not report this host's limit. With several hosts, set limitHostId.</p>
      ) : held !== null ? (
        <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground tabular-nums">
          <span>
            Held at {held.limit} until {clockText(held.until)}
            {status.auto ? "; then Auto takes over." : "."}
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={state.release}
            className="rounded-sm text-foreground underline decoration-muted-foreground/60 underline-offset-4 outline-none hover:decoration-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
          >
            Release
          </button>
        </p>
      ) : status.last === null ? (
        <p className="text-xs text-muted-foreground">
          {status.auto ? `Auto keeps the limit within ${status.min}–${status.max}.` : "Auto is off: the limit stays where you set it."}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground tabular-nums">{changeSentence(status.last, clockText)}</p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
