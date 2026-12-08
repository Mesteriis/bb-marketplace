import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import plugin from "./server.ts";
import type { ThreadImages } from "./contract.ts";

type EventValue = Record<string, unknown>;
type Listener = (event: EventValue) => void | Promise<void>;
type Start = (signal: AbortSignal) => void | Promise<void>;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => { resolve = complete; });
  return { promise, resolve };
}

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "thread-images-test-"));
  const path = join(dir, "test.png");
  await writeFile(path, "fixture");
  const rows: Array<{ seq: number; type: string; createdAt: number; data: EventValue }> = [];
  const subscriptions = new Map<string, Listener>();
  const services: Start[] = [];
  const invalidations: string[][] = [];
  const disposed: Array<() => void> = [];
  let listCalls = 0;
  let beforeReturn: (() => Promise<void>) | undefined;
  let legacyListener: Listener | undefined;
  let read!: (input: { threadId: string }) => Promise<ThreadImages>;
  const bb = {
    sdk: {
      subscribe({ event, callback }: { event: string; callback: Listener }) {
        subscriptions.set(event, callback);
        return () => { subscriptions.delete(event); };
      },
      threads: { events: { async list(input: { afterSeq: string; types: string[] }) {
        listCalls += 1;
        const page = rows.filter((row) => row.seq > Number(input.afterSeq) && input.types.includes(row.type));
        const hold = beforeReturn;
        beforeReturn = undefined;
        if (hold) await hold();
        return page;
      } } },
      files: { async createPreview() {
        return { baseUrl: "https://preview.invalid", expiresAtMs: Date.now() + 3_600_000 };
      } },
    },
    background: { service(_name: string, { start }: { start: Start }) { services.push(start); } },
    rpc: {
      register(_contract: unknown, handlers: { thread_images: typeof read }) { read = handlers.thread_images; },
      experimental_invalidate(tags: string[]) { invalidations.push(tags); },
    },
    events: { on(_event: string, callback: Listener) { legacyListener = callback; } },
    onDispose(callback: () => void) { disposed.push(callback); },
    log: { warn() {} },
  } as unknown as BbPluginApi;
  await plugin(bb);
  const controller = new AbortController();
  const running = services.map((start) => start(controller.signal));
  t.after(async () => {
    controller.abort();
    await Promise.all(running);
    for (const dispose of disposed) dispose();
    assert.equal(subscriptions.size, 0);
    await rm(dir, { recursive: true, force: true });
  });

  function append(type: string, data: EventValue = {}) {
    const seq = rows.length + 1;
    rows.push({ seq, type, data, createdAt: seq });
  }
  function emit(eventTypes?: string[], id = "seen") {
    return subscriptions.has("thread:changed")
      ? subscriptions.get("thread:changed")!({
        type: "changed", entity: "thread", id, changes: ["events-appended"],
        metadata: eventTypes ? { eventTypes, timelineSequence: rows.length } : undefined,
      })
      : legacyListener?.({ thread: { id }, sequence: rows.length });
  }
  return {
    read: (id = "seen") => read({ threadId: id }),
    emit, append, invalidations,
    count: () => listCalls,
    appendImage: () => append("item/completed", { item: { id: "image", type: "imageView", path } }),
    connect: (reconnected: boolean) => subscriptions.get("realtime:connection")?.({ state: "connected", reconnected }),
    holdNextRead: (hold: () => Promise<void>) => { beforeReturn = hold; },
  };
}

test("ignores typed text deltas even after a gallery has been read", async (t) => {
  const stand = await fixture(t);
  await stand.read();
  stand.append("item/agentMessage/delta");
  await stand.emit(["item/agentMessage/delta"]);
  await stand.emit(["item/reasoning/textDelta", "item/agentMessage/delta"]);
  await stand.emit(["item/completed"], "unopened");
  assert.equal(stand.count(), 1);
  assert.deepEqual(stand.invalidations, []);
});

test("updates on image reads, mixed batches and untyped notifications", async (t) => {
  const stand = await fixture(t);
  await stand.read();
  stand.appendImage();
  await stand.emit(["item/agentMessage/delta", "item/completed"]);
  assert.deepEqual(stand.invalidations, [["thread:seen"]]);
  assert.equal((await stand.read()).images[0]?.name, "test.png");

  stand.append("item/started", { item: { id: "assistant", type: "agentMessage" } });
  await stand.emit();
  assert.deepEqual(stand.invalidations, [["thread:seen"], ["thread:seen"]]);
  assert.deepEqual((await stand.read()).messages, [{ id: "assistant", turnId: null, startedAt: 2 }]);
});

test("catches up when the last image arrives during an in-flight event read", async (t) => {
  const stand = await fixture(t);
  await stand.read();
  const didRead = deferred();
  const release = deferred();
  stand.holdNextRead(() => {
    didRead.resolve();
    return release.promise;
  });
  stand.append("item/started");
  const first = stand.emit(["item/started"]);
  await didRead.promise;
  stand.appendImage();
  const second = stand.emit(["item/completed"]);
  release.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(stand.invalidations, [["thread:seen"]]);
  assert.equal((await stand.read()).images[0]?.key, "image");
});

for (const reconnected of [false, true]) {
  test(`rechecks a viewed thread after realtime ${reconnected ? "reconnect" : "connect"}`, async (t) => {
    const stand = await fixture(t);
    await stand.read();
    stand.appendImage();
    await stand.connect(reconnected);
    assert.deepEqual(stand.invalidations, [["thread:seen"]]);
    assert.equal((await stand.read()).images[0]?.key, "image");
  });
}
