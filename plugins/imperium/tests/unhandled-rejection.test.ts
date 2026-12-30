// P3C-02e (5), (9): сторож необработанных отклонений адаптера потоков на неожиданных ответах SDK.
// Лежит в tests/: слушатель `process.on("unhandledRejection")` и таймер запрещены в src/core.
import { describe, expect, it, vi } from "vitest";
import { createThreadsAdapter, type ThreadsSdk } from "../src/adapters/bb/threads.ts";
import { runSpawn } from "../src/core/orchestration/dispatch/spawn-flow.ts";
import type { SpawnThreadRequest } from "../src/core/ports/index.ts";
import { FULL, createHarness } from "./support/dispatch-harness.ts";
import { createFakeBb } from "./support/fake-bb.ts";

/** Обработчики vitest на время прогона снимаются: брошенное обещание видит только сторож. */
async function unhandledDuring(work: () => Promise<void>): Promise<unknown[]> {
  const seen: unknown[] = [];
  const listener = (reason: unknown) => seen.push(reason);
  const saved = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", listener);
  try {
    await work();
    await new Promise((resolve) => setTimeout(resolve, 30));
  } finally {
    process.off("unhandledRejection", listener);
    for (const previous of saved) process.on("unhandledRejection", previous);
  }
  return seen;
}

const BAD_REPLIES: readonly unknown[] = [null, undefined, "x", 7, {}, { id: "" }, { id: 5 }];
const replies = (reply: unknown) => vi.fn(async () => reply as never);

function port(overrides: Partial<ThreadsSdk>) {
  const fake = createFakeBb();
  return createThreadsAdapter({ threads: { ...fake.sdk.threads, ...overrides }, defaultTimeoutMs: 500 });
}

describe("сторож unhandledRejection", () => {
  it("контроль: намеренно брошенное обещание ловится", async () => {
    const seen = await unhandledDuring(async () => {
      void Promise.reject(new Error("dropped"));
    });
    expect(seen).toEqual([new Error("dropped")]);
  });

  it("(1), (9): негодный ответ spawn — 0 чтений метаданных и 0 событий", async () => {
    const getPluginMetadata = replies({});
    const codes: string[] = [];
    const seen = await unhandledDuring(async () => {
      for (const reply of BAD_REPLIES) {
        const res = await port({ spawn: replies(reply), getPluginMetadata }).spawnThread(FULL as SpawnThreadRequest);
        codes.push(res.ok ? "ok" : res.error.code);
      }
    });
    expect(seen).toEqual([]);
    expect(codes).toEqual(Array<string>(7).fill("AdapterUnknownOutcome"));
    expect(getPluginMetadata).toHaveBeenCalledTimes(0);
  });

  it("(2), (9): негодный ответ get — 0 чтений метаданных и 0 событий", async () => {
    const getPluginMetadata = replies({});
    const codes: string[] = [];
    const seen = await unhandledDuring(async () => {
      for (const reply of BAD_REPLIES) {
        const res = await port({ get: replies(reply), getPluginMetadata }).getThread({ threadId: "t" });
        codes.push(res.ok ? "ok" : res.error.code);
      }
    });
    expect(seen).toEqual([]);
    expect(codes).toEqual(Array<string>(7).fill("AdapterRejected"));
    expect(getPluginMetadata).toHaveBeenCalledTimes(0);
  });

  it("(3): список с негодной строкой — 0 событий", async () => {
    let code = "";
    const seen = await unhandledDuring(async () => {
      const res = await port({ list: replies([{ id: "a" }, null, { id: "c" }]) }).listThreads({});
      code = res.ok ? "ok" : res.error.code;
    });
    expect(seen).toEqual([]);
    expect(code).toBe("AdapterRejected");
  });

  it("(4): сквозной запуск на стенде диспетчера — 0 событий", async () => {
    const h = createHarness();
    try {
      vi.spyOn(h.fake.sdk.threads, "spawn").mockResolvedValue(null as never);
      const seen = await unhandledDuring(async () => {
        runSpawn(h.deps, "d1", FULL);
        await h.dispatcher.tick();
      });
      expect(seen).toEqual([]);
      expect(h.one("SELECT state FROM remote_dispatch WHERE dispatch_id = 'd1'")).toEqual({ state: "unknown" });
    } finally {
      h.close();
    }
  });
});
