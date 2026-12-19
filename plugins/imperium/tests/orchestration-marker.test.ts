// P3D-01 (T107); лежит в tests/: вызовы spawnThread/sendToThread вне orchestration запрещены тестом границ.
// строитель маркера ядра принимается адаптером потоков — ровно один маркер; текст без маркера отвергается.
import { describe, expect, it } from "vitest";
import { createFakeBb } from "./support/fake-bb.ts";
import { buildMessageMarker, withMessageMarker } from "../src/core/orchestration/dispatcher/message-marker.ts";
import type { SpawnThreadRequest } from "../src/core/ports/index.ts";
import { createThreadsAdapter } from "../src/adapters/bb/threads.ts";

const REQUEST = {
  projectId: "p1", prompt: "go", providerId: "claude-code", model: "claude-sonnet-5-5", environment: { type: "project-default" }, title: "t",
  metadata: { clusterId: "c", dispatchId: "d", assignmentId: "a", attemptId: "t", epoch: 1, fence: 1, payloadHash: "h" },
} satisfies SpawnThreadRequest;

describe("маркер сообщения и адаптер потоков", () => {
  it("текст со строителем принят: хост получил его ровно с одним маркером, outbox.id сохранён", async () => {
    const fake = createFakeBb();
    const port = createThreadsAdapter({ threads: fake.sdk.threads, defaultTimeoutMs: 20 });
    const spawned = await port.spawnThread(REQUEST);
    if (!spawned.ok) throw new Error("spawn");
    const text = withMessageMarker("ob-7", "шаг");
    expect(await port.sendToThread({ threadId: spawned.value.id, text })).toMatchObject({ ok: true });
    expect(fake.controls.sentMessages(spawned.value.id)).toEqual(["шаг\n⟦imperium:msg:ob-7⟧"]);
    expect(buildMessageMarker("ob-7")).toBe("⟦imperium:msg:ob-7⟧");
  });

  it("текст без маркера адаптер отвергает, хост не вызывается", async () => {
    const fake = createFakeBb();
    const port = createThreadsAdapter({ threads: fake.sdk.threads, defaultTimeoutMs: 20 });
    const spawned = await port.spawnThread(REQUEST);
    if (!spawned.ok) throw new Error("spawn");
    expect(await port.sendToThread({ threadId: spawned.value.id, text: "шаг" })).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request" } });
    expect(fake.controls.sentMessages(spawned.value.id)).toEqual([]);
  });
});
