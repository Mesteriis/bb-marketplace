import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { onTestFinished } from "vitest";
import { createExtensionHost, DEFAULT_HOST_LIMITS, extensionClock, spawnExtensionProcess, type Clock } from "../extension-host.ts";
import { MIGRATIONS } from "../migrations.ts";

export function extensionFixture(
  idleMs = 60_000,
  migrate = (db: Database.Database, migrations: string[]) => { db.exec(migrations.join("\n")); },
  clock: Clock = extensionClock,
) {
  const root = mkdtempSync(join(tmpdir(), "commander-s36-"));
  const data = join(root, "data");
  mkdirSync(data);
  const db = new Database(join(data, "data.db"));
  migrate(db, MIGRATIONS);
  const host = createExtensionHost({
    clock, spawn: spawnExtensionProcess, nodePath: process.execPath, limits: { ...DEFAULT_HOST_LIMITS, idleMs },
  });
  onTestFinished(async () => {
    await host.shutdown();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, data, db, host };
}

export function writePackage(path: string, version = "1.0.0", id = "owner.echo", kind?: string) {
  mkdirSync(path);
  writeFileSync(join(path, "commander-extension.json"), JSON.stringify({
    id, version, name: "Echo", description: "Test package", author: "Tests",
    api: "1", entry: { kind: "node", main: "s36-echo.mjs" }, permissions: [],
    contributes: kind ? { providers: [{ kind, title: "Test", profileSchema: {}, capabilities: { read: "yes" } }] } : {},
  }));
  writeFileSync(join(path, "s36-echo.mjs"), readFileSync("tests/fixtures/extensions/echo.mjs"));
  writeFileSync(join(path, "peer.mjs"), readFileSync("tests/fixtures/extensions/peer.mjs"));
  writeFileSync(join(path, "value.txt"), "abc");
  return { kind: "dir", path } as const;
}

export function writeReadOnlyPackage(path: string, kind = "fixture-ro", id = "test.fixture", version = "1.0.0", address?: "network" | "none", withSecret = true) {
  mkdirSync(path);
  writeFileSync(join(path, "commander-extension.json"), JSON.stringify({
    id, version, name: "Fixture", description: "Read-only fixture", author: "Tests",
    api: "1", entry: { kind: "node", main: "provider-ro.mjs" }, permissions: [],
    contributes: { providers: [{ kind, title: "Fixture", ...(address ? { address } : {}), profileSchema: {
      ...(withSecret ? { token: { type: "secret" } } : {}), forceTls: { type: "boolean", required: false }, testSecret: { type: "boolean", required: false },
      foreignHandle: { type: "string", required: false }, authorized: { type: "boolean", required: false }, attest: { type: "boolean", required: false }, leaf: { type: "string", required: false }, echoSecret: { type: "boolean", required: false }, listSecret: { type: "boolean", required: false },
    }, capabilities: { list: "yes", stat: "yes", read: "yes", seek: "runtime", probe: "yes" } }] },
  }));
  for (const file of ["provider-ro.mjs", "peer.mjs"]) {
    writeFileSync(join(path, file), readFileSync(join("tests/fixtures/extensions", file)));
  }
  return { kind: "dir", path } as const;
}
