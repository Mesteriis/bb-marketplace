import { CommanderError } from "./errors.ts";
import type { EntryKind } from "./model.ts";
import { NameSegment, type ResourcePath } from "./path.ts";

/**
 * How S3 keys become resource paths (ADR 0003, "S3: ключи и ResourcePath"). A bucket has no directories: `a/b/c` is the
 * object `c` under the prefix `a/b/`. A name that no ordinary path segment can carry is shown under an alias: the byte
 * 0xFF, then the key text with `/` as 0xFE and NUL as 0xFD 0x01. These bytes never occur in UTF-8, so an alias cannot
 * meet an ordinary name, it is reversible, and it has no NUL byte (a raw name may not). Pure: no I/O.
 */

const SLASH = 0xfe;
const NUL_ESCAPE = 0xfd;
const MARK = 0xff;

export function aliasName(rest: string): NameSegment {
  const bytes: number[] = [MARK];
  for (const byte of Buffer.from(rest, "utf8")) {
    if (byte === 0x2f) bytes.push(SLASH);
    else if (byte === 0x00) bytes.push(NUL_ESCAPE, 0x01);
    else bytes.push(byte);
  }
  return { b: Buffer.from(bytes).toString("base64") };
}

/** The key text an alias stands for, or null when the name is not an alias. */
export function decodeAlias(name: NameSegment): string | null {
  if (!("b" in name)) return null;
  const bytes = Buffer.from(name.b, "base64");
  if (bytes[0] !== MARK) return null;
  const text: number[] = [];
  for (let index = 1; index < bytes.length; index++) {
    const byte = bytes[index];
    if (byte === SLASH) text.push(0x2f);
    else if (byte === NUL_ESCAPE) {
      if (bytes[++index] !== 0x01) return null;
      text.push(0x00);
    } else if (byte === MARK) return null;
    else text.push(byte);
  }
  return Buffer.from(text).toString("utf8");
}

const plainOk = (text: string) => text !== "" && text !== "." && text !== ".." && !text.includes("\0")
  && NameSegment.safeParse({ t: text }).success;

export interface Named { kind: EntryKind; name: NameSegment }

/**
 * A listed object under its parent prefix: `rest` is the key without that prefix. `collides` says a prefix `rest/` exists
 * too: then the name belongs to the directory and the object is reached by its alias only.
 */
export function nameOfObject(rest: string, collides: boolean): Named {
  return { kind: "file", name: collides || !plainOk(rest) ? aliasName(rest) : { t: rest } };
}

/** A listed prefix `<parent><rest>/`. One that no path can name (empty, ".", "..") is one read-only `other`. */
export function nameOfPrefix(rest: string): Named {
  return plainOk(rest) ? { kind: "dir", name: { t: rest } } : { kind: "other", name: aliasName(rest + "/") };
}

const invalid = () => new CommanderError("invalid_path", "Invalid resource path");

function plainText(name: NameSegment): string {
  if ("t" in name) return name.t;
  throw invalid();
}

/** The prefix a directory path lists (`a/b/`; the root is ""). A name that is an alias cannot be descended into. */
export function prefixOfDir(path: ResourcePath): string {
  return path.segments.map((name) => plainText(name) + "/").join("");
}

export type Leaf =
  | { kind: "plain"; text: string }
  /** An alias of one object: `rest` is its key under the parent prefix. */
  | { kind: "object"; rest: string }
  /** An alias of an unrepresentable prefix: seen, never read or removed. */
  | { kind: "prefix"; rest: string };

/** Where the last name of a path points: the prefix of its parent and what the name means there; null for the root. */
export function locate(path: ResourcePath): { parent: string; leaf: Leaf } | null {
  const last = path.segments.at(-1);
  if (last === undefined) return null;
  const parent = prefixOfDir({ segments: path.segments.slice(0, -1) });
  if ("t" in last) return { parent, leaf: { kind: "plain", text: last.t } };
  const rest = decodeAlias(last);
  // Only the aliases a listing produces are names: the canonical encoding, and a shape a listing can have. Anything else
  // (a slash inside, a prefix alias of a name a path can carry) would reach a nested key through one name.
  if (rest === null) throw invalid();
  const again = aliasName(rest);
  if (!("b" in again) || again.b !== last.b) throw invalid();
  if (rest === "" || rest.endsWith("/")) {
    const inner = rest.slice(0, -1);
    if (rest !== "" && (inner.includes("/") || plainOk(inner))) throw invalid();
    return { parent, leaf: { kind: "prefix", rest } };
  }
  if (rest.includes("/")) throw invalid();
  return { parent, leaf: { kind: "object", rest } };
}
