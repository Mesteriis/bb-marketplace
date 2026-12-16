import { describe, expect, it } from "vitest";
import { checkManifestPaths, isInsideRoot, parseCopyManifest } from "../../src/core/copy-manifest.ts";

const manifest = (from: string, to: string) => ({
  copied: [{ from, to, bytes: 10 }],
  skipped: [],
});

describe("checkManifestPaths", () => {
  it("accepts paths inside both roots", () => {
    expect(checkManifestPaths(manifest("/s/old/a/b.txt", "/s/new/a/b.txt"), "/s/old", "/s/new")).toEqual([]);
  });

  it("rejects traversal and foreign paths", () => {
    expect(checkManifestPaths(manifest("/s/old/a", "/s/new/../x"), "/s/old", "/s/new")).toEqual([
      "Путь с «..»: /s/new/../x",
    ]);
    expect(checkManifestPaths(manifest("/etc/passwd", "/s/new/a"), "/s/old", "/s/new")).toEqual([
      "Источник вне хранилища старого треда: /etc/passwd",
    ]);
    expect(checkManifestPaths(manifest("/s/old/a", "/s/newer/a"), "/s/old", "/s/new")).toEqual([
      "Назначение вне хранилища нового треда: /s/newer/a",
    ]);
  });

  it("requires absolute paths", () => {
    expect(checkManifestPaths({ copied: [{ from: "old/a", to: "/s/new/a", bytes: 1 }], skipped: [{ path: "x/y", bytes: 2 }] }, "/s/old", "/s/new")).toEqual([
      "Путь не абсолютный: old/a",
      "Путь не абсолютный: x/y",
    ]);
  });

  it("cuts a long path in a problem to 300 characters", () => {
    const long = `/etc/${"n".repeat(500)}`;
    expect(checkManifestPaths(manifest(long, "/s/new/a"), "/s/old", "/s/new")).toEqual([
      `Источник вне хранилища старого треда: ${long.slice(0, 300)}…`,
    ]);
  });

  it("does not take a path with a .. segment as inside", () => {
    expect(isInsideRoot("/s/new", "/s/new/../x")).toBe(false);
    expect(isInsideRoot("/s/new", "s/new/x")).toBe(false);
    expect(isInsideRoot("/s/new", "/s/new/x")).toBe(true);
  });

  it("treats a trailing slash on a root as the same root", () => {
    expect(checkManifestPaths(manifest("/s/old/a", "/s/new/a"), "/s/old/", "/s/new/")).toEqual([]);
  });

  it("refuses everything under an empty root", () => {
    expect(checkManifestPaths(manifest("/s/old/a", "/s/new/a"), "", "/")).toEqual([
      "Источник вне хранилища старого треда: /s/old/a",
      "Назначение вне хранилища нового треда: /s/new/a",
    ]);
  });
});

describe("parseCopyManifest", () => {
  it("returns null for broken json and wrong shape", () => {
    expect(parseCopyManifest("{")).toBeNull();
    expect(parseCopyManifest('{"copied":"x"}')).toBeNull();
    expect(parseCopyManifest('{"copied":[{"from":"/a","to":"/b","bytes":-1}],"skipped":[]}')).toBeNull();
    expect(parseCopyManifest('{"copied":[{"from":"/a","to":"/b","bytes":1.5}],"skipped":[]}')).toBeNull();
  });

  it("reads the documented shape and drops sha256 and unknown keys", () => {
    const json = JSON.stringify({
      copied: [{ from: "/s/old/a", to: "/s/new/a", bytes: 3, sha256: "abc", extra: 1 }],
      skipped: [{ path: "/s/old/big", bytes: 5000000 }],
      note: "x",
    });
    expect(parseCopyManifest(json)).toEqual({
      copied: [{ from: "/s/old/a", to: "/s/new/a", bytes: 3 }],
      skipped: [{ path: "/s/old/big", bytes: 5000000 }],
    });
  });

  it("accepts a manifest without a skipped list", () => {
    expect(parseCopyManifest('{"copied":[]}')).toEqual({ copied: [], skipped: [] });
  });
});
