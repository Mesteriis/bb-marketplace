import { createHash } from "node:crypto";
import type { CalendarEvent, CalendarRef, EventDraft } from "../../core/calendar-provider.ts";

export interface EventKitCreateDb {
  exec(sql: string): void;
  prepare(sql: string): { get(...args: unknown[]): unknown; run(...args: unknown[]): { changes: number | bigint } };
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).filter(([,v]) => v !== undefined).sort(([a],[b]) => a.localeCompare(b)).map(([k,v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export function createEventKitCreateStore(db: EventKitCreateDb) {
  db.exec(`CREATE TABLE IF NOT EXISTS eventkit_create_requests (request_key TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, result TEXT)`);
  return {
    fingerprint(calendar: CalendarRef, draft: EventDraft) { return createHash("sha256").update(canonical({ calendar: [calendar.source, calendar.accountId, calendar.calendarId], draft })).digest("hex"); },
    claim(key: string, fingerprint: string) { return db.prepare("INSERT INTO eventkit_create_requests (request_key, fingerprint) VALUES (?, ?) ON CONFLICT DO NOTHING").run(key, fingerprint).changes === 1; },
    get(key: string) { return db.prepare("SELECT fingerprint, result FROM eventkit_create_requests WHERE request_key = ?").get(key) as {fingerprint: string; result: string | null} | undefined; },
    complete(key: string, event: CalendarEvent) { db.prepare("UPDATE eventkit_create_requests SET result = ? WHERE request_key = ?").run(JSON.stringify(event), key); },
  };
}
