import type { BbPluginApi, PluginAgentToolContext, PluginKvStorage } from "@get-bb/plugin-sdk";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { registerAgentTools } from "../src/adapters/bb/agent-tools.ts";
import { createAgentGrants } from "../src/adapters/bb/agent-grants.ts";
import { createExtensionHost, DEFAULT_HOST_LIMITS, extensionClock, spawnExtensionProcess } from "../src/adapters/bb/extension-host.ts";
import { createExtensionStore } from "../src/adapters/bb/extension-store.ts";
import { createOperations, createRpcHandlers } from "../src/adapters/bb/rpc-handlers.ts";
import { extensionFixture, writePackage } from "../src/adapters/bb/testing/extension-package.ts";
import { parsePosix } from "../src/core/path.ts";
import { FakeProvider } from "../src/core/testing/fake-provider.ts";

const ref = { endpoint: "sftp:5b568675-f842-4a96-83e0-78ae53d96024", path: parsePosix("/virtual/sample.fx") };
const agent = { threadId: "thread-a", projectId: "project", signal: new AbortController().signal };

async function rig(granted: boolean) {
  const fixture = extensionFixture();
  const spawn = vi.fn(spawnExtensionProcess);
  const host = createExtensionHost({
    clock: extensionClock, spawn, nodePath: process.execPath, limits: DEFAULT_HOST_LIMITS,
  });
  const store = createExtensionStore({ db: fixture.db, dataDir: fixture.data, host });
  onTestFinished(async () => { await store.shutdown(); await host.shutdown(); });
  function packageFor(id: string, priority: number, version = "1.0.0") {
    const source = writePackage(join(fixture.root, id + "-" + version), version, id);
    const manifestPath = join(source.path, "commander-extension.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.contributes.viewers = [{ id: "fx", title: id, match: { extensions: ["fx"] }, priority }];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    copyFileSync("tests/fixtures/extensions/s37-viewer.mjs", join(source.path, "s36-echo.mjs"));
    return source;
  }
  for (const [id, priority] of [["owner.fx-low", 50], ["owner.fx-high", 100], ["owner.fx-off", 200]] as const) {
    await store.install(packageFor(id, priority), agent.signal);
  }
  await store.enable("owner.fx-high");
  await store.enable("owner.fx-low");
  const provider = new FakeProvider(ref.endpoint);
  provider.endpoint.provider = "sftp";
  provider.put(ref.path, new TextEncoder().encode("ABCDEF"), "1");
  provider.put(parsePosix("/virtual/paged.fx"), Uint8Array.of(65), "1");
  provider.put(parsePosix("/virtual/budget.fx"), new Uint8Array(2 * 1024 * 1024), "1");
  provider.put(parsePosix("/virtual/budget-window.fx"), new Uint8Array(2 * 1024 * 1024), "1");
  provider.put(parsePosix("/virtual/handled-budget.fx"), new Uint8Array(2 * 1024 * 1024), "1");
  provider.put(parsePosix("/virtual/small-budget.fx"), new Uint8Array(786432), "1");
  provider.put(parsePosix("/virtual/evicted-budget.fx"), new Uint8Array(2 * 1024 * 1024), "1");
  provider.put(parsePosix("/virtual/carry-approved.fx"), new Uint8Array(2097152), "1");
  provider.put(parsePosix("/virtual/carry-base.fx"), new Uint8Array(2097152), "1");
  const reads = vi.spyOn(provider, "read");

  const kv = {
    get: async (key: string) => key === "agent-grants" && granted
      ? [{ threadId: "thread-a", endpoint: ref.endpoint, scope: parsePosix("/"), permissions: ["read"] }] : undefined,
  } as PluginKvStorage;
  const ops = createOperations({
    endpoints: { prepare: async () => {}, provider: () => provider },
    grants: createAgentGrants(kv), kv, extensions: store,
  } as unknown as Parameters<typeof createOperations>[0]);
  type Tool = (input: unknown, ctx: PluginAgentToolContext) => Promise<{ content: { text: string }[] }>;
  const tools = new Map<string, Tool>();
  const agents = { registerTool: ({ name, execute }: { name: string; execute: Tool }) => tools.set(name, execute) }
  registerAgentTools(agents as unknown as BbPluginApi["agents"], ops);
  async function tool(name: string, input: unknown) {
    const execute = tools.get(name);
    if (!execute) throw new Error("Missing tool: " + name);
    return JSON.parse((await execute(input, agent)).content[0].text);
  }
  return { ops, reads, spawn, tools, tool, host, store, packageFor };
}

test("commander_read refuses an agent without read before contacting the extension host", async () => {
  const bb = await rig(false);
  expect(await bb.tool("commander_read", { ref, viewer: "owner.fx-high/fx" })).toMatchObject({ code: "forbidden" });
  expect(bb.spawn).toHaveBeenCalledTimes(0);
  expect(bb.host.state("owner.fx-high", "1.0.0")).toBe("stopped");
  expect(bb.reads).toHaveBeenCalledTimes(0);
});

test("commander_read renders fields and tables from the SFTP provider's actual chunks", async () => {
  const bb = await rig(true);
  expect(await bb.tool("commander_read", { ref, viewer: "owner.fx-high/fx" })).toMatchObject({
    text: "Name: sample.fx\nPart: AB/EF\nFormat\tSize\nFX\t6",
    window: [
      { kind: "fields", pairs: [{ name: "Name", value: "sample.fx" }, { name: "Part", value: "AB/EF" }] },
      { kind: "table", columns: ["Format", "Size"], rows: [["FX", "6"]] },
    ],
  });
  expect(bb.reads.mock.calls.map(([, offset, count]) => [offset, count])).toEqual([[0n, 6], [0n, 2], [4n, 2]]);
});

test("commander_extensions exposes id, version and state without management tools", async () => {
  const bb = await rig(false);
  expect(await bb.tool("commander_extensions", {})).toEqual([
    { id: "owner.fx-high", version: "1.0.0", state: "enabled" },
    { id: "owner.fx-low", version: "1.0.0", state: "enabled" },
    { id: "owner.fx-off", version: "1.0.0", state: "disabled" },
  ]);
  expect([...bb.tools.keys()].filter((name) => name.includes("extension"))).toEqual(["commander_extensions"]);
});

test("owner RPC chooses the highest priority viewer, exposes the second choice, and closes the document", async () => {
  const bb = await rig(false);
  const rpc = createRpcHandlers(bb.ops);
  const context = { experimental_caller: { kind: "client" }, experimental_signal: agent.signal } as const;
  const opened = await rpc.viewer_open(ref, context);
  expect(opened).toMatchObject({
    kind: "extension",
    selected: { key: "owner.fx-high/fx", version: "1.0.0" },
    choices: [
      { key: "owner.fx-high/fx", priority: 100 },
      { key: "owner.fx-low/fx", priority: 50 },
    ],
  });
  if (opened.kind !== "extension") throw new Error("Extension document expected");
  await expect(rpc.viewer_window({ docId: opened.docId, from: 2, count: 500 }, context)).resolves.toEqual({
    from: 2, total: 2, window: [],
  });
  await expect(rpc.viewer_close({ docId: opened.docId }, context)).resolves.toEqual({});
  await expect(rpc.viewer_window({ docId: opened.docId, from: 2, count: 500 }, context))
    .rejects.toMatchObject({ code: "not_found" });
});

test("an open viewer uses its pinned version through an update and releases it on close", async () => {
  const bb = await rig(false);
  const owner = { kind: "owner" } as const;
  const first = await bb.ops.openViewer(ref, owner, agent.signal);
  if (first.kind !== "extension") throw new Error("Extension document expected");
  try {
    await bb.store.update("owner.fx-high", bb.packageFor("owner.fx-high", 100, "2.0.0"), agent.signal);
    await bb.store.enable("owner.fx-high");
    const second = await bb.ops.openViewer(ref, owner, agent.signal);
    if (second.kind !== "extension") throw new Error("Extension document expected");
    try {
      expect(first.selected.version).toBe("1.0.0");
      expect(second.selected.version).toBe("2.0.0");
      expect(bb.spawn).toHaveBeenCalledTimes(2);
      await expect(bb.ops.viewerWindow(first.docId, 2, 500)).resolves.toEqual({ from: 2, total: 2, window: [] });
      expect(bb.host.state("owner.fx-high", "1.0.0")).toBe("ready");
    } finally { await bb.ops.closeViewer(second.docId); }
  } finally { await bb.ops.closeViewer(first.docId); }
  expect(bb.host.state("owner.fx-high", "1.0.0")).toBe("stopped");
});

test("a document expires after one minute of inactivity", async () => {
  const bb = await rig(false);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const opened = await bb.ops.openViewer(ref, { kind: "owner" }, agent.signal);
    if (opened.kind !== "extension") throw new Error("Extension document expected");
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(bb.ops.viewerWindow(opened.docId, 2, 500, agent.signal))
      .rejects.toMatchObject({ code: "not_found" });
  } finally {
    vi.useRealTimers();
    await bb.ops.shutdownViewers();
  }
});


test("agent reads the second window and closes a million-block document", async () => {
  const bb = await rig(true);
  const pagedRef = { ...ref, path: parsePosix("/virtual/paged.fx") };
  expect(await bb.tool("commander_read", { ref: pagedRef, viewer: "owner.fx-high/fx", from: 500 })).toEqual({
    total: 1000000, nextFrom: 501, truncated: true, text: "Block 501",
    window: [{ kind: "message", tone: "info", text: "Block 501" }],
  });
  expect(await bb.tool("commander_read", { ref: pagedRef, viewer: "owner.fx-high/fx" })).toEqual({
    total: 1000000, nextFrom: 1, truncated: true, text: "Block 1",
    window: [{ kind: "message", tone: "info", text: "Block 1" }],
  });
});

test("the third read of the same 512 KiB costs budget and needs owner consent", async () => {
  const bb = await rig(true);
  const budgetRef = { ...ref, path: parsePosix("/virtual/budget.fx") };
  expect(await bb.tool("commander_read", { ref: budgetRef, viewer: "owner.fx-high/fx" })).toMatchObject({
    code: "consent_required", message: "The viewer read budget requires the owner's consent",
  });
  expect(bb.reads.mock.calls.map(([, offset, length]) => [offset, length])).toEqual([
    [0n, 64], [0n, 524288], [0n, 524288],
  ]);
});

test("owner confirms a one-use volume estimate before a viewer reads past 1 MiB", async () => {
  const bb = await rig(false);
  const rpc = createRpcHandlers(bb.ops);
  const context = { experimental_caller: { kind: "client" }, experimental_signal: agent.signal } as const;
  const input = { ...ref, path: parsePosix("/virtual/budget.fx") };
  const quote = await rpc.viewer_open(input, context) as unknown as { kind: string; estimateId: string; bytesPlanned: string };
  expect(quote).toMatchObject({ kind: "consent", bytesPlanned: "2097152" });
  expect(bb.reads.mock.calls.map(([, , length]) => length)).toEqual([64, 524288, 524288]);
  const confirm = { ...input, viewerId: "owner.fx-high/fx", estimateId: quote.estimateId };
  const opened = await rpc.viewer_open(confirm as never, context);
  expect(opened).toMatchObject({ kind: "extension", window: [{ kind: "message", tone: "info", text: "budget complete" }] });
  if (opened.kind === "extension") await rpc.viewer_close({ docId: opened.docId }, context);
  await expect(rpc.viewer_open(confirm as never, context)).rejects.toMatchObject({ code: "forbidden" });
});

test("the thirty-third open viewer fails with the shared limit code", async () => {
  const bb = await rig(false);
  try {
    for (let index = 0; index < 32; index++) {
      expect(await bb.ops.openViewer(ref, { kind: "owner" }, agent.signal)).toMatchObject({ kind: "extension" });
    }
    await expect(bb.ops.openViewer(ref, { kind: "owner" }, agent.signal)).rejects.toMatchObject({
      code: "limit_exceeded", reason: "too_many_viewer_sessions", message: "Слишком много открытых документов",
    });
  } finally { await bb.ops.shutdownViewers(); }
});

test("host reads across open and window share one document budget", async () => {
  const bb = await rig(false);
  const rpc = createRpcHandlers(bb.ops);
  const context = { experimental_caller: { kind: "client" }, experimental_signal: agent.signal } as const;
  const opened = await rpc.viewer_open({ ...ref, path: parsePosix("/virtual/budget-window.fx") }, context);
  if (opened.kind !== "extension") throw new Error("Extension document expected");
  try {
    await expect(rpc.viewer_window({ docId: opened.docId, from: 1, count: 500 }, context))
      .rejects.toMatchObject({ code: "forbidden", message: expect.stringContaining('"bytesPlanned":"2097152"') });
    expect(bb.reads.mock.calls.map(([, offset, length]) => [offset, length])).toEqual([
      [0n, 64], [0n, 524288], [0n, 524288],
    ]);
  } finally { await rpc.viewer_close({ docId: opened.docId }, context); }
});

test("two successful extension replies after host.read denials each receive viewer.close", async () => {
  const bb = await rig(false);
  const journal = () => bb.host.journal("owner.fx-high").filter(({ source }) => source === "stderr").map(({ text }) => text).join("");
  const input = { ...ref, path: parsePosix("/virtual/handled-budget.fx") };
  await expect(bb.ops.openViewer(input, { kind: "owner" }, agent.signal)).resolves.toMatchObject({ kind: "consent" });
  await expect(bb.ops.openViewer(input, { kind: "owner" }, agent.signal)).resolves.toMatchObject({ kind: "consent" });
  await bb.ops.shutdownViewers();
  await vi.waitFor(() => expect(journal().match(/closed after denied read/g)).toEqual([
    "closed after denied read", "closed after denied read",
  ]));
});

test("expired approved viewer resumes once with its budget and keeps confirmations bound to the document", async () => {
  const bb = await rig(false);
  const rpc = createRpcHandlers(bb.ops);
  const ctx = { experimental_caller: { kind: "client" }, experimental_signal: agent.signal } as const;
  const input = { ...ref, path: parsePosix("/virtual/budget.fx"), viewerId: "owner.fx-high/fx" };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const quote = await rpc.viewer_open(input, ctx);
    if (quote.kind !== "consent") throw new Error("Expected an estimate");
    const first = await rpc.viewer_open({ ...input, estimateId: quote.estimateId }, ctx);
    if (first.kind !== "extension") throw new Error("Expected a document");
    const resume = { ...input, resumeDocId: first.docId };
    await expect(rpc.viewer_open(resume, ctx)).rejects.toMatchObject({ code: "forbidden" });
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(rpc.viewer_window({ docId: first.docId, from: 1, count: 500 }, ctx)).rejects.toMatchObject({ code: "not_found" });
    await expect(rpc.viewer_open({ ...resume, viewerId: "owner.fx-low/fx" }, ctx))
      .rejects.toMatchObject({ code: "forbidden" });
    const second = await rpc.viewer_open(resume, ctx);
    expect(second).toMatchObject({ kind: "extension", window: [{ kind: "message", tone: "info", text: "budget complete" }] });
    if (second.kind !== "extension") throw new Error("Expected a resumed document");
    await expect(rpc.viewer_open(resume, ctx)).rejects.toMatchObject({ code: "forbidden" });
    await rpc.viewer_close({ docId: second.docId }, ctx);
    await expect(rpc.viewer_open({ ...input, resumeDocId: second.docId }, ctx)).rejects.toMatchObject({ code: "forbidden" });
  } finally {
    vi.useRealTimers();
    await bb.ops.shutdownViewers();
  }
});

test("viewer shutdown closes an active extension document before releasing its process", async () => {
  const bb = await rig(false);
  const calls = vi.spyOn(bb.host, "call");
  await expect(bb.ops.openViewer(ref, { kind: "owner" }, agent.signal)).resolves.toMatchObject({ kind: "extension" });
  await bb.ops.shutdownViewers();
  expect(calls.mock.calls.map(([, method]) => method)).toEqual(["viewer.open", "viewer.close"]);
});

test("owner confirmation cannot promise a byte budget larger than the file", async () => {
  const bb = await rig(false);
  await expect(bb.ops.openViewer({ ...ref, path: parsePosix("/virtual/small-budget.fx") }, { kind: "owner" }, agent.signal))
    .rejects.toMatchObject({ code: "limit_exceeded", message: "Бюджет чтения просмотрщика ограничен размером файла" });
});

test("extension not_found also leaves the approved document eligible for one resumption", async () => {
  const bb = await rig(false);
  const rpc = createRpcHandlers(bb.ops);
  const ctx = { experimental_caller: { kind: "client" }, experimental_signal: agent.signal } as const;
  const input = { ...ref, path: parsePosix("/virtual/evicted-budget.fx"), viewerId: "owner.fx-high/fx" };
  try {
    const quote = await rpc.viewer_open(input, ctx);
    if (quote.kind !== "consent") throw new Error("Expected an estimate");
    const initial = await rpc.viewer_open({ ...input, estimateId: quote.estimateId }, ctx);
    if (initial.kind !== "extension") throw new Error("Expected a document");
    expect(initial.canResume).toBe(true);
    await expect(rpc.viewer_window({ docId: initial.docId, from: 1, count: 500 }, ctx))
      .rejects.toMatchObject({ code: "not_found" });
    const reopened = await rpc.viewer_open({ ...input, resumeDocId: initial.docId }, ctx);
    if (reopened.kind !== "extension") throw new Error("Expected a resumed document");
    await expect(rpc.viewer_window({ docId: reopened.docId, from: 1, count: 500 }, ctx)).resolves.toEqual({
      from: 1, total: 2, window: [{ kind: "message", tone: "info", text: "resumed window" }],
    });
  } finally { await bb.ops.shutdownViewers(); }
});

test("reopen spends only the remaining 1 MiB of an approved 2 MiB budget", async () => {
  const bb = await rig(false);
  const owner = { kind: "owner" } as const;
  const input = { ...ref, path: parsePosix("/virtual/carry-approved.fx"), viewerId: "owner.fx-high/fx" };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const quote = await bb.ops.openViewer(input, owner, agent.signal);
    expect(quote).toMatchObject({ kind: "consent", bytesPlanned: "2097152" });
    if (quote.kind !== "consent") throw new Error("Expected an estimate");
    const initial = await bb.ops.openViewer({ ...input, estimateId: quote.estimateId }, owner, agent.signal);
    if (initial.kind !== "extension") throw new Error("Expected an approved document");
    expect(bb.reads.mock.calls.map(([, offset, length]) => [offset, length])).toEqual([
      [0n, 64], [0n, 64], [0n, 1048576],
    ]);

    await vi.advanceTimersByTimeAsync(60_000);
    const reopened = await bb.ops.openViewer({ ...input, resumeDocId: initial.docId }, owner, agent.signal);
    if (reopened.kind !== "extension") throw new Error("Expected a reopened document");
    await expect(bb.ops.viewerWindow(reopened.docId, 1, 500)).resolves.toMatchObject({
      window: [{ kind: "message", tone: "info", text: "continued" }],
    });
    await expect(bb.ops.viewerWindow(reopened.docId, 2, 500)).rejects.toMatchObject({ code: "consent_required" });
    expect(bb.reads.mock.calls.map(([, offset, length]) => [offset, length])).toEqual([
      [0n, 64], [0n, 64], [0n, 1048576], [0n, 64], [0n, 1048576],
    ]);
  } finally {
    vi.useRealTimers();
    await bb.ops.shutdownViewers();
  }
});

test("reopen spends only the remaining 512 KiB of the base 1 MiB budget", async () => {
  const bb = await rig(false);
  const owner = { kind: "owner" } as const;
  const input = { ...ref, path: parsePosix("/virtual/carry-base.fx"), viewerId: "owner.fx-high/fx" };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const initial = await bb.ops.openViewer(input, owner, agent.signal);
    if (initial.kind !== "extension") throw new Error("Expected a document");
    expect(initial.canResume).toBe(true);
    expect(bb.reads.mock.calls.map(([, offset, length]) => [offset, length])).toEqual([[0n, 64], [0n, 524288]]);

    await vi.advanceTimersByTimeAsync(60_000);
    const reopened = await bb.ops.openViewer({ ...input, resumeDocId: initial.docId }, owner, agent.signal);
    if (reopened.kind !== "extension") throw new Error("Expected a reopened document");
    await expect(bb.ops.viewerWindow(reopened.docId, 1, 500)).resolves.toMatchObject({
      window: [{ kind: "message", tone: "info", text: "continued" }],
    });
    await expect(bb.ops.viewerWindow(reopened.docId, 2, 500)).rejects.toMatchObject({
      code: "consent_required", estimate: { bytesPlanned: "2097152" },
    });
    expect(bb.reads.mock.calls.map(([, offset, length]) => [offset, length])).toEqual([
      [0n, 64], [0n, 524288], [0n, 64], [0n, 524288],
    ]);
  } finally {
    vi.useRealTimers();
    await bb.ops.shutdownViewers();
  }
});
