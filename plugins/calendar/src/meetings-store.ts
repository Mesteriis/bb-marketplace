export type MeetingLink = { meetingId: string; calendarEventKey: string; calendarId: string; eventId: string | null; state: "pending" | "attempting" | "linked" | "uncertain"; updatedAt: number };

/** Storage contract. Implementations must make claimIfAbsent atomic across concurrent workers. */
export interface MeetingsStore {
  get(meetingId: string): Promise<MeetingLink | null>;
  claimIfAbsent(link: MeetingLink): Promise<boolean>;
  update(link: MeetingLink): Promise<void>;
  updateIfUnchanged(expected: MeetingLink, link: MeetingLink): Promise<boolean>;
  listUncertainLinks(): Promise<MeetingLink[]>;
  listLinksForEvent(calendarId: string, eventId: string): Promise<MeetingLink[]>;
  findByCalendarEventKey(key: string): Promise<MeetingLink | null>;
  resolve(meetingId: string, resolution: { calendarEventKey: string; calendarId: string; eventId: string | null; }): Promise<void>;
}

export interface MeetingsDb {
  exec(sql: string): void;
  prepare(sql: string): { get(...args: unknown[]): unknown; all(...args: unknown[]): unknown[]; run(...args: unknown[]): { changes: number | bigint } };
}

export function createSqliteMeetingsStore(db: MeetingsDb): MeetingsStore {
  db.exec(`CREATE TABLE IF NOT EXISTS calendar_meeting_links (
    meeting_id TEXT PRIMARY KEY, calendar_event_key TEXT NOT NULL,
    calendar_id TEXT NOT NULL, event_id TEXT, state TEXT NOT NULL CHECK(state IN ('pending','attempting','linked','uncertain')),
    updated_at INTEGER NOT NULL
  )`);
  const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'calendar_meeting_links'").get() as {sql: string};
  if (!schema.sql.includes("attempting") || /calendar_event_key\s+TEXT\s+NOT NULL\s+UNIQUE/i.test(schema.sql)) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE calendar_meeting_links RENAME TO calendar_meeting_links_old;
      CREATE TABLE calendar_meeting_links (meeting_id TEXT PRIMARY KEY, calendar_event_key TEXT NOT NULL, calendar_id TEXT NOT NULL, event_id TEXT, state TEXT NOT NULL CHECK(state IN ('pending','attempting','linked','uncertain')), updated_at INTEGER NOT NULL);
      INSERT INTO calendar_meeting_links SELECT meeting_id, calendar_event_key, calendar_id, event_id, CASE WHEN state = 'pending' THEN 'uncertain' ELSE state END, updated_at FROM calendar_meeting_links_old;
      DROP TABLE calendar_meeting_links_old;
      COMMIT;`);
  }
  const row = (value: unknown): MeetingLink | null => {
    if (!value || typeof value !== "object") return null;
    const r = value as {meeting_id: string; calendar_event_key: string; calendar_id: string; event_id: string | null; state: MeetingLink["state"]; updated_at: number};
    return {meetingId:r.meeting_id, calendarEventKey:r.calendar_event_key, calendarId:r.calendar_id, eventId:r.event_id, state:r.state, updatedAt:r.updated_at};
  };
  const select = db.prepare("SELECT * FROM calendar_meeting_links WHERE meeting_id = ?");
  const save = db.prepare(`INSERT INTO calendar_meeting_links(meeting_id,calendar_event_key,calendar_id,event_id,state,updated_at)
    VALUES(?,?,?,?,?,?) ON CONFLICT(meeting_id) DO UPDATE SET calendar_event_key=excluded.calendar_event_key,calendar_id=excluded.calendar_id,event_id=excluded.event_id,state=excluded.state,updated_at=excluded.updated_at`);
  return {
    async get(id) { return row(select.get(id)); },
    async claimIfAbsent(link) { return db.prepare(`INSERT INTO calendar_meeting_links(meeting_id,calendar_event_key,calendar_id,event_id,state,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(link.meetingId,link.calendarEventKey,link.calendarId,link.eventId,link.state,link.updatedAt).changes === 1; },
    async listUncertainLinks() { return db.prepare("SELECT * FROM calendar_meeting_links WHERE state IN ('uncertain','attempting') ORDER BY meeting_id").all().map(value => row(value)!); },
    async listLinksForEvent(calendarId, eventId) { return db.prepare("SELECT * FROM calendar_meeting_links WHERE calendar_id = ? AND event_id = ? ORDER BY meeting_id").all(calendarId, eventId).map(value => row(value)!); },
    async updateIfUnchanged(expected, link) { return Number(db.prepare("UPDATE calendar_meeting_links SET calendar_event_key=?, calendar_id=?, event_id=?, state=?, updated_at=? WHERE meeting_id=? AND calendar_event_key=? AND calendar_id=? AND event_id IS ? AND state=? AND updated_at=?").run(link.calendarEventKey, link.calendarId, link.eventId, link.state, link.updatedAt, expected.meetingId, expected.calendarEventKey, expected.calendarId, expected.eventId, expected.state, expected.updatedAt).changes) === 1; },
    async update(link) { save.run(link.meetingId,link.calendarEventKey,link.calendarId,link.eventId,link.state,link.updatedAt); },
    async findByCalendarEventKey(key) {
      const found = db.prepare("SELECT * FROM calendar_meeting_links WHERE calendar_event_key = ?").get(key);
      return row(found);
    },
    async resolve(id, resolution) { save.run(id,resolution.calendarEventKey,resolution.calendarId,resolution.eventId,resolution.eventId ? "linked" : "uncertain",Date.now()); },
  };
}

export function createMemoryMeetingsStore(): MeetingsStore {
  const rows = new Map<string, MeetingLink>();
  return {
    async get(id) { return rows.get(id) ?? null; },
    async claimIfAbsent(link) { if (rows.has(link.meetingId)) return false; rows.set(link.meetingId, link); return true; },
    async listUncertainLinks() { return [...rows.values()].filter(r => r.state === "uncertain" || r.state === "attempting"); },
    async listLinksForEvent(calendarId, eventId) { return [...rows.values()].filter(r => r.calendarId === calendarId && r.eventId === eventId).sort((a,b) => a.meetingId.localeCompare(b.meetingId)); },
    async updateIfUnchanged(expected, link) { const current = rows.get(expected.meetingId); if (!current || Object.keys(expected).some(k => current[k as keyof MeetingLink] !== expected[k as keyof MeetingLink])) return false; rows.set(link.meetingId, link); return true; },
    async update(link) { rows.set(link.meetingId, link); },
    async findByCalendarEventKey(key) { return [...rows.values()].find(row => row.calendarEventKey === key) ?? null; },
    async resolve(meetingId, resolution) { rows.set(meetingId, { meetingId, ...resolution, state: resolution.eventId ? "linked" : "uncertain", updatedAt: Date.now() }); },
  };
}

/** Manual resolution records the event chosen by the user; null preserves uncertainty for later review. */
export function resolveMeetingLink(store: MeetingsStore, meetingId: string, resolution: { calendarEventKey: string; calendarId: string; eventId: string | null }): Promise<void> {
  return store.resolve(meetingId, resolution);
}
