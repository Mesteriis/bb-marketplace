/**
 * How the thread limit and its changes read: one wording for the popover,
 * the page, the CLI and the agent tool.
 */

export interface LimitChangeText {
  at: number;
  from: number;
  to: number;
  source: "rule" | "hold" | "manual" | "migrate";
  cause: string | null;
  load1: number | null;
  pressure: string | null;
  thermal: number | null;
}

export interface LimitStatusText {
  available: boolean;
  hostId: string | null;
  /** The subthread limit. */
  limit: number | null;
  /** What the host's built-in limit enforces now. */
  ceiling: number | null;
  automatic: number | null;
  auto: boolean;
  hold: { limit: number; until: number } | null;
  min: number;
  max: number;
}

/** Formats a timestamp; the caller decides the locale and whether to show the date. */
export type Clock = (at: number) => string;

const THERMAL = ["nominal", "moderate", "heavy", "trapping", "sleeping"];
const round2 = (value: number) => String(Math.round(value * 100) / 100);
const load = (value: number | null) => (value === null ? "load unknown" : `load ${round2(value)}× cores`);

function reason(change: LimitChangeText): string {
  if (change.source === "migrate") return "taken over from the host limit";
  if (change.source === "manual") return "changed outside Makosh Pepel";
  if (change.source === "hold") return "held by you";
  switch (change.cause) {
    case "load":
      return load(change.load1);
    case "memory":
      return `memory pressure ${change.pressure ?? "unknown"}`;
    case "thermal":
      return `thermal pressure ${THERMAL[change.thermal ?? -1] ?? "unknown"}`;
    case "calm":
      return `calm for 5 samples (${load(change.load1)})`;
    case "clamp":
      return "brought back inside the bounds";
    default:
      return "rule";
  }
}

/** `−2 at 18:40: load 2.34× cores`. */
export function changeLine(change: LimitChangeText, clock: Clock): string {
  const step = change.to - change.from;
  const signed = step < 0 ? `−${-step}` : `+${step}`;
  return `${signed} at ${clock(change.at)}: ${reason(change)}`;
}

/** `Subthread limit 6 · auto`. */
export function limitLabel(status: LimitStatusText, clock: Clock): string {
  if (!status.available || status.limit === null) return "Subthread limit unavailable";
  const mode = status.hold !== null ? `held until ${clock(status.hold.until)}` : status.auto ? "auto" : "manual";
  return `Subthread limit ${status.limit} · ${mode}`;
}

/** The words after the count: plural with a limit (`3 of 8 subthreads running`), singular only for one without. */
export function subthreadsWord(running: number, limit: number | null): string {
  return limit === null && running === 1 ? "subthread running" : "subthreads running";
}

/** `3 of 8 subthreads running`; without a readable limit `1 subthread running`. */
export function subthreadsRunning(running: number, limit: number | null): string {
  return `${running}${limit === null ? "" : ` of ${limit}`} ${subthreadsWord(running, limit)}`;
}

/** `3 of 8 subthreads running · 2 main threads outside the limit`; the suffix is left out with no main threads. */
export function threadsHint(running: number, limit: number | null, mains: number | null): string {
  const subthreads = subthreadsRunning(running, limit);
  return mains === null || mains === 0 ? subthreads : `${subthreads} · ${mains} main ${mains === 1 ? "thread" : "threads"} outside the limit`;
}

/** The lines the CLI and the agent tool print. */
export function describeLimit(status: LimitStatusText, changes: readonly LimitChangeText[], clock: Clock): string[] {
  const lines = [limitLabel(status, clock)];
  if (!status.available || status.limit === null) {
    lines.push("The subthread limit is not known yet: the host limit has not been read. With several hosts, set limitHostId.");
    return lines;
  }
  lines.push(
    status.ceiling === null
      ? "Main threads are not counted; the host's own limit cannot be read right now."
      : `Main threads are not counted; host ${status.hostId} allows ${status.ceiling} threads in all.`,
    `The rule keeps the subthread limit within ${status.min}–${status.max}.`,
    `Automatic adjustment: ${status.auto ? (status.hold !== null ? "on (paused by the hold)" : "on") : "off"}.`,
  );
  if (changes.length === 0) lines.push("No changes recorded.");
  else lines.push("Recent changes, newest first:", ...changes.map((change) => `  ${changeLine(change, clock)}`));
  return lines;
}

/** `Auto lowered the limit by 1 at 19:59: thermal pressure heavy.` */
export function changeSentence(change: LimitChangeText, clock: Clock): string {
  const at = clock(change.at);
  if (change.source === "migrate") return `The subthread limit was taken over from the host limit at ${at}.`;
  if (change.source === "hold") return `You set the limit to ${change.to} at ${at}.`;
  if (change.source === "manual") return `The limit was set to ${change.to} outside Makosh Pepel at ${at}.`;
  const step = change.to - change.from;
  return `Auto ${step < 0 ? "lowered" : "raised"} the limit by ${Math.abs(step)} at ${at}: ${reason(change)}.`;
}
