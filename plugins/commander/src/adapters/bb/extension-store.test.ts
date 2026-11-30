import { existsSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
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
  const review = store.list()[0].modified;
  if (review?.status !== "differences") throw new Error("Expected a complete report");
  await store.confirmModified("owner.echo", review.reviewDigest);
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

test("startup removes an uncommitted promotion and keeps the previous version active", async () => {
  const { root, data, db, host } = extensionFixture();
  const { mkdirSync, renameSync, readdirSync } = await import("node:fs");
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  await store.install(writePackage(join(root, "first")), signal);
  const source = writePackage(join(root, "next"), "2.0.0");
  const staging = join(data, ".extensions-stage-interrupted");
  mkdirSync(staging);
  writeFileSync(join(staging, "residue"), "interrupted");
  // Inject the crash image at the publication boundary: rename survived, SQLite rolled back.
  renameSync(writePackage(join(root, "crashed"), "2.0.0").path, join(data, "extensions/owner.echo/2.0.0"));
  await store.shutdown();
  const recovered = createExtensionStore({ db, dataDir: data, host });
  await Promise.resolve();
  expect(readdirSync(data).sort()).toEqual(["data.db", "extensions"]);
  expect(readdirSync(join(data, "extensions/owner.echo"))).toEqual(["1.0.0"]);
  expect(recovered.active("owner.echo")?.version).toBe("1.0.0");
  await expect(recovered.update("owner.echo", source, signal)).resolves.toMatchObject({ version: "2.0.0", active: true });
});

test("a hundred calls hash once at spawn and catch a same-size edit", async () => {
  const { root, data, db, host } = extensionFixture();
  const installer = await import("./extension-install.ts");
  const { vi } = await import("vitest");
  const { utimesSync } = await import("node:fs");
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const installed = await store.install(writePackage(join(root, "source")), signal);
  await store.enable("owner.echo");
  const audit = vi.spyOn(installer, "auditExtensionFiles");
  try {
    for (let i = 0; i < 100; i++) {
      await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal)).resolves.toEqual({});
    }
    expect(audit).toHaveBeenCalledTimes(1);
    const file = join(installed.dir, "value.txt");
    writeFileSync(file, "def");
    utimesSync(file, 1_600_000_000, 1_600_000_000);
    await expect(store.call("owner.echo", "viewer.close", { docId: "doc" }, signal))
      .rejects.toMatchObject({ code: "extension_failed", reason: "modified" });
    expect(audit).toHaveBeenCalledTimes(2);
  } finally { audit.mockRestore(); }
});

test("list reports a same-size edit before any call or explicit verification", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const installed = await store.install(writePackage(join(root, "source")), signal);
  await store.enable("owner.echo");
  writeFileSync(join(installed.dir, "value.txt"), "def");
  expect(store.list()).toMatchObject([{ id: "owner.echo", state: "modified" }]);
});

test("activation during a live installation leaves its staging directory alone", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const installer = await import("./extension-install.ts");
  const { vi } = await import("vitest");
  const current = createExtensionStore({ db, dataDir: data, host });
  const original = installer.stageExtensionPackage;
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const spy = vi.spyOn(installer, "stageExtensionPackage").mockImplementationOnce(async (...args) => {
    entered.resolve();
    await resume.promise;
    return original(...args);
  });
  const pending = current.install(writePackage(join(root, "source")), signal);
  try {
    await entered.promise;
    createExtensionStore({ db, dataDir: data, host });
  } finally {
    resume.resolve();
    spy.mockRestore();
  }
  await expect(pending).resolves.toMatchObject({ id: "owner.echo", version: "1.0.0" });
});

test("startup restores a quarantined removal when its SQLite rows survived", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { mkdirSync, renameSync, readdirSync } = await import("node:fs");
  const store = createExtensionStore({ db, dataDir: data, host });
  await store.install(writePackage(join(root, "source")), signal);
  const quarantine = join(data, ".extensions-remove-interrupted");
  mkdirSync(quarantine);
  writeFileSync(join(quarantine, "id"), "owner.echo");
  renameSync(join(data, "extensions/owner.echo"), join(quarantine, "package"));
  await store.shutdown();
  const recovered = createExtensionStore({ db, dataDir: data, host });
  await Promise.resolve();
  expect(recovered.verify("owner.echo")).toBe("ok");
  expect(readdirSync(data).sort()).toEqual(["data.db", "extensions"]);
});

test("inspect token expires at ten minutes and its stage is removed", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  let time = 1_800_000_000_000;
  const store = createExtensionStore({ db, dataDir: data, host, now: () => time });
  const staged = await store.inspect(writePackage(join(root, "source")), signal);
  expect(staged.status).toBe("ready");
  if (staged.status !== "ready") throw new Error("Expected ready stage");
  time = 1_800_000_600_000;
  await expect(store.install({ token: staged.token }, signal)).rejects.toMatchObject({ code: "not_found" });
  expect(readdirSync(data).filter((name) => name.startsWith(".extensions-stage-"))).toEqual([]);
  expect(store.list()).toEqual([]);
});

test("token publication rejects a changed stage and removes it", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const staged = await store.inspect(writePackage(join(root, "source")), signal);
  if (staged.status !== "ready") throw new Error("Expected ready stage");
  const stage = readdirSync(data).find((name) => name.startsWith(".extensions-stage-"))!;
  writeFileSync(join(data, stage, "package", "value.txt"), "tampered");
  await expect(store.install({ token: staged.token }, signal)).rejects.toMatchObject({ code: "extension_failed", reason: "modified" });
  expect(store.list()).toEqual([]);
  expect(existsSync(join(data, stage))).toBe(false);
  expect(existsSync(join(data, "extensions"))).toBe(false);
});

test("token publishes the inspected copy once even after the source disappears", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const source = writePackage(join(root, "source"));
  const staged = await store.inspect(source, signal);
  if (staged.status !== "ready") throw new Error("Expected ready stage");
  rmSync(source.path, { recursive: true });
  const installed = await store.install({ token: staged.token }, signal);
  expect(installed.version).toBe("1.0.0");
  expect(JSON.stringify(installed).includes(staged.token)).toBe(false);
  await expect(store.install({ token: staged.token }, signal)).rejects.toMatchObject({ code: "not_found" });
});

test("update refuses a token for a different extension id", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  await store.install(writePackage(join(root, "first")), signal);
  const staged = await store.inspect(writePackage(join(root, "foreign"), "2.0.0", "owner.other"), signal);
  if (staged.status !== "ready") throw new Error("Expected ready stage");
  await expect(store.update("owner.echo", { token: staged.token }, signal)).rejects.toMatchObject({ code: "invalid_name" });
  expect(store.active("owner.echo")?.version).toBe("1.0.0");
});

test("modified stores added, removed and changed file digests and list reads the saved report", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { extensionRpcSchemas } = await import("../../core/wire/rpc.ts");
  const store = createExtensionStore({ db, dataDir: data, host });
  const source = writePackage(join(root, "source"));
  writeFileSync(join(source.path, "removed.txt"), "abc");
  const installed = await store.install(source, signal);
  writeFileSync(join(installed.dir, "added.txt"), "abc");
  unlinkSync(join(installed.dir, "removed.txt"));
  writeFileSync(join(installed.dir, "value.txt"), "");
  expect(store.verify("owner.echo")).toBe("modified");
  const { extensions } = extensionRpcSchemas.extension_list.output.parse({ extensions: store.list(), recovery: { status: "ready" } });
  expect(extensions[0].modified).toEqual({
    status: "differences", reviewDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
    files: [
      { path: "added.txt", kind: "added", actual: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
      { path: "removed.txt", kind: "removed", expected: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" },
      { path: "value.txt", kind: "changed", expected: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", actual: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" },
    ],
    remaining: 0,
  });
});

test("modified limits the file list to 20 paths and counts the other five", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const installed = await store.install(writePackage(join(root, "source")), signal);
  for (let n = 10; n < 35; n++) writeFileSync(join(installed.dir, `file-${n}.txt`), "");
  expect(store.verify("owner.echo")).toBe("modified");
  const modified = store.active("owner.echo")?.modified;
  expect(modified?.files).toHaveLength(20);
  expect(modified?.files[0]).toMatchObject({ path: "file-10.txt", kind: "added" });
  expect(modified?.files[19]).toMatchObject({ path: "file-29.txt", kind: "added" });
  expect(modified?.remaining).toBe(5);
});

test("reload schedules cleanup of an unclaimed token even without any subsequent request", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { vi } = await import("vitest");
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  let store = createExtensionStore({ db, dataDir: data, host });
  try {
    const result = await store.inspect(writePackage(join(root, "source")), signal);
    expect(result.status).toBe("ready");
    await store.shutdown();
    store = createExtensionStore({ db, dataDir: data, host });
    await Promise.resolve();
    const stages = () => readdirSync(data).filter((name) => name.startsWith(".extensions-stage-"));
    await vi.advanceTimersByTimeAsync(599_999);
    expect(stages()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(stages()).toEqual([]);
  } finally {
    await store.shutdown();
    vi.useRealTimers();
  }
});


test.skipIf(process.platform === "win32")("integrity reports an outside symlink by its package path and hashes only link text", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const installed = await store.install(writePackage(join(root, "source")), signal);
  writeFileSync(join(root, "abc"), "");
  const link = join(installed.dir, "link.txt");
  symlinkSync("../../../../abc", link);
  expect(store.verify("owner.echo")).toBe("modified");
  expect(store.active("owner.echo")?.modified).toEqual({
    status: "differences", reviewDigest: expect.stringMatching(/^[0-9a-f]{64}$/),
    files: [{ path: "link.txt", kind: "added", actual: "310b4c2b4e98add0a843146649e151e0d07ef9c75de5cc529b41582bc22dc005" }],
    remaining: 0,
  });
});

test("confirmation refuses a stale digest even when only the 25th difference changes", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { extensionRpcSchemas } = await import("../../core/wire/rpc.ts");
  const { createExtensionRpc, createExtensionRpcHandlers } = await import("./extension-rpc.ts");
  const store = createExtensionStore({ db, dataDir: data, host });
  const owner = { experimental_caller: { kind: "client" }, experimental_signal: signal } as const;
  const rpc = createExtensionRpcHandlers(createExtensionRpc(store, host));
  const installed = await store.install(writePackage(join(root, "source")), signal);
  for (let n = 10; n < 35; n++) writeFileSync(join(installed.dir, `file-${n}.txt`), "");
  const shown = () => extensionRpcSchemas.extension_list.output.parse({
    extensions: store.list(), recovery: { status: "ready" },
  }).extensions[0].modified;
  const first = shown();
  expect(first).toMatchObject({ status: "differences", reviewDigest: expect.stringMatching(/^[0-9a-f]{64}$/), remaining: 5 });
  if (first?.status !== "differences") throw new Error("Expected a complete report");
  writeFileSync(join(installed.dir, "file-34.txt"), "abc");
  await expect(rpc.extension_confirm_modified({ id: "owner.echo", reviewDigest: first.reviewDigest }, owner))
    .rejects.toMatchObject({ code: "invalid", message: expect.stringContaining('"reason":"modified"') });
  const second = store.active("owner.echo")?.modified;
  expect(second).toMatchObject({ status: "differences", remaining: 5 });
  if (second?.status !== "differences") throw new Error("Expected a new report");
  expect(second.files).toHaveLength(20);
  expect(second.files[19]).toMatchObject({ path: "file-29.txt", kind: "added" });
  expect(second.reviewDigest === first.reviewDigest).toBe(false);
  expect(store.verify("owner.echo")).toBe("modified");
  await expect(rpc.extension_confirm_modified({ id: "owner.echo", reviewDigest: second.reviewDigest }, owner))
    .resolves.toMatchObject({ state: "disabled" });
  expect(store.verify("owner.echo")).toBe("ok");
});

test.skipIf(process.platform === "win32")("list distinguishes differences, failed scans, and a restored package", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const installer = await import("./extension-install.ts");
  const { vi } = await import("vitest");
  const store = createExtensionStore({ db, dataDir: data, host });
  const installed = await store.install(writePackage(join(root, "source")), signal);
  const value = join(installed.dir, "value.txt");
  const unsafe = join(installed.dir, "bad:name");
  const audit = vi.spyOn(installer, "auditExtensionFiles");
  try {
    writeFileSync(value, "");
    const changed = store.list()[0].modified;
    expect(changed).toMatchObject({ status: "differences", remaining: 0 });
    if (changed?.status !== "differences") throw new Error("Expected a complete report");
    expect(store.list()[0].modified?.status).toBe("differences");
    expect(audit).toHaveBeenCalledTimes(1);
    writeFileSync(unsafe, "");
    expect(store.list()[0].modified).toEqual({ status: "incomplete", reason: "unsafe_package", files: [], remaining: 0 });
    await expect(store.confirmModified("owner.echo", changed.reviewDigest))
      .rejects.toMatchObject({ code: "extension_failed", reason: "modified" });
    unlinkSync(unsafe);
    writeFileSync(value, "abc");
    const restored = store.list()[0];
    expect(restored).toMatchObject({
      state: "modified", modified: { status: "matches_after_change", files: [], remaining: 0 },
    });
    if (restored.modified?.status !== "matches_after_change") throw new Error("Expected restored package report");
    await expect(store.confirmModified("owner.echo", restored.modified.reviewDigest)).resolves.toMatchObject({ state: "disabled" });
  } finally { audit.mockRestore(); }
});

test("a fifth inspection evicts the oldest token and removes its staging directory", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const source = writePackage(join(root, "source"));
  const stages = () => readdirSync(data).filter((name) => name.startsWith(".extensions-stage-"));
  const first = await store.inspect(source, signal);
  if (first.status !== "ready") throw new Error("Expected initial stage");
  const oldest = stages()[0];
  for (let n = 0; n < 4; n++) expect((await store.inspect(source, signal)).status).toBe("ready");
  expect(stages()).toHaveLength(4);
  expect(existsSync(join(data, oldest))).toBe(false);
  await expect(store.install({ token: first.token }, signal)).rejects.toMatchObject({ code: "not_found" });
});

test("an enable completes while inspection is still staging its source", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const installer = await import("./extension-install.ts");
  const { vi } = await import("vitest");
  const store = createExtensionStore({ db, dataDir: data, host });
  await store.install(writePackage(join(root, "installed")), signal);
  const original = installer.stageExtensionPackage;
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const stage = vi.spyOn(installer, "stageExtensionPackage").mockImplementation(async (...args) => {
    entered.resolve();
    await release.promise;
    return original(...args);
  });
  const pending = store.inspect(writePackage(join(root, "preview"), "2.0.0"), signal);
  try {
    await entered.promise;
    const enabled = store.enable("owner.echo");
    const marker = new Promise<string>((resolve) => setImmediate(() => resolve("still waiting")));
    await expect(Promise.race([enabled, marker])).resolves.toMatchObject({ state: "enabled" });
  } finally {
    release.resolve();
    await pending;
    await store.shutdown();
    stage.mockRestore();
  }
});

async function gateInspectionStaging() {
  const installer = await import("./extension-install.ts");
  const { vi } = await import("vitest");
  const original = installer.stageExtensionPackage;
  const entered = Array.from({ length: 5 }, () => Promise.withResolvers<void>());
  const release = Array.from({ length: 5 }, () => Promise.withResolvers<void>());
  let count = 0;
  const spy = vi.spyOn(installer, "stageExtensionPackage").mockImplementation(async (...args) => {
    const index = count++;
    const stageSignal = args[2];
    const interrupted = Promise.withResolvers<void>();
    const onAbort = () => interrupted.reject(stageSignal.reason);
    stageSignal.addEventListener("abort", onAbort, { once: true });
    try {
      entered[index].resolve();
      await Promise.race([release[index].promise, interrupted.promise]);
      return await original(...args);
    } finally {
      stageSignal.removeEventListener("abort", onAbort);
    }
  });
  return {
    entered: (index: number) => entered[index].promise,
    release: (index: number) => release[index].resolve(),
    restore: () => {
      release.forEach((gate) => gate.resolve());
      spy.mockRestore();
    },
  };
}

test("four in-flight inspections reserve staging and the fifth can retry after one is ready", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const { extensionRpcSchemas } = await import("../../core/wire/rpc.ts");
  const store = createExtensionStore({ db, dataDir: data, host });
  const source = writePackage(join(root, "source"));
  const barrier = await gateInspectionStaging();
  const stages = () => readdirSync(data).filter((name) => name.startsWith(".extensions-stage-"));
  const pending = Array.from({ length: 5 }, () => store.inspect(source, signal));
  try {
    await barrier.entered(3);
    expect(stages()).toHaveLength(4);
    const fifth = await pending[4];
    expect(extensionRpcSchemas.extension_inspect.output.parse(fifth)).toEqual({
      status: "refused",
      refusal: {
        code: "limit_exceeded", reason: "too_many_extension_inspections", retryable: true,
        message: "Уже готовятся четыре проверки расширений. Повторите после завершения одной из них.",
      },
    });
    barrier.release(0);
    const first = await pending[0];
    if (first.status !== "ready") throw new Error("Expected ready stage");

    const retry = store.inspect(source, signal);
    pending.push(retry);
    await barrier.entered(4);
    expect(stages()).toHaveLength(4);
    await expect(store.install({ token: first.token }, signal)).rejects.toMatchObject({ code: "not_found" });
    barrier.release(4);
    await expect(retry).resolves.toMatchObject({ status: "ready" });
  } finally {
    barrier.restore();
    await Promise.allSettled(pending);
    await store.shutdown();
  }
});

test("aborting a gated inspection releases its reservation and staging", async () => {
  const { root, data, db, host } = extensionFixture();
  const { createExtensionStore } = await load();
  const store = createExtensionStore({ db, dataDir: data, host });
  const source = writePackage(join(root, "source"));
  const controller = new AbortController();
  const barrier = await gateInspectionStaging();
  const stages = () => readdirSync(data).filter((name) => name.startsWith(".extensions-stage-"));
  const pending = [store.inspect(source, controller.signal), ...Array.from({ length: 3 }, () => store.inspect(source, signal))];
  try {
    await barrier.entered(3);
    const overflow = store.inspect(source, signal);
    pending.push(overflow);
    const nextTurn = new Promise<string>((resolve) => setImmediate(() => resolve("staging started")));
    await expect(Promise.race([overflow, nextTurn])).resolves.toMatchObject({ status: "refused" });
    expect(stages()).toHaveLength(4);

    const cancelled = expect(pending[0]).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await cancelled;
    expect(stages()).toHaveLength(3);
    expect(db.prepare("SELECT COUNT(*) AS count FROM extension_staging").get()).toEqual({ count: 3 });

    const retry = store.inspect(source, signal);
    pending.push(retry);
    await barrier.entered(4);
    expect(stages()).toHaveLength(4);
    barrier.release(4);
    await expect(retry).resolves.toMatchObject({ status: "ready" });
  } finally {
    barrier.restore();
    await Promise.allSettled(pending);
    await store.shutdown();
  }
});
