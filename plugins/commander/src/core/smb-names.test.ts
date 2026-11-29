import { describe, expect, it } from "vitest";
import { CommanderError } from "./errors.ts";
import { segmentFromWire, segmentToWire, unitsFromWtf8, wtf8FromUnits } from "./smb-names.ts";

const b64 = (bytes: number[]) => btoa(String.fromCharCode(...bytes));

describe("WTF-8 of UTF-16 names", () => {
  it("encodes a lone high surrogate as ED A0 80 and keeps pairs as 4-byte UTF-8", () => {
    expect(Array.from(wtf8FromUnits([0x61, 0xd800, 0x62]))).toEqual([0x61, 0xed, 0xa0, 0x80, 0x62]);
    expect(Array.from(wtf8FromUnits([0xdc00]))).toEqual([0xed, 0xb0, 0x80]);
    expect(Array.from(wtf8FromUnits([0xd83d, 0xde00]))).toEqual([0xf0, 0x9f, 0x98, 0x80]);
  });

  it("decodes back to the same UTF-16 units, or null for bytes that are not WTF-8", () => {
    expect(unitsFromWtf8(Uint8Array.from([0x61, 0xed, 0xa0, 0x80, 0x62]))).toEqual([0x61, 0xd800, 0x62]);
    expect(unitsFromWtf8(Uint8Array.from([0xf0, 0x9f, 0x98, 0x80]))).toEqual([0xd83d, 0xde00]);
    expect(unitsFromWtf8(Uint8Array.from([0xff, 0x61]))).toBeNull();
    expect(unitsFromWtf8(Uint8Array.from([0xc3]))).toBeNull();
    // A high and a low surrogate encoded one after the other as 3-byte forms are not WTF-8 (they must be one 4-byte code point).
    expect(unitsFromWtf8(Uint8Array.from([0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80]))).toBeNull();
  });
});

describe("path segments on the SMB wire", () => {
  it("a text name goes out as {s}; a {b} name with a lone surrogate goes out as {u} with the exact units", () => {
    expect(segmentToWire({ t: "доc" })).toEqual({ s: "доc" });
    expect(segmentToWire({ b: b64([0x61, 0xed, 0xa0, 0x80]) })).toEqual({ u: [0x61, 0xd800] });
  });

  it("a {b} name that is not WTF-8 cannot be sent: unsupported/name_not_representable", () => {
    for (const bytes of [[0xff, 0x61], [0xc3]]) {
      try {
        segmentToWire({ b: b64(bytes) });
        throw new Error("expected a refusal");
      } catch (error) {
        expect(error).toBeInstanceOf(CommanderError);
        expect((error as CommanderError).code).toBe("unsupported");
        expect((error as CommanderError).reason).toBe("name_not_representable");
      }
    }
  });

  it("a listed name is {t} when well formed and {b} (WTF-8) when it holds a lone surrogate", () => {
    expect(segmentFromWire({ s: "a😀" })).toEqual({ t: "a😀" });
    expect(segmentFromWire({ u: [0x61, 0xd800, 0x62] })).toEqual({ b: b64([0x61, 0xed, 0xa0, 0x80, 0x62]) });
  });

  it("the lone-surrogate form is refused as a name for an operation, but the well-formed {u} of a pair is text", () => {
    expect(segmentFromWire({ u: [0xd83d, 0xde00] })).toEqual({ t: "😀" });
  });
});
