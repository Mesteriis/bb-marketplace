import { NameSegment, type ResourcePath } from "../../core/path.ts";

/**
 * Names and URLs of a WebDAV server. A name is a byte string (the server stores bytes), so a path is encoded byte by byte
 * and an `href` is decoded back to bytes; a name that is valid UTF-8 is text, any other is `{ b }`. No Unicode
 * normalization happens in either direction.
 */
const UNRESERVED = /[A-Za-z0-9\-._~]/;

export function nameBytes(name: NameSegment): Buffer {
  return "t" in name ? Buffer.from(name.t, "utf8") : Buffer.from(name.b, "base64");
}

function encodeBytes(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    const char = String.fromCharCode(byte);
    out += byte < 0x80 && UNRESERVED.test(char) ? char : "%" + byte.toString(16).toUpperCase().padStart(2, "0");
  }
  return out;
}

/** The profile root without a trailing slash; "/" stays. */
export function normalizeRoot(root: string): string {
  const trimmed = root.replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/** The root as the byte segments an `href` must start with. */
export function rootSegments(root: string): Buffer[] {
  return normalizeRoot(root).split("/").filter((part) => part !== "").map((part) => {
    const decoded = decodeSegment(part);
    return decoded ?? Buffer.from(part, "utf8");
  });
}

/** The request path of a resource under the profile root. A collection path may end with a slash. */
export function urlPathOf(root: string, path: ResourcePath, collection = false): string {
  const base = normalizeRoot(root);
  const tail = path.segments.map((segment) => encodeBytes(nameBytes(segment))).join("/");
  const joined = tail === "" ? base : (base === "/" ? "" : base) + "/" + tail;
  return collection && !joined.endsWith("/") ? joined + "/" : joined;
}

/** A segment decoded from percent-encoding to bytes, or null for a malformed escape. */
function decodeSegment(segment: string): Buffer | null {
  const chars = Array.from(segment);
  const bytes: number[] = [];
  for (let index = 0; index < chars.length; index++) {
    if (chars[index] === "%") {
      const hex = (chars[index + 1] ?? "") + (chars[index + 2] ?? "");
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return null;
      bytes.push(Number.parseInt(hex, 16));
      index += 2;
    } else {
      for (const byte of Buffer.from(chars[index], "utf8")) bytes.push(byte);
    }
  }
  return Buffer.from(bytes);
}

/** The scheme, host and port of an absolute `href`, or null for a path. */
export function hrefOrigin(href: string): { scheme: string; host: string; port: number | null } | null {
  const match = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/(\[[^\]]*\]|[^/:?#]*)(?::(\d*))?(?=[/?#]|$)/.exec(href);
  if (!match) return null;
  return { scheme: match[1].toLowerCase(), host: match[2].replace(/^\[|\]$/g, "").toLowerCase(), port: match[3] ? Number(match[3]) : null };
}

/**
 * The byte segments of an `href` (a path or an absolute URL). A trailing slash is dropped. Null when the href is not a
 * plain list of names: an empty inner segment, an encoded slash or NUL, a malformed escape, a query or a fragment.
 */
export function decodeHref(href: string): Buffer[] | null {
  let path = href;
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(path)) {
    const start = path.indexOf("/", path.indexOf("//") + 2);
    path = start === -1 ? "/" : path.slice(start);
  }
  if (!path.startsWith("/") || /[?#]/.test(path)) return null;
  const parts = path.slice(1).split("/");
  if (parts.at(-1) === "") parts.pop();
  const out: Buffer[] = [];
  for (const part of parts) {
    if (part === "") return null;
    const bytes = decodeSegment(part);
    if (bytes === null || bytes.includes(0x2f) || bytes.includes(0x00)) return null;
    out.push(bytes);
  }
  return out;
}

/** The name of a direct child of `directory` (both as byte segments from the server root), or null. */
export function childName(href: Buffer[], directory: Buffer[]): NameSegment | null {
  if (href.length !== directory.length + 1) return null;
  for (let index = 0; index < directory.length; index++) if (!href[index].equals(directory[index])) return null;
  const bytes = href[directory.length];
  let text: string | null = null;
  try {
    // ignoreBOM keeps a leading U+FEFF in the text: "a" and "\ufeffa" are two names, not one.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    text = null;
  }
  const candidate = text !== null && text.isWellFormed() ? { t: text } : { b: bytes.toString("base64") };
  const parsed = NameSegment.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
