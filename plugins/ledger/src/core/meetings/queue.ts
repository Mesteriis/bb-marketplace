import { civilDay } from "../time/calendar.ts";
import type { Entry, ResolveTarget } from "../time/contract.ts";
import { matchTask, type Binding, type TaskMatch } from "./match.ts";

/** A calendar occurrence Ledger has seen in Meetings. Times are epoch milliseconds. */
export type SnapshotEvent = {
  key: string; series: string | null; title: string; startsAt: number; endsAt: number | null;
  meetingId: string | null;
  /** The occurrence left the calendar before it started. */
  removed: boolean;
};
/** A Meetings recording; `eventKey` is known when Meetings joined it from the calendar. */
export type Recording = {
  id: string; title: string; recordingStartedAt: number; endedAt: number | null; durationSec: number;
  eventKey: string | null;
};
export type StoredBinding = Binding & { scope: "meeting" | "series"; subject: string };
/** A meeting already written to Ledger: the subject is a recording id or an event key. */
export type Claim = { subject: string; entryId: string; entryState: Entry["state"] };

export type QueueState =
  | "cancelled" | "submitted" | "skipped" | "upcoming" | "unassigned" | "ambiguous" | "needsReview" | "ready";

export type QueueItem = {
  eventKey: string | null; meetingId: string | null; series: string | null; title: string;
  day: string; startedAt: string;
  /** Proposed minutes; null when the calendar gives no end and nothing was recorded. */
  minutes: number | null;
  recorded: boolean; state: QueueState; match: TaskMatch;
  entry: { id: string; state: Entry["state"] } | null;
};

export type QueueSources = {
  /** `YYYY-MM` in the accounting time zone. */
  month: string; timeZone: string; now: number; resolve: ResolveTarget;
  events: readonly SnapshotEvent[]; recordings: readonly Recording[];
  bindings: readonly StoredBinding[]; skips: readonly string[]; claims: readonly Claim[];
};

export const maxMinutes = 1440;

/** Recorded length rounded up to a whole minute; nothing recorded gives null. */
export function recordedMinutes(durationSec: number): number | null {
  return durationSec > 0 ? Math.ceil(durationSec / 60) : null;
}

export function scheduledMinutes(startsAt: number, endsAt: number | null): number | null {
  return endsAt !== null && endsAt > startsAt ? Math.ceil((endsAt - startsAt) / 60_000) : null;
}

type Pair = { event?: SnapshotEvent; recording?: Recording };

function pairs(events: readonly SnapshotEvent[], recordings: readonly Recording[]): Pair[] {
  const byKey = new Map(events.map(event => [event.key, { event } as Pair]));
  const byMeeting = new Map(events.flatMap(event => event.meetingId ? [[event.meetingId, byKey.get(event.key)!] as const] : []));
  const result = [...byKey.values()];
  for (const recording of recordings) {
    const pair = (recording.eventKey ? byKey.get(recording.eventKey) : undefined) ?? byMeeting.get(recording.id);
    if (pair && !pair.recording) pair.recording = recording;
    else result.push({ recording });
  }
  return result;
}

/** One queue row per occurrence or unscheduled recording in the month; nothing is left out. */
export function buildQueue(sources: QueueSources): QueueItem[] {
  const { month, timeZone, now, resolve } = sources;
  const skips = new Set(sources.skips);
  const claims = new Map(sources.claims.map(claim => [claim.subject, claim]));
  const binding = (scope: StoredBinding["scope"], subjects: (string | null)[]) => {
    const found = sources.bindings.find(row => row.scope === scope && subjects.includes(row.subject));
    return found && { taskId: found.taskId, projectId: found.projectId, contractId: found.contractId };
  };
  const items: QueueItem[] = [];
  for (const { event, recording } of pairs(sources.events, sources.recordings)) {
    const start = recording ? recording.recordingStartedAt : event!.startsAt;
    const day = civilDay(new Date(start), timeZone);
    if (!day.startsWith(`${month}-`)) continue;
    const subjects = [event?.key ?? null, recording?.id ?? null];
    const title = event?.title || recording?.title || "";
    const series = event?.series ?? null;
    const match = matchTask({
      title, day, resolve, meeting: binding("meeting", subjects), series: series ? binding("series", [series]) : undefined,
    });
    const claim = subjects.flatMap(subject => subject && claims.get(subject) ? [claims.get(subject)!] : [])[0];
    const end = recording ? recording.endedAt : event!.endsAt ?? event!.startsAt;
    const minutes = recording ? recordedMinutes(recording.durationSec) : scheduledMinutes(event!.startsAt, event!.endsAt);
    let state: QueueState;
    if (event?.removed && !recording) state = "cancelled";
    else if (claim) state = "submitted";
    else if (subjects.some(subject => subject && skips.has(subject))) state = "skipped";
    else if (end === null || end > now) state = "upcoming";
    else if (match.kind === "unassigned") state = "unassigned";
    else if (match.kind === "ambiguous") state = "ambiguous";
    else if (!recording) state = "needsReview";
    else state = "ready";
    items.push({
      eventKey: event?.key ?? null, meetingId: recording?.id ?? null, series, title, day,
      startedAt: new Date(start).toISOString(), minutes, recorded: Boolean(recording), state, match,
      entry: claim ? { id: claim.entryId, state: claim.entryState } : null,
    });
  }
  return items.sort((left, right) => left.startedAt.localeCompare(right.startedAt)
    || (left.eventKey ?? left.meetingId ?? "").localeCompare(right.eventKey ?? right.meetingId ?? ""));
}
