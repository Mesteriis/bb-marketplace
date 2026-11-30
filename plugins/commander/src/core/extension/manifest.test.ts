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
      match: { extensions: ["ts"], signatures: ["7f454c46"], mime: ["text/plain"] },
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
          address: "none",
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

  it.each(["../x", "owner/name", "owner..name", "owner.my name", "single", "owner.", "Owner.Name"])("rejects id %s", (id) => {
    expect(parseManifest({ ...nodeManifest, id })).toMatchObject({ ok: false, reason: "schema" });
  });

  it("accepts IDs up to 128 characters", () => {
    expect(parseManifest({ ...nodeManifest, id: "a." + "b".repeat(126) })).toMatchObject({ ok: true });
    expect(parseManifest({ ...nodeManifest, id: "a." + "b".repeat(127) }))
      .toMatchObject({ ok: false, reason: "schema" });
  });

  it.each(["1.2", "01.2.3", "1.2.3-01"])("rejects invalid package version %s", (version) => {
    expect(parseManifest({ ...nodeManifest, version })).toMatchObject({ ok: false, reason: "schema" });
  });

  it("accepts a valid API range even if Commander cannot negotiate it", () => {
    expect(parseManifest({ ...nodeManifest, api: "^2" })).toMatchObject({ ok: true });
    expect(parseManifest({ ...nodeManifest, api: "nonsense" })).toMatchObject({ ok: false, reason: "schema" });
  });

  it.each(["^0.x", "1.x", "*", "<=1", ">0 <2", "=1"])("accepts API range %s", (api) => {
    expect(parseManifest({ ...nodeManifest, api })).toMatchObject({ ok: true });
  });

  it.each(["1 || 2", "1 - 2", "v1"])("rejects unsupported API range %s", (api) => {
    expect(parseManifest({ ...nodeManifest, api })).toMatchObject({ ok: false, reason: "schema" });
  });

  it.each([{ extensions: [".ts"] }, { extensions: ["TS"] }, { signatures: ["7F454C46"] },
    { signatures: ["7f4"] }, { signatures: ["7g"] }, { mime: ["Text/Plain"] }])("rejects non-canonical viewer match %j", (match) => {
    const contributes = { viewers: [{ id: "source", title: "Source", match, priority: 10 }] };
    expect(parseManifest({ ...nodeManifest, contributes })).toMatchObject({ ok: false, reason: "schema" });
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

  it.each([[64, true], [65, false]])("validates a viewer signature of %i bytes", (length, success) => {
    const contributes = { viewers: [{ id: "source", title: "Source", match: { signatures: ["ff".repeat(length)] }, priority: 10 }] };
    expect(ExtensionManifest.safeParse({ ...nodeManifest, contributes }).success).toBe(success);
  });

  it("refuses an empty native binary table", () => {
    const input = { ...nodeManifest, entry: { kind: "native", binaries: {} } };
    expect(parseManifest(input)).toMatchObject({ ok: false, reason: "platform_missing" });
    expect(ExtensionManifest.safeParse(input).success).toBe(false);
  });

  it.each([
    { "not-a-platform": "bin/x" },
    { "bogus-x64": "bin/x" },
    JSON.parse('{"__proto__":"bin/y"}'),
    JSON.parse('{"darwin-arm64":"bin/x","__proto__":"bin/y"}'),
  ])("refuses invalid binary keys in %j before record parsing can discard them", (binaries) => {
    const input = { ...nodeManifest, entry: { kind: "native", binaries } };
    expect(parseManifest(input)).toMatchObject({ ok: false, reason: "schema" });
    expect(ExtensionManifest.safeParse(input).success).toBe(false);
  });

  it("reports reserved_kind before schema and schema before platform_missing", () => {
    const input = { ...nodeManifest, id: "../x", entry: { kind: "native", binaries: {} } };
    expect(parseManifest({ ...input, contributes: { commands: [] } }))
      .toMatchObject({ ok: false, reason: "reserved_kind" });
    expect(parseManifest(input)).toMatchObject({ ok: false, reason: "schema" });
  });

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

  it("rejects duplicate viewer IDs even when their titles differ", () => {
    const contributes = { viewers: [
      { id: "source", title: "First", match: {}, priority: 10 },
      { id: "source", title: "Second", match: {}, priority: 20 },
    ] };
    expect(parseManifest({ ...nodeManifest, contributes })).toMatchObject({ ok: false, reason: "schema" });
  });

  it("rejects duplicate provider kinds even when their titles differ", () => {
    const contributes = { providers: [
      { kind: "git-ro", title: "First", profileSchema: {}, capabilities: {} },
      { kind: "git-ro", title: "Second", profileSchema: {}, capabilities: {} },
    ] };
    expect(parseManifest({ ...nodeManifest, contributes })).toMatchObject({ ok: false, reason: "schema" });
  });

  it("rejects non-object input", () => {
    expect(parseManifest(null)).toMatchObject({ ok: false, reason: "schema" });
  });
});
