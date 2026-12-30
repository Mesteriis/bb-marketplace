import { describe, expect, it } from "vitest";
import { createClock } from "./clock.ts";

describe("createClock", () => {
  it("отдаёт мс источника как есть", () => {
    expect(createClock(() => 1_700_000_000_123).now()).toBe(1_700_000_000_123);
  });
  it("по умолчанию — целые мс системных часов", () => {
    const t = createClock().now();
    expect(Number.isSafeInteger(t) && t > 1_700_000_000_000).toBe(true);
  });
});
