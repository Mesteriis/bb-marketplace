import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import plugin from "../server";

const THREAD = "thr_1";

const question = (extra: Record<string, unknown> = {}) => ({
  id: "do",
  title: "What now?",
  question: { fields: [{ id: "do", label: "What to do", type: "multi", options: ["Commit", "Push"] }] },
  ...extra,
});
const view = (items: unknown[], title = "Ship it") => ({ title, sections: [{ items }] });

async function start(sdk: Record<string, unknown> = {}) {
  const host = createFakePluginHost({
    pluginId: "makosh-treadchat",
    sdk: { threads: { get: async () => ({ id: THREAD, archivedAt: null }), ...((sdk.threads as object) ?? {}) } } as never,
  });
  await plugin(host.bb);
  const ask = async (input: unknown) => {
    const result = await host.harness.behavior.callAgentTool("ask_owner", input, { threadId: THREAD });
    if (typeof result === "string") throw new Error(result);
    const part = result.content[0];
    return { isError: result.isError === true, data: JSON.parse(part && "text" in part ? part.text : "null") };
  };
  const rpc = (method: string, input: unknown) => host.harness.behavior.callRpc(method, input) as Promise<any>;
  return { host, ask, rpc };
}

describe("ask_owner tool", () => {
  it("ask_owner is offered with the instructions", async () => {
    const { host } = await start();
    const configured = await host.harness.behavior.resolveAgentConfiguration({
      thread: { id: THREAD, parentThreadId: null },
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
    expect(host.harness.realtimeSignals.map((signal) => signal.channel)).toContain("treadchat-zone-published");
    expect(host.harness.realtimeSignals.find((signal) => signal.channel === "treadchat-zone-published")?.payload).toEqual({
      threadId: THREAD,
      viewId: published.data.viewId,
    });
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
    expect((await bad(Array.from({ length: 21 }, (_, i) => field({ id: `f${i}` })))).data.issues).toHaveLength(1);
    expect((await bad([field({ options: [] })])).data.issues).toHaveLength(1);
    // Nothing was stored.
    expect((await ask({ op: "state" })).data.views).toEqual([]);
  });
});

describe("zone RPC", () => {
  it("message buttons send at once", async () => {
    const send = vi.fn(async () => ({}));
    const { ask, rpc } = await start({ threads: { send } });
    const { data } = await ask({
      op: "publish",
      view: view([{ id: "row", title: "Row", actions: [{ type: "message", label: "Post and close", text: "Post it" }] }]),
    });
    const stored = await rpc("zone_action", { viewId: data.viewId, itemId: "row", index: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ threadId: THREAD, mode: "auto", input: [{ type: "text", text: "Post it", mentions: [] }] });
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
    expect((await rpc("zone_list", { threadId: THREAD })).views).toHaveLength(1);
    expect((await rpc("zone_get", { viewId: data.viewId })).id).toBe(data.viewId);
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
    expect(request).toMatchObject({ threadId: THREAD, rendererId: "treadchat-ask", timeoutMs: 7 * 24 * 60 * 60 * 1000 });
    expect(request.payload).toMatchObject({ id: "do", question: { fields: [{ id: "do" }] } });
    host.harness.behavior.submitInteraction(request.id, { do: ["Commit", "Push"] });
    const result = await pending;
    expect(result.data).toEqual({ answered: true, values: { do: ["Commit", "Push"] } });
    const [stored] = (await rpc("zone_list", { threadId: THREAD })).views;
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

  it("a dismissed wait reports dismissed", async () => {
    const { host, ask } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await vi.waitFor(() => expect(host.harness.inspection.pendingInteractions).toHaveLength(1));
    host.harness.behavior.cancelInteraction(host.harness.inspection.pendingInteractions[0]!.id);
    expect((await pending).data).toEqual({ answered: false, reason: "dismissed" });
  });

  it("timeout leaves the item open", async () => {
    const { host, ask, rpc } = await start();
    const pending = ask({ op: "publish", view: view([question()]), wait: true });
    await vi.waitFor(() => expect(host.harness.inspection.pendingInteractions).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(7 * 24 * 60 * 60 * 1000);
    expect((await pending).data).toEqual({ answered: false, reason: "timeout" });
    const [stored] = (await rpc("zone_list", { threadId: THREAD })).views;
    expect(stored.items.do?.state ?? "open").toBe("open");
  });
});

describe("treadchat CLI zone commands", () => {
  it("publish --file and state", async () => {
    const { host, rpc } = await start();
    const dir = await mkdtemp(join(tmpdir(), "treadchat-"));
    const file = join(dir, "view.json");
    await writeFile(file, JSON.stringify(view([question()])));
    const run = (argv: string[]) => host.harness.behavior.runCli(argv, { threadId: THREAD, cwd: dir } as never);
    const published = await run(["publish", "--file", file]);
    expect(published.exitCode).toBe(0);
    expect(published.stdout).toContain("Published");
    const state = await run(["state"]);
    expect(state.exitCode).toBe(0);
    expect(state.stdout).toContain("[open] do");
    expect((await run(["list"])).stdout).toContain("Ship it");
    expect((await run(["hide"])).exitCode).toBe(0);
    expect((await rpc("zone_list", { threadId: THREAD })).views[0].hiddenAt).not.toBeNull();
    const bad = await run(["publish", "--file", join(dir, "missing.json")]);
    expect(bad.exitCode).toBe(1);
  });
});
