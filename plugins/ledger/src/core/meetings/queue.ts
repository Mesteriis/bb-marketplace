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
  | "cancelled" | "submitted" | "skipped" | "upcoming" | "unassigned" | "ambiguous"
  | "recordingUnavailable" | "needsReview" | "ready";

export type QueueItem = {
  /** The first of `eventKeys`; null for a recording without a calendar event. */
  eventKey: string | null;
  /** All calendar occurrences of this meeting, twins from several calendars included. */
  eventKeys: string[];
  /** Every identifier the meeting answers to: event keys and the recording id. */
  subjects: string[];
  meetingId: string | null; series: string | null; title: string;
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
  /** False when Meetings could not list every recording: linked events then lack theirs. */
  recordingsComplete: boolean;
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

/** Meetings starts recording bots before the scheduled start; a recording this early still belongs to the event. */
export const earlyStartMs = 10 * 60_000;

/** One meeting: its calendar occurrences (twins from several calendars) and its recording. */
export type MeetingGroup = {
  events: SnapshotEvent[];
  recording?: Recording;
  /** The recording Meetings linked to an occurrence, known even when the recording itself is not. */
  meetingId: string | null;
};

const normalTitle = (title: string) => title.trim().toLocaleLowerCase("ru");
const occurrence = (event: SnapshotEvent) => `${event.startsAt}|${event.endsAt}|${normalTitle(event.title)}`;

/**
 * Groups calendar twins and joins recordings. Twins share a Meetings recording
 * or start, end and title (ignoring case and edge spaces). A recording joins the
 * occurrence its calendar key or meeting id names; a recording without a calendar
 * link joins the only occurrence whose time (from 10 minutes before the start)
 * holds its start and which has no other recording.
 */
export function groupMeetings(events: readonly SnapshotEvent[], recordings: readonly Recording[]): MeetingGroup[] {
  const parent = new Map<string, string>();
  const recordingOf = new Map<string, string | null>();
  const root = (key: string): string => {
    const next = parent.get(key)!;
    return next === key ? key : root(next);
  };
  /** Joins two groups unless they name different recordings. */
  const join = (left: string, right: string) => {
    const [a, b] = [root(left), root(right)];
    const [ma, mb] = [recordingOf.get(a) ?? null, recordingOf.get(b) ?? null];
    if (a === b || (ma !== null && mb !== null && ma !== mb)) return a === b;
    parent.set(a, b);
    recordingOf.set(b, mb ?? ma);
    return true;
  };
  for (const event of events) {
    parent.set(event.key, event.key);
    recordingOf.set(event.key, event.meetingId);
  }
  const byMeetingId = new Map<string, string>();
  const byOccurrence = new Map<string, string[]>();
  for (const event of events) {
    if (event.meetingId) {
      const seen = byMeetingId.get(event.meetingId);
      if (seen) join(event.key, seen);
      else byMeetingId.set(event.meetingId, event.key);
    }
  }
  for (const event of events) {
    const mark = occurrence(event);
    const earlier = byOccurrence.get(mark) ?? [];
    earlier.find(key => join(event.key, key));
    byOccurrence.set(mark, [...earlier, event.key]);
  }
  const byRoot = new Map<string, MeetingGroup>();
  for (const event of [...events].sort((left, right) => left.key.localeCompare(right.key))) {
    const group = byRoot.get(root(event.key)) ?? { events: [], meetingId: null };
    group.events.push(event);
    group.meetingId ??= event.meetingId;
    byRoot.set(root(event.key), group);
  }
  const groups = [...byRoot.values()];
  const byKey = new Map(groups.flatMap(group => group.events.map(event => [event.key, group] as const)));
  const byMeeting = new Map(groups.flatMap(group => group.meetingId ? [[group.meetingId, group] as const] : []));
  const loose: Recording[] = [];
  const result = [...groups];
  for (const recording of recordings) {
    const group = byMeeting.get(recording.id) ?? (recording.eventKey ? byKey.get(recording.eventKey) : undefined);
    if (group && !group.recording) group.recording = recording;
    else if (!group && recording.eventKey === null) loose.push(recording);
    else result.push({ events: [], recording, meetingId: recording.id });
  }
  for (const recording of loose.sort((left, right) => left.recordingStartedAt - right.recordingStartedAt)) {
    const start = recording.recordingStartedAt;
    const fits = groups.filter(group => !group.recording && group.meetingId === null && group.events.some(event =>
      start >= event.startsAt - earlyStartMs && start <= (event.endsAt ?? event.startsAt)));
    if (fits.length === 1) fits[0].recording = recording;
    else result.push({ events: [], recording, meetingId: recording.id });
  }
  return result;
}

/** Every identifier a group answers to: its event keys, then its recording. */
export function subjectsOf(group: MeetingGroup): string[] {
  const meetingId = group.recording?.id ?? group.meetingId;
  return [...group.events.map(event => event.key), ...(meetingId ? [meetingId] : [])];
}

/** One queue row per occurrence or unscheduled recording in the month; nothing is left out. */
export function buildQueue(sources: QueueSources): QueueItem[] {
  const { month, timeZone, now, resolve } = sources;
  const skips = new Set(sources.skips);
  const claims = new Map(sources.claims.map(claim => [claim.subject, claim]));
  const binding = (scope: StoredBinding["scope"], subjects: readonly string[]) => {
    const found = sources.bindings.find(row => row.scope === scope && subjects.includes(row.subject));
    return found && { taskId: found.taskId, projectId: found.projectId, contractId: found.contractId };
  };
  const items: QueueItem[] = [];
  for (const group of groupMeetings(sources.events, sources.recordings)) {
    const { recording } = group;
    const event = group.events[0];
    const start = recording ? recording.recordingStartedAt : event.startsAt;
    const day = civilDay(new Date(start), timeZone);
    if (!day.startsWith(`${month}-`)) continue;
    const subjects = subjectsOf(group);
    const title = event?.title || recording?.title || "";
    const series = group.events.flatMap(row => row.series ? [row.series] : []);
    // Twins may spell the title differently: issue keys count from every title of the meeting.
    const titles = [...new Set([...group.events.map(row => row.title), ...(recording ? [recording.title] : [])])].join("\n");
    const match = matchTask({
      title: titles, day, resolve, meeting: binding("meeting", subjects), series: binding("series", series),
    });
    const claim = subjects.flatMap(subject => claims.get(subject) ?? [])[0];
    const end = recording ? recording.endedAt : event.endsAt ?? event.startsAt;
    const unavailable = !recording && group.meetingId !== null && !sources.recordingsComplete;
    const minutes = recording ? recordedMinutes(recording.durationSec)
      : unavailable ? null : scheduledMinutes(event.startsAt, event.endsAt);
    let state: QueueState;
    if (!recording && group.events.every(row => row.removed)) state = "cancelled";
    else if (claim) state = "submitted";
    else if (subjects.some(subject => skips.has(subject))) state = "skipped";
    else if (end === null || end > now) state = "upcoming";
    else if (match.kind === "unassigned") state = "unassigned";
    else if (match.kind === "ambiguous") state = "ambiguous";
    else if (unavailable) state = "recordingUnavailable";
    else if (!recording) state = "needsReview";
    else state = "ready";
    items.push({
      eventKey: event?.key ?? null, eventKeys: group.events.map(row => row.key), subjects,
      meetingId: recording?.id ?? group.meetingId, series: series[0] ?? null, title, day,
      startedAt: new Date(start).toISOString(), minutes, recorded: Boolean(recording), state, match,
      entry: claim ? { id: claim.entryId, state: claim.entryState } : null,
    });
  }
  return items.sort((left, right) => left.startedAt.localeCompare(right.startedAt)
    || (left.eventKey ?? left.meetingId ?? "").localeCompare(right.eventKey ?? right.meetingId ?? ""));
}
