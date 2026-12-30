// P3D-03f: проход удался, только если удались все его чтения; ожидания литералами из карточки.
import { describe, expect, it } from "vitest";
import { watchReads } from "./read-failures.ts";

type Reads = Parameters<typeof watchReads>[0];
const OK = { ok: true, value: {} } as never;
const refused = (reason: string) => ({ ok: false, error: { code: "AdapterRejected", reason } }) as never;
const port = (over: Partial<Reads>): Reads => ({
  getThread: async () => OK, listThreads: async () => OK, listThreadEvents: async () => OK, ...over,
});

describe("watchReads", () => {
  it("чтений не было — не удача", () => {
    expect(watchReads(port({})).succeeded()).toBe(false);
  });
  it("часть чтений отказала — не удача, отказ назван; удачное чтение после отказа его не отменяет", async () => {
    const watched = watchReads(port({ getThread: async () => refused("invalid_response") }));
    await watched.port.listThreads({} as never);
    await watched.port.getThread({ threadId: "th1" });
    await watched.port.listThreadEvents({ threadId: "th2" } as never);
    expect(watched.succeeded()).toBe(false);
    expect(watched.failure()).toEqual({ code: "invalid_response", threadId: "th1" });
  });
  it("все чтения удались, «тред не найден» — тоже удавшееся чтение", async () => {
    const watched = watchReads(port({ getThread: async () => refused("thread_not_found") }));
    await watched.port.getThread({ threadId: "th1" });
    await watched.port.listThreads({} as never);
    expect(watched.succeeded()).toBe(true);
    expect(watched.failure()).toBeUndefined();
  });
});
