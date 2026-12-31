import { runPluginStorageMigrations } from "@get-bb/plugin-sdk/internal/host-policy";
import { fork } from "node:child_process";
import { on, once } from "node:events";
import { existsSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, test } from "vitest";
import { extensionFixture, writePackage } from "./testing/extension-package.ts";

const fixture = fileURLToPath(new URL("./testing/extension-store-child.ts", import.meta.url));

function launch(mode: "publish" | "stage" | "recover" | "recover-gated" | "hold-lock", data: string, source = "") {
  const child = fork(fixture, [mode, data, source], { execArgv: ["--experimental-transform-types", "--disable-warning=ExperimentalWarning"], stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const events = on(child, "message", { close: ["disconnect"] });
  const closed = once(child, "close");
  onTestFinished(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      if (mode === "publish") writeFileSync(join(data, "publish-gate"), "");
      child.kill("SIGKILL");
    }
    await closed;
  });
  return {
    child, closed,
    next: async () => (await events.next()).value?.[0] as { phase: string; path?: string },
    resume: () => {
      if (mode === "publish") writeFileSync(join(data, "publish-gate"), "");
      else if (child.connected) child.send("resume");
    },
  };
}

async function runRecovery(recovery: ReturnType<typeof launch>) {
  expect(await recovery.next()).toEqual({ phase: "ready" });
  recovery.resume();
  const result = await recovery.next();
  expect(await recovery.closed).toEqual([0, null]);
  return result;
}

test("another process cannot sweep between rename and INSERT", async () => {
  const { root, data, db } = extensionFixture();
  const source = writePackage(join(root, "source"));
  // Let Node load the fixture in parallel. Each recovery opens SQLite only
  // after this test reaches the corresponding phase of the publication.
  const publisher = launch("publish", data, source.path);
  const competing = launch("recover-gated", data);
  const after = launch("recover-gated", data);
  expect(await publisher.next()).toEqual({ phase: "renamed" });

  // Recovery defers on the write lock while the other process is paused.
  const during = await runRecovery(competing);
  publisher.resume();

  expect(await publisher.next()).toEqual({ phase: "installed", active: true, onDisk: true });
  expect(await publisher.closed).toEqual([0, null]);
  expect(during).toEqual({ phase: "deferred" });

  expect(await runRecovery(after)).toEqual({ phase: "recovered" });
  expect(db.prepare("SELECT id, version, active FROM extensions").all()).toEqual([{ id: "owner.echo", version: "1.0.0", active: 1 }]);
  expect(existsSync(join(data, "extensions/owner.echo/1.0.0/value.txt"))).toBe(true);
});

test("startup in another process preserves the live installer staging", async () => {
  const { root, data } = extensionFixture();
  const source = writePackage(join(root, "source"));
  const publisher = launch("stage", data, source.path);
  const other = launch("recover-gated", data);
  const paused = await publisher.next();
  expect(paused.phase).toBe("staging");
  expect(await runRecovery(other)).toEqual({ phase: "recovered" });
  const stagingSurvived = paused.path && existsSync(paused.path);
  publisher.resume();

  expect(stagingSurvived).toBe(true);
  expect(await publisher.next()).toEqual({ phase: "installed", active: true, onDisk: true });
  expect(await publisher.closed).toEqual([0, null]);
});

test("startup deletes staging and the lease after its process dies", async () => {
  const { root, data, db } = extensionFixture();
  const source = writePackage(join(root, "source"));
  const publisher = launch("stage", data, source.path);
  const recovery = launch("recover-gated", data);
  const paused = await publisher.next();
  expect(paused.phase).toBe("staging");
  expect(paused.path && existsSync(paused.path)).toBe(true);
  const registered = db.prepare("SELECT name FROM sqlite_schema WHERE name = 'extension_staging'").get()
    ? db.prepare("SELECT pid FROM extension_staging").all()
    : [];
  publisher.child.kill("SIGKILL");
  expect(await publisher.closed).toEqual([null, "SIGKILL"]);

  expect(await runRecovery(recovery)).toEqual({ phase: "recovered" });
  expect(readdirSync(data)).toEqual(["data.db"]);
  expect(registered).toEqual([{ pid: publisher.child.pid }]);
  expect(db.prepare("SELECT dir FROM extension_staging").all()).toEqual([]);
  expect(db.prepare("SELECT id FROM extensions").all()).toEqual([]);
});

function recoveryClock() {
  let time = 0;
  const timers = new Map<number, () => void>();
  const delays: number[] = [];
  return {
    delays,
    now: () => time,
    after(ms: number, callback: () => void) {
      delays.push(ms);
      const due = time + ms;
      timers.set(due, callback);
      return () => { timers.delete(due); };
    },
    advance(ms: number) {
      const end = time + ms;
      for (const [due, run] of timers) {
        if (due > end) break;
        time = due;
        timers.delete(due);
        run();
      }
      time = end;
    },
  };
}

async function activatingServer(db: import("better-sqlite3").Database, clock: ReturnType<typeof recoveryClock>) {
  const { vi } = await import("vitest");
  const storeModule = await import("./extension-store.ts");
  const { default: activate } = await import("../../../server.ts");
  const hooks: (() => Promise<void>)[] = [];
  const warnings: string[] = [];
  let handlers: Record<string, (input: unknown, context: unknown) => Promise<unknown>> = {};
  const capture = vi.spyOn(storeModule, "createExtensionStore");
  onTestFinished(async () => {
    capture.mockRestore();
    for (const dispose of hooks) await dispose();
  });
  const bb = {
    storage: { database: () => db, migrate: runPluginStorageMigrations, kv: {} },
    rpc: { register(_contract: unknown, methods: typeof handlers) { handlers = methods; } },
    hosts: { experimental_client: () => ({}) }, realtime: { publish() {} },
    log: { error() {}, warn(message: string) { warnings.push(message); } },
    agents: { configure() {}, registerTool() {} }, cli: { register() {} }, background: { service() {} },
    onDispose(hook: () => Promise<void>) { hooks.push(hook); },
  } as unknown as import("@get-bb/plugin-sdk").BbPluginApi;
  const signal = new AbortController().signal;
  return {
    start() { activate(bb, undefined, clock); },
    store: () => capture.mock.results[0].value as ReturnType<typeof storeModule.createExtensionStore>,
    warnings,
    rpc: (method: string, input: unknown, kind = "client") => handlers[method](input, {
      experimental_caller: { kind }, experimental_signal: signal,
    }),
  };
}

test("server activation survives a foreign BEGIN IMMEDIATE and starts calling after recovery", async () => {
  const { root, data, db, host } = extensionFixture(undefined, runPluginStorageMigrations);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 5000");
  const { createExtensionStore } = await import("./extension-store.ts");
  const seed = createExtensionStore({ db, dataDir: data, host });
  const signal = new AbortController().signal;
  const source = writePackage(join(root, "source"));
  await seed.install(source, signal);
  await seed.enable("owner.echo");
  await seed.shutdown();

  const lock = launch("hold-lock", data);
  expect(await lock.next()).toEqual({ phase: "locked" });

  // Use a zero-timeout fixture on the unfixed implementation to keep the red test short.
  db.pragma("busy_timeout = 0");
  const clock = recoveryClock();
  const server = await activatingServer(db, clock);
  expect(() => server.start()).not.toThrow();
  expect(clock.delays).toEqual([]);
  db.pragma("busy_timeout = 5000");
  const store = server.store();
  const value = join(data, "extensions/owner.echo/1.0.0/value.txt");
  unlinkSync(value);
  await expect(server.rpc("extension_list", {})).resolves.toMatchObject({
    recovery: { status: "pending" }, extensions: [{ id: "owner.echo", version: "1.0.0", state: "enabled" }],
  });
  writeFileSync(value, "abc");
  const busy = { code: "extension_failed", reason: "store_busy" };
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal)).rejects.toMatchObject(busy);
  await expect(store.install(source, signal)).rejects.toMatchObject(busy);
  await expect(store.enable("owner.echo")).rejects.toMatchObject(busy);
  await expect(store.update("owner.echo", source)).rejects.toMatchObject(busy);
  await expect(store.rollback("owner.echo")).rejects.toMatchObject(busy);
  await expect(store.remove("owner.echo")).rejects.toMatchObject(busy);
  expect(clock.delays).toEqual([250]);
  expect(db.pragma("busy_timeout", { simple: true })).toBe(5000);

  lock.resume();
  expect(await lock.next()).toEqual({ phase: "unlocked" });
  expect(await lock.closed).toEqual([0, null]);
  clock.advance(250);
  await expect(server.rpc("extension_list", {})).resolves.toMatchObject({ recovery: { status: "ready" } });
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
});

test("recovery reaches a bounded deadline and only an owner retry restarts it", async () => {
  const { data, db } = extensionFixture(undefined, runPluginStorageMigrations);
  db.pragma("journal_mode = WAL");
  db.pragma("busy_timeout = 0");
  const lock = launch("hold-lock", data);
  expect(await lock.next()).toEqual({ phase: "locked" });
  const clock = recoveryClock();
  const server = await activatingServer(db, clock);
  expect(() => server.start()).not.toThrow();
  await Promise.resolve();
  clock.advance(60_000);
  expect(clock.delays.slice(0, 6)).toEqual([250, 500, 1000, 2000, 4000, 4000]);
  expect(clock.delays.reduce((sum, ms) => sum + ms, 0)).toBe(60_000);
  const failed = { status: "failed", reason: "busy_timeout" };
  await expect(server.rpc("extension_list", {})).resolves.toEqual({ recovery: failed, extensions: [] });
  await expect(server.rpc("extension_journal", { id: "owner.echo" })).resolves.toEqual({ recovery: failed, lines: [] });
  expect(server.warnings).toEqual(["Commander extension storage recovery failed: busy_timeout"]);
  await expect(server.rpc("extension_retry_recovery", {}, "agent")).rejects.toMatchObject({ code: "forbidden" });

  lock.resume();
  expect(await lock.next()).toEqual({ phase: "unlocked" });
  expect(await lock.closed).toEqual([0, null]);
  clock.advance(60_000);
  await expect(server.rpc("extension_list", {})).resolves.toEqual({ recovery: failed, extensions: [] });
  await expect(server.rpc("extension_retry_recovery", {})).resolves.toEqual({ recovery: { status: "pending" } });
  await expect(server.rpc("extension_list", {})).resolves.toEqual({ recovery: { status: "ready" }, extensions: [] });
  await expect(server.rpc("extension_retry_recovery", {})).resolves.toEqual({ recovery: { status: "ready" } });
});

test("cross-process recovery removes expired inspection staging and preserves a live token", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await import("./extension-store.ts");
  const source = writePackage(join(root, "source"));
  let now = Date.now() - 900_000;
  const store = createExtensionStore({ db, dataDir: data, host, now: () => now });
  const signal = new AbortController().signal;
  const expired = await store.inspect(source, signal);
  expect(expired.status).toBe("ready");
  const stages = () => readdirSync(data).filter((name) => name.startsWith(".extensions-stage-"));
  const stale = stages()[0];
  now = Date.now() - 450_000;
  const live = await store.inspect(source, signal);
  if (live.status !== "ready") throw new Error("Expected live stage");
  const active = stages().find((name) => name !== stale);
  expect(stages()).toHaveLength(2);

  const recovery = launch("recover", data);
  expect(await recovery.next()).toEqual({ phase: "recovered" });
  expect(await recovery.closed).toEqual([0, null]);
  expect(stages()).toEqual([active]);
  await expect(store.install({ token: live.token }, signal)).resolves.toMatchObject({ id: "owner.echo" });
  await store.shutdown();
});
