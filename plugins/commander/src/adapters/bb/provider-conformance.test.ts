import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Endpoint } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { HostFsContract } from "../../core/wire/host-fs.ts";
import { fixturePath } from "../../../tests/host-fs/fixtures.ts";
import { createHostFs } from "./host-fs/index.ts";
import { createLocalProvider } from "./local-provider.ts";
import { createSftpProvider } from "./sftp-provider.ts";
import { conformanceCases, planConformance, runProviderConformance, type ConformanceEnv } from "./testing/provider-conformance.ts";
import { RemoteHubMock } from "./testing/remote-hub-mock.ts";

const localEndpoint: Endpoint = {
  id: "host:test", provider: "local", label: "Test host", machine: "Test", hostId: "test", readOnly: false, caseSensitive: true,
};

runProviderConformance("LocalProvider (real files through the host harness)", async () => {
  const directory = await mkdtemp(join(await realpath(tmpdir()), "commander-conformance-"));
  const host = createHostFs();
  const harness = experimental_createHostEntryHarness(experimental_defineHostEntry({
    contract: HostFsContract, handlers: host.rpcHandlers, dispose: host.dispose,
  }));
  let requests = 0;
  let held: Promise<void> | null = null;
  const provider = createLocalProvider(localEndpoint, {
    call: async (method, input, options) => {
      requests++;
      const waiting = held;
      held = null;
      await waiting;
      return harness.experimental_call(method, input, { signal: options.signal });
    },
  });
  return {
    provider, root: fixturePath(directory), requests: () => requests,
    gate: { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } },
    close: async () => { await rm(directory, { recursive: true, force: true }); },
  };
}, {
  caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "serverSideCopy", "seek", "checksum"],
  caseSensitive: true, tls: false, preservesMtime: true,
});

const sftpEndpoint: Endpoint = {
  id: "sftp:5b568675-f842-4a96-83e0-78ae53d96024", provider: "sftp", label: "web", machine: "h.example.test:22",
  hostId: null, readOnly: false, caseSensitive: true,
};

// NOTE: SftpProvider talks to the helper of Remote Hub, a separate BB plugin that a plain test run cannot start, and
// its host-key check lives in that helper. This run therefore uses the in-memory Remote Hub mock (S5), not a Docker
// sshd with its own known_hosts. The live run against Docker sshd remains for the acceptance of task 13.
runProviderConformance("SftpProvider (Remote Hub mock, not Docker sshd)", async () => {
  const mock = new RemoteHubMock({ consent: "granted", level: "write", hostKey: "trusted", posixRename: true });
  const inner = mock.call.bind(mock);
  let requests = 0;
  let held: Promise<void> | null = null;
  mock.call = (async (...args: Parameters<typeof inner>) => {
    requests++;
    const waiting = held;
    held = null;
    await waiting;
    return inner(...args);
  }) as typeof mock.call;
  const provider = createSftpProvider({ port: mock, profileId: "5b568675-f842-4a96-83e0-78ae53d96024", endpoint: sftpEndpoint });
  return {
    provider, root: parsePosix("/"), requests: () => requests, close: () => provider.close(),
    gate: { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } },
  };
}, {
  // atomicReplace is learned on the channel: it is not declared up front.
  caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "seek"], caseSensitive: true, tls: false,
});

runProviderConformance("FakeProvider (the reference the suite itself is checked against)", async () => {
  const provider = new FakeProvider("host:fake");
  let held: Promise<void> | null = null;
  provider.delay = async () => {
    const waiting = held;
    held = null;
    await waiting;
  };
  return {
    provider, root: parsePosix("/"), requests: () => provider.calls.length,
    gate: { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } },
  };
}, {
  caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "seek"], caseSensitive: true, tls: false,
});

describe("the suite can fail: it refuses providers that break a rule", () => {
  const find = (name: string) => conformanceCases.find((c) => c.name.startsWith(name))!;
  const opts = { caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "seek"] as const, caseSensitive: true, tls: false };
  const env = (provider: FakeProvider): ConformanceEnv => {
    let held: Promise<void> | null = null;
    provider.delay = async () => { const waiting = held; held = null; await waiting; };
    return {
      provider, root: parsePosix("/"), requests: () => provider.calls.length,
      gate: { hold: () => { let release!: () => void; held = new Promise<void>((resolve) => { release = resolve; }); return release; } },
    };
  };

  it("a stat that invents an entry for a missing path fails the stat case", async () => {
    const provider = new FakeProvider("host:bad");
    const real = provider.stat.bind(provider);
    provider.stat = async (path, signal) => (path.segments.at(-1) && "t" in path.segments.at(-1)! && (path.segments.at(-1) as { t: string }).t === "missing"
      ? { name: { t: "missing" }, kind: "file", size: "0", mtimeNs: null, mtimePrecision: "unknown", mode: null, linkTarget: null, hidden: false }
      : real(path, signal));
    await expect(find("stat of an entry").run(env(provider), { ...opts, caps: [...opts.caps] })).rejects.toBeDefined();
  });

  it("a provider that declares a capability it does not list fails the capability case", async () => {
    const provider = new FakeProvider("host:bad");
    provider.dropCapability("remove");
    await expect(find("declares exactly").run(env(provider), { ...opts, caps: [...opts.caps] })).rejects.toBeDefined();
  });

  it("a provider whose commit ignores expectTarget and overwrites a changed target fails the stale-target case", async () => {
    const provider = new FakeProvider("host:bad");
    const real = provider.openWrite.bind(provider);
    provider.openWrite = async (path, o, signal) => {
      const session = await real(path, o, signal);
      return { ...session, commit: (opts, s) => session.commit({ ...opts, expectTarget: null }, s) } as typeof session;
    };
    await expect(find("a changed target is never overwritten").run(env(provider), { ...opts, caps: [...opts.caps] })).rejects.toBeDefined();
  });

  it("a provider without atomicReplace whose commit replaces anyway fails the replacement case", async () => {
    const provider = new FakeProvider("host:bad");
    provider.dropCapability("atomicReplace");
    await expect(find("a replacement is atomic").run(env(provider), { ...opts, caps: opts.caps.filter((c) => c !== "atomicReplace") }))
      .rejects.toBeDefined();
  });

  it("a provider whose list ignores the cancelled signal fails the cancel case", async () => {
    const provider = new FakeProvider("host:bad");
    const real = provider.list.bind(provider);
    provider.list = (path, o) => real(path, o, new AbortController().signal);
    await expect(find("after a cancel every further call").run(env(provider), { ...opts, caps: [...opts.caps] })).rejects.toBeDefined();
  });

  it("a provider that sends one more request after the cancel fails the held-request case (the count must be exact)", async () => {
    const provider = new FakeProvider("host:bad");
    const real = provider.read.bind(provider);
    provider.read = async (path, offset, length, expect, signal) => {
      const bytes = await real(path, offset, length, expect, new AbortController().signal);
      await provider.stat(path, new AbortController().signal);
      return bytes;
    };
    await expect(find("a read cancelled while its request is held").run(env(provider), { ...opts, caps: [...opts.caps] })).rejects.toBeDefined();
  });
});

describe("cases a provider cannot reach from outside are listed with a reason, never dropped silently", () => {
  const base = { caps: ["list", "stat", "read", "write", "mkdir", "rename", "remove", "atomicReplace", "seek"] as const, caseSensitive: true, tls: false };
  it("a listed case is moved from the run list to the unreachable list with its reason", () => {
    const plan = planConformance({ ...base, caps: [...base.caps], unreachable: { "stat of an entry that does not exist is null": "the owner RPC answers only through a plan" } });
    expect(plan.unreachable).toEqual([{ name: "stat of an entry that does not exist is null", reason: "the owner RPC answers only through a plan" }]);
    expect(plan.run.map((c) => c.name)).not.toContain("stat of an entry that does not exist is null");
    expect(plan.run.length).toBe(planConformance({ ...base, caps: [...base.caps] }).run.length - 1);
  });
  it("a name that matches no case is refused (a typo must not hide a case)", () => {
    expect(() => planConformance({ ...base, caps: [...base.caps], unreachable: { "no such case": "x" } })).toThrow("no such case");
  });
});
