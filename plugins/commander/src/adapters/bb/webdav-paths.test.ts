import { describe, expect, it } from "vitest";
import { parsePosix } from "../../core/path.ts";
import { childName, decodeHref, normalizeRoot, urlPathOf } from "./webdav-paths.ts";

describe("WebDAV paths", () => {
  it("builds the request path under the root, percent-encoding every byte that is not unreserved", () => {
    expect(urlPathOf("/dav", parsePosix("/a b/é.txt"))).toBe("/dav/a%20b/%C3%A9.txt");
    expect(urlPathOf("/", parsePosix("/x/y"))).toBe("/x/y");
    expect(urlPathOf("/", parsePosix("/"))).toBe("/");
    expect(urlPathOf("/dav", parsePosix("/"))).toBe("/dav");
    expect(urlPathOf("/dav/sub", parsePosix("/f?#%.txt"))).toBe("/dav/sub/f%3F%23%25.txt");
  });

  it("encodes a name that is not UTF-8 by its bytes", () => {
    // base64 of the bytes FF FE 41
    const path = { segments: [{ b: "//5B" }] };
    expect(urlPathOf("/", path)).toBe("/%FF%FEA");
  });

  it("a collection path ends with a slash when asked", () => {
    expect(urlPathOf("/dav", parsePosix("/d"), true)).toBe("/dav/d/");
    expect(urlPathOf("/dav", parsePosix("/"), true)).toBe("/dav/");
  });

  it("normalizes the root: no trailing slash, '/' stays", () => {
    expect(normalizeRoot("/")).toBe("/");
    expect(normalizeRoot("/dav/")).toBe("/dav");
    expect(normalizeRoot("/dav//")).toBe("/dav");
  });

  it("decodes an href (path or absolute URL) into the bytes of its segments", () => {
    expect(decodeHref("/dav/a%20b/c.txt")).toEqual([Buffer.from("dav"), Buffer.from("a b"), Buffer.from("c.txt")]);
    expect(decodeHref("https://127.0.0.1:8443/dav/%FF%FEA/")).toEqual([Buffer.from("dav"), Buffer.from([0xff, 0xfe, 0x41])]);
    expect(decodeHref("/")).toEqual([]);
  });

  it("an href with an empty inner segment or an encoded slash is not a name", () => {
    expect(decodeHref("/dav//x")).toBeNull();
    expect(decodeHref("/dav/a%2Fb")).toBeNull();
    expect(decodeHref("/dav/%00")).toBeNull();
    expect(decodeHref("/dav/%zz")).toBeNull();
  });

  it("childName: the direct child of the directory, its name as text or bytes; others are null", () => {
    const root = Buffer.from("dav");
    const segs = (...names: (string | Buffer)[]) => names.map((name) => Buffer.from(name));
    expect(childName(segs("dav", "d", "f.txt"), [root, Buffer.from("d")])).toEqual({ t: "f.txt" });
    expect(childName(segs("dav", "d", Buffer.from([0xff, 0x41])), [root, Buffer.from("d")])).toEqual({ b: "/0E=" });
    expect(childName(segs("dav", "d"), [root, Buffer.from("d")])).toBeNull();
    expect(childName(segs("dav", "d", "x", "y"), [root, Buffer.from("d")])).toBeNull();
    expect(childName(segs("dav", "other", "x"), [root, Buffer.from("d")])).toBeNull();
    expect(childName(segs("dav", "d", ".."), [root, Buffer.from("d")])).toBeNull();
  });
});
