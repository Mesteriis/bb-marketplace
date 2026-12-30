import { describe, expect, it } from "vitest";
import { DEFAULT_TIME_ZONE, formatDate, formatNumber } from "./format.ts";

const MOMENT = Date.UTC(2026, 11, 19, 23, 30);

describe("formatDate", () => {
  it("Europe/Madrid is UTC+1 in December and crosses midnight", () => {
    expect(formatDate(MOMENT, "Europe/Madrid")).toBe("20.12.2026, 00:30");
  });
  it("UTC keeps the same instant on the previous day", () => {
    expect(formatDate(MOMENT, "UTC")).toBe("19.12.2026, 23:30");
  });
  it("uses the 24-hour clock at midnight", () => {
    expect(formatDate(Date.UTC(2026, 0, 1, 0, 5), "UTC")).toBe("01.01.2026, 00:05");
  });
  it("rejects an unknown time zone with its name in the message", () => {
    expect(() => formatDate(MOMENT, "Mars/Olympus")).toThrow(/Mars\/Olympus/);
  });
  it("rejects a non-finite instant", () => {
    expect(() => formatDate(Number.NaN, "UTC")).toThrow(/NaN/);
  });
});

describe("default time zone (M08, R06-05)", () => {
  it("is Europe/Madrid", () => {
    expect(DEFAULT_TIME_ZONE).toBe("Europe/Madrid");
  });
  it("formatDate without a zone uses Madrid (UTC+1 in December, UTC+2 in July)", () => {
    expect(formatDate(MOMENT)).toBe("20.12.2026, 00:30");
    expect(formatDate(Date.UTC(2026, 6, 1, 12, 0))).toBe("01.07.2026, 14:00");
  });
});

describe("formatNumber", () => {
  it("negative zero is «0» (D-01)", () => {
    expect(formatNumber(-0)).toBe("0");
  });
  it("a negative that rounds to zero is «0», not «-0»", () => {
    expect(formatNumber(-0.0001)).toBe("0");
  });
  it("negatives keep the sign", () => {
    expect(formatNumber(-1234.5)).toBe("-1\u00a0234,5");
  });
  it("binary representation noise is rounded to three decimals (D-02)", () => {
    expect(formatNumber(0.1 + 0.2)).toBe("0,3");
    expect(formatNumber(1.005 * 3)).toBe("3,015");
    expect(formatNumber(1234567.891)).toBe("1\u00a0234\u00a0567,891");
  });
  it("rejects non-finite numbers", () => {
    expect(() => formatNumber(Number.POSITIVE_INFINITY)).toThrow(/Infinity/);
  });
  it("groups with a no-break space and uses a decimal comma", () => {
    expect(formatNumber(1234.5)).toBe("1\u00a0234,5");
  });
  it("leaves small numbers alone", () => {
    expect(formatNumber(7)).toBe("7");
    expect(formatNumber(0)).toBe("0");
  });
  it("groups millions", () => {
    expect(formatNumber(1234567)).toBe("1\u00a0234\u00a0567");
  });
});
