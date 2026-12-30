// D893, п. 3: после выгрузки ни вызова хоста, ни единицы работы — проверка и до ожидания, и после него.
import { describe, expect, it } from "vitest";
import type { ThreadsPort } from "../../core/ports/index.ts";
import type { UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { guardedThreads, guardedUnitOfWork } from "./disposal-guard.ts";

const harness = () => {
  let gone = false;
  const calls: string[] = [];
  const alive = () => {
    if (gone) throw new Error("unloaded");
  };
  let finish!: (value: string) => void;
  const threads = guardedThreads({ getThread: async () => (calls.push("get"), new Promise<string>((resolve) => (finish = resolve))) } as unknown as ThreadsPort, alive);
  const uow = guardedUnitOfWork({ run: () => (calls.push("run"), { ok: true }), read: () => (calls.push("read"), 1) } as unknown as UnitOfWork, alive);
  return { calls, threads, uow, finish: (value: string) => finish(value), unload: () => void (gone = true) };
};

describe("guardedThreads и guardedUnitOfWork", () => {
  it("пока не выгружен — вызовы проходят и результат отдаётся", async () => {
    const t = harness();
    const got = t.threads.getThread({ threadId: "th" });
    t.finish("снимок");
    await expect(got).resolves.toBe("снимок");
    expect([t.uow.read(() => 0), t.uow.run(() => 0)]).toEqual([1, { ok: true }]);
  });

  it("выгрузили во время ожидания — ответ хоста не отдаётся", async () => {
    const t = harness();
    const got = t.threads.getThread({ threadId: "th" });
    t.unload();
    t.finish("снимок");
    await expect(got).rejects.toThrow("unloaded");
  });

  it("после выгрузки хост не зовётся и база не читается и не пишется", async () => {
    const t = harness();
    t.unload();
    await expect(t.threads.getThread({ threadId: "th" })).rejects.toThrow("unloaded");
    expect(() => t.uow.read(() => 0)).toThrow("unloaded");
    expect(() => t.uow.run(() => 0)).toThrow("unloaded");
    expect(t.calls).toEqual([]);
  });
});
