import { XMLParser } from "fast-xml-parser";
import { CommanderError } from "../../core/errors.ts";

/**
 * The part of a PROPFIND multistatus answer the provider reads. The answer comes from a server that is not trusted:
 * a document type declaration (entity tricks) is refused before parsing, the nesting is bounded, and every value is
 * checked by the caller against what it accepts.
 */
export interface DavProps {
  collection: boolean;
  length: string | null;
  modified: string | null;
  etag: string | null;
  /** The raw text of the property `mtime-ns` (the provider's own), or null. */
  mtimeNs: string | null;
  /** The raw text of the property `secret` (the secret of a temp reservation, the provider's own), or null. */
  secret: string | null;
}
export interface DavItem { href: string; props: DavProps }

const parser = new XMLParser({
  removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false, trimValues: true, processEntities: true,
  maxNestedTags: 24,
  isArray: (name) => name === "response" || name === "propstat",
});

const text = (value: unknown): string | null => {
  if (typeof value === "string") return value;
  if (value !== null && typeof value === "object" && "#text" in value && typeof (value as { "#text": unknown })["#text"] === "string") return (value as { "#text": string })["#text"];
  return null;
};

export function parseMultistatus(xml: string): DavItem[] {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new CommanderError("internal", "The server sent an unsupported document");
  let document: unknown;
  try {
    document = parser.parse(xml);
  } catch {
    throw new CommanderError("internal", "The server sent an unreadable answer");
  }
  const root = (document as { multistatus?: { response?: unknown[] } }).multistatus;
  if (!root) throw new CommanderError("internal", "The server sent an unreadable answer");
  const items: DavItem[] = [];
  for (const response of (root.response ?? []) as Record<string, unknown>[]) {
    const href = text(response["href"]);
    if (href === null) continue;
    const props: DavProps = { collection: false, length: null, modified: null, etag: null, mtimeNs: null, secret: null };
    for (const propstat of (response["propstat"] ?? []) as Record<string, unknown>[]) {
      // Only the properties the server confirmed (200); a 404 propstat lists the ones it does not have.
      if (!/\s200\s/.test(` ${text(propstat["status"]) ?? ""} `)) continue;
      const prop = propstat["prop"];
      if (prop === null || typeof prop !== "object") continue;
      const p = prop as Record<string, unknown>;
      const type = p["resourcetype"];
      if (type !== null && typeof type === "object" && "collection" in (type as object)) props.collection = true;
      props.length = text(p["getcontentlength"]) ?? props.length;
      props.modified = text(p["getlastmodified"]) ?? props.modified;
      props.etag = text(p["getetag"]) ?? props.etag;
      props.mtimeNs = text(p["mtime-ns"]) ?? props.mtimeNs;
      props.secret = text(p["secret"]) ?? props.secret;
    }
    items.push({ href, props });
  }
  return items;
}
