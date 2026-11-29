import { describe, expect, it } from "vitest";
import { negotiateApi, pickBinary } from "./api-version.ts";

describe("extension API negotiation", () => {
  it.each(["^1", ">=1 <3", ">=1.0.0 <1.1.0", "~1.0", "1", "1.0.0"])(
    "selects the current version for %s",
    (range) => expect(negotiateApi(range)).toEqual({ ok: true, version: 1 }),
  );

  it.each(["^2", "<1", ">=1 <1", "~1.1", "1.0.1", "1.0.0-rc.1", "", "1 || 2", ">=  1 x", "01.0.0"])(
    "refuses incompatible or unsupported range %j",
    (range) => expect(negotiateApi(range)).toEqual({ ok: false, reason: "incompatible" }),
  );

  it("uses the explicitly offered API and excludes the upper bound", () => {
    expect(negotiateApi(">=1 <3", 2)).toEqual({ ok: true, version: 2 });
    expect(negotiateApi(">=1 <3", 3)).toEqual({ ok: false, reason: "incompatible" });
  });

  it.each([
    ["^0.x", 0, 0],
    ["<=1", 1, 1],
    [">0 <2", 1, 1],
    ["1.x", 1, 1],
    ["1.0.X", 1, 1],
    ["*", 1, 1],
    ["X.2.3", 1, 1],
    ["=1", 1, 1],
    ["<=1.x", 1, 1],
    [">1.x", 2, 2],
  ])("negotiates %s with offered API %i", (range, offered, version) => {
    expect(negotiateApi(range, offered)).toEqual({ ok: true, version });
  });

  it.each(["1.x", "<1.x", ">1.x", "<*", ">*"])("honors wildcard boundaries for %s", (range) => {
    const offered = range === "1.x" ? 2 : 1;
    expect(negotiateApi(range, offered)).toEqual({ ok: false, reason: "incompatible" });
  });

  it("refuses a non-integer offered API", () => {
    expect(negotiateApi("^1", 1.5)).toEqual({ ok: false, reason: "incompatible" });
  });
});

describe("native binary selection", () => {
  const entry = { kind: "native", binaries: { "darwin-arm64": "bin/x" } } as const;

  it("picks the binary for the exact platform and architecture", () => {
    expect(pickBinary(entry, "darwin", "arm64")).toBe("bin/x");
  });

  it("returns null for a missing target or a Node entry", () => {
    expect(pickBinary(entry, "linux", "x64")).toBeNull();
    expect(pickBinary({ kind: "node", main: "dist/index.js" }, "darwin", "arm64")).toBeNull();
  });
});
