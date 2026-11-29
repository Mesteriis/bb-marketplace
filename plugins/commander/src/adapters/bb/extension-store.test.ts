import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { extensionFixture, writePackage } from "./testing/extension-package.ts";

const load = () => import("./extension-store.ts");
const signal = new AbortController().signal;

test("records the installed files and blocks calls after a package changes", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const installed = await store.install(writePackage(join(root, "source")), signal);
  expect(installed).toMatchObject({
    id: "owner.echo", version: "1.0.0", state: "disabled", active: true,
    dir: join(data, "extensions/owner.echo/1.0.0"),
  });
  expect(db.prepare("SELECT path, sha256 FROM extension_files WHERE path = 'value.txt'").get()).toEqual({
    path: "value.txt", sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  });
  expect(store.verify("owner.echo")).toBe("ok");
  await store.enable("owner.echo");
  writeFileSync(join(installed.dir, "value.txt"), "changed");
  expect(store.verify("owner.echo")).toBe("modified");
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal))
    .rejects.toMatchObject({ code: "extension_failed", reason: "modified" });
  await store.confirmModified("owner.echo");
  expect(store.verify("owner.echo")).toBe("ok");
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal))
    .rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
  await store.enable("owner.echo");
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
});

test("duplicates of extension id or provider kind leave the existing package intact", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const installed = await store.install(writePackage(join(root, "first"), "1.0.0", "owner.echo", "fixture"), signal);
  await expect(store.install(writePackage(join(root, "duplicate-id"), "2.0.0"), signal)).rejects.toThrow(/owner.echo/);
  await expect(store.install(writePackage(join(root, "duplicate-kind"), "1.0.0", "owner.other", "fixture"), signal)).rejects.toThrow(/fixture/);
  expect(store.list().map(({ id, version }) => [id, version])).toEqual([["owner.echo", "1.0.0"]]);
  expect(readFileSync(join(installed.dir, "value.txt"), "utf8")).toBe("abc");
});

test("an open viewer pins its version across update until release, then rollback restores it", async () => {
  const { root, data, db, host } = extensionFixture(25);
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  await store.install(writePackage(join(root, "first")), signal);
  await store.enable("owner.echo");
  const viewer = store.acquire("owner.echo");
  await expect(viewer.call("viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
  await store.update("owner.echo", writePackage(join(root, "next"), "2.0.0"), signal);
  expect(store.active("owner.echo")?.version).toBe("2.0.0");
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
  expect(host.state("owner.echo", "2.0.0")).toBe("ready");
  await new Promise((resolve) => setTimeout(resolve, 75));
  expect(host.state("owner.echo", "1.0.0")).toBe("ready");
  await expect(viewer.call("viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
  await viewer.release();
  expect(host.state("owner.echo", "1.0.0")).toBe("stopped");
  await store.rollback("owner.echo");
  expect(store.active("owner.echo")?.version).toBe("1.0.0");
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
});

test("removing a package invalidates old viewers even after the same version is reinstalled", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const source = writePackage(join(root, "source"));
  await store.install(source, signal);
  await store.enable("owner.echo");
  const old = store.acquire("owner.echo");
  await expect(old.call("viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
  await store.remove("owner.echo");
  expect(store.list()).toEqual([]);
  expect(host.state("owner.echo", "1.0.0")).toBe("stopped");
  await store.install(source, signal);
  await store.enable("owner.echo");
  await expect(old.call("viewer.close", { docId: "doc" }, signal))
    .rejects.toMatchObject({ code: "extension_failed", reason: "disabled" });
  await old.release();
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
});

test("rollback keeps the target callable when its last viewer releases concurrently", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  await store.install(writePackage(join(root, "first")), signal);
  await store.enable("owner.echo");
  const old = store.acquire("owner.echo");
  await expect(old.call("viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
  await store.update("owner.echo", writePackage(join(root, "next"), "2.0.0"), signal);

  const rollingBack = store.rollback("owner.echo");
  await Promise.resolve();
  await Promise.all([rollingBack, old.release()]);
  expect(store.active("owner.echo")?.version).toBe("1.0.0");
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
});

test("the manager reports incompatibility discovered during the handshake", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const source = writePackage(join(root, "source"));
  writeFileSync(join(source.path, "s36-echo.mjs"), readFileSync("tests/fixtures/extensions/api-2.mjs"));
  await store.install(source, signal);
  await store.enable("owner.echo");
  await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal))
    .rejects.toMatchObject({ code: "extension_failed", reason: "incompatible" });
  expect(store.active("owner.echo")?.state).toBe("incompatible");
});
