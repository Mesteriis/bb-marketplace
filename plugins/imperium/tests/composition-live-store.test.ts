import { afterEach, expect, it } from "vitest";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";

let db: TestStorage | undefined;
afterEach(() => db?.close());

it.each([24, 26])("переход со схемы %i сохраняет открытую заявку и добавляет хранилище живой приёмки", version => {
  const storage = db = createTestStorage();
  const migrate = (defs: typeof MIGRATION_DEFS) => runMigrations({ holdBreaking: false, port: storage.port, host: storage.host, defs, now: () => 1 });
  expect(migrate(MIGRATION_DEFS.filter(item => item.version <= version)).ok).toBe(true);
  storage.port.run("INSERT INTO campaign(id,title,state,created_at,updated_at,created_by) VALUES ('r','Сохранить','active',1,1,'seed')");
  storage.port.run(`INSERT INTO pipeline_run(campaign_id,pipeline_id,version,branch,state,seq,created_at,updated_at,created_by)
    VALUES ('r','development',4,'imperium/r','running',1,1,1,'seed')`);
  expect(migrate(MIGRATION_DEFS.filter(item => item.version <= 27)).ok).toBe(true);
  expect(storage.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "27" });
  expect(storage.port.get("SELECT campaign_id,state,version FROM pipeline_run")).toEqual({ campaign_id: "r", state: "running", version: 4 });
  expect(storage.port.all("SELECT attempt_id FROM live_run")).toEqual([]);
  expect(storage.port.all("SELECT id FROM live_shot")).toEqual([]);
});
