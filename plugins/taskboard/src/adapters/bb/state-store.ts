// StateStore on the plugin's SQLite database.
import type Database from "better-sqlite3";
import type { StateStore } from "../../core/ports.ts";

export function createStateStore(db: Database.Database): StateStore {
  return {
    get(key) { const row = db.prepare("SELECT value FROM plugin_state WHERE key = ?").get(key) as { value: string } | undefined; return row === undefined ? null : row.value; },
    set(key, value) { db.prepare("INSERT INTO plugin_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value); },
  };
}
