import { execFileSync } from "node:child_process";
import { once } from "node:events";
import Database from "better-sqlite3";
import fs from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, dirname, join } from "node:path";
import { createExtensionHost, DEFAULT_HOST_LIMITS, extensionClock, spawnExtensionProcess } from "../extension-host.ts";

const [mode, dataDir, source] = process.argv.slice(2);
const report = (message: { phase: string; path?: string; active?: boolean; onDisk?: boolean; code?: string }) => {
  process.send!(message);
};
function waitForGate() {
  // A separate Node process can wait for a file event while the SQLite transaction is synchronous.
  execFileSync(process.execPath, ["-e", `
    const fs = require("node:fs");
    const path = require("node:path");
    const gate = process.argv[1];
    function ready() { if (fs.existsSync(gate)) process.exit(0); }
    fs.watch(path.dirname(gate), ready);
    ready();
    setTimeout(() => process.exit(2), 10000);
  `, join(dataDir, "publish-gate")]);
}

if (mode === "publish") {
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    rename(from, to);
    if (String(to) === join(dataDir, "extensions", "owner.echo", "1.0.0")) {
      report({ phase: "renamed" });
      waitForGate();
    }
  };
} else if (mode === "stage") {
  const mkdir = files.mkdir;
  let paused = false;
  files.mkdir = (async (...args: Parameters<typeof mkdir>) => {
    const path = String(args[0]);
    if (!paused && basename(path) === "package" && basename(dirname(path)).startsWith(".extensions-stage-")) {
      paused = true;
      const result = await mkdir(...args);
      report({ phase: "staging", path: dirname(path) });
      await once(process, "message");
      return result;
    }
    return mkdir(...args);
  }) as typeof mkdir;
}
syncBuiltinESMExports();

const { createExtensionStore } = await import("../extension-store.ts");
if (mode === "recover-gated") {
  const resume = once(process, "message");
  report({ phase: "ready" });
  await resume;
}
const db = new Database(join(dataDir, "data.db"), { timeout: 0 });
const host = createExtensionHost({
  clock: extensionClock, spawn: spawnExtensionProcess, nodePath: process.execPath, limits: DEFAULT_HOST_LIMITS,
});
try {
  if (mode === "hold-lock") {
    db.exec("BEGIN IMMEDIATE");
    report({ phase: "locked" });
    await once(process, "message");
    db.exec("COMMIT");
    report({ phase: "unlocked" });
  } else {
    const store = createExtensionStore({ db, dataDir, host });
    if (mode === "recover" || mode === "recover-gated") {
      await Promise.resolve();
      report({ phase: store.recoveryStatus().status === "ready" ? "recovered" : "deferred" });
    } else {
      const installed = await store.install({ kind: "dir", path: source }, new AbortController().signal);
      report({ phase: "installed", active: installed.active, onDisk: fs.existsSync(installed.dir) });
    }
    await store.shutdown();
  }
} catch (error) {
  report({ phase: "error", code: (error as NodeJS.ErrnoException).code ?? "fixture_error" });
} finally {
  await host.shutdown();
  db.close();
  process.disconnect();
}
