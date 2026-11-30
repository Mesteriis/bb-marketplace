import { startFakeTlsServer } from "../src/adapters/bb/testing/fake-tls-server.ts";
import { rm } from "node:fs/promises";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { bundleFixture, manifest } from "../extensions/sdk/tests/package.ts";
import {
  createExtensionHost, DEFAULT_HOST_LIMITS, extensionClock, spawnExtensionProcess, type ExtensionRef,
} from "../src/adapters/bb/extension-host.ts";

const launch = vi.fn(spawnExtensionProcess);
const host = createExtensionHost({
  spawn: launch, nodePath: process.execPath, clock: extensionClock,
  limits: DEFAULT_HOST_LIMITS,
});
let ref: ExtensionRef;
let noisy: ExtensionRef;
beforeAll(async () => {
  ref = { id: manifest.id, version: manifest.version, manifest, dir: await bundleFixture() };
  noisy = { ...ref, id: "test.noisy", dir: await bundleFixture("noisy-fixture") };
});
afterAll(async () => {
  await host.shutdown();
  for (const pkg of [ref, noisy]) if (pkg) await rm(pkg.dir, { recursive: true, force: true });
});

const signal = () => new AbortController().signal;
const serve = {
  fileHandle: "test-file",
  read({ offset, length }: { offset: string; length: number }) {
    return Buffer.from("abcdef").subarray(Number(offset), Number(offset) + length);
  },
};
const journal = () => host.journal(ref.id).filter((line) => line.source === "stderr").map((line) => line.text).join("\n");
const stdout = () => host.journal(ref.id).filter((line) => line.source === "stdout").map((line) => line.text).join("");
function open(name: string, abort = signal(), viewerId = "demo", pkg = ref) {
  return host.call(pkg, "viewer.open", {
    viewerId, file: { fileHandle: "test-file", name, size: "6", endpoint: "host:test" },
  }, abort, { serve });
}

it("handshakes with S35 and serves open, subsequent windows and close", async () => {
  const doc = await open("ready") as { docId: string };
  expect(doc).toEqual({ docId: expect.any(String), total: 2, blocks: [{ kind: "message", tone: "info", text: "bc" }] });
  const { docId } = doc;
  const window = () => host.call(ref, "viewer.window", { docId, from: 1, count: 1 }, signal(), { serve });
  await expect(window()).resolves.toEqual({ docId, total: 2, blocks: [{ kind: "message", tone: "info", text: "de" }] });
  await expect(host.call(ref, "viewer.close", { docId }, signal())).resolves.toEqual({});
  await expect(window()).rejects.toMatchObject({ code: "not_found" });
});

it("keeps S35 ready when a dependency logs before defineExtension", async () => {
  await open("logs", signal(), "demo", noisy);
  await vi.waitFor(() => expect(host.journal(noisy.id)).toContainEqual({
    version: "1.0.0", source: "stdout", text: expect.stringContaining("fixture import stdout"),
  }));
  expect(host.state(noisy.id, noisy.version)).toBe("ready");
});

it.each([
  ["logs", "fixture open logs"],
  ["raw", "fixture raw stdout"],
  ["child", "fixture child stdout"],
])("keeps S35 ready and marks stdout for %s / %s", async (name, message) => {
  await open(name);
  await vi.waitFor(() => expect(host.journal(ref.id).filter((line) => line.source === "stdout")
    .map((line) => line.text).join("")).toContain(message));
  expect(host.state(ref.id, ref.version)).toBe("ready");
});

it.skipIf(process.platform !== "darwin")("relocates fd 3 and keeps it closed in descendants using inherit", async () => {
  await expect(open("fd-inheritance")).resolves.toMatchObject({ total: 2 });
  await vi.waitFor(() => {
    expect(stdout()).toContain("protocol moved off fd 3");
    expect(stdout()).toContain("fd-not-inherited");
  });
  expect(host.state(ref.id, ref.version)).toBe("ready");
});

it("marks an incompatible SDK hello without respawning the process", async () => {
  const dir = await bundleFixture("fixture", 2);
  const pkg = { ...ref, id: "test.sdk-future", dir };
  try {
    for (let i = 0; i < 3; i++) {
      await expect(open("ready", signal(), "demo", pkg)).rejects.toMatchObject({
        code: "extension_failed", reason: "incompatible",
      });
    }
    expect(host.state(pkg.id, pkg.version)).toBe("incompatible");
    expect(launch.mock.calls.filter(([, , options]) => options.cwd === dir)).toHaveLength(1);
    expect(host.journal(pkg.id).filter(({ source }) => source === "host")).toEqual([
      { source: "host", version: "1.0.0", text: "incompatible" },
    ]);
  } finally {
    await host.drain(pkg.id, pkg.version);
    await rm(dir, { recursive: true, force: true });
  }
});

it("evicts the oldest of 65 open documents and keeps the newest", async () => {
  const ids: string[] = [];
  for (let i = 0; i < 65; i++) {
    const doc = await open("eviction", signal(), "quiet") as { docId: string };
    ids.push(doc.docId);
  }
  const window = (docId: string) => host.call(ref, "viewer.window", { docId, from: 0, count: 1 }, signal(), { serve });
  await expect(window(ids[0])).rejects.toMatchObject({ code: "not_found" });
  await expect(window(ids[64])).resolves.toEqual({ docId: ids[64], total: 0, blocks: [] });
});

it("finishes a successful request without sending a cancellation signal", async () => {
  await open("finish");
  await open("after finish");
  await vi.waitFor(() => expect(stdout()).toContain("fixture stdout after finish"));
  expect(stdout()).not.toContain("fixture spurious abort");
});

it("returns an error from open and keeps the extension ready for another call", async () => {
  await expect(open("broken")).rejects.toMatchObject({ code: "internal" });
  expect(journal()).not.toContain("private fixture error");
  await expect(open("ready")).resolves.toMatchObject({ total: 2 });
});

it("passes host cancellation to the viewer as AbortSignal", async () => {
  const stop = new AbortController();
  const outcome = open("wait", stop.signal).catch((error: unknown) => error);
  // The uniquely marked request must reach the fixture before the host cancels it.
  await vi.waitFor(() => expect(stdout()).toContain("fixture waiting"));
  stop.abort();
  expect(await outcome).toMatchObject({ code: "cancelled" });
  await vi.waitFor(() => expect(stdout()).toContain("fixture aborted"));
  await expect(open("ready")).resolves.toMatchObject({ total: 2 });
});

it("reads a profile secret only through the request's reverse host grant", async () => {
  await expect(host.call(ref, "provider.probe", {
    provider: { kind: "demo", profileHandle: "profile", config: { useSecret: true } },
  }, signal(), { serve: { secret: () => Uint8Array.of(42) } })).resolves.toEqual({
    capabilities: { list: "yes", stat: "yes", read: "yes", seek: "yes", probe: "yes" },
  });
});

it("transmits a block title and the line total on open and window", async () => {
  const doc = await open("lines") as { docId: string };
  expect(doc).toEqual({ docId: doc.docId, total: 2, totalLines: 3,
    blocks: [{ kind: "text", title: "Source", firstLine: 1, lines: ["one", "two"] }] });
  try {
    await expect(host.call(ref, "viewer.window", { docId: doc.docId, from: 1, count: 500 }, signal(), { serve }))
      .resolves.toEqual({ docId: doc.docId, total: 2, totalLines: 3,
        blocks: [{ kind: "text", title: "Source", firstLine: 3, lines: ["three"] }] });
  } finally { await host.call(ref, "viewer.close", { docId: doc.docId }, signal()); }
});

it("attests a live TLS socket on each SDK provider request", async () => {
  const server = await startFakeTlsServer("https");
  const seen: string[] = [];
  try {
    for (const profileHandle of ["one", "two"]) {
      await expect(host.call(ref, "provider.probe", { provider: {
        kind: "demo", profileHandle, config: { tlsPort: server.port },
      } }, signal(), { serve: { tls(evidence) {
        expect(evidence.tlsLeafSha256 === server.pin).toBe(true);
        expect(evidence.tlsAuthorized).toBe(false);
        seen.push(evidence.profileHandle);
      } } })).resolves.toMatchObject({ capabilities: { probe: "yes" } });
    }
    expect(seen).toEqual(["one", "two"]);
  } finally { await server.close(); }
});
