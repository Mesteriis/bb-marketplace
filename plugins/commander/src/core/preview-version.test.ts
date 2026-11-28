import { expect, test } from "vitest";
import { readForView } from "./preview.ts";
import { parsePosix } from "./path.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { rpcSchemas } from "./wire/rpc.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const signal = () => new AbortController().signal;
const file = parsePosix("/a.txt");

test("a view window carries the version of the file (the ETag) next to size and mtime", async () => {
  const provider = new FakeProvider("host:x");
  provider.put(file, bytes("abc"), "10", "\"v1\"");
  const window = await readForView(provider, file, { offset: 0n, length: 3 }, signal());
  expect(window.version).toEqual({ size: "3", mtimeNs: "10", version: "\"v1\"" });
});

test("the ETag changes between the stat and the read at the same size and mtime → changed_since_plan, no bytes", async () => {
  const provider = new FakeProvider("host:x");
  provider.put(file, bytes("abc"), "10", "\"v1\"");
  provider.delay = async (op) => { if (op === "read") provider.put(file, bytes("xyz"), "10", "\"v2\""); };
  await expect(readForView(provider, file, { offset: 0n, length: 3 }, signal())).rejects.toMatchObject({ code: "changed_since_plan" });
});

test("a window of the same view with the earlier window's version v1, while the file is now v2 at the same size and mtime → changed_since_plan", async () => {
  const provider = new FakeProvider("host:x");
  provider.put(file, bytes("abc"), "10", "\"v2\"");
  await expect(readForView(provider, file, { offset: 0n, length: 3, expect: { size: "3", mtimeNs: "10", version: "\"v1\"" } }, signal()))
    .rejects.toMatchObject({ code: "changed_since_plan" });
});

test("the file_read wire accepts and returns the version, so a client can hand it back", () => {
  const parsed = rpcSchemas.file_read.input.parse({
    ref: { endpoint: "host:x", path: { segments: [{ t: "a.txt" }] } },
    expect: { size: "3", mtimeNs: "10", version: "\"v1\"" },
  });
  expect(parsed.expect).toEqual({ size: "3", mtimeNs: "10", version: "\"v1\"" });
});
