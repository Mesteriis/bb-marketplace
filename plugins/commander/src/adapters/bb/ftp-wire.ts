import { CommanderError } from "../../core/errors.ts";
import type { Entry } from "../../core/model.ts";
import type { NameSegment, ResourcePath } from "../../core/path.ts";

// The pure part of the FTP provider: names as bytes, paths, listings, times. FTP carries no encoding: a name is a run of
// bytes, so the control connection runs in "latin1" (one character is one byte) and every name passes through here.

const MAX_SEGMENT_BYTES = 1024;
// ignoreBOM: a name that begins with U+FEFF keeps it (the default decoder would drop the three bytes and merge two names).
const DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function bytesOfWire(wire: string): Buffer {
  return Buffer.from(wire, "latin1");
}

/** The wire form of one name: its bytes, one per character. A byte that would end or split a command is refused. */
export function wireName(segment: NameSegment): string {
  const bytes = "t" in segment ? Buffer.from(segment.t, "utf8") : Buffer.from(segment.b, "base64");
  if (bytes.length === 0 || bytes.length > MAX_SEGMENT_BYTES || bytes.includes(0x00) || bytes.includes(0x0a) || bytes.includes(0x0d)) {
    throw new CommanderError("invalid_name", "The name cannot be sent to an FTP server");
  }
  return bytes.toString("latin1");
}

/** A name as listed: text when its bytes are UTF-8, raw bytes otherwise. `null` for what is not a name. */
export function nameFromWire(wire: string): NameSegment | null {
  const bytes = bytesOfWire(wire);
  if (bytes.length === 0 || bytes.length > MAX_SEGMENT_BYTES || bytes.includes(0x2f) || bytes.includes(0x00)) return null;
  if (wire === "." || wire === "..") return null;
  try {
    return { t: DECODER.decode(bytes) };
  } catch {
    return { b: bytes.toString("base64") };
  }
}

/** The absolute wire path of `path` under the profile's root. */
export function wirePath(root: string, path: ResourcePath): string {
  // The root is text from the profile: it goes out as bytes like every name.
  const base = Buffer.from(root.replace(/\/+$/, ""), "utf8").toString("latin1");
  const names = path.segments.map(wireName);
  return names.length === 0 ? (base === "" ? "/" : base) : `${base}/${names.join("/")}`;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const UNIX_LINE = /^([-dlbcpsDe])([rwxsStTL-]{9})[+@.]?\s+\d+\s+(?:\S+(?:\s\S+){0,7}?\s+)?(?:\S+(?:\s\S+){0,7}?\s+)?(\d+(?:,\s*\d+)?)\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4}|\d{1,2}:\d{2})\s(.*)$/;

const dayOf = (year: number, month: number, day: number, hour = 0, minute = 0): bigint =>
  BigInt(Date.UTC(year, month, day, hour, minute)) * 1_000_000n;

type Listed = Pick<Entry, "name" | "kind" | "size" | "mtimeNs" | "mtimePrecision" | "mode" | "linkTarget" | "hidden">;

function entryOf(name: NameSegment, kind: Entry["kind"], size: string, mtimeNs: string | null, mtimePrecision: Entry["mtimePrecision"],
  mode: number | null, linkTarget: Entry["linkTarget"]): Listed {
  return { name, kind, size, mtimeNs, mtimePrecision, mode, linkTarget, hidden: "t" in name && name.t.startsWith(".") };
}

function parseUnixLine(line: string, now: Date): Listed | null | undefined {
  const match = UNIX_LINE.exec(line);
  if (!match) return undefined;
  const [, type, , sizeText, monthText, dayText, yearOrTime, rest] = match;
  let wireName = rest;
  let linkTarget: Entry["linkTarget"] = null;
  if (type === "l") {
    const arrow = rest.indexOf(" -> ");
    if (arrow >= 0) {
      wireName = rest.slice(0, arrow);
      const targetBytes = bytesOfWire(rest.slice(arrow + 4));
      linkTarget = (() => { try { return { t: DECODER.decode(targetBytes) }; } catch { return { b: targetBytes.toString("base64") }; } })();
    }
  }
  const name = nameFromWire(wireName);
  if (name === null) return null;
  const month = MONTHS.indexOf(monthText.toLowerCase());
  const day = Number(dayText);
  let mtimeNs: string | null = null;
  let precision: Entry["mtimePrecision"] = "unknown";
  if (month >= 0 && yearOrTime.includes(":")) {
    // Recent entries show the time and no year: this year's date, or last year's when that would lie in the future.
    const [hour, minute] = yearOrTime.split(":").map(Number);
    let year = now.getUTCFullYear();
    let value = dayOf(year, month, day, hour, minute);
    if (value > BigInt(now.getTime()) * 1_000_000n + 86_400_000_000_000n) value = dayOf(--year, month, day, hour, minute);
    mtimeNs = value.toString();
    precision = "unknown";
  }
  // An old entry shows only a date: no time is claimed for it.
  const kind: Entry["kind"] = type === "-" ? "file" : type === "d" ? "dir" : type === "l" ? "symlink" : "other";
  return entryOf(name, kind, kind === "other" ? "0" : sizeText.replace(/,.*/, ""), mtimeNs, precision, null, linkTarget);
}

/** `YYYYMMDDhhmmss[.fff]` (MDTM and the `modify` fact of MLSD) as nanoseconds since the epoch, UTC. */
export function parseMdtm(text: string): { ns: string; precision: "s" | "ms" | "us" | "ns" } | null {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.(\d{1,9}))?$/.exec(text.trim());
  if (!match) return null;
  const [y, mo, d, h, mi, s] = match.slice(1, 7).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  if (date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
  const digits = match[7] ?? "";
  const nanos = digits === "" ? 0n : BigInt(digits.padEnd(9, "0"));
  const precision = digits === "" ? "s" : digits.length <= 3 ? "ms" : digits.length <= 6 ? "us" : "ns";
  return { ns: (BigInt(date.getTime()) * 1_000_000n + nanos).toString(), precision };
}

/** A time for `MDTM <time> <file>` / `MFMT`: whole seconds, rounded down, UTC. */
export function formatMdtm(ns: string): string {
  const seconds = BigInt(ns) / 1_000_000_000n - (BigInt(ns) % 1_000_000_000n < 0n ? 1n : 0n);
  const date = new Date(Number(seconds) * 1000);
  const two = (value: number) => String(value).padStart(2, "0");
  return `${String(date.getUTCFullYear()).padStart(4, "0")}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}`;
}

function parseMlsdLine(line: string): Listed | null | undefined {
  const split = line.indexOf("; ");
  if (split < 0 || !line.includes("=")) return undefined;
  const facts = new Map<string, string>();
  for (const fact of line.slice(0, split).split(";")) {
    const equals = fact.indexOf("=");
    if (equals > 0) facts.set(fact.slice(0, equals).toLowerCase(), fact.slice(equals + 1));
  }
  const type = (facts.get("type") ?? "").toLowerCase();
  if (type === "cdir" || type === "pdir") return null;
  const name = nameFromWire(line.slice(split + 2));
  if (name === null) return null;
  const kind: Entry["kind"] = type === "file" ? "file" : type === "dir" ? "dir" : type.startsWith("os.unix=slink") || type === "slink" ? "symlink" : "other";
  const modify = facts.get("modify");
  const time = modify === undefined ? null : parseMdtm(modify);
  const mode = facts.get("unix.mode");
  return entryOf(name, kind, kind === "file" ? (facts.get("size") ?? "0") : "0", time?.ns ?? null, time?.precision ?? "unknown",
    mode !== undefined && /^[0-7]{3,6}$/.test(mode) ? parseInt(mode, 8) : null, null);
}

/** A directory listing of `LIST` (Unix style) or `MLSD`, names as bytes. An unrecognised format is refused. */
export function parseListing(raw: string, now: Date): Listed[] {
  const lines = raw.split(/\r?\n/).filter((line) => line.trim() !== "" && !/^total\s/.test(line));
  const entries: Listed[] = [];
  for (const line of lines) {
    const unix = parseUnixLine(line, now);
    const parsed = unix === undefined ? parseMlsdLine(line) : unix;
    if (parsed === undefined) throw new CommanderError("unsupported", "The server's directory listing has a format Commander does not read");
    if (parsed !== null) entries.push(parsed);
  }
  return entries;
}
