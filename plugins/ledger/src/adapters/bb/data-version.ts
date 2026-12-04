// The database's version for read caches: `total_changes()` counts this connection's writes, `PRAGMA data_version` moves
// when another connection commits (a restored copy, a background job). Either change is a new version.
import type { ImportDatabase } from "./import.ts";

export function dataVersion(db: ImportDatabase) {
  const own = db.prepare("SELECT total_changes() AS changes").get()?.changes ?? 0;
  const others = db.prepare("PRAGMA data_version").get()?.data_version ?? 0;
  return `${String(own)}:${String(others)}`;
}
