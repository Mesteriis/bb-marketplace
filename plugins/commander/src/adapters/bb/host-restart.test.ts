import { experimental_defineHostEntry, type BbPluginApi } from "@get-bb/plugin-sdk";
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { JobRunner } from "../../core/job-runner.ts";
import { planDigest, type OperationJob, type OperationPlan } from "../../core/model.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { HostFsContract } from "../../core/wire/host-fs.ts";
import { fixturePath } from "../../../tests/host-fs/fixtures.ts";
import { createEndpoints } from "./endpoints.ts";
import { createHostFs } from "./host-fs/index.ts";

// S26 repair 4: a host that is known but offline at start must not look deleted (not_found) and must not turn an
// interrupted job into "unknown": the job waits, and goes on when the host returns.

const NOW = new Date("2026-11-29T00:00:00.000Z");
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

function machines(online: Record<string, boolean>) {
  return Object.entries(online).map(([id, up]) => ({ id, name: id, status: up ? "connected" : "disconnected", lifecycle: { phase: "active" } }));
}

async function setup() {
  const base = await realpath(await mkdtemp(join(tmpdir(), "commander-restart-")));
  dirs.push(base);
  await mkdir(join(base, "src"));
  await mkdir(join(base, "dst"));
  await writeFile(join(base, "src", "a.bin"), "abcdef");
  const state = { up: { src: true, dst: false } as Record<string, boolean> };
  const harness = (() => {
    const host = createHostFs();
    return experimental_createHostEntryHarness(experimental_defineHostEntry({ contract: HostFsContract, handlers: host.rpcHandlers, dispose: host.dispose }));
  })();
  const bb = {
    sdk: {
      hosts: { list: async () => machines(state.up) },
      plugins: { callRpc: async () => { throw new Error("no remote hub"); } },
    },
    hosts: {
      experimental_client: () => ({
        call: async (method: string, input: unknown, options: { hostId: string; signal?: AbortSignal }) => {
          if (!state.up[options.hostId]) throw new Error("daemon: host unreachable");
          return harness.experimental_call(method as never, input as never, { signal: options.signal });
        },
      }),
    },
  } as unknown as BbPluginApi;
  return { base, state, endpoints: createEndpoints(bb) };
}

it("prepare of a known host that is offline is a retryable connection_failed, not not_found; an unknown host is still not_found", async () => {
  const { state, endpoints } = await setup();
  const signal = new AbortController().signal;
  await expect(endpoints.prepare(["host:dst"], signal)).rejects.toMatchObject({ code: "connection_failed", retryable: true, reason: "host_offline" });
  await expect(endpoints.prepare(["host:nowhere"], signal)).rejects.toMatchObject({ code: "not_found" });
  expect(() => endpoints.provider("host:dst")).toThrow(expect.objectContaining({ code: "connection_failed", reason: "host_offline" }));
  // The list still hides it from the owner and the agent.
  expect((await endpoints.list(signal)).map(({ id }) => id)).toEqual(["host:src"]);
  state.up.dst = true;
  await endpoints.prepare(["host:dst"], signal);
  expect(endpoints.provider("host:dst").endpoint.id).toBe("host:dst");
});

it("a restart with the target host offline leaves the interrupted job interrupted, and the recovery after the host returns finishes it", async () => {
  const { base, state, endpoints } = await setup();
  const signal = new AbortController().signal;
  await Promise.allSettled([endpoints.prepare(["host:src"], signal), endpoints.prepare(["host:dst"], signal)]);
  const stat = await endpoints.provider("host:src").stat(fixturePath(join(base, "src", "a.bin")), signal);
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174099", createdAt: NOW.toISOString(), initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: "host:src", targetEndpoint: "host:dst", targetDir: { endpoint: "host:dst", path: fixturePath(join(base, "dst")) },
    items: [{
      source: { endpoint: "host:src", path: fixturePath(join(base, "src", "a.bin")) },
      target: { endpoint: "host:dst", path: fixturePath(join(base, "dst", "a.bin")) },
      kind: "file", fingerprint: { size: stat!.size, mtimeNs: stat!.mtimeNs! }, expectTarget: "absent",
    }],
    route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: "6",
  };
  const plan = { ...unsigned, digest: await planDigest(unsigned) };
  const store = new MemoryJobStore();
  const JOB = "323e4567-e89b-42d3-a456-426614174011";
  const date = NOW.toISOString();
  const job: OperationJob = {
    id: JOB, plan, state: "interrupted", awaitsOwner: false, currentItem: 0, pendingConflict: null, error: null,
    progress: { itemsDone: 0, itemsTotal: 1, bytesDone: "0", bytesTotal: "6" }, items: [{ outcome: "pending", error: null }],
    createdAt: date, updatedAt: date,
  };
  await store.create(job);
  await store.checkpoint({
    jobId: JOB, itemIndex: 0, phase: "copying", bytesDone: "0", tempPath: null, targetPath: plan.items[0].target!.path,
    expectTarget: "absent", verified: null,
  });
  let counter = 0;
  const runner = new JobRunner({
    store, provider: (id) => endpoints.provider(id), now: () => NOW, uuid: () => "223e4567-e89b-42d3-a456-" + String(++counter).padStart(12, "0"),
    chunkBytes: 1024 * 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });

  // Cold start: the target host is offline.
  expect(await runner.recover()).toEqual({ resumed: [], unknown: [] });
  const waiting = (await store.get(JOB)) as OperationJob;
  expect(waiting.state).toBe("interrupted");
  expect(waiting.items[0].outcome).toBe("pending");
  expect(waiting.error).toMatchObject({ code: "connection_failed", reason: "host_offline" });
  expect(await readdir(join(base, "dst"))).toEqual([]);

  // The host returns: the next recovery pass goes on from the checkpoint.
  state.up.dst = true;
  await endpoints.prepare(["host:dst"], signal);
  expect((await runner.recover()).resumed).toEqual([JOB]);
  await vi.waitFor(async () => expect(((await store.get(JOB)) as OperationJob).state).toBe("completed"));
  expect(((await store.get(JOB)) as OperationJob).error).toBeNull();
  expect(await readdir(join(base, "dst"))).toEqual(["a.bin"]);
  expect((await readFile(join(base, "dst", "a.bin"))).toString()).toBe("abcdef");
});
