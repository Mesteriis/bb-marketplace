import { describe, expect, it } from "vitest";
import { ExtensionManifest, parseManifest } from "./manifest.ts";

const nodeManifest = {
  id: "makosh.source-viewer",
  name: "Source Viewer",
  version: "1.2.3-rc.1+build.7",
  description: "Reads source files",
  author: "Makosh",
  api: "^1",
  entry: { kind: "node", main: "dist/index.js" },
  contributes: {
    viewers: [{
      id: "source",
      title: "Source",
      match: { extensions: [".ts"], signatures: ["7f454c46"], mime: ["text/plain"] },
      priority: 10,
      maxBytes: 4096,
    }],
  },
  permissions: ["read"],
};

describe("extension manifest", () => {
  it("parses a Node viewer and preserves its declarations", () => {
    expect(parseManifest(nodeManifest)).toEqual({ ok: true, manifest: nodeManifest });
  });

  it("parses a native provider with a single target", () => {
    const manifest = {
      ...nodeManifest,
      id: "com.example.git-provider",
      entry: { kind: "native", binaries: { "darwin-arm64": "bin/x" } },
      contributes: {
        providers: [{
          kind: "git-ro",
          title: "Git",
          profileSchema: { repository: { type: "string" } },
          capabilities: { list: "yes", stat: "yes", read: "yes", seek: "runtime", probe: "yes" },
        }],
      },
      permissions: ["network", "spawn"],
    };
    expect(parseManifest(manifest)).toEqual({ ok: true, manifest });
  });

  it.each(["metadata", "commands"])("refuses reserved contribution %s even for an empty array", (kind) => {
    const input = { ...nodeManifest, contributes: { [kind]: [] } };
    expect(parseManifest(input)).toMatchObject({ ok: false, reason: "reserved_kind" });
    expect(ExtensionManifest.safeParse(input).success).toBe(false);
  });

  it.each(["../x", "owner/name", "owner..name", "owner.my name", "single", "owner."])("rejects id %s", (id) => {
    expect(parseManifest({ ...nodeManifest, id })).toMatchObject({ ok: false, reason: "schema" });
  });

  it.each(["1.2", "01.2.3", "1.2.3-01"])("rejects invalid package version %s", (version) => {
    expect(parseManifest({ ...nodeManifest, version })).toMatchObject({ ok: false, reason: "schema" });
  });

  it("accepts a valid API range even if Commander cannot negotiate it", () => {
    expect(parseManifest({ ...nodeManifest, api: "^2" })).toMatchObject({ ok: true });
    expect(parseManifest({ ...nodeManifest, api: "nonsense" })).toMatchObject({ ok: false, reason: "schema" });
  });

  it.each(["../x", "dist/../x", "dist\\..\\x", "/bin/x", "\\bin\\x", "C:\\bin\\x", "C:bin/x", ".", ""])(
    "rejects unsafe entry path %j for either entry kind",
    (path) => {
      expect(parseManifest({ ...nodeManifest, entry: { kind: "node", main: path } }))
        .toMatchObject({ ok: false, reason: "schema" });
      expect(parseManifest({ ...nodeManifest, entry: { kind: "native", binaries: { "darwin-arm64": path } } }))
        .toMatchObject({ ok: false, reason: "schema" });
    },
  );

  it.each([{}, { "not-a-platform": "bin/x" }, { "bogus-x64": "bin/x" }])(
    "refuses native entry with no valid platform in %j",
    (binaries) => {
      const input = { ...nodeManifest, entry: { kind: "native", binaries } };
      expect(parseManifest(input)).toMatchObject({ ok: false, reason: "platform_missing" });
      expect(ExtensionManifest.safeParse(input).success).toBe(false);
    },
  );

  it("rejects an invalid platform key alongside a valid target", () => {
    const entry = { kind: "native", binaries: { "darwin-arm64": "bin/x", darwin: "bin/y" } };
    expect(parseManifest({ ...nodeManifest, entry })).toMatchObject({ ok: false, reason: "schema" });
  });

  it.each(["netbsd-x64", "cygwin-x64"])("accepts Node platform key %s", (target) => {
    const entry = { kind: "native", binaries: { [target]: "bin/x" } };
    expect(parseManifest({ ...nodeManifest, entry })).toMatchObject({ ok: true, manifest: { entry } });
  });

  it("rejects write capabilities at stage 3", () => {
    const contributes = {
      providers: [{ kind: "git-ro", title: "Git", profileSchema: {}, capabilities: { write: "yes" } }],
    };
    expect(parseManifest({ ...nodeManifest, contributes })).toMatchObject({ ok: false, reason: "schema" });
  });

  it("rejects non-object input", () => {
    expect(parseManifest(null)).toMatchObject({ ok: false, reason: "schema" });
  });
});
