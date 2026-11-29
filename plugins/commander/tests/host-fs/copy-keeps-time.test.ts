// S27 (core): a copy to a local target keeps the source's time, so a sync by size+mtime finds the pair equal.
import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdir, mkdtemp, realpath, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createLocalProvider } from "../../src/adapters/bb/local-provider.ts";
import { createHostFs } from "../../src/adapters/bb/host-fs/index.ts";
import { compareDirs } from "../../src/core/compare.ts";
import type { Endpoint } from "../../src/core/model.ts";
import { HostFsContract } from "../../src/core/wire/host-fs.ts";
import { fixturePath } from "./fixtures.ts";

const endpoint: Endpoint = { id: "host:test", provider: "local", label: "T", machine: "T", hostId: "test", readOnly: false, caseSensitive: true };
const signal = new AbortController().signal;

it("copy a file with the source time, then compare the two directories by size+mtime → 1 equal, 0 different", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "commander-keeps-time-"));
  const host = createHostFs();
  const harness = experimental_createHostEntryHarness(experimental_defineHostEntry({
    contract: HostFsContract, handlers: host.rpcHandlers, dispose: host.dispose,
  }));
  const provider = createLocalProvider(endpoint, {
    call: (method, input, options) => harness.experimental_call(method, input, { signal: options.signal }),
  });
  try {
    await mkdir(join(root, "from"));
    await mkdir(join(root, "to"));
    await writeFile(join(root, "from", "a.txt"), "abc");
    // 1700000000.5 s: exact in a double, so the time survives Node's floating-point utimes.
    await utimes(join(root, "from", "a.txt"), 1700000000.5, 1700000000.5);
    const source = await provider.stat(fixturePath(join(root, "from", "a.txt")), signal);
    expect(source?.mtimeNs).toBe("1700000000500000000");
    const target = fixturePath(join(root, "to", "a.txt"));
    const session = await provider.openWrite(target, { tempName: { t: ".a.part" }, size: "3", mtimeNs: source!.mtimeNs }, signal);
    await session.write(0n, new TextEncoder().encode("abc"), signal);
    const published = await session.commit({ replace: false, expectTarget: null }, signal);
    expect(published.mtimeNs).toBe("1700000000500000000");
    const diff = await compareDirs(
      { provider, path: fixturePath(join(root, "from")) }, { provider, path: fixturePath(join(root, "to")) },
      { by: "size+mtime", limit: 100, mtimeToleranceMs: 0 }, signal,
    );
    expect(diff.same).toBe(1);
    expect(diff.differ).toHaveLength(0);
    expect(diff.onlyLeft).toHaveLength(0);
  } finally {
    await harness.experimental_dispose();
    await rm(root, { recursive: true, force: true });
  }
});

it("a source time that is not a whole microsecond (…123456789): the local copy keeps it to about 0.1 µs and a sync still finds the pair equal", async () => {
  const { FakeProvider } = await import("../../src/core/testing/fake-provider.ts");
  const root = await mkdtemp(join(await realpath(tmpdir()), "commander-keeps-time-us-"));
  const host = createHostFs();
  const harness = experimental_createHostEntryHarness(experimental_defineHostEntry({
    contract: HostFsContract, handlers: host.rpcHandlers, dispose: host.dispose,
  }));
  const provider = createLocalProvider(endpoint, {
    call: (method, input, options) => harness.experimental_call(method, input, { signal: options.signal }),
  });
  try {
    await mkdir(join(root, "to"));
    const remote = new FakeProvider("host:remote");
    // A remote source with nanosecond times (S3 keeps them as written); the fake reports "ns".
    remote.put({ segments: [{ t: "a.txt" }] }, new TextEncoder().encode("abc"), "1732665600123456789");
    const target = fixturePath(join(root, "to", "a.txt"));
    const session = await provider.openWrite(target, { tempName: { t: ".a.part" }, size: "3", mtimeNs: "1732665600123456789" }, signal);
    await session.write(0n, new TextEncoder().encode("abc"), signal);
    const published = await session.commit({ replace: false, expectTarget: null }, signal);
    // Node sets seconds as a double: the stored time differs from the literal by less than 0.25 µs.
    expect(published.mtimeNs).not.toBe("1732665600123456789");
    expect(Math.abs(Number(BigInt(published.mtimeNs!) - 1732665600123456789n))).toBeLessThan(250);
    expect((await provider.stat(target, signal))?.mtimePrecision).toBe("us");
    const diff = await compareDirs(
      { provider: remote, path: { segments: [] } }, { provider, path: fixturePath(join(root, "to")) },
      { by: "size+mtime", limit: 100, mtimeToleranceMs: 0 }, signal,
    );
    expect([diff.same, diff.differ.length]).toEqual([1, 0]);
  } finally {
    await harness.experimental_dispose();
    await rm(root, { recursive: true, force: true });
  }
});
