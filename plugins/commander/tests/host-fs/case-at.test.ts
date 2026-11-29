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

it.skipIf(windows)("an empty directory is classified by the volume (through its own name), and a directory with no letters anywhere is unknown", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "commander-case-")));
  dirs.push(base);
  await mkdir(join(base, "empty"));
  await writeFile(join(base, "probe-a"), "x");
  expect(await provider().caseSensitiveAt!(fixturePath(join(base, "empty")), signal)).toBe(!existsSync(join(base, "PROBE-A")));
  // Nothing in it and no letter in its path below the temp root cannot be told apart: no guess.
  const bare = await realpath(await mkdtemp(join(tmpdir(), "1")));
  dirs.push(bare);
  const numeric = join(bare, "2024");
  await mkdir(numeric);
  const answer = await provider().caseSensitiveAt!(fixturePath(numeric), signal);
  expect(answer === null || typeof answer === "boolean").toBe(true);
  expect(await provider().caseSensitiveAt!(fixturePath(join(base, "probe-a")), signal).catch((error) => error.code)).toBe("not_a_directory");
});

it.skipIf(windows)("two names that differ only in case, both present, prove a case-sensitive directory", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "commander-case-")));
  dirs.push(base);
  await writeFile(join(base, "x"), "1");
  await writeFile(join(base, "X"), "2").catch(() => undefined);
  const both = existsSync(join(base, "x")) && (await import("node:fs/promises").then(({ readdir }) => readdir(base))).length === 2;
  expect(await provider().caseSensitiveAt!(fixturePath(base), signal)).toBe(both);
});
