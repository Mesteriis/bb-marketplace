import type { MeetingDetail } from "./meetings-client.js";
import { MeetingSearchUncertain } from "./meetings-calendar-adapter.js";
import type { MeetingsStore } from "./meetings-store.js";

export type MeetingCalendarEvent = { id: string; calendarId: string; calendarEventKey: string; originalStart?: string | null; start: number; end: number; title: string; guests: string[]; notify: false };
export interface MeetingEventWriter {
  findByCalendarEventKey(key: string, signal?: AbortSignal): Promise<MeetingCalendarEvent | null>;
  canRetryCreate?(calendarId: string): Promise<boolean>;
  create(event: MeetingCalendarEvent, options: { idempotencyKey: string; notify: false; isStopped?: () => boolean; signal?: AbortSignal; ownsAttempt?: () => Promise<boolean> }): Promise<MeetingCalendarEvent>;
  update(existingId: string, event: MeetingCalendarEvent, options: { notify: false; expectedVersion?: string }): Promise<MeetingCalendarEvent>;
}
export interface MeetingsReconciliation { store: MeetingsStore; calendar: MeetingEventWriter; chooseCalendar(meeting: MeetingDetail): Promise<string | null>; now?: () => number; isStopped?: () => boolean; signal?: AbortSignal }

/** Call once a meeting is terminal; re-runs reconcile by its stable event key. */
export async function reconcileMeeting(meeting: MeetingDetail, deps: MeetingsReconciliation): Promise<"ignored" | "linked" | "uncertain" | "needs-calendar"> {
  const isCall = meeting.source === "local"
    ? meeting.platform === "local" && !!meeting.url?.startsWith("local://") && meeting.url.length > "local://".length
    : ["agent", "cli", "ui", "calendar"].includes(meeting.source ?? "") && ["zoom", "meet", "telemost", "jitsi"].includes(meeting.platform ?? "");
  if (meeting.status !== "done" || meeting.endedAt === null || !isCall) return "ignored";
  let linked = await deps.store.get(meeting.id);
  const key = linked?.calendarEventKey ?? meeting.calendarEventKey ?? `meeting:${meeting.id}`;
  const stopped = () => deps.signal?.aborted || deps.isStopped?.();
  const status = async (): Promise<"linked" | "uncertain"> => (await deps.store.get(meeting.id))?.state === "linked" ? "linked" : "uncertain";
  if (linked?.state === "linked" && linked.eventId) return "linked";
  if (!linked || linked.state !== "linked") {
    let found: MeetingCalendarEvent | null;
    try { found = await deps.calendar.findByCalendarEventKey(key, deps.signal); }
    catch (error) {
      if (!(error instanceof MeetingSearchUncertain)) throw error;
      if (stopped()) return status();
      if (linked) await deps.store.updateIfUnchanged(linked, {...linked, state: "uncertain", searchIncomplete: error.incomplete && (linked.state === "pending" || !!linked.searchIncomplete), updatedAt: (deps.now ?? Date.now)()});
      else await deps.store.claimIfAbsent({...claimFor(meeting, key, error.calendarId, deps), state: "uncertain", searchIncomplete: error.incomplete});
      return status();
    }
    if (stopped()) return status();
    if (found) {
      if (linked) await deps.store.updateIfUnchanged(linked, {...linked, calendarId: found.calendarId, eventId: found.id, originalStart: found.originalStart ?? null, state: "linked", searchIncomplete: false, updatedAt: (deps.now ?? Date.now)()});
      else await deps.store.claimIfAbsent({...claimFor(meeting, key, found.calendarId, deps), eventId: found.id, originalStart: found.originalStart ?? null, state: "linked"});
      return status();
    }
  }
  if (meeting.calendarEventKey && !linked) {
    await deps.store.claimIfAbsent({...claimFor(meeting, key, "", deps), state: "uncertain"});
    return status();
  }
  if (meeting.calendarEventKey && linked?.searchIncomplete) return "uncertain";
  if (linked?.state === "uncertain") {
    if (!linked.searchIncomplete) return "uncertain";
    const calendarId = await deps.chooseCalendar(meeting);
    if (!calendarId || stopped()) return "needs-calendar";
    const pending = {...linked, calendarId, state: "pending" as const, searchIncomplete: false, updatedAt: Math.max((deps.now ?? Date.now)(), linked.updatedAt + 1)};
    if (!await deps.store.updateIfUnchanged(linked, pending)) return status();
    linked = pending;
  }
  if (linked?.state === "attempting" && !await deps.calendar.canRetryCreate?.(linked.calendarId)) return "uncertain";
  const calendarId = linked?.calendarId ?? await deps.chooseCalendar(meeting);
  if (!calendarId) return "needs-calendar";
  const start = meeting.recordingStartedAt ?? meeting.startedAt ?? (meeting.durationSec > 0 ? meeting.endedAt - meeting.durationSec * 1000 : null);
  if (start === null || start >= meeting.endedAt || stopped()) return "uncertain";
  const event: MeetingCalendarEvent = { id: "", calendarEventKey: key, calendarId, start, end: meeting.endedAt, title: meeting.title, guests: [], notify: false };
  const claim = linked ?? claimFor(meeting, key, calendarId, deps);
  if (!linked && !await deps.store.claimIfAbsent(claim)) return status();
  if (stopped()) return status();
  const attempting = {...claim, state: "attempting" as const, updatedAt: Math.max((deps.now ?? Date.now)(), claim.updatedAt + 1)};
  if (!await deps.store.updateIfUnchanged(claim, attempting)) return status();
  if (stopped()) {
    await deps.store.updateIfUnchanged(attempting, linked?.state === "attempting" ? {...attempting, state: "uncertain"} : {...attempting, state: "pending"});
    return status();
  }
  try {
    const created = await deps.calendar.create(event, { idempotencyKey: key, notify: false, isStopped: deps.isStopped, signal: deps.signal, ownsAttempt: async () => { const current = await deps.store.get(meeting.id); return !!current && current.state === "attempting" && current.updatedAt === attempting.updatedAt && current.calendarEventKey === attempting.calendarEventKey && current.calendarId === attempting.calendarId && current.eventId === attempting.eventId; } });
    await deps.store.updateIfUnchanged(attempting, {...attempting, calendarId: created.calendarId, eventId: created.id, originalStart: created.originalStart ?? null, state: "linked", searchIncomplete: false, updatedAt: (deps.now ?? Date.now)()});
  } catch {
    await deps.store.updateIfUnchanged(attempting, {...attempting, state: "uncertain", updatedAt: (deps.now ?? Date.now)()});
  }
  return status();
}

function claimFor(meeting: MeetingDetail, key: string, calendarId: string, deps: MeetingsReconciliation) {
  return { meetingId: meeting.id, calendarEventKey: key, calendarId, eventId: null, state: "pending" as const, updatedAt: (deps.now ?? Date.now)() };
}
