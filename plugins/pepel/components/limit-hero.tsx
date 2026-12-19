// The head of the popover: how many threads run against the limit, the limit
// itself with a stepper and the Auto switch, where it sits between the rule's
// bounds, and why it last moved.
import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/components/ui/icon";
import { Switch } from "@/components/ui/switch";
import { type LimitState, STEP_HOLD_HOURS } from "@/hooks/use-limit";
import { clockText } from "@/lib/present";
import { cn } from "@/lib/utils";
import { LIMIT_DRAFT_ATTRIBUTE } from "../src/core/limit-draft";
import { changeSentence, holdLine, placesCaption, subthreadsWord } from "../src/core/limit-text";
import { markLabel, parseLimitDraft, placesUsed, scaleLabel, scaleMarks, stepTarget } from "../src/core/slots";

const STEP_BUTTON =
  "grid size-7 place-items-center rounded-md text-muted-foreground outline-none hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40 max-md:pointer-coarse:size-11";

const NUMBER_BOX = "h-7 min-w-6 text-center text-sm font-semibold tabular-nums text-foreground max-md:pointer-coarse:h-11";

/** The limit between − and +: a button that turns into a field for typing a number; Enter holds it, Escape or leaving cancels. */
function LimitNumber({ state, limit, automatic }: { state: LimitState; limit: number; automatic: number | null }) {
  const [draft, setDraft] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  // Enter and Escape hand focus back to the number; leaving the field by blur must not take it.
  const refocus = useRef(false);
  const typing = draft !== null;
  useEffect(() => {
    if (typing) input.current?.select();
    else if (refocus.current) {
      refocus.current = false;
      trigger.current?.focus();
    }
  }, [typing]);
  const finish = () => {
    refocus.current = true;
    setDraft(null);
  };

  if (draft === null) {
    return (
      <button
        ref={trigger}
        type="button"
        aria-label={`Set the limit, now ${limit}`}
        title="Type a limit and hold it"
        // Not `disabled`: a disabled button cannot take the focus back after Enter.
        aria-disabled={state.busy}
        onClick={() => {
          if (!state.busy) setDraft(String(limit));
        }}
        className={cn(NUMBER_BOX, "rounded-md outline-none hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring aria-disabled:pointer-events-none aria-disabled:opacity-60")}
      >
        {limit}
      </button>
    );
  }
  const parsed = parseLimitDraft(draft, automatic);
  return (
    <input
      ref={input}
      autoFocus
      inputMode="numeric"
      aria-label="Subthread limit"
      aria-invalid={parsed === null}
      {...{ [LIMIT_DRAFT_ATTRIBUTE]: "" }}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => setDraft(null)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          if (parsed === null) return;
          state.hold(parsed, STEP_HOLD_HOURS);
          finish();
        } else if (event.key === "Escape") {
          // The popover leaves this Escape to the field (escapeBelongsToDraft).
          event.preventDefault();
          finish();
        }
      }}
      className={cn(NUMBER_BOX, "w-6 rounded-md bg-transparent outline-none ring-1 ring-ring aria-[invalid=true]:text-destructive aria-[invalid=true]:ring-destructive")}
    />
  );
}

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

  const subthreads = status.running?.length ?? null;
  // The count is of places: a heavy subthread takes two, and then the line says how many subthreads hold them.
  const running = placesUsed(status.running);
  const heavy = status.running?.some((thread) => thread.weight > 1) === true;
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
            {heavy ? placesCaption(subthreads ?? 0) : subthreadsWord(running ?? 0, status.available ? status.limit : null)}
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
              <LimitNumber state={state} limit={status.limit} automatic={status.automatic} />
              <span className="sr-only" aria-live="polite">
                Subthread limit {status.limit}
              </span>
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
          aria-label={scaleLabel(status.limit, status.automatic, scale.marks)}
        >
          <div className="h-1 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary" style={{ width: `${scale.fill}%` }} />
          </div>
          {scale.marks.map((mark) => (
            <span
              key={mark.value}
              title={`${markLabel(mark.kind)}: ${mark.value}`}
              aria-hidden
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
            {holdLine(held, clockText)}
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
