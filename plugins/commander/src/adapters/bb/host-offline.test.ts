import { experimental_defineHostEntry } from "@get-bb/plugin-sdk";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JobRunner } from "../../core/job-runner.ts";
import { planDigest, type Endpoint, type OperationJob, type OperationPlan } from "../../core/model.ts";
import { fixturePath as fixturePathOf } from "../../../tests/host-fs/fixtures.ts";
import { HostFsContract } from "../../core/wire/host-fs.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { createHostFs } from "./host-fs/index.ts";
import { createLocalProvider, type HostFsClient } from "./local-provider.ts";

// S26: the second BB host goes away during a copy. The host filesystem is real (the host harness), the link to it is a
// fake that drops calls, like a daemon whose machine went offline.

const NOW = new Date("2026-11-29T00:00:00.000Z");
const endpoint = (id: string): Endpoint => ({
  id: `host:${id}` as Endpoint["id"], provider: "local", label: id, machine: id, hostId: id, readOnly: false, caseSensitive: true,
});

type Link = "online" | "offline" | "applied-then-offline";
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

async function setup(failingMethod: "writeCommit" | "writeChunk") {
  const base = await realpath(await mkdtemp(join(tmpdir(), "commander-offline-")));
  dirs.push(base);
  await mkdir(join(base, "src"));
  await mkdir(join(base, "dst"));
  await writeFile(join(base, "src", "a.bin"), "abcdef");
  const state = { link: "online" as Link, writeCommits: 0 };
  const harnesses = ["src", "dst"].map((name) => {
    const host = createHostFs();
    return experimental_createHostEntryHarness(experimental_defineHostEntry({
      contract: HostFsContract, handlers: host.rpcHandlers, dispose: host.dispose,
    }));
  });
  const clientFor = (harness: (typeof harnesses)[number], isTarget: boolean): HostFsClient => ({
    call: async (method, input, options) => {
      if (isTarget && method === "writeCommit") state.writeCommits++;
      if (isTarget && method === failingMethod && state.link === "offline") throw new Error("daemon: host unreachable");
      const reply = await harness.experimental_call(method, input, { signal: options.signal });
      if (isTarget && method === failingMethod && state.link === "applied-then-offline") throw new Error("daemon: connection lost");
      return reply;
    },
  });
  const providers = {
    "host:src": createLocalProvider(endpoint("src"), clientFor(harnesses[0], false)),
    "host:dst": createLocalProvider(endpoint("dst"), clientFor(harnesses[1], true)),
  } as const;
  const stat = await providers["host:src"].stat(fixturePathOf(join(base, "src", "a.bin")), new AbortController().signal);
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174099", createdAt: NOW.toISOString(), initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: "host:src", targetEndpoint: "host:dst",
    targetDir: { endpoint: "host:dst", path: fixturePathOf(join(base, "dst")) },
    items: [{
      source: { endpoint: "host:src", path: fixturePathOf(join(base, "src", "a.bin")) },
      target: { endpoint: "host:dst", path: fixturePathOf(join(base, "dst", "a.bin")) },
      kind: "file", fingerprint: { size: stat!.size, mtimeNs: stat!.mtimeNs! }, expectTarget: "absent",
    }],
    route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: "6",
  };
  const plan = { ...unsigned, digest: await planDigest(unsigned) };
  const store = new MemoryJobStore();
  let counter = 0;
  // The runner reports each persisted change of a job; a wait for a final state reads the store, then sleeps until the
  // next report — no time limit of its own, so a loaded machine only makes it slower.
  let changed = Promise.withResolvers<void>();
  const runner = new JobRunner({
    store, provider: (id) => providers[id as keyof typeof providers], now: () => NOW,
    uuid: () => "223e4567-e89b-42d3-a456-" + String(++counter).padStart(12, "0"),
    chunkBytes: 1024 * 1024, retryDelay: vi.fn(async () => {}),
    onEvent: () => { changed.resolve(); changed = Promise.withResolvers<void>(); },
  });
  const finished = async (id: string) => {
    for (;;) {
      const next = changed.promise;
      const job = (await store.get(id)) as OperationJob;
      if (["completed", "failed", "unknown"].includes(job.state)) return job;
      await next;
    }
  };
  const dstNames = async () => (await readdir(join(base, "dst"))).sort();
  return { base, state, runner, plan, finished, dstNames, store };
}

describe("a host that goes offline during a copy", () => {
  it("before the commit: the item is outcome_unknown, nothing is published; the retry after reconnect gives one copy and no temp", async () => {
    const { base, state, runner, plan, finished, dstNames } = await setup("writeCommit");
    state.link = "offline";
    const first = await finished((await runner.submit(plan)).id);
    expect(first.state).toBe("unknown");
    expect(first.items[0].outcome).toBe("unknown");
    expect(first.error?.code).toBe("outcome_unknown");
    expect(await dstNames()).not.toContain("a.bin");

    state.link = "online";
    const retry = await runner.retryJob(first.id, { kind: "owner" });
    expect(retry.plan).not.toBeNull();
    const second = await finished((await runner.submit(retry.plan!)).id);
    expect(second.state).toBe("completed");
    expect(await dstNames()).toEqual(["a.bin"]);
    expect((await readFile(join(base, "dst", "a.bin"))).toString()).toBe("abcdef");
  });

  it("after the commit was applied but its reply was lost: the retry publishes nothing again, one copy stays", async () => {
    const { base, state, runner, plan, finished, dstNames, store } = await setup("writeCommit");
    state.link = "applied-then-offline";
    const first = await finished((await runner.submit(plan)).id);
    expect(first.state).toBe("unknown");
    expect(first.error?.code).toBe("outcome_unknown");
    expect(await dstNames()).toEqual(["a.bin"]);
    expect(state.writeCommits).toBe(1);

    state.link = "online";
    const retry = await runner.retryJob(first.id, { kind: "owner" });
    // The runner cannot prove a published temp file was its own (contract 2a): the item stays unknown for the owner,
    // and nothing is written a second time.
    expect(retry.plan).toBeNull();
    expect(state.writeCommits).toBe(1);
    expect(await dstNames()).toEqual(["a.bin"]);
    expect((await readFile(join(base, "dst", "a.bin"))).toString()).toBe("abcdef");
    expect(((await store.get(first.id)) as OperationJob).items[0].outcome).toBe("unknown");
  });

  it("while a chunk is written: the item is outcome_unknown, and the retry leaves one copy and no .part", async () => {
    const { state, runner, plan, finished, dstNames } = await setup("writeChunk");
    state.link = "offline";
    const first = await finished((await runner.submit(plan)).id);
    expect(first.state).toBe("unknown");
    expect(first.items[0].outcome).toBe("unknown");
    expect(first.error?.code).toBe("outcome_unknown");

    state.link = "online";
    const retry = await runner.retryJob(first.id, { kind: "owner" });
    expect(retry.plan).not.toBeNull();
    const second = await finished((await runner.submit(retry.plan!)).id);
    expect(second.state).toBe("completed");
    expect(await dstNames()).toEqual(["a.bin"]);
  });
});
