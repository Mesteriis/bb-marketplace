import { describe, expect, it } from "vitest";
import type { Endpoint } from "../../core/model.ts";
import { assertEditableEndpoint, baseAfterWrite, expectOf } from "./edit-operations.ts";

const endpoint = (provider: string): Endpoint => ({
  id: "host:test", provider: provider as never, label: "x", machine: "x", hostId: "test", readOnly: false, caseSensitive: true,
});

describe("F4 opens only the endpoints it was built for (review 5, 4)", () => {
  it.each(["local", "sftp"])("%s is editable", (provider) => {
    expect(() => assertEditableEndpoint(endpoint(provider))).not.toThrow();
  });
  it.each(["s3", "webdav", "smb", "ftp", "archive"])("a %s endpoint is refused as unsupported", (provider) => {
    expect(() => assertEditableEndpoint(endpoint(provider))).toThrowError(expect.objectContaining({ code: "unsupported" }));
  });
});

describe("the F4 base and expectation keep the ETag", () => {
  it("after a writeback the new base carries the committed version, and the hash only when the old base had one", () => {
    expect(baseAfterWrite({ size: "3", mtimeNs: "5", version: "\"v2\"" }, "a".repeat(64), true))
      .toEqual({ size: "3", mtimeNs: "5", version: "\"v2\"", sha256: "a".repeat(64) });
    expect(baseAfterWrite({ size: "3", mtimeNs: "5", version: "\"v2\"" }, "a".repeat(64), false))
      .toEqual({ size: "3", mtimeNs: "5", version: "\"v2\"" });
    expect(baseAfterWrite({ size: "3", mtimeNs: "5" }, undefined, false)).toEqual({ size: "3", mtimeNs: "5" });
  });
  it("the expectation for a read is the fingerprint without its hash, version kept", () => {
    expect(expectOf({ size: "3", mtimeNs: "5", version: "\"v1\"", sha256: "b".repeat(64) })).toEqual({ size: "3", mtimeNs: "5", version: "\"v1\"" });
    expect(expectOf({ size: "3", mtimeNs: "5" })).toEqual({ size: "3", mtimeNs: "5" });
  });
});
