/**
 * How the thread limit and its changes read: one wording for the popover,
 * the page, the CLI and the agent tool.
 */
import { causeLabel, waitedFor, type WaitCause } from "./wait-cause";

export interface LimitChangeText {
  at: number;
  from: number;
  to: number;
  source: "rule" | "hold" | "manual" | "migrate" | "release";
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
  if (change.source === "release") return `hold ended, back to ${change.to}`;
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

/** `Held at 3 until 18:40`; at 0 it adds that nothing starts. */
export function holdLine(hold: { limit: number; until: number }, clock: Clock): string {
  const base = `Held at ${hold.limit} until ${clock(hold.until)}`;
  return hold.limit === 0 ? `${base}: no subthread starts` : base;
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

/** `places · 2 subthreads`: the words after the count when a heavy subthread makes places and subthreads differ. */
export function placesCaption(subthreads: number): string {
  return `places · ${subthreads} ${subthreads === 1 ? "subthread" : "subthreads"}`;
}

/** `3 of 4 places · 2 subthreads`; without a readable limit `3 places · 2 subthreads`. */
export function placesWord(used: number, limit: number | null, subthreads: number): string {
  return `${used}${limit === null ? "" : ` of ${limit}`} ${placesCaption(subthreads)}`;
}

/**
 * `3 of 8 subthreads running · 2 main threads outside the limit`; the suffix is left out with no main threads.
 * `places`: the places the subthreads take; when it differs from `running` the count reads in places.
 */
export function threadsHint(running: number, limit: number | null, mains: number | null, places: number = running): string {
  const subthreads = places === running ? subthreadsRunning(running, limit) : placesWord(places, limit, running);
  return mains === null || mains === 0 ? subthreads : `${subthreads} · ${mains} main ${mains === 1 ? "thread" : "threads"} outside the limit`;
}

/** A main thread's standing under the limit; the shape `limitStatus` reports. */
export interface FamilyText {
  threadId: string;
  title: string | null;
  priority: "high" | "normal" | "background";
  /** Places the family's running subthreads take; the number printed before `of <share>`. */
  running: number;
  share: number;
  waiting: number;
  mainRunning: boolean;
}

/** `  high        2 of 3  Title (thr_m1), 1 waiting`; the waiting count only when above 0. */
export function familyLine(family: FamilyText): string {
  const name = family.title === null ? family.threadId : `${family.title} (${family.threadId})`;
  const waiting = family.waiting > 0 ? `, ${family.waiting} waiting` : "";
  return `  ${family.priority.padEnd(10)}  ${`${family.running} of ${family.share}`.padEnd(6)}  ${name}${waiting}`;
}

/** The places a family uses: `2 of 3 · 1 waiting`; a background family has no share: `1 on spare places`. */
export function familyCaption(family: Pick<FamilyText, "priority" | "running" | "share" | "waiting">): string {
  const used =
    family.priority === "background"
      ? family.running > 0
        ? `${family.running} on spare places`
        : "on spare places"
      : `${family.running} of ${family.share}`;
  return family.waiting > 0 ? `${used} · ${family.waiting} waiting` : used;
}

/** A thread waiting for a place; the shape `limitStatus` reports. */
export interface QueueText {
  threadId: string;
  title: string | null;
  cause: WaitCause | null;
  reason: string;
  since: number;
}

/** `  4 min  limit full  Title (thr_b1)`; under a minute the duration reads `<1 min`. */
export function queueLine(row: QueueText, now: number): string {
  const waited = waitedFor(row.since, now);
  const name = row.title === null ? row.threadId : `${row.title} (${row.threadId})`;
  return `  ${waited === "under a minute" ? "<1 min" : waited}  ${causeLabel(row.cause, row.reason)}  ${name}`;
}

/** How many main threads run a turn outside the limit; an idle root with running subthreads is not one. */
export function mainsOutside(families: readonly { mainRunning: boolean }[] | null): number | null {
  return families === null ? null : families.filter((family) => family.mainRunning).length;
}

/** The lines the CLI and the agent tool print; `families` is null or empty when there is nothing to list. */
export function describeLimit(
  status: LimitStatusText,
  changes: readonly LimitChangeText[],
  clock: Clock,
  families: readonly FamilyText[] | null = null,
  queue: readonly QueueText[] | null = null,
  now: number = Date.now(),
): string[] {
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
  if (families !== null && families.length > 0) {
    lines.push("Main threads by priority (places used of the share):", ...families.map(familyLine));
  }
  if (queue !== null && queue.length > 0) lines.push("Waiting, longest first:", ...queue.map((row) => queueLine(row, now)));
  if (changes.length === 0) lines.push("No changes recorded.");
  else lines.push("Recent changes, newest first:", ...changes.map((change) => `  ${changeLine(change, clock)}`));
  return lines;
}

/** `Auto lowered the limit by 1 at 19:59: thermal pressure heavy.` */
export function changeSentence(change: LimitChangeText, clock: Clock): string {
  const at = clock(change.at);
  if (change.source === "migrate") return `The subthread limit was taken over from the host limit at ${at}.`;
  if (change.source === "hold") return `You set the limit to ${change.to} at ${at}.`;
  if (change.source === "release") return `The hold ended at ${at}; the limit is back to ${change.to}.`;
  if (change.source === "manual") return `The limit was set to ${change.to} outside Makosh Pepel at ${at}.`;
  const step = change.to - change.from;
  return `Auto ${step < 0 ? "lowered" : "raised"} the limit by ${Math.abs(step)} at ${at}: ${reason(change)}.`;
}
