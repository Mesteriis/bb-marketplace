import { z } from "zod";
import type { ImportDatabase } from "../import.ts";
import { registryTransaction } from "../registry/migration.ts";
import { seriesOf } from "../../../core/meetings/match.ts";
import type { SnapshotEvent, StoredBinding } from "../../../core/meetings/queue.ts";

/** How far ahead Meetings reports calendar events (`calendar.status`). */
export const calendarAheadMs = 24 * 60 * 60_000;

/**
 * Meeting tables. Event snapshots keep titles and times only: meeting links
 * and addresses are never stored. They are created with the time store so
 * every Ledger profile and backup has them.
 */
export function migrateMeetingTables(db: ImportDatabase) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ledger_meeting_events (
      key TEXT PRIMARY KEY NOT NULL, series TEXT, title TEXT NOT NULL, starts_at INTEGER NOT NULL, ends_at INTEGER,
      meeting_id TEXT, seen_at INTEGER NOT NULL, removed INTEGER NOT NULL CHECK (removed IN (0, 1))
    ) STRICT;
    CREATE INDEX IF NOT EXISTS ledger_meeting_events_start ON ledger_meeting_events(starts_at);
    CREATE TABLE IF NOT EXISTS ledger_meeting_recordings (
      meeting_id TEXT PRIMARY KEY NOT NULL, event_key TEXT
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_meeting_bindings (
      scope TEXT NOT NULL CHECK (scope IN ('meeting', 'series')), subject TEXT NOT NULL,
      task_id TEXT NOT NULL, project_id TEXT NOT NULL, contract_id TEXT, PRIMARY KEY (scope, subject)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_meeting_skips (
      subject TEXT PRIMARY KEY NOT NULL, skipped_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_meeting_tasks (
      project_id TEXT NOT NULL, key TEXT NOT NULL, title TEXT NOT NULL, PRIMARY KEY (project_id, key)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS ledger_meeting_claims (
      subject TEXT PRIMARY KEY NOT NULL, entry_id TEXT NOT NULL
    ) STRICT;
  `);
}

export const meetingTables = [
  "ledger_meeting_events", "ledger_meeting_recordings", "ledger_meeting_bindings",
  "ledger_meeting_skips", "ledger_meeting_tasks", "ledger_meeting_claims",
] as const;

const eventRow = z.object({
  key: z.string(), series: z.string().nullable(), title: z.string(), starts_at: z.number().int(),
  ends_at: z.number().int().nullable(), meeting_id: z.string().nullable(), removed: z.union([z.literal(0), z.literal(1)]),
});
const bindingRow = z.object({
  scope: z.enum(["meeting", "series"]), subject: z.string(), task_id: z.string(), project_id: z.string(),
  contract_id: z.string().nullable(),
});

function asEvent(row: Record<string, unknown>): SnapshotEvent {
  const value = eventRow.parse(row);
  return {
    key: value.key, series: value.series, title: value.title, startsAt: value.starts_at, endsAt: value.ends_at,
    meetingId: value.meeting_id, removed: value.removed === 1,
  };
}

export type UpcomingEvent = { key: string; title: string; startsAt: number; endsAt: number | null; meetingId: string | null };

export function createMeetingStore(db: ImportDatabase) {
  migrateMeetingTables(db);
  const upsert = db.prepare(`
    INSERT INTO ledger_meeting_events (key, series, title, starts_at, ends_at, meeting_id, seen_at, removed)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0)
    ON CONFLICT(key) DO UPDATE SET series=excluded.series, title=excluded.title, starts_at=excluded.starts_at,
      ends_at=excluded.ends_at, meeting_id=coalesce(excluded.meeting_id, meeting_id), seen_at=excluded.seen_at, removed=0
  `);
  const pending = db.prepare("SELECT key FROM ledger_meeting_events WHERE removed=0 AND starts_at>? AND starts_at<=?");
  const markRemoved = db.prepare("UPDATE ledger_meeting_events SET removed=1 WHERE key=?");
  const selectEvent = db.prepare("SELECT * FROM ledger_meeting_events WHERE key=?");
  const byMeeting = db.prepare("SELECT * FROM ledger_meeting_events WHERE meeting_id=? ORDER BY starts_at LIMIT 1");
  const between = db.prepare("SELECT * FROM ledger_meeting_events WHERE starts_at>=? AND starts_at<? ORDER BY starts_at, key");
  const selectRecording = db.prepare("SELECT event_key FROM ledger_meeting_recordings WHERE meeting_id=?");
  const putRecording = db.prepare(`INSERT INTO ledger_meeting_recordings (meeting_id, event_key) VALUES (?, ?)
    ON CONFLICT(meeting_id) DO UPDATE SET event_key=excluded.event_key`);
  const recordingsOf = db.prepare("SELECT meeting_id FROM ledger_meeting_recordings WHERE event_key=?");
  const putBinding = db.prepare(`INSERT INTO ledger_meeting_bindings (scope, subject, task_id, project_id, contract_id)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(scope, subject) DO UPDATE SET
      task_id=excluded.task_id, project_id=excluded.project_id, contract_id=excluded.contract_id`);
  const dropBinding = db.prepare("DELETE FROM ledger_meeting_bindings WHERE scope=? AND subject=?");
  const allBindings = db.prepare("SELECT * FROM ledger_meeting_bindings ORDER BY scope, subject");
  const putSkip = db.prepare("INSERT INTO ledger_meeting_skips (subject, skipped_at) VALUES (?, ?) ON CONFLICT(subject) DO NOTHING");
  const dropSkip = db.prepare("DELETE FROM ledger_meeting_skips WHERE subject=?");
  const allSkips = db.prepare("SELECT subject FROM ledger_meeting_skips ORDER BY subject");
  const putTask = db.prepare(`INSERT INTO ledger_meeting_tasks (project_id, key, title) VALUES (?, ?, ?)
    ON CONFLICT(project_id, key) DO UPDATE SET title=excluded.title`);
  const dropTask = db.prepare("DELETE FROM ledger_meeting_tasks WHERE project_id=? AND key=?");
  const projectTasks = db.prepare("SELECT key, title FROM ledger_meeting_tasks WHERE project_id=? ORDER BY key");
  const countTasks = db.prepare("SELECT count(*) AS total FROM ledger_meeting_tasks WHERE project_id=?");
  const selectClaim = db.prepare("SELECT entry_id FROM ledger_meeting_claims WHERE subject=?");
  const putClaim = db.prepare("INSERT INTO ledger_meeting_claims (subject, entry_id) VALUES (?, ?)");
  const allClaims = db.prepare("SELECT subject, entry_id FROM ledger_meeting_claims ORDER BY subject");

  return {
    /**
     * Save what Meetings reports for its window and mark pending events that
     * vanished before they started. Started or finished events stay as they are.
     * A truncated answer only speaks for events up to its last start.
     */
    snapshot(events: readonly UpcomingEvent[], now: number, truncated: boolean) {
      registryTransaction(db, () => {
        for (const event of events) {
          upsert.run(event.key, seriesOf(event.key), event.title, event.startsAt, event.endsAt, event.meetingId, now);
        }
        const seen = new Set(events.map(event => event.key));
        const horizon = truncated && events.length
          ? Math.max(...events.map(event => event.startsAt)) : now + calendarAheadMs;
        for (const row of pending.all(now, horizon)) {
          if (!seen.has(String(row.key))) markRemoved.run(String(row.key));
        }
      });
    },
    event(key: string) {
      const row = selectEvent.get(key);
      return row ? asEvent(row) : undefined;
    },
    eventOfMeeting(meetingId: string) {
      const row = byMeeting.get(meetingId);
      return row ? asEvent(row) : undefined;
    },
    events: (from: number, to: number) => between.all(from, to).map(asEvent),
    /** The calendar key Meetings gave a recording: undefined when not asked yet. */
    recordingEvent(meetingId: string): string | null | undefined {
      const row = selectRecording.get(meetingId);
      return row ? z.string().nullable().parse(row.event_key) : undefined;
    },
    rememberRecording(meetingId: string, eventKey: string | null) {
      putRecording.run(meetingId, eventKey);
    },
    recordingsOfEvent: (eventKey: string) => recordingsOf.all(eventKey).map(row => String(row.meeting_id)),
    bind(binding: StoredBinding) {
      putBinding.run(binding.scope, binding.subject, binding.taskId, binding.projectId, binding.contractId);
    },
    unbind: (scope: StoredBinding["scope"], subject: string) => dropBinding.run(scope, subject),
    bindings: (): StoredBinding[] => allBindings.all().map(row => {
      const value = bindingRow.parse(row);
      return { scope: value.scope, subject: value.subject, taskId: value.task_id, projectId: value.project_id, contractId: value.contract_id };
    }),
    skip: (subject: string, at: number) => putSkip.run(subject, at),
    unskip: (subject: string) => dropSkip.run(subject),
    skips: () => allSkips.all().map(row => String(row.subject)),
    addTask(projectId: string, key: string, title: string) {
      putTask.run(projectId, key, title);
    },
    taskCount: (projectId: string) => Number(countTasks.get(projectId)?.total ?? 0),
    removeTask: (projectId: string, key: string) => dropTask.run(projectId, key),
    tasks: (projectId: string) => projectTasks.all(projectId).map(row => ({ key: String(row.key), title: String(row.title) })),
    claimOf: (subject: string) => {
      const row = selectClaim.get(subject);
      return row ? String(row.entry_id) : undefined;
    },
    claim(subjects: readonly string[], entryId: string) {
      for (const subject of subjects) putClaim.run(subject, entryId);
    },
    claims: () => allClaims.all().map(row => ({ subject: String(row.subject), entryId: String(row.entry_id) })),
  };
}

export type MeetingStore = ReturnType<typeof createMeetingStore>;
