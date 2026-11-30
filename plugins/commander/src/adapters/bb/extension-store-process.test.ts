import { fork } from "node:child_process";
import { on, once } from "node:events";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, onTestFinished, test } from "vitest";
import { extensionFixture, writePackage } from "./testing/extension-package.ts";

const fixture = fileURLToPath(new URL("./testing/extension-store-child.ts", import.meta.url));

function launch(mode: "publish" | "stage" | "recover", data: string, source = "") {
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

test("another process cannot sweep between rename and INSERT", async () => {
  const { root, data, db } = extensionFixture();
  const source = writePackage(join(root, "source"));
  const publisher = launch("publish", data, source.path);
  expect(await publisher.next()).toEqual({ phase: "renamed" });

  // A zero-timeout connection gives a deterministic observation of the write lock.
  const competing = launch("recover", data);
  const during = await competing.next();
  await competing.closed;
  publisher.resume();

  expect(await publisher.next()).toEqual({ phase: "installed", active: true, onDisk: true });
  expect(await publisher.closed).toEqual([0, null]);
  expect(during).toEqual({ phase: "error", code: "SQLITE_BUSY" });

  const after = launch("recover", data);
  expect(await after.next()).toEqual({ phase: "recovered" });
  expect(await after.closed).toEqual([0, null]);
  expect(db.prepare("SELECT id, version, active FROM extensions").all()).toEqual([{ id: "owner.echo", version: "1.0.0", active: 1 }]);
  expect(existsSync(join(data, "extensions/owner.echo/1.0.0/value.txt"))).toBe(true);
});

test("startup in another process preserves the live installer staging", async () => {
  const { root, data } = extensionFixture();
  const source = writePackage(join(root, "source"));
  const publisher = launch("stage", data, source.path);
  const paused = await publisher.next();
  expect(paused.phase).toBe("staging");
  const other = launch("recover", data);
  expect(await other.next()).toEqual({ phase: "recovered" });
  expect(await other.closed).toEqual([0, null]);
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
  const paused = await publisher.next();
  expect(paused.phase).toBe("staging");
  expect(paused.path && existsSync(paused.path)).toBe(true);
  const registered = db.prepare("SELECT name FROM sqlite_schema WHERE name = 'extension_staging'").get()
    ? db.prepare("SELECT pid FROM extension_staging").all()
    : [];
  publisher.child.kill("SIGKILL");
  expect(await publisher.closed).toEqual([null, "SIGKILL"]);

  const recovery = launch("recover", data);
  expect(await recovery.next()).toEqual({ phase: "recovered" });
  expect(await recovery.closed).toEqual([0, null]);
  expect(readdirSync(data)).toEqual(["data.db"]);
  expect(registered).toEqual([{ pid: publisher.child.pid }]);
  expect(db.prepare("SELECT dir FROM extension_staging").all()).toEqual([]);
  expect(db.prepare("SELECT id FROM extensions").all()).toEqual([]);
});
