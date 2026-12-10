export type MeetingLink = { meetingId: string; calendarEventKey: string; calendarId: string; eventId: string | null; originalStart?: string | null; state: "pending" | "attempting" | "linked" | "uncertain"; updatedAt: number; searchIncomplete?: boolean };

/** Storage contract. Implementations must make claimIfAbsent atomic across concurrent workers. */
export interface MeetingsStore {
  get(meetingId: string): Promise<MeetingLink | null>;
  claimIfAbsent(link: MeetingLink): Promise<boolean>;
  update(link: MeetingLink): Promise<void>;
  updateIfUnchanged(expected: MeetingLink, link: MeetingLink): Promise<boolean>;
  listUncertainLinks(): Promise<MeetingLink[]>;
  listLinksForEvent(calendarId: string, eventId: string, originalStart?: string | null): Promise<MeetingLink[]>;
  findByCalendarEventKey(key: string): Promise<MeetingLink | null>;
  resolve(meetingId: string, resolution: { calendarEventKey: string; calendarId: string; eventId: string | null; originalStart?: string | null; }): Promise<void>;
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
  const columns = db.prepare("PRAGMA table_info(calendar_meeting_links)").all() as Array<{name: string}>;
  if (!columns.some(column => column.name === "search_incomplete")) db.exec("ALTER TABLE calendar_meeting_links ADD COLUMN search_incomplete INTEGER NOT NULL DEFAULT 0");
  if (!columns.some(column => column.name === "original_start")) db.exec("ALTER TABLE calendar_meeting_links ADD COLUMN original_start TEXT");
  const row = (value: unknown): MeetingLink | null => {
    if (!value || typeof value !== "object") return null;
    const r = value as {meeting_id: string; calendar_event_key: string; calendar_id: string; event_id: string | null; state: MeetingLink["state"]; updated_at: number; search_incomplete: number; original_start: string | null};
    return {meetingId:r.meeting_id, calendarEventKey:r.calendar_event_key, calendarId:r.calendar_id, eventId:r.event_id, state:r.state, updatedAt:r.updated_at, searchIncomplete: r.search_incomplete === 1, originalStart: r.original_start};
  };
  const select = db.prepare("SELECT * FROM calendar_meeting_links WHERE meeting_id = ?");
  const save = db.prepare(`INSERT INTO calendar_meeting_links(meeting_id,calendar_event_key,calendar_id,event_id,state,updated_at,search_incomplete,original_start)
    VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(meeting_id) DO UPDATE SET calendar_event_key=excluded.calendar_event_key,calendar_id=excluded.calendar_id,event_id=excluded.event_id,state=excluded.state,updated_at=excluded.updated_at,search_incomplete=excluded.search_incomplete,original_start=excluded.original_start`);
  return {
    async get(id) { return row(select.get(id)); },
    async claimIfAbsent(link) { return db.prepare(`INSERT INTO calendar_meeting_links(meeting_id,calendar_event_key,calendar_id,event_id,state,updated_at,search_incomplete,original_start) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`).run(link.meetingId,link.calendarEventKey,link.calendarId,link.eventId,link.state,link.updatedAt,link.searchIncomplete ? 1 : 0,link.originalStart ?? null).changes === 1; },
    async listUncertainLinks() { return db.prepare("SELECT * FROM calendar_meeting_links WHERE state IN ('uncertain','attempting') ORDER BY meeting_id").all().map(value => row(value)!); },
    async listLinksForEvent(calendarId, eventId, originalStart) { return db.prepare("SELECT * FROM calendar_meeting_links WHERE calendar_id = ? AND event_id = ? ORDER BY meeting_id").all(calendarId, eventId).map(value => row(value)!).filter(link => originalStart === undefined || sameOccurrence(link.originalStart ?? null, originalStart)); },
    async updateIfUnchanged(expected, link) { return Number(db.prepare("UPDATE calendar_meeting_links SET calendar_event_key=?, calendar_id=?, event_id=?, state=?, updated_at=?, search_incomplete=?, original_start=? WHERE meeting_id=? AND calendar_event_key=? AND calendar_id=? AND event_id IS ? AND state=? AND updated_at=? AND search_incomplete=? AND original_start IS ?").run(link.calendarEventKey, link.calendarId, link.eventId, link.state, link.updatedAt, link.searchIncomplete ? 1 : 0, link.originalStart ?? null, expected.meetingId, expected.calendarEventKey, expected.calendarId, expected.eventId, expected.state, expected.updatedAt, expected.searchIncomplete ? 1 : 0, expected.originalStart ?? null).changes) === 1; },
    async update(link) { save.run(link.meetingId,link.calendarEventKey,link.calendarId,link.eventId,link.state,link.updatedAt,link.searchIncomplete ? 1 : 0,link.originalStart ?? null); },
    async findByCalendarEventKey(key) {
      const found = db.prepare("SELECT * FROM calendar_meeting_links WHERE calendar_event_key = ?").get(key);
      return row(found);
    },
    async resolve(id, resolution) { save.run(id,resolution.calendarEventKey,resolution.calendarId,resolution.eventId,resolution.eventId ? "linked" : "uncertain",Date.now(),0,resolution.originalStart ?? null); },
  };
}

export function createMemoryMeetingsStore(): MeetingsStore {
  const rows = new Map<string, MeetingLink>();
  return {
    async get(id) { return rows.get(id) ?? null; },
    async claimIfAbsent(link) { if (rows.has(link.meetingId)) return false; rows.set(link.meetingId, link); return true; },
    async listUncertainLinks() { return [...rows.values()].filter(r => r.state === "uncertain" || r.state === "attempting"); },
    async listLinksForEvent(calendarId, eventId, originalStart) { return [...rows.values()].filter(r => r.calendarId === calendarId && r.eventId === eventId && (originalStart === undefined || sameOccurrence(r.originalStart ?? null, originalStart))).sort((a,b) => a.meetingId.localeCompare(b.meetingId)); },
    async updateIfUnchanged(expected, link) { const current = rows.get(expected.meetingId); if (!current || Object.keys(expected).some(k => k === "searchIncomplete" ? Boolean(current.searchIncomplete) !== Boolean(expected.searchIncomplete) : current[k as keyof MeetingLink] !== expected[k as keyof MeetingLink]) || Boolean(current.searchIncomplete) !== Boolean(expected.searchIncomplete) || (current.originalStart ?? null) !== (expected.originalStart ?? null)) return false; rows.set(link.meetingId, link); return true; },
    async update(link) { rows.set(link.meetingId, link); },
    async findByCalendarEventKey(key) { return [...rows.values()].find(row => row.calendarEventKey === key) ?? null; },
    async resolve(meetingId, resolution) { rows.set(meetingId, { meetingId, ...resolution, state: resolution.eventId ? "linked" : "uncertain", updatedAt: Date.now() }); },
  };
}

/** Manual resolution records the event chosen by the user; null preserves uncertainty for later review. */
export function resolveMeetingLink(store: MeetingsStore, meetingId: string, resolution: { calendarEventKey: string; calendarId: string; eventId: string | null }): Promise<void> {
  return store.resolve(meetingId, resolution);
}

function sameOccurrence(a: string | null, b: string | null): boolean {
  if (a === null || b === null) return a === b;
  if (a === b) return true;
  if (/^\d{4}-\d{2}-\d{2}$/.test(a) || /^\d{4}-\d{2}-\d{2}$/.test(b)) return false;
  if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(a) || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(b)) return false;
  const x = Date.parse(a), y = Date.parse(b);
  return Number.isFinite(x) && x === y;
}
