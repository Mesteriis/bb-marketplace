import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createLocalProvider } from "../../src/adapters/bb/local-provider.ts";
import { createHostFs } from "../../src/adapters/bb/host-fs/index.ts";
import type { Endpoint } from "../../src/core/model.ts";
import { HostFsContract } from "../../src/core/wire/host-fs.ts";
import { fixturePath, windows } from "./fixtures.ts";

// S26 repair 1: the host answers for the directory the operation works in. The expected values are measured independently:
// the test asks the OS itself whether "PROBE-A" is the file "probe-a".
const endpoint: Endpoint = { id: "host:test", provider: "local", label: "t", machine: "t", hostId: "test", readOnly: false, caseSensitive: true };
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

function provider() {
  const host = createHostFs();
  const harness = experimental_createHostEntryHarness(experimental_defineHostEntry({ contract: HostFsContract, handlers: host.rpcHandlers, dispose: host.dispose }));
  return createLocalProvider(endpoint, { call: (method, input, options) => harness.experimental_call(method, input, { signal: options.signal }) });
}
const signal = new AbortController().signal;

it.skipIf(windows)("a directory with entries is classified by its own entries, as the OS itself resolves them", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "commander-case-")));
  dirs.push(base);
  await writeFile(join(base, "probe-a"), "x");
  const osSaysInsensitive = existsSync(join(base, "PROBE-A"));
  expect(await provider().caseSensitiveAt!(fixturePath(base), signal)).toBe(!osSaysInsensitive);
});

it.skipIf(windows)("an empty directory has no evidence of its own: unknown (null), never its parent's answer", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "commander-case-")));
  dirs.push(base);
  await mkdir(join(base, "empty"));
  await writeFile(join(base, "probe-a"), "x");
  const p = provider();
  // The parent is classified by its own entries; the empty child beside them is not classified by inheritance.
  expect(typeof (await p.caseSensitiveAt!(fixturePath(base), signal))).toBe("boolean");
  expect(await p.caseSensitiveAt!(fixturePath(join(base, "empty")), signal)).toBeNull();
  expect(await p.caseSensitiveAt!(fixturePath(join(base, "probe-a")), signal).catch((error) => error.code)).toBe("not_a_directory");
});

it.skipIf(windows)("the answer is kept per directory, not per device: a sibling directory on the same device is probed on its own entries", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "commander-case-")));
  dirs.push(base);
  await mkdir(join(base, "one"));
  await mkdir(join(base, "two"));
  await writeFile(join(base, "one", "probe-a"), "x");
  const p = provider();
  expect(typeof (await p.caseSensitiveAt!(fixturePath(join(base, "one")), signal))).toBe("boolean");
  // Nothing in "two" to look at: a per-device cache would answer from "one".
  expect(await p.caseSensitiveAt!(fixturePath(join(base, "two")), signal)).toBeNull();
});

it.skipIf(windows)("two names that differ only in case, both present, prove a case-sensitive directory", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "commander-case-")));
  dirs.push(base);
  await writeFile(join(base, "x"), "1");
  await writeFile(join(base, "X"), "2").catch(() => undefined);
  const both = existsSync(join(base, "x")) && (await import("node:fs/promises").then(({ readdir }) => readdir(base))).length === 2;
  expect(await provider().caseSensitiveAt!(fixturePath(base), signal)).toBe(both);
});
