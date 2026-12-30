import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { runBackup } from "../../src/core/storage/backup/run.ts";
import { verifyBackup } from "../../src/core/storage/backup/verify.ts";
import type { BackupDeps } from "../../src/core/storage/backup/types.ts";
import { createTestStorage } from "../support/sqlite-port.ts";
import { createTestBackupFiles, createTestBackupSql, listDirectory, makeTempDir, modeOf, removeTempDirs, sha256OfFile } from "../support/backup-files.ts";

interface Scenario {
  phase: "run" | "verify";
  fault: null | "size" | "vacuumInto" | "meta";
  stat?: number;
  outcome: string;
  calls: string[];
  files: number;
  recorded: boolean;
}

const golden: { now: number; uuid: string; filename: string; record: Record<string, string>; cases: Scenario[] } =
  JSON.parse(readFileSync(new URL("./P8-02e.golden.json", import.meta.url), "utf8"));
const defs = [{ logical: "0002", version: 2, group: "breaking", statements: ["CREATE TABLE t2 (x TEXT)"] }] as const;

function setup(port: BackupDeps["port"]): BackupDeps {
  port.run("CREATE TABLE meta (key TEXT NOT NULL PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER, updated_at INTEGER, created_by TEXT)");
  port.run("INSERT INTO meta VALUES ('schema_version','1',1,1,'t'), ('instance_uuid',?,1,1,'t')", [golden.uuid]);
  const root = makeTempDir();
  const files = createTestBackupFiles();
  files.makeDirectory(root + "/plugin", 0o700);
  files.makeDirectory(root + "/backups", 0o700);
  return {
    port, files, backup: createTestBackupSql(port), now: () => golden.now, safeMode: () => null,
    backupPath: root + "/backups", pluginDirs: [root + "/plugin"],
  };
}

function observe(deps: BackupDeps, fault: Scenario["fault"], calls: string[]): BackupDeps {
  const { files, backup } = deps;
  if (fault === "meta") {
    deps.port.run("CREATE TRIGGER t BEFORE INSERT ON meta WHEN NEW.key='backup_last_sha256' BEGIN SELECT RAISE(ABORT,'no'); END");
  }
  return {
    ...deps,
    backup: {
      ...backup,
      vacuumInto(path) {
        calls.push("vacuumInto");
        if (fault === "vacuumInto") throw new Error("disk full");
        backup.vacuumInto(path);
      },
      attach(path) { calls.push("attach"); backup.attach(path); },
      detach() { calls.push("detach"); backup.detach(); },
    },
    files: {
      ...files,
      restrictFile(path) { calls.push("restrictFile"); files.restrictFile(path); },
      remove(path) { calls.push("remove"); files.remove(path); },
      sha256(path, id) { calls.push("sha256"); return files.sha256(path, id); },
      scan(path, id, needles) { calls.push("scan"); return files.scan(path, id, needles); },
      size(path) {
        calls.push("size");
        if (fault === "size") throw Object.assign(new Error("EIO"), { code: "EIO" });
        return files.size(path);
      },
    },
  };
}

function checkEffects(deps: BackupDeps, scenario: Scenario, file: string) {
  expect(listDirectory(deps.backupPath)).toEqual(scenario.files ? [golden.filename] : []);
  if (scenario.files) expect(modeOf(file)).toBe(0o600);
  expect(deps.port.all("SELECT name FROM pragma_database_list")).toEqual([{ name: "main" }]);
  const rows = deps.port.all<{key: string; value: string}>("SELECT key, value FROM meta WHERE key GLOB 'backup_*'");
  const meta = Object.fromEntries(rows.map(({ key, value }) => [key, value]));
  if (scenario.recorded) {
    expect(meta.backup_last_sha256).toBe(sha256OfFile(file));
    meta.backup_last_sha256 = "<sha256>";
  }
  expect(meta).toEqual(scenario.recorded ? golden.record : {});
}

for (const scenario of golden.cases) {
  const { phase, fault, stat, outcome } = scenario;
  it(`P8-02e: ${phase} / ${fault ?? "контроль"} ${stat ?? ""} → ${outcome}`, () => {
    const storage = createTestStorage();
    try {
      const deps = setup(storage.port);
      const file = deps.backupPath + "/" + golden.filename;
      if (phase === "verify") expect(runBackup(deps, { defs }).ok).toBe(true);
      const calls: string[] = [];
      const observed = observe(deps, fault, calls);
      const act = () => phase === "run" ? runBackup(observed, { defs }) : verifyBackup(observed, { file });
      if (outcome === "EIO") {
        expect(act).toThrow(expect.objectContaining({ code: "EIO" }));
      } else {
        const result = act();
        expect(result.ok ? "ok" : result.error.code).toBe(outcome);
        if (result.ok) expect(result.value.counts).toEqual({ meta: 2 });
      }
      expect(calls).toEqual(scenario.calls);
      checkEffects(deps, scenario, file);
    } finally {
      storage.close();
      removeTempDirs();
    }
  });
}
