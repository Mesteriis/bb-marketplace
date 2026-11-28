import { describe, expect, it } from "vitest";
import { NameSegment } from "./path.ts";
import { aliasName, decodeAlias, locate, nameOfObject, nameOfPrefix, prefixOfDir } from "./s3-keys.ts";

const seg = (t: string) => ({ t });
const path = (...names: ({ t: string } | { b: string })[]) => ({ segments: names });

describe("alias names (ADR 0003: 0xFF, utf8 with / → 0xFE and NUL → 0xFD 0x01)", () => {
  it.each([
    ["x", [0xff, 0x78], "/3g="],
    ["/", [0xff, 0xfe], "//4="],
    ["", [0xff], "/w=="],
    ["../", [0xff, 0x2e, 0x2e, 0xfe], "/y4u/g=="],
    ["a\0b", [0xff, 0x61, 0xfd, 0x01, 0x62], "/2H9AWI="],
  ])("alias(%j) is the bytes %j", (rest, bytes, base64) => {
    expect(aliasName(rest)).toEqual({ b: base64 });
    expect([...Buffer.from(base64, "base64")]).toEqual(bytes);
    expect(NameSegment.safeParse(aliasName(rest)).success).toBe(true);
    expect(decodeAlias(aliasName(rest))).toBe(rest);
  });

  it("an alias never holds a NUL byte; an ordinary or a raw non-alias name is not an alias", () => {
    expect(Buffer.from((aliasName("a\0b") as { b: string }).b, "base64").includes(0)).toBe(false);
    expect(decodeAlias(seg("x"))).toBeNull();
    expect(decodeAlias({ b: Buffer.from([0x80, 0x81]).toString("base64") })).toBeNull();
  });
});

describe("a listed object or prefix as a name", () => {
  it("an ordinary object is a file named by its text", () => {
    expect(nameOfObject("x", false)).toEqual({ kind: "file", name: seg("x") });
  });
  it("an object next to a prefix of the same name is the alias of its name", () => {
    expect(nameOfObject("x", true)).toEqual({ kind: "file", name: aliasName("x") });
  });
  it.each([".", ".."])("an object named %j is a file under its alias", (rest) => {
    expect(nameOfObject(rest, false)).toEqual({ kind: "file", name: aliasName(rest) });
  });
  it("an ordinary prefix is a directory", () => {
    expect(nameOfPrefix("d")).toEqual({ kind: "dir", name: seg("d") });
  });
  it.each([["", "/"], [".", "./"], ["..", "../"]])("the unrepresentable prefix %j is one read-only other, alias(%j)", (rest, aliased) => {
    expect(nameOfPrefix(rest)).toEqual({ kind: "other", name: aliasName(aliased) });
  });
  it("the unrepresentable prefix \"a//\" seen from \"a/\" is FF FE", () => {
    expect([...Buffer.from((nameOfPrefix("").name as { b: string }).b, "base64")]).toEqual([0xff, 0xfe]);
  });
});

describe("a path as a place in the bucket", () => {
  it("the root is the empty prefix, a directory is its names with a slash", () => {
    expect(prefixOfDir(path())).toBe("");
    expect(prefixOfDir(path(seg("a"), seg("b")))).toBe("a/b/");
  });
  it("an ordinary name is a plain place under its parent prefix", () => {
    expect(locate(path(seg("a"), seg("b")))).toEqual({ parent: "a/", leaf: { kind: "plain", text: "b" } });
  });
  it("the alias of an object is that object's key; the alias of a prefix is not an object", () => {
    expect(locate(path(seg("a"), aliasName("x")))).toEqual({ parent: "a/", leaf: { kind: "object", rest: "x" } });
    expect(locate(path(seg("a"), aliasName("../")))).toEqual({ parent: "a/", leaf: { kind: "prefix", rest: "../" } });
  });
  it("an alias above the last name, or a raw name that is not an alias, is invalid_path", () => {
    expect(() => locate(path(aliasName("x"), seg("y")))).toThrowError(expect.objectContaining({ code: "invalid_path" }));
    expect(() => prefixOfDir(path(aliasName("../")))).toThrowError(expect.objectContaining({ code: "invalid_path" }));
    expect(() => locate(path({ b: Buffer.from([0x80]).toString("base64") }))).toThrowError(expect.objectContaining({ code: "invalid_path" }));
  });
  it("an alias that no listing could have produced is invalid_path: a slash inside, a prefix alias of a representable name, a non-canonical one", () => {
    // alias("a/b") would reach the nested key a/b through a name that looks like one object.
    expect(() => locate(path(aliasName("a/b")))).toThrowError(expect.objectContaining({ code: "invalid_path" }));
    expect(() => locate(path(aliasName("x/")))).toThrowError(expect.objectContaining({ code: "invalid_path" }));
    expect(() => locate(path(aliasName("./c/")))).toThrowError(expect.objectContaining({ code: "invalid_path" }));
    // 0xFF 0xFE 0xFE is "//": two empty segments, not the single unrepresentable prefix "/".
    expect(() => locate(path({ b: Buffer.from([0xff, 0xfe, 0xfe]).toString("base64") }))).toThrowError(expect.objectContaining({ code: "invalid_path" }));
    // The forms a listing does produce still pass.
    expect(locate(path(aliasName("x")))).toEqual({ parent: "", leaf: { kind: "object", rest: "x" } });
    expect(locate(path(aliasName("..")))).toEqual({ parent: "", leaf: { kind: "object", rest: ".." } });
    expect(locate(path(aliasName("/")))).toEqual({ parent: "", leaf: { kind: "prefix", rest: "/" } });
    expect(locate(path(aliasName("./")))).toEqual({ parent: "", leaf: { kind: "prefix", rest: "./" } });
  });
  it("the root has no place of its own", () => {
    expect(locate(path())).toBeNull();
  });
});
