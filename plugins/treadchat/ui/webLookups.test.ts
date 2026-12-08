// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { geocode } from "./webLookups";

describe("the page's lookup caches", () => {
  it("a failure of a request that was evicted does not drop the newer request for the same name", async () => {
    let rejectOld: (error: Error) => void = () => undefined;
    let first = true;
    const call = vi.fn((_method: string, input: { name: string }) =>
      first && input.name === "place a"
        ? new Promise<never>((_, reject) => {
            first = false;
            rejectOld = reject;
          })
        : Promise.resolve({ ok: true as const, lat: 1, lng: 2 }),
    );
    const rpc = { call } as never;
    const old = geocode(rpc, "place a", null);
    for (let i = 0; i < 500; i++) await geocode(rpc, `filler ${i}`, null);
    await geocode(rpc, "place a", null);
    const calls = call.mock.calls.length;
    rejectOld(new Error("late failure"));
    expect((await old).ok).toBe(false);
    await geocode(rpc, "place a", null);
    expect(call.mock.calls.length).toBe(calls);
  });

  it("remember the last 500 place names and ask again for older ones", async () => {
    const call = vi.fn(async (_method: string, input: { name: string }) => ({ ok: true as const, lat: input.name.length, lng: 0 }));
    const rpc = { call } as never;
    for (let i = 0; i < 600; i++) await geocode(rpc, `place ${i}`, null);
    expect(call).toHaveBeenCalledTimes(600);
    await geocode(rpc, "place 599", null);
    expect(call).toHaveBeenCalledTimes(600);
    await geocode(rpc, "place 0", null);
    expect(call).toHaveBeenCalledTimes(601);
  });
});
