// The one migration list for the plugin's database. bb.storage.migrate keys
// statements by position and rejects a changed one, so every caller must pass
// this same list: the web cache first, then the zone. Append only.
import { CACHE_MIGRATIONS } from "./web/cache";
import { ZONE_MIGRATIONS } from "./zone/store";

export const MIGRATIONS: readonly string[] = [...CACHE_MIGRATIONS, ...ZONE_MIGRATIONS];
