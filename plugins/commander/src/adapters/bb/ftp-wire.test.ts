import { describe, expect, it } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import { formatMdtm, nameFromWire, parseListing, parseMdtm, wireName, wirePath } from "./ftp-wire.ts";

const NOW = new Date("2026-11-29T13:00:00Z");

describe("names on the wire are bytes", () => {
  it("a UTF-8 name goes out as its UTF-8 bytes, one character per byte", () => {
    expect(wireName({ t: "é.txt" })).toBe("Ã©.txt");
  });

  it("a raw-bytes name goes out as exactly those bytes", () => {
    // bytes E9 2E 74 78 74: "é.txt" in Latin-1, not valid UTF-8
    expect(wireName({ b: "6S50eHQ=" })).toBe("é.txt");
  });

  it("a listed name that is not UTF-8 comes back as raw bytes, one that is as text", () => {
    expect(nameFromWire("é.txt")).toEqual({ b: "6S50eHQ=" });
    expect(nameFromWire("Ã©.txt")).toEqual({ t: "é.txt" });
  });

  it("dot names and empty names are not names", () => {
    expect(nameFromWire(".")).toBeNull();
    expect(nameFromWire("..")).toBeNull();
    expect(nameFromWire("")).toBeNull();
  });

  it.each(["a\nb", "a\rb", "a\0b"])("a name with a control byte that would end a command (%j) is refused as invalid_name", (text) => {
    expect(() => wireName({ t: text })).toThrowError(expect.objectContaining({ code: "invalid_name" }));
    expect(() => wireName({ t: text })).toThrowError(CommanderError);
  });

  it("builds absolute paths under the profile's root", () => {
    expect(wirePath("/", { segments: [{ t: "a" }, { t: "b c" }] })).toBe("/a/b c");
    expect(wirePath("/pub", { segments: [{ t: "a" }] })).toBe("/pub/a");
    expect(wirePath("/pub/", { segments: [] })).toBe("/pub");
    expect(wirePath("/", { segments: [] })).toBe("/");
  });
});

describe("LIST", () => {
  const listing = [
    "total 12",
    "drwxr-xr-x    2 1000     1000         4096 Nov 29 12:34 .",
    "drwxr-xr-x    3 1000     1000         4096 Nov 29 12:34 ..",
    "-rw-r--r--    1 1000     1000            5 Nov 29 12:34 a.txt",
    "drwxr-xr-x    2 1000     1000         4096 Dec 02 07:05 sub dir",
    "lrwxrwxrwx    1 1000     1000            5 Nov 29 12:34 link -> a.txt",
    "-rw-r--r--    1 1000     1000           10 Jan  5  2025 old.txt",
  ].join("\r\n");

  it("reads names, kinds and sizes, skipping . .. and the total line", () => {
    const entries = parseListing(listing, NOW);
    expect(entries.map((entry) => [entry.name, entry.kind, entry.size])).toEqual([
      [{ t: "a.txt" }, "file", "5"],
      [{ t: "sub dir" }, "dir", "4096"],
      [{ t: "link" }, "symlink", "5"],
      [{ t: "old.txt" }, "file", "10"],
    ]);
    expect(entries[2].linkTarget).toEqual({ t: "a.txt" });
  });

  it("a time with minutes is shown (read as UTC) but its precision is unknown: LIST carries no zone, so it proves no order", () => {
    const [file] = parseListing(listing, NOW);
    expect(file.mtimeNs).toBe("1795955640000000000");
    expect(file.mtimePrecision).toBe("unknown");
  });

  it("a date in the future of this year is last year's (the ls rule)", () => {
    const sub = parseListing(listing, NOW)[1];
    expect(sub.mtimeNs).toBe("1764659100000000000");
    expect(sub.mtimePrecision).toBe("unknown");
  });

  it("an old entry shows only a date: no time is claimed", () => {
    const old = parseListing(listing, NOW)[3];
    expect(old.mtimeNs).toBeNull();
    expect(old.mtimePrecision).toBe("unknown");
  });

  it("names are bytes: a non-UTF-8 name is listed as raw bytes", () => {
    const [entry] = parseListing("-rw-r--r-- 1 u g 3 Nov 29 12:34 é.txt", NOW);
    expect(entry.name).toEqual({ b: "6S50eHQ=" });
  });

  it("a dot name is hidden", () => {
    const [entry] = parseListing("-rw-r--r-- 1 u g 3 Nov 29 12:34 .hidden", NOW);
    expect(entry.hidden).toBe(true);
  });

  it("an unrecognised listing is refused, not guessed", () => {
    expect(() => parseListing("garbage that is not a listing", NOW)).toThrowError(expect.objectContaining({ code: "unsupported" }));
  });
});

describe("MLSD", () => {
  const listing = [
    "type=cdir;modify=20261129123456; .",
    "type=pdir;modify=20261129123456; ..",
    "type=file;size=5;modify=20261129123456;unix.mode=0644; a.txt",
    "type=dir;modify=20261129123400; sub dir",
    "type=file;size=7;modify=20261129123456.250; frac.txt",
  ].join("\r\n");

  it("reads facts, skipping cdir and pdir; seconds precision, a fraction gives milliseconds", () => {
    const entries = parseListing(listing, NOW);
    expect(entries.map((entry) => [entry.name, entry.kind, entry.size, entry.mtimeNs, entry.mtimePrecision])).toEqual([
      [{ t: "a.txt" }, "file", "5", "1795955696000000000", "s"],
      [{ t: "sub dir" }, "dir", "0", "1795955640000000000", "s"],
      [{ t: "frac.txt" }, "file", "7", "1795955696250000000", "ms"],
    ]);
    expect(entries[0].mode).toBe(0o644);
  });
});

describe("names and the BOM", () => {
  it("a name that begins with U+FEFF keeps it and stays different from the same name without it", () => {
    expect(nameFromWire("\u00ef\u00bb\u00bfa")).toEqual({ t: "\ufeffa" });
    expect(nameFromWire("a")).toEqual({ t: "a" });
  });

  it("the profile's root goes out as UTF-8 bytes, like a name", () => {
    expect(wirePath("/é", { segments: [{ t: "ü" }] })).toBe("/\u00c3\u00a9/\u00c3\u00bc");
  });
});

describe("MDTM", () => {
  it("reads a time with seconds", () => {
    expect(parseMdtm("20231114221320")).toEqual({ ns: "1700000000000000000", precision: "s" });
  });

  it("reads a fraction", () => {
    expect(parseMdtm("20231114221320.500")).toEqual({ ns: "1700000000500000000", precision: "ms" });
  });

  it("refuses what is not a time", () => {
    expect(parseMdtm("2023")).toBeNull();
    expect(parseMdtm("20231314221320")).toBeNull();
  });

  it("writes a time as whole seconds, rounded down, in UTC", () => {
    expect(formatMdtm("1700000000500000000")).toBe("20231114221320");
    expect(formatMdtm("1795955696999999999")).toBe("20261129123456");
  });
});
