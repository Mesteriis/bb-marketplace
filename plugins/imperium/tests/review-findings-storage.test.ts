import { readFindings } from "../src/core/storage/review-findings.ts";
import { expect, it } from "vitest";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { createTestStorage } from "./support/sqlite-port.ts";

it("добавляет замечания при обновлении базы схемы 24, сохраняя прежние строки", () => {
  const db = createTestStorage();
  const migrate = (defs: typeof MIGRATION_DEFS) => runMigrations({ port: db.port, host: db.host, defs, now: () => 1, holdBreaking: false });
  try {
    expect(migrate(MIGRATION_DEFS.filter(def => def.version <= 24)).ok).toBe(true);
    db.port.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Сохранить',1,1,'seed')");
    expect(migrate(MIGRATION_DEFS).ok).toBe(true);
    expect(db.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "29" });
    expect(db.port.get("SELECT name FROM project WHERE id='p'")).toEqual({ name: "Сохранить" });
    expect(readFindings(db.port, "старый")).toEqual([]);
  } finally { db.close(); }
});

it("обновляет восстановленную схему 27 до 28, оставляя правила для старых заявок незаданными", () => {
  const db = createTestStorage();
  const migrate = (target: ReturnType<typeof createTestStorage>, defs: typeof MIGRATION_DEFS) =>
    runMigrations({ port: target.port, host: target.host, defs, now: () => 1, holdBreaking: false });
  expect(migrate(db, MIGRATION_DEFS.filter(def => def.version <= 27)).ok).toBe(true);
  db.port.run("INSERT INTO campaign(id,title,state,created_at,updated_at,created_by) VALUES ('old','Работа','active',1,1,'seed')");
  db.port.run(`INSERT INTO pipeline_run(campaign_id,pipeline_id,version,branch,state,created_at,updated_at,created_by)
    VALUES ('old','development',1,'imperium/old','running',1,1,'seed')`);
  const restored = createTestStorage(db.image());
  db.close();
  try {
    expect(migrate(restored, MIGRATION_DEFS).ok).toBe(true);
    expect(restored.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "29" });
    expect(restored.port.all("SELECT campaign_id,rules_json,state FROM pipeline_run")).toEqual([{ campaign_id: "old", rules_json: null, state: "running" }]);
    expect(restored.port.all("SELECT id FROM project_rule")).toEqual([]);
  } finally { restored.close(); }
});
