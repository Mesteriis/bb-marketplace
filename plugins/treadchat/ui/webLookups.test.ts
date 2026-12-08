// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { geocode } from "./webLookups";

describe("the page's lookup caches", () => {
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
