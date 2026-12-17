// The footer indicator's two-line readout: threads running against the limit
// with one pip per place, then CPU and memory, each a labelled number over a
// thin bar. Colour only on what crossed a line.
import type { FooterMetric, MetricAlert } from "../lib/footer";
import { cn } from "../lib/utils";

const ALERT_NUMBER: Record<Exclude<MetricAlert, null>, string> = {
  warn: "text-[var(--warning-text)]",
  hot: "text-destructive",
};
const ALERT_BAR: Record<Exclude<MetricAlert, null>, string> = {
  warn: "bg-[var(--warning)]",
  hot: "bg-destructive",
};
/** Pips drawn at most; a higher limit is still said by the number. */
const MAX_PIPS = 18;

function UsageLine({ metric, percent }: { metric: FooterMetric; percent: number | null }) {
  return (
    <span className="grid grid-cols-[24px_28px] items-baseline gap-x-0.5 gap-y-px leading-none">
      <span className="text-[9.5px] tracking-[0.02em] text-muted-foreground">{metric.label}</span>
      <span className={cn("text-right text-[11px] font-semibold text-sidebar-foreground", metric.alert !== null && ALERT_NUMBER[metric.alert])}>
        {metric.value}
      </span>
      <span aria-hidden="true" className="col-span-2 h-0.5 overflow-hidden rounded-full bg-muted">
        <span
          className={cn("block h-full rounded-full", metric.alert === null ? "bg-muted-foreground" : ALERT_BAR[metric.alert])}
          style={{ width: `${Math.min(100, Math.max(0, percent ?? 0))}%` }}
        />
      </span>
    </span>
  );
}

export function FooterPill({
  running,
  limit,
  cpu,
  cpuPercent,
  mem,
  memPercent,
}: {
  /** Threads running a turn; null while unknown. */
  running: number | null;
  /** The host's limit; null when it cannot be read. */
  limit: number | null;
  cpu: FooterMetric;
  cpuPercent: number | null;
  /** Null when memory has not been read. */
  mem: FooterMetric | null;
  memPercent: number | null;
}) {
  const full = running !== null && limit !== null && limit > 0 && running >= limit;
  const pips = limit === null ? 0 : Math.min(limit, MAX_PIPS);
  return (
    <span className="flex min-w-0 items-center gap-1.5 tabular-nums">
      <span className="grid w-8 shrink-0 gap-1">
        <span className="flex items-baseline gap-px leading-none whitespace-nowrap">
          <span className={cn("text-sm font-semibold text-sidebar-foreground", full && ALERT_NUMBER.warn)}>{running ?? "—"}</span>
          {limit === null ? null : <span className="text-[11px] font-medium text-muted-foreground">/{limit}</span>}
        </span>
        <span aria-hidden="true" className="flex h-0.5 gap-px">
          {Array.from({ length: pips }, (_, index) => (
            <span
              key={index}
              className={cn(
                "min-w-0 flex-1 rounded-full",
                index < (running ?? 0) ? (full ? ALERT_BAR.warn : "bg-primary") : "bg-muted",
              )}
            />
          ))}
        </span>
      </span>
      <span aria-hidden="true" className="h-6 w-px shrink-0 bg-border" />
      <span className="grid shrink-0 gap-[3px]">
        <UsageLine metric={cpu} percent={cpuPercent} />
        {mem === null ? null : <UsageLine metric={mem} percent={memPercent} />}
      </span>
    </span>
  );
}
