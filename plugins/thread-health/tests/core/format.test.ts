import { describe, expect, it } from "vitest";
import { formatMb } from "../../src/core/format.ts";

describe("formatMb", () => {
  it.each([
    [59_600_000, "59,6 МБ"],
    [8_000_000, "8 МБ"],
    [999, "0 МБ"],
    [4_100_000_000, "4100 МБ"],
  ])("formats %i bytes as %s", (bytes, expected) => {
    expect(formatMb(bytes)).toBe(expected);
  });
});
