import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "../server";
import { submittedAfterChange } from "./tool";
import { pinSqliteStatements } from "./sqlite-gc-guard";

// The SDK fake's database leaves unreferenced Statements that crash the worker when collected; see the guard.
pinSqliteStatements();


const question = (extra: Record<string, unknown> = {}) => ({
  id: "do",
  title: "What now?",
  question: { fields: [{ id: "do", label: "What to do", type: "multi", options: ["Commit", "Push"] }] },
  ...extra,
});
const view = (items: unknown[], title = "Ship it") => ({ title, sections: [{ items }] });

// One fake host for the file, each test on a thread of its own: opening many
// hosts (each a better-sqlite3 handle from the SDK) crashed the worker at exit.
type Host = ReturnType<typeof createFakePluginHost>;
let shared: Host;
let thread = "";
let counter = 0;
const sdkCalls = {
  send: vi.fn(async (..._args: unknown[]) => ({})),
  events: vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []),
  read: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ content: "", contentEncoding: "utf8", sizeBytes: 0 })),
};

beforeAll(async () => {
  shared = createFakePluginHost({
    pluginId: "makosh-treadchat",
    sdk: {
      threads: {
        get: async () => ({ id: "any", archivedAt: null, environment: { path: "/ws", hostId: "host1" } }),
        send: (...args: unknown[]) => sdkCalls.send(...args),
        events: { list: (...args: unknown[]) => sdkCalls.events(...args) },
        storageLocation: async () => ({ storageRootPath: "/store", hostId: "host1" }),
      },
      files: { read: (...args: unknown[]) => sdkCalls.read(...args) },
    } as never,
  });
  await plugin(shared.bb);
});

afterAll(async () => {
  await shared.harness.lifecycle.dispose();
});

beforeEach(() => {
  thread = `thr_${++counter}`;
  sdkCalls.send = vi.fn(async (..._args: unknown[]) => ({}));
  sdkCalls.events = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);
  sdkCalls.read = vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ content: "", contentEncoding: "utf8", sizeBytes: 0 }));
});

afterEach(async () => {
  vi.restoreAllMocks();
  // A form a test left waiting must not leak into the next test.
  for (const pending of shared.harness.inspection.pendingInteractions) shared.harness.behavior.cancelInteraction(pending.id);
});

async function start() {
  const host = shared;
  const ask = async (input: unknown) => {
    const result = await host.harness.behavior.callAgentTool("ask_owner", input, { threadId: thread });
    if (typeof result === "string") throw new Error(result);
    const part = result.content[0];
    return { isError: result.isError === true, data: JSON.parse(part && "text" in part ? part.text : "null") };
  };
  const rpc = (method: string, input: unknown) => host.harness.behavior.callRpc(method, input) as Promise<any>;
  return { host, ask, rpc };
}

describe("the 3D module route", () => {
  const call = async (headers: Record<string, string> = {}) => {
    const route = shared.harness.registrations.httpRoutes.find((candidate) => candidate.path === "/scene3d.js");
    expect(route).toBeDefined();
    return (await route!.handler({ req: { header: (name: string) => headers[name.toLowerCase()] } } as never)) as Response;
  };

  it("serves the module as JavaScript with an ETag, and 304 for the same ETag", async () => {
    const first = await call();
    expect(first.status).toBe(200);
    expect(first.headers.get("content-type")).toContain("text/javascript");
    const etag = first.headers.get("etag")!;
    expect(etag).toMatch(/^"[0-9a-f]{16}"$/);
    expect((await first.text()).length).toBeGreaterThan(100_000);
    expect((await call({ "if-none-match": etag })).status).toBe(304);
  });
});

describe("ask_owner tool", () => {
  it("ask_owner is offered with the instructions", async () => {
    const { host } = await start();
    const configured = await host.harness.behavior.resolveAgentConfiguration({
      thread: { id: thread, parentThreadId: null },
      origin: { pluginId: null },
      pluginMetadata: {},
    } as never);
    expect(configured.tools.map((tool) => tool.name)).toEqual(["check_ui", "ui_examples", "ask_owner"]);
    expect(configured.instructions).toContain("ask_owner");
  });

  it("publish then state", async () => {
    const { host, ask } = await start();
    const published = await ask({ op: "publish", view: view([question(), { id: "task", title: "Row" }]) });
    expect(published.data).toMatchObject({ ok: true, open: 2 });
    expect(typeof published.data.viewId).toBe("number");
    const state = await ask({ op: "state" });
    expect(state.data.views[0]).toMatchObject({ key: "default", viewId: published.data.viewId });
    expect(state.data.views[0].items.map((item: { id: string; state: string }) => [item.id, item.state])).toEqual([
      ["do", "open"],
      ["task", "open"],
    ]);
    const signal = host.harness.realtimeSignals.find((entry) => entry.channel === "treadchat-zone-published");
    expect(signal?.payload).toMatchObject({ threadId: thread, viewId: published.data.viewId, view: { id: published.data.viewId, threadId: thread, key: "default" } });
  });

  it("every change announces the view as it now stands, and a withdrawn view as null", async () => {
    const { host, ask, rpc } = await start();
    const { data } = await ask({ op: "publish", view: view([question()]) });
    await rpc("zone_stage", { viewId: data.viewId, itemId: "do", draft: "Commit" });
    const changes = () => host.harness.realtimeSignals.filter((entry) => entry.channel === "treadchat-zone-changed").map((entry) => entry.payload as { threadId: string; view: { items: Record<string, { state: string }> } | null });
    expect(changes().at(-1)?.view?.items["do"]?.state).toBe("staged");
    await ask({ op: "withdraw", key: "default" });
    expect(changes().at(-1)).toMatchObject({ threadId: thread, view: null });
  });

  it("zone_list keeps a hidden view that holds a staged answer, so the owner's draft is not taken for withdrawn", async () => {
    const { host, ask, rpc } = await start();
    const { data } = await ask({ op: "publish", view: view([question()]) });
    await rpc("zone_stage", { viewId: data.viewId, itemId: "do", draft: "Commit" });
    host.bb.storage.database().prepare("UPDATE views SET hidden_at = ? WHERE id = ?").run("2026-12-07T12:00:00Z", data.viewId);
    const [stored] = (await rpc("zone_list", { threadId: thread })).views;
    expect(stored.hiddenAt).not.toBeNull();
    expect(stored.items.do.state).toBe("staged");
  });

  it("a republish that drops an item from another thread tells that thread its view is gone", async () => {
    const { host, ask } = await start();
    const other = `${thread}_other`;
    await ask({ op: "publish", view: view([question({ id: "x", thread: other })]) });
    await ask({ op: "publish", view: view([question({ id: "y" })]) });
    const toOther = host.harness.realtimeSignals.filter((entry) => entry.channel === "treadchat-zone-published" && (entry.payload as { threadId: string }).threadId === other);
    expect(toOther.map((entry) => (entry.payload as { view: unknown }).view === null)).toEqual([false, true]);
  });

  it("zone_list leaves out a view the agent hid", async () => {
    const { host, ask, rpc } = await start();
    const { data } = await ask({ op: "publish", view: view([question()]) });
    expect((await rpc("zone_list", { threadId: thread })).views).toHaveLength(1);
    host.bb.storage.database().prepare("UPDATE views SET hidden_at = ? WHERE id = ?").run("2026-12-07T12:00:00Z", data.viewId);
    expect((await rpc("zone_list", { threadId: thread })).views).toEqual([]);
  });

  it("withdraw an item", async () => {
    const { host, ask } = await start();
    const { data } = await ask({ op: "publish", view: view([question(), question({ id: "b", title: "B" })]) });
    const withdrawn = await ask({ op: "withdraw", key: "default", itemId: "b" });
    expect(withdrawn.data).toMatchObject({ ok: true });
    const state = await ask({ op: "state", key: "default" });
    expect(state.data.views[0].items.find((item: { id: string }) => item.id === "b").state).toBe("withdrawn");
    expect(state.data.views[0].items.find((item: { id: string }) => item.id === "do").state).toBe("open");
    expect(host.harness.realtimeSignals.some((signal) => signal.channel === "treadchat-zone-changed" && (signal.payload as { viewId: number }).viewId === data.viewId)).toBe(true);
    const whole = await ask({ op: "withdraw", key: "default" });
    expect(whole.data.ok).toBe(true);
    expect((await ask({ op: "state" })).data.views).toEqual([]);
  });

  it("rejects malformed questions", async () => {
    const { ask } = await start();
    const bad = async (fields: unknown[]) =>
      ask({ op: "publish", view: view([{ id: "q", title: "Q", question: { fields } }]) });
    const field = (extra: Record<string, unknown> = {}) => ({ id: "f", label: "F", type: "single", options: ["a"], ...extra });
    const unknown = await bad([field({ id: "bad", type: "radio" })]);
    expect(unknown.isError).toBe(true);
    expect(unknown.data).toMatchObject({ ok: false });
    expect(unknown.data.issues).toEqual([expect.stringContaining('field "bad"')]);
    expect((await bad([field(), field({ label: "Again" })])).data.issues).toEqual([expect.stringContaining('duplicate field id "f"')]);
    expect((await bad(Array.from({ length: 21 }, (_, i) => field({ id: `f${i}` })))).data.issues).toEqual([
      expect.stringMatching(/^sections\.0\.items\.0\.question\.fields: .*20/),
    ]);
    expect((await bad([field({ options: [] })])).data.issues).toEqual([
      expect.stringMatching(/^sections\.0\.items\.0\.question\.fields\.0\.options: .*1 /),
    ]);
    // Nothing was stored.
    expect((await ask({ op: "state" })).data.views).toEqual([]);
  });
});

describe("zone RPC", () => {
  it("message buttons send at once", async () => {
    const send = sdkCalls.send;
    const { ask, rpc } = await start();
    const { data } = await ask({
      op: "publish",
      view: view([{ id: "row", title: "Row", actions: [{ type: "message", label: "Post and close", text: "Post it" }] }]),
    });
    const stored = await rpc("zone_action", { viewId: data.viewId, itemId: "row", index: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ threadId: thread, mode: "auto", input: [{ type: "text", text: "Post it", mentions: [] }] });
    expect(stored.items.row.state).toBe("done");
  });

  it("stages, unstages and marks answers", async () => {
    const { ask, rpc } = await start();
    const { data } = await ask({ op: "publish", view: view([question(), question({ id: "b", title: "B" })]) });
    const ref = { viewId: data.viewId, itemId: "do" };
    expect((await rpc("zone_stage", { ...ref, draft: "Commit" })).items.do.state).toBe("staged");
    expect((await rpc("zone_unstage", ref)).items.do.state).toBe("open");
    await rpc("zone_stage", { ...ref, draft: "Commit" });
    const { views } = await rpc("zone_answered", { items: [ref] });
    expect(views[0].items.do.state).toBe("done");
    expect((await rpc("zone_dismiss", { viewId: data.viewId, itemId: "b", dismissed: true })).items.b.state).toBe("dismissed");
    expect((await rpc("zone_list", { threadId: thread })).views).toHaveLength(1);
    expect((await rpc("zone_get", { viewId: data.viewId })).id).toBe(data.viewId);
  });
});

describe("zone_answered with items that vanished", () => {
  it("answers the items that exist and skips a withdrawn item and a missing view", async () => {
    const { ask, rpc } = await start();
    const { data } = await ask({ op: "publish", view: view([question(), question({ id: "b", title: "B" })]) });
    await rpc("zone_stage", { viewId: data.viewId, itemId: "do", draft: "Commit" });
    await ask({ op: "withdraw", itemId: "b" });
    const { views } = await rpc("zone_answered", {
      items: [
        { viewId: data.viewId, itemId: "b" },
        { viewId: 9999, itemId: "x" },
        { viewId: data.viewId, itemId: "do" },
      ],
    });
    expect(views).toHaveLength(1);
    expect(views[0].items.do.state).toBe("done");
  });
});

describe("review images", () => {
  it("zone_image returns a stored variation as a data URL, or null for none", async () => {
    const { ask, rpc } = await start();
    const dir = await mkdtemp(join(tmpdir(), "zone-image-"));
    const png = join(dir, "shot.png");
    await writeFile(png, Buffer.from([1, 2, 3]));
    const { data } = await ask({
      op: "publish",
      view: view([{ id: "pick", title: "Pick one", variations: [{ label: "Original", image: png }, { label: "New", image: png }] }]),
    });
    expect(await rpc("zone_image", { viewId: data.viewId, itemId: "pick", index: 1 })).toEqual({ dataUrl: "data:image/png;base64,AQID" });
    expect(await rpc("zone_image", { viewId: data.viewId, itemId: "pick", index: 5 })).toEqual({ dataUrl: null });
  });
});

describe("blocking questions", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("wait resolves with the submitted values", async () => {
    const { host, ask, rpc } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await vi.waitFor(() => expect(host.harness.inspection.pendingInteractions).toHaveLength(1));
    const request = host.harness.inspection.pendingInteractions[0]!;
    expect(request).toMatchObject({ threadId: thread, rendererId: "treadchat-ask", timeoutMs: 7 * 24 * 60 * 60 * 1000 });
    expect(request.payload).toMatchObject({ id: "do", question: { fields: [{ id: "do" }] } });
    host.harness.behavior.submitInteraction(request.id, { do: ["Commit", "Push"] });
    const result = await pending;
    expect(result.data).toEqual({ answered: true, values: { do: ["Commit", "Push"] } });
    const [stored] = (await rpc("zone_list", { threadId: thread })).views;
    expect(stored.items.do.state).toBe("done");
  });

  it("wait on a task row is rejected", async () => {
    const { host, ask } = await start();
    const result = await ask({ op: "publish", view: view([{ id: "row", title: "Row" }]), wait: true });
    expect(result.isError).toBe(true);
    expect(result.data.ok).toBe(false);
    expect(result.data.issues[0]).toContain("row");
    expect(host.harness.inspection.pendingInteractions).toHaveLength(0);
    expect((await ask({ op: "state" })).data.views).toEqual([]);
  });

  it("cancelling the form reports dismissed, removes the item, and publishing the same question again does not wait", async () => {
    const { host, ask, rpc } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await vi.waitFor(() => expect(host.harness.inspection.pendingInteractions).toHaveLength(1));
    host.harness.behavior.cancelInteraction(host.harness.inspection.pendingInteractions[0]!.id);
    expect((await pending).data).toEqual({ answered: false, reason: "dismissed" });
    const [stored] = (await rpc("zone_list", { threadId: thread })).views;
    expect(stored.items.do.state).toBe("removed");
    expect(host.harness.realtimeSignals.some((signal) => signal.channel === "treadchat-zone-changed")).toBe(true);
    expect((await ask({ op: "publish", view: view([question()]), wait: true })).data).toEqual({ answered: false, reason: "dismissed" });
  });

  it("timeout leaves the item open", async () => {
    const { host, ask } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await vi.waitFor(() => expect(host.harness.inspection.pendingInteractions).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000);
    expect((await pending).data).toEqual({ answered: false, reason: "timeout" });
    const state = (await ask({ op: "state" })).data.views[0].items[0];
    expect(state).toMatchObject({ id: "do", state: "open" });
  });
});

describe("a blocking question is marked waiting for the surfaces", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("zone_list marks it while the wait is active and announces it; after a timeout the mark is gone and the item is open", async () => {
    const { host, ask, rpc } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await vi.waitFor(() => expect(host.harness.inspection.pendingInteractions).toHaveLength(1));
    const [during] = (await rpc("zone_list", { threadId: thread })).views;
    expect(during.items.do).toMatchObject({ state: "open", waiting: true });
    const announced = host.harness.realtimeSignals.filter((signal) => signal.channel === "treadchat-zone-changed");
    expect(JSON.stringify(announced.at(-1))).toContain('"waiting":true');
    await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000);
    expect((await pending).data).toEqual({ answered: false, reason: "timeout" });
    const [after] = (await rpc("zone_list", { threadId: thread })).views;
    expect(after.items.do?.waiting).toBeUndefined();
    expect(after.items.do?.state ?? "open").toBe("open");
    expect(JSON.stringify(host.harness.realtimeSignals.filter((signal) => signal.channel === "treadchat-zone-changed").at(-1))).not.toContain('"waiting":true');
  });
});

describe("blocking questions release cleanly", () => {
  const pendingCount = (host: Awaited<ReturnType<typeof start>>["host"]) => host.harness.inspection.pendingInteractions.length;
  const waitFor = async (host: Awaited<ReturnType<typeof start>>["host"], count: number) =>
    vi.waitFor(() => expect(pendingCount(host)).toBe(count));

  it("a wait publish keeps the other open items of the default key", async () => {
    const { host, ask } = await start();
    await ask({ op: "publish", view: view([question({ id: "a", title: "A" }), question({ id: "b", title: "B" })]) });
    void ask({ op: "publish", view: view([question({ id: "w", title: "W" })], "Blocking"), wait: true });
    await waitFor(host, 1);
    const { data } = await ask({ op: "state" });
    const keys = data.views.map((v: { key: string }) => v.key).sort();
    expect(keys).toEqual(["default", "wait-w"]);
    const open = data.views.find((v: { key: string }) => v.key === "default").items.map((i: { state: string }) => i.state);
    expect(open).toEqual(["open", "open"]);
  });

  it("withdrawing the item releases the form", async () => {
    const { host, ask } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await waitFor(host, 1);
    expect((await ask({ op: "withdraw", key: "wait-do" })).data.ok).toBe(true);
    expect((await pending).data).toEqual({ answered: false, reason: "withdrawn" });
    expect(pendingCount(host)).toBe(0);
  });

  it("republishing the view releases the form", async () => {
    const { host, ask } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await waitFor(host, 1);
    await ask({ op: "publish", key: "wait-do", view: view([question({ id: "other", title: "Other" })]) });
    expect((await pending).data).toEqual({ answered: false, reason: "replaced" });
    expect(pendingCount(host)).toBe(0);
  });

  it("a second wait for the same item releases the first", async () => {
    const { host, ask } = await start();
    const first = ask({ op: "publish", view: view([question()]), wait: true });
    await waitFor(host, 1);
    const second = ask({ op: "publish", view: view([question()]), wait: true });
    expect((await first).data).toEqual({ answered: false, reason: "replaced" });
    await waitFor(host, 1);
    host.harness.behavior.submitInteraction(host.harness.inspection.pendingInteractions[0]!.id, { do: ["Push"] });
    expect((await second).data).toEqual({ answered: true, values: { do: ["Push"] } });
  });

  it("answering through the zone releases the form and the tool reports it", async () => {
    const { host, ask, rpc } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await waitFor(host, 1);
    const [stored] = (await rpc("zone_list", { threadId: thread })).views;
    await rpc("zone_answered", { items: [{ viewId: stored.id, itemId: "do" }] });
    expect((await pending).data).toEqual({ answered: false, reason: "answered-in-zone" });
    expect(pendingCount(host)).toBe(0);
  });

  it("dismissing through the zone releases the form", async () => {
    const { host, ask, rpc } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await waitFor(host, 1);
    const [stored] = (await rpc("zone_list", { threadId: thread })).views;
    await rpc("zone_dismiss", { viewId: stored.id, itemId: "do", dismissed: true });
    // Not "answered-in-zone": the owner closed the question, nobody answered it.
    expect((await pending).data).toEqual({ answered: false, reason: "dismissed" });
    expect(pendingCount(host)).toBe(0);
  });

  it("removing through the zone releases the form with the reason dismissed and the agent reads removed", async () => {
    const { host, ask, rpc } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await waitFor(host, 1);
    const [stored] = (await rpc("zone_list", { threadId: thread })).views;
    expect((await rpc("zone_remove", { viewId: stored.id, itemId: "do" })).items.do.state).toBe("removed");
    expect((await pending).data).toEqual({ answered: false, reason: "dismissed" });
    expect(pendingCount(host)).toBe(0);
    const [view1] = (await ask({ op: "state" })).data.views;
    expect(view1.items[0].state).toBe("removed");
  });

  it("a wait published again for an item the owner removed does not wait", async () => {
    const { host, ask, rpc } = await start();
    const first = ask({ op: "publish", view: view([question()]), wait: true });
    await waitFor(host, 1);
    const [stored] = (await rpc("zone_list", { threadId: thread })).views;
    await rpc("zone_remove", { viewId: stored.id, itemId: "do" });
    expect((await first).data).toEqual({ answered: false, reason: "dismissed" });
    const again = await ask({ op: "publish", view: view([question()]), wait: true });
    expect(again.data).toEqual({ answered: false, reason: "dismissed" });
    expect(pendingCount(host)).toBe(0);
  });

  it("removing an item twice, or one that was withdrawn, announces nothing the second time", async () => {
    const { host, ask, rpc } = await start();
    const { data } = await ask({ op: "publish", view: view([question()]) });
    const ref = { viewId: data.viewId, itemId: "do" };
    await rpc("zone_remove", ref);
    const before = host.harness.realtimeSignals.length;
    expect((await rpc("zone_remove", ref)).items.do.state).toBe("removed");
    expect(host.harness.realtimeSignals.length).toBe(before);
  });

  it("zone_restore to open clears the answer, to done keeps what the item answered", async () => {
    const { ask, rpc } = await start();
    const { data } = await ask({ op: "publish", view: view([question(), question({ id: "b", title: "B" })]) });
    const a = { viewId: data.viewId, itemId: "do" };
    const b = { viewId: data.viewId, itemId: "b" };
    await rpc("zone_stage", { ...a, draft: "Commit" });
    await rpc("zone_answered", { items: [b] });
    await rpc("zone_remove", a);
    await rpc("zone_remove", b);
    expect((await rpc("zone_restore", { ...a, state: "open" })).items.do).toMatchObject({ state: "open", result: null });
    expect((await rpc("zone_restore", { ...b, state: "done" })).items.b.state).toBe("done");
  });

  it("zone_restore undoes a removal", async () => {
    const { ask, rpc } = await start();
    const { data } = await ask({ op: "publish", view: view([question()]) });
    const ref = { viewId: data.viewId, itemId: "do" };
    await rpc("zone_stage", { ...ref, draft: "Commit" });
    await rpc("zone_remove", ref);
    expect((await rpc("zone_restore", { ...ref, state: "open" })).items.do.state).toBe("open");
  });

  it("a different question under an answered id waits and is answered, not reported as answered in the zone", async () => {
    const { host, ask, rpc } = await start();
    await ask({ op: "publish", key: "wait-do", view: view([question({ title: "Old question" })]) });
    const [old] = (await rpc("zone_list", { threadId: thread })).views;
    await rpc("zone_answered", { items: [{ viewId: old.id, itemId: "do" }] });
    expect((await rpc("zone_list", { threadId: thread })).views[0].items.do.state).toBe("done");
    // A permission gate with the same id as the answered one, asking something else.
    const pending = ask({ op: "publish", view: view([question({ title: "Really delete the branch?" })]), wait: true });
    await waitFor(host, 1);
    expect((await rpc("zone_list", { threadId: thread })).views[0].items.do?.state ?? "open").toBe("open");
    host.harness.behavior.submitInteraction(host.harness.inspection.pendingInteractions[0]!.id, { do: ["Push"] });
    expect((await pending).data).toEqual({ answered: true, values: { do: ["Push"] } });
    expect((await rpc("zone_list", { threadId: thread })).views[0].items.do.state).toBe("done");
  });

  it("a requestInput that rejects when its call is replaced does not take the new view back", async () => {
    const { host, ask } = await start();
    vi.spyOn(host.bb.ui, "requestInput").mockImplementation(
      (_request, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }) as never,
    );
    const first = ask({ op: "publish", view: view([question()]), wait: true });
    await vi.waitFor(async () => expect((await ask({ op: "state" })).data.views).toHaveLength(1));
    const republished = await ask({ op: "publish", key: "wait-do", view: view([question({ title: "Changed" })]) });
    expect(republished.data.ok).toBe(true);
    expect((await first).data).toEqual({ answered: false, reason: "replaced" });
    const { data } = await ask({ op: "state" });
    expect(data.views).toHaveLength(1);
    expect(data.views[0].items[0]).toMatchObject({ id: "do", title: "Changed" });
  });

  it("a requestInput that rejects because the agent's call was aborted reports it and keeps the view", async () => {
    const { host } = await start();
    const abort = new AbortController();
    vi.spyOn(host.bb.ui, "requestInput").mockImplementation(
      (_request, options) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }) as never,
    );
    const call = host.harness.behavior.callAgentTool("ask_owner", { op: "publish", view: view([question()]), wait: true }, { threadId: thread, signal: abort.signal } as never);
    await vi.waitFor(async () => expect(((await host.harness.behavior.callAgentTool("ask_owner", { op: "state" }, { threadId: thread })) as any).content[0].text).toContain("wait-do"));
    abort.abort();
    const result = (await call) as any;
    expect(JSON.parse(result.content[0].text)).toEqual({ answered: false, reason: "request-aborted" });
    const state = (await host.harness.behavior.callAgentTool("ask_owner", { op: "state" }, { threadId: thread })) as any;
    expect(JSON.parse(state.content[0].text).views).toHaveLength(1);
  });

  it("a requestInput that throws leaves nothing stored", async () => {
    const { host, ask } = await start();
    vi.spyOn(host.bb.ui, "requestInput").mockRejectedValue(new Error("payload exceeds 64 KiB"));
    const result = await ask({ op: "publish", view: view([question()]), wait: true });
    expect(result.isError).toBe(true);
    expect(result.data).toMatchObject({ ok: false, issues: [expect.stringContaining("64 KiB")] });
    expect((await ask({ op: "state" })).data.views).toEqual([]);
  });
});

describe("treadchat CLI zone commands", () => {
  it("publish --file and state", async () => {
    const { host, rpc } = await start();
    const dir = await mkdtemp(join(tmpdir(), "treadchat-"));
    const file = join(dir, "view.json");
    await writeFile(file, JSON.stringify(view([question()])));
    const run = (argv: string[]) => host.harness.behavior.runCli(argv, { threadId: thread, cwd: dir } as never);
    const published = await run(["publish", "--file", file]);
    expect(published.exitCode).toBe(0);
    expect(published.stdout).toContain("Published");
    const state = await run(["state"]);
    expect(state.exitCode).toBe(0);
    expect(state.stdout).toContain("[open] do");
    expect((await run(["list"])).stdout).toContain("Ship it");
    expect((await run(["hide"])).exitCode).toBe(0);
    // The list leaves a hidden view out; the change is announced as no view for this thread.
    expect((await rpc("zone_list", { threadId: thread })).views).toEqual([]);
    expect(host.harness.realtimeSignals.filter((entry) => entry.channel === "treadchat-zone-changed").at(-1)?.payload).toMatchObject({ threadId: thread, view: null });
    const bad = await run(["publish", "--file", join(dir, "missing.json")]);
    expect(bad.exitCode).toBe(1);
  });
});

describe("review RPC", () => {
  const completed = (seq: number, turnId: string, item: unknown) => ({ seq, scope: { kind: "turn", turnId }, type: "item/completed", data: { item } });

  it("zone_turn_review reads the turn's events and its files through the confined read", async () => {
    const { rpc } = await start();
    sdkCalls.events = vi.fn(async () => [
      completed(3, "t1", { type: "fileChange", changes: [{ path: "/ws/a.ts", kind: "add" }, { path: "/etc/passwd", kind: "update" }] }),
      completed(2, "t1", { type: "agentMessage", text: "Is this what you wanted?" }),
      completed(1, "t0", { type: "agentMessage", text: "earlier" }),
    ]);
    sdkCalls.read = vi.fn(async () => ({ content: "const a = 1;", contentEncoding: "utf8", sizeBytes: 12 }));
    const review = await rpc("zone_turn_review", { threadId: thread, turnId: "t1" });
    expect(sdkCalls.events).toHaveBeenCalledWith({ threadId: thread, types: ["item/completed"], order: "desc", limit: "100" });
    expect(review).toEqual({
      found: true,
      ask: "Is this what you wanted?",
      question: true,
      hostId: "host1",
      more: 0,
      files: [
        { path: "/ws/a.ts", name: "a.ts", openable: true, preview: { kind: "text", text: "const a = 1;", truncated: false } },
        { path: "/etc/passwd", name: "/etc/passwd", openable: false, preview: { kind: "none", note: "Outside this thread's workspace; not shown." } },
      ],
    });
    // Only the file inside the workspace was read, confined to the workspace.
    expect(sdkCalls.read).toHaveBeenCalledTimes(1);
    expect(sdkCalls.read).toHaveBeenCalledWith({ path: "/ws/a.ts", rootPath: "/ws", hostId: "host1" });
  });

  it("zone_turn_review for a turn with no events finds nothing", async () => {
    const { rpc } = await start();
    expect(await rpc("zone_turn_review", { threadId: thread, turnId: "nope" })).toMatchObject({ found: false, ask: "", files: [], more: 0 });
  });

  it("approve sends at once", async () => {
    const { rpc } = await start();
    await rpc("zone_turn_send", { threadId: thread, kind: "approve" });
    expect(sdkCalls.send).toHaveBeenCalledTimes(1);
    expect(sdkCalls.send).toHaveBeenCalledWith({ threadId: thread, mode: "auto", input: [{ type: "text", text: "Одобряю.", mentions: [] }] });
  });

  it("request changes needs text", async () => {
    const { rpc } = await start();
    await expect(rpc("zone_turn_send", { threadId: thread, kind: "changes", text: "   " })).rejects.toThrow(/changes/i);
    await expect(rpc("zone_turn_send", { threadId: thread, kind: "changes" })).rejects.toThrow(/changes/i);
    expect(sdkCalls.send).not.toHaveBeenCalled();
    await rpc("zone_turn_send", { threadId: thread, kind: "changes", text: "Rename the helper" });
    expect(sdkCalls.send).toHaveBeenCalledWith({ threadId: thread, mode: "auto", input: [{ type: "text", text: "Нужны правки: Rename the helper", mentions: [] }] });
  });

  it("the own answer is sent as written, and an empty one is not sent", async () => {
    const { rpc } = await start();
    await expect(rpc("zone_turn_send", { threadId: thread, kind: "own", text: "" })).rejects.toThrow(/answer/i);
    expect(sdkCalls.send).not.toHaveBeenCalled();
    await rpc("zone_turn_send", { threadId: thread, kind: "own", text: "Сделай A, потом B" });
    expect(sdkCalls.send).toHaveBeenCalledTimes(1);
    expect(sdkCalls.send).toHaveBeenCalledWith({ threadId: thread, mode: "auto", input: [{ type: "text", text: "Сделай A, потом B", mentions: [] }] });
  });
});

describe("a form submitted after the item moved on", () => {
  it("keeps the zone's decision and otherwise hands the owner's values over", () => {
    const values = { do: ["Push"] };
    expect(submittedAfterChange("done", values)).toEqual({ answered: false, reason: "answered-in-zone" });
    expect(submittedAfterChange("dismissed", values)).toEqual({ answered: false, reason: "dismissed" });
    expect(submittedAfterChange("removed", values)).toEqual({ answered: false, reason: "dismissed" });
    expect(submittedAfterChange("withdrawn", values)).toEqual({ answered: true, values });
    expect(submittedAfterChange(null, values)).toEqual({ answered: true, values });
  });
});
