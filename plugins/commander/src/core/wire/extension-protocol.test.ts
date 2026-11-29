import { describe, expect, it } from "vitest";
import { negotiateApi } from "../extension/api-version.ts";
import { encodeData, FrameDecoder } from "./frames.ts";
import { encodeExtMessage, ExtMessage, ExtMethods, parseExtResponse, parseFromExtension, parseFromHost, parseWindowResponse } from "./extension-protocol.ts";

const windowRequest = { type: "request", id: 17, method: "viewer.window", params: { docId: "doc", from: 0, count: 500 } };
const provider = { kind: "fixture-ro", profileHandle: "profile", config: {} };
const path = { segments: [{ t: "file" }] };

describe("extension protocol", () => {
  it("round-trips a fragmented control frame through the shared codec", () => {
    const bytes = encodeExtMessage(windowRequest);
    const decoder = new FrameDecoder("from-adapter");
    expect(decoder.push(bytes.subarray(0, 3))).toEqual([]);
    expect(decoder.push(bytes.subarray(3))).toEqual([{
      kind: "control",
      json: { type: "request", id: 17, method: "viewer.window", params: { docId: "doc", from: 0, count: 500 } },
    }]);
  });

  it("rejects an oversized control message", () => {
    expect(() => encodeExtMessage({
      type: "response", id: 17, error: { code: "failed", message: "x".repeat(1048576) },
    })).toThrow("Control frame is too large");
  });

  it.each(["provider.write", "viewer.unknown", "toString"])("rejects unknown method %s", (method) => {
    expect(ExtMessage.safeParse({ ...windowRequest, method }).success).toBe(false);
  });

  it.each([
    { docId: "doc", from: 0, count: 501 },
    { docId: "doc", from: -1, count: 1 },
    { docId: "doc", from: 0, count: 1, extra: true },
  ])("rejects invalid window params %j", (params) => {
    expect(ExtMessage.safeParse({ ...windowRequest, params }).success).toBe(false);
  });

  it.each([
    ["viewer.open", { viewerId: "viewer", file: { fileHandle: "file", name: "a.rs", size: "12", endpoint: "host:local" } }, { docId: "doc", blocks: [] }],
    ["viewer.window", { docId: "doc", from: 500, count: 1 }, { docId: "doc", total: 500, blocks: [] }],
    ["viewer.close", { docId: "doc" }, {}],
    ["provider.list", { provider, path, cursor: null, limit: 10 }, { entries: [], cursor: null }],
    ["provider.stat", { provider, path }, { entry: null }],
    ["provider.read", { provider, path, offset: "5368709120", length: 2, expect: null }, { byteLength: 2 }],
    ["provider.probe", { provider }, { capabilities: { read: "yes", seek: "runtime" } }],
    ["host.read", { fileHandle: "file", offset: "0", length: 2 }, { byteLength: 2 }],
    ["host.secret", { profileHandle: "profile" }, {}],
  ] satisfies [keyof typeof ExtMethods, object, object][])("validates params and results for %s", (method, params, result) => {
    expect(ExtMessage.safeParse({ type: "request", id: 17, method, params }).success).toBe(true);
    expect(ExtMessage.safeParse({ type: "request", id: 17, method, params: { ...params, extra: 1 } }).success).toBe(false);
    expect(parseExtResponse(method, { type: "response", id: 17, result }))
      .toEqual({ type: "response", id: 17, result });
    expect(() => parseExtResponse(method, { type: "response", id: 17, result: { ...result, extra: 1 } })).toThrow();
  });

  it("rejects a result field named __proto__ before the envelope can drop it", () => {
    const response: unknown = JSON.parse('{"type":"response","id":17,"result":{"__proto__":1}}');
    expect(() => parseExtResponse("viewer.close", response)).toThrow();
  });

  it("rejects deeply nested provider config without throwing during safeParse", () => {
    const config: unknown = JSON.parse('{"nested":'.repeat(5000) + 'null' + '}'.repeat(5000));
    expect(ExtMessage.safeParse({
      type: "request", id: 17, method: "provider.probe", params: { provider: { ...provider, config } },
    }).success).toBe(false);
  });

  it("rejects a response with both result and error", () => {
    expect(ExtMessage.safeParse({
      type: "response", id: 17, result: {}, error: { code: "failed", message: "Failed" },
    }).success).toBe(false);
  });

  it("accepts a progress event and a cancellation with the same request id", () => {
    expect(ExtMessage.parse({ type: "event", id: 17, progress: 0.5 })).toEqual({ type: "event", id: 17, progress: 0.5 });
    expect(ExtMessage.parse({ type: "cancel", id: 17 })).toEqual({ type: "cancel", id: 17 });
  });

  it.each([0, 4294967296, 1.5])("rejects request id %s outside the data frame id range", (id) => {
    expect(ExtMessage.safeParse({ type: "cancel", id }).success).toBe(false);
  });

  it("rejects a disjoint hello range during API negotiation", () => {
    const hello = ExtMessage.parse({ type: "hello", api: "^2", kinds: ["viewer"] });
    if (hello.type !== "hello") throw new Error("Expected hello");
    expect(negotiateApi(hello.api)).toEqual({ ok: false, reason: "incompatible" });
  });

  it.each(["from-helper", "from-adapter"] as const)("transports read bytes in a data frame %s", (direction) => {
    const decoder = new FrameDecoder(direction);
    expect(decoder.push(encodeData(17, Uint8Array.of(0, 255))))
      .toEqual([{ kind: "data", reqId: 17, bytes: Uint8Array.of(0, 255) }]);
  });
});

describe("window responses", () => {
  const req = { docId: "doc", from: 0, count: 1 };
  const block = { kind: "message", tone: "info", text: "Ready" };
  const response = { type: "response", id: 17, result: { docId: "doc", blocks: [] } };

  it.each([
    [{ docId: "doc", blocks: [block, block] }, undefined, "Requested window count exceeded"],
    [{ docId: "doc", blocks: [] }, 9, "Empty window before document end"],
    [{ docId: "doc", total: 9, blocks: [] }, undefined, "Empty window before document end"],
    [{ docId: "other", blocks: [block] }, undefined, "Window document id mismatch"],
    [{ docId: "doc", total: 2, blocks: [block] }, 9, "Window total changed"],
  ])("rejects an inconsistent response %j", (result, known, reason) => {
    expect(() => parseWindowResponse(req, known, { ...response, result })).toThrow(reason);
  });

  it("accepts EOF when total is unknown or from reaches known total", () => {
    const expected = { type: "response", id: 17, result: { docId: "doc", blocks: [] } };
    expect(parseWindowResponse(req, undefined, response)).toEqual(expected);
    expect(parseWindowResponse({ docId: "doc", from: 9, count: 1 }, 9, response)).toEqual(expected);
  });

  it("keeps a viewer error as an error", () => {
    const error = { type: "response", id: 17, error: { code: "read_failed", message: "Read failed" } };
    expect(parseWindowResponse(req, 9, error))
      .toEqual({ type: "response", id: 17, error: { code: "read_failed", message: "Read failed" } });
  });
});

describe("message direction", () => {
  const open = {
    type: "request", id: 17, method: "viewer.open",
    params: { viewerId: "viewer", file: { fileHandle: "file", name: "a.rs", size: "12", endpoint: "host:local" } },
  };
  const read = { type: "request", id: 17, method: "host.read", params: { fileHandle: "file", offset: "0", length: 2 } };

  it("rejects viewer.open from an extension", () => {
    expect(() => parseFromExtension(open)).toThrow("Request method is invalid for this direction");
    expect(parseFromHost(open)).toMatchObject({ type: "request", id: 17, method: "viewer.open" });
  });

  it("rejects host.read from Commander", () => {
    expect(() => parseFromHost(read)).toThrow("Request method is invalid for this direction");
    expect(parseFromExtension(read)).toMatchObject({ type: "request", id: 17, method: "host.read" });
  });
});

it("round-trips a 131072-byte all-FF hex block through the shared control frame", () => {
  const bytes = "/".repeat(174762) + "8=";
  const result = { docId: "doc", total: 1, blocks: [{ kind: "hex", offset: 0, bytes, labels: [] }] };
  const decoder = new FrameDecoder("from-helper");
  const [frame] = decoder.push(encodeExtMessage({ type: "response", id: 17, result }));
  if (frame?.kind !== "control") throw new Error("Expected a control frame");
  expect(parseExtResponse("viewer.open", frame.json)).toEqual({
    type: "response", id: 17,
    result: { docId: "doc", total: 1, blocks: [{ kind: "hex", offset: 0, bytes, labels: [] }] },
  });
  expect(atob(bytes).length).toBe(131072);
});
