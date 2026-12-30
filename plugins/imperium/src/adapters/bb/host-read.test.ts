import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHostReader } from "./host-read.ts";

class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly body = "") {
    super(`${status} ${code}`);
  }
}

describe("createHostReader: чтение хоста с пределом времени и отменой", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("успех → ok со значением; в вызов передан сигнал", async () => {
    const read = createHostReader({ defaultTimeoutMs: 1000 });
    let seen: AbortSignal | undefined;
    const result = await read(undefined, async (signal) => { seen = signal; return 7; });
    expect(result).toEqual({ ok: true, value: 7 });
    expect(seen?.aborted).toBe(true); // после завершения сигнал снят: новых хостовых вызовов не будет
  });
  it("вызов не вернулся за предел → AdapterTimeout (чтение), сигнал отменён", async () => {
    const read = createHostReader({ defaultTimeoutMs: 1000 });
    let seen: AbortSignal | undefined;
    const pending = read(undefined, (signal) => { seen = signal; return new Promise<number>(() => undefined); });
    await vi.advanceTimersByTimeAsync(1000);
    const result = await pending;
    expect(result).toEqual({ ok: false, error: { code: "AdapterTimeout", message: "host call timed out after 1000 ms" } });
    expect(seen?.aborted).toBe(true);
  });
  it("CallOptions.timeoutMs перекрывает предел по умолчанию; нечисловое и неположительное значение — не перекрывает", async () => {
    const read = createHostReader({ defaultTimeoutMs: 1000 });
    const slow = read({ timeoutMs: 50 }, () => new Promise<number>(() => undefined));
    await vi.advanceTimersByTimeAsync(50);
    expect((await slow)).toMatchObject({ ok: false, error: { code: "AdapterTimeout", message: "host call timed out after 50 ms" } });
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      const p = read({ timeoutMs: bad }, () => new Promise<number>(() => undefined));
      await vi.advanceTimersByTimeAsync(1000);
      expect(await p, String(bad)).toMatchObject({ ok: false, error: { message: "host call timed out after 1000 ms" } });
    }
  });
  it("отмена до вызова → AdapterUnavailable, вызов хоста не сделан", async () => {
    const read = createHostReader({ defaultTimeoutMs: 1000 });
    const controller = new AbortController();
    controller.abort();
    let called = 0;
    const result = await read({ signal: controller.signal }, async () => { called += 1; return 1; });
    expect(result).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    expect(called).toBe(0);
  });
  it("отмена во время вызова → AdapterUnavailable", async () => {
    const read = createHostReader({ defaultTimeoutMs: 1000 });
    const controller = new AbortController();
    const pending = read({ signal: controller.signal }, () => new Promise<number>(() => undefined));
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", message: "host call aborted" } });
  });
  it("исключение хоста классифицируется: 501 → Unsupported, 4xx → Rejected, сеть → Unavailable; оригинал — в originalDetail", async () => {
    const read = createHostReader({ defaultTimeoutMs: 1000 });
    expect(await read(undefined, async () => { throw new HttpError(501, "not_implemented"); })).toMatchObject({ ok: false, error: { code: "AdapterUnsupported" } });
    expect(await read(undefined, async () => { throw new HttpError(403, "forbidden"); })).toMatchObject({ ok: false, error: { code: "AdapterRejected" } });
    expect(await read(undefined, async () => { throw new Error("connection lost"); })).toMatchObject({
      ok: false, error: { code: "AdapterUnavailable", originalDetail: "connection lost" },
    });
  });
  it("вызов, бросивший синхронно (до возврата обещания), не выходит исключением", async () => {
    const read = createHostReader({ defaultTimeoutMs: 1000 });
    const result = await read(undefined, (() => { throw new Error("sync boom"); }) as () => Promise<number>);
    expect(result).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", originalDetail: "sync boom" } });
  });
  it("404 не читается как «тред не найден»: reason не thread_not_found", async () => {
    const read = createHostReader({ defaultTimeoutMs: 1000 });
    const result = await read(undefined, async () => { throw new HttpError(404, "not_found"); });
    expect(result).toMatchObject({ ok: false, error: { code: "AdapterRejected" } });
    expect(result.ok ? null : result.error.reason).toBeUndefined();
  });
  it("404 route_not_found → AdapterUnsupported (метода у хоста нет)", async () => {
    const read = createHostReader({ defaultTimeoutMs: 1000 });
    expect(await read(undefined, async () => { throw new HttpError(404, "route_not_found"); })).toMatchObject({ ok: false, error: { code: "AdapterUnsupported" } });
  });
});
