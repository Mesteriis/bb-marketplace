import { z } from "zod";
import { ProviderAddress } from "../extension/profile-schema.ts";
import { isApiRange } from "../extension/api-version.ts";
import { MAX_WINDOW_BLOCKS, ViewerDocument } from "../extension/viewer-document.ts";
import { Entry, Fingerprint } from "../model.ts";
import { ResourcePath } from "../path.ts";
import { LIST_PAGE_MAX } from "../provider.ts";
import { Size } from "../size.ts";
import { encodeControl, FRAME_LIMITS, ProtocolError } from "./frames.ts";

// Host → extension uses stdin. Extension → host uses fd 3; stdout and stderr are logs.
export const EXT_PROTOCOL_VERSION = 1;

const Id = z.uint32().min(1);
const Handle = z.string().min(1);
const ByteLength = z.int().nonnegative().max(FRAME_LIMITS.dataMax);
const Cursor = z.string().max(2048).nullable();
const Empty = z.strictObject({});
const ReadResult = z.strictObject({ byteLength: ByteLength });
const Capability = z.enum(["yes", "no", "runtime"]).optional();
const MAX_JSON_DEPTH = 64;

function isBoundedJson(value: unknown, depth: number): boolean {
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || depth === 0) return false;
  if (!Array.isArray(value) && Object.getPrototypeOf(value) !== Object.prototype
    && Object.getPrototypeOf(value) !== null) return false;
  return Object.values(value).every((child) => isBoundedJson(child, depth - 1));
}

// Preserve every own key for the method-specific strict schema, including __proto__.
const JsonObject = z.custom<Record<string, unknown>>((value) =>
  value !== null && typeof value === "object" && !Array.isArray(value) && isBoundedJson(value, MAX_JSON_DEPTH),
"Expected a JSON object nested at most 64 levels");

const File = z.strictObject({
  fileHandle: Handle,
  name: z.string().min(1),
  size: Size,
  // Public endpoint identifier; no path or connection profile is sent.
  endpoint: z.string().min(1),
  mime: z.string().min(1).optional(),
});

const Provider = z.strictObject({
  kind: z.string().min(1),
  profileHandle: Handle,
  address: ProviderAddress.optional(),
  // Public settings validated against the contribution's profileSchema by the provider adapter.
  config: JsonObject,
});

function method<Name extends string, Params extends z.ZodType, Result extends z.ZodType>(
  name: Name,
  direction: "to-extension" | "to-host",
  params: Params,
  result: Result,
) {
  return {
    direction,
    request: z.strictObject({ type: z.literal("request"), id: Id, method: z.literal(name), params }),
    result,
  };
}

/**
 * For host.read and provider.read, send the bytes in data frames with the same
 * request id before the success response. byteLength is their combined length.
 * For host.secret, send the value in a shared secret frame before acknowledging
 * with an empty object. Authorization of handles belongs to the process host.
 */
export const ExtMethods = {
  "viewer.open": method("viewer.open", "to-extension",
    z.strictObject({ file: File, viewerId: Handle }), ViewerDocument),
  "viewer.window": method("viewer.window", "to-extension",
    z.strictObject({ docId: Handle, from: z.int().nonnegative(), count: z.int().min(1).max(MAX_WINDOW_BLOCKS) }),
    ViewerDocument),
  "viewer.close": method("viewer.close", "to-extension",
    z.strictObject({ docId: Handle }), Empty),
  "provider.list": method("provider.list", "to-extension",
    z.strictObject({ provider: Provider, path: ResourcePath, cursor: Cursor, limit: z.int().min(1).max(LIST_PAGE_MAX) }),
    z.strictObject({ entries: z.array(Entry).max(LIST_PAGE_MAX), cursor: Cursor })),
  "provider.stat": method("provider.stat", "to-extension",
    z.strictObject({ provider: Provider, path: ResourcePath }), z.strictObject({ entry: Entry.nullable() })),
  "provider.read": method("provider.read", "to-extension",
    z.strictObject({ provider: Provider, path: ResourcePath, offset: Size, length: ByteLength, expect: Fingerprint.nullable() }),
    ReadResult),
  "provider.probe": method("provider.probe", "to-extension",
    z.strictObject({ provider: Provider }), z.strictObject({
      capabilities: z.strictObject({ list: Capability, stat: Capability, read: Capability, seek: Capability, probe: Capability }),
    })),
  "host.read": method("host.read", "to-host",
    z.strictObject({ fileHandle: Handle, offset: Size, length: ByteLength }), ReadResult),
  "host.tls": method("host.tls", "to-host",
    z.strictObject({ profileHandle: Handle, tlsLeafSha256: z.string().regex(/^[0-9a-f]{64}$/), tlsAuthorized: z.boolean() }), Empty),
  "host.secret": method("host.secret", "to-host",
    z.strictObject({
      profileHandle: Handle,
      tlsLeafSha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
      tlsAuthorized: z.boolean().optional(),
    }), Empty),
};
export type ExtMethod = keyof typeof ExtMethods;

/** The process host checks the peer's api with negotiateApi before accepting requests. */
const Hello = z.strictObject({
  type: z.literal("hello"),
  api: z.string().refine(isApiRange, "Expected a Commander API version range"),
  kinds: z.array(z.enum(["viewer", "provider"])).max(2).refine((kinds) => new Set(kinds).size === kinds.length),
});
const ResponseOk = z.strictObject({ type: z.literal("response"), id: Id, result: JsonObject });
const ResponseError = z.strictObject({
  type: z.literal("response"),
  id: Id,
  error: z.strictObject({ code: z.string().min(1), message: z.string() }),
});
const Response = z.union([ResponseOk, ResponseError]);

export const ExtMessage = z.union([
  Hello,
  ...Object.values(ExtMethods).map(({ request }) => request),
  Response,
  z.strictObject({ type: z.literal("event"), id: Id, progress: z.number().min(0).max(1) }),
  z.strictObject({ type: z.literal("cancel"), id: Id }),
]);
export type ExtMessage = z.infer<typeof ExtMessage>;

function parseIncoming(json: unknown, direction: "to-extension" | "to-host"): ExtMessage {
  const message = ExtMessage.parse(json);
  if (message.type === "request" && ExtMethods[message.method].direction !== direction) {
    throw new ProtocolError("Request method is invalid for this direction");
  }
  return message;
}

export function parseFromExtension(json: unknown): ExtMessage {
  return parseIncoming(json, "to-host");
}

export function parseFromHost(json: unknown): ExtMessage {
  return parseIncoming(json, "to-extension");
}

/** Validate a response against the method recorded for its request id. */
export function parseExtResponse<M extends ExtMethod>(method: M, json: unknown):
  z.infer<typeof ResponseError> | { type: "response"; id: number; result: z.output<(typeof ExtMethods)[M]["result"]> } {
  const response = Response.parse(json);
  if ("error" in response) return response;
  return { ...response, result: ExtMethods[method].result.parse(response.result) as z.output<(typeof ExtMethods)[M]["result"]> };
}

type WindowRequest = z.infer<typeof ExtMethods["viewer.window"]["request"]>["params"];

/** Validate a window against the original request params and any previously known block count. */
export function parseWindowResponse(req: WindowRequest, known: number | undefined, json: unknown) {
  const response = parseExtResponse("viewer.window", json);
  if ("error" in response) return response;
  const { docId, total, blocks } = response.result;
  if (docId !== req.docId) throw new ProtocolError("Window document id mismatch");
  if (blocks.length > req.count) throw new ProtocolError("Requested window count exceeded");
  if (known !== undefined && total !== undefined && known !== total) throw new ProtocolError("Window total changed");

  const end = known ?? total;
  if (end !== undefined) {
    if (blocks.length === 0 && req.from < end) throw new ProtocolError("Empty window before document end");
    if (blocks.length > 0 && blocks.length > end - req.from) throw new ProtocolError("Window extends past document end");
  }
  return response;
}

export function encodeExtMessage(message: unknown): Uint8Array {
  return encodeControl(ExtMessage.parse(message));
}
