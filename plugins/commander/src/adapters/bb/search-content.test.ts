import { expect, test } from "vitest";
import { parsePosix } from "../../core/path.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { matchSearchContent } from "./rpc-handlers.ts";

const bytes = (text: string) => new TextEncoder().encode(text);
const path = parsePosix("/a.txt");
const hitFor = (provider: FakeProvider) => provider.stat(path, new AbortController().signal).then((entry) => ({
  entry: entry!, ref: { endpoint: "host:x" as const, path },
}));
const ctx = () => ({ signal: new AbortController().signal, progress: () => {} }) as never;

test("a content search reads with the full fingerprint: the ETag changes during the read at the same size and mtime → changed_since_plan", async () => {
  const provider = new FakeProvider("host:x");
  provider.put(path, bytes("needle here"), "10", "\"v1\"");
  const hit = await hitFor(provider);
  let swapped = false;
  provider.delay = async (op) => { if (op === "read" && !swapped) { swapped = true; provider.put(path, bytes("needle here"), "10", "\"v2\""); } };
  await expect(matchSearchContent(provider, hit as never, { text: "needle", caseSensitive: false } as never, ctx()))
    .rejects.toMatchObject({ code: "changed_since_plan" });
});

test("a content search of an unchanged file finds the line", async () => {
  const provider = new FakeProvider("host:x");
  provider.put(path, bytes("a needle here"), "10", "\"v1\"");
  const found = await matchSearchContent(provider, await hitFor(provider) as never, { text: "needle", caseSensitive: false } as never, ctx());
  expect(found).toEqual({ number: 1, text: "a needle here" });
});
