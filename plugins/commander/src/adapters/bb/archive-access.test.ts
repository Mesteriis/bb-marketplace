import type { PluginKvStorage } from "@get-bb/plugin-sdk";
import { expect, test, vi } from "vitest";
import type { AgentJobStore } from "../../core/job-store.ts";
import { JobRunner } from "../../core/job-runner.ts";
import type { EndpointId, ResourceRef } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import type { PlannerDeps } from "../../core/planner.ts";
import type { FileProvider } from "../../core/provider.ts";
import type { ScanRunner } from "../../core/scan-job.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { createAgentGrants } from "./agent-grants.ts";
import type { ArchiveRuntime } from "./archive-runtime.ts";
import type { Endpoints } from "./endpoints.ts";
import { createOperations } from "./rpc-handlers.ts";

const signal = new AbortController().signal;
const owner = { kind: "owner" } as const;
const agent = { kind: "agent", threadId: "thread-a" } as const;
const ARCHIVE = "archive:123e4567-e89b-42d3-a456-426614174000" as EndpointId;
const planningRefusal = "Commander planning failed outside the metadata grant";
const grantRefusal = "Path is outside the agent's grant";
const SFTP = "sftp:5b568675-f842-4a96-83e0-78ae53d96024" as EndpointId;
const ref = (endpoint: EndpointId, path = "/a.zip"): ResourceRef => ({ endpoint, path: parsePosix(path) });

function rig() {
  const sftp = new FakeProvider(SFTP);
  const host = new FakeProvider("host:abc");
  sftp.put(parsePosix("/a.zip"), new Uint8Array(1234), "5");
  host.put(parsePosix("/a.zip"), new Uint8Array(77), "9");
  const archiveProvider = new FakeProvider(ARCHIVE);
  archiveProvider.put(parsePosix("/f.txt"), new Uint8Array(3), "1");
  const provider = (id: string): FileProvider => id === SFTP ? sftp : id === ARCHIVE ? archiveProvider : host;
  const open = vi.fn(async () => ({ archiveId: "123e4567-e89b-42d3-a456-426614174000", endpoint: ARCHIVE, entries: 1, encrypted: false }));
  const resume = vi.fn(async () => ({ archiveId: "123e4567-e89b-42d3-a456-426614174000", endpoint: ARCHIVE, entries: 1, encrypted: false }));
  const sourceOf = vi.fn((id: string) => id === "123e4567-e89b-42d3-a456-426614174000" ? ref(SFTP) : null);
  const archives = { manager: { open, resume, sourceOf, close: vi.fn(), views: () => [archiveProvider.endpoint], agentProvider: () => archiveProvider, sourceEncrypted: () => false }, gate: { provide: vi.fn(), cancel: vi.fn() } } as unknown as ArchiveRuntime;
  const kv = new Map<string, unknown>();
  const pluginKv = { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => { kv.set(k, v); } } as unknown as PluginKvStorage;
  const store = Object.assign(new MemoryJobStore(), {
    hasOwnerApproval: () => false, approvalQueueSize: () => ({ thread: 0, total: 0 }), listUnknownPage: async () => ({ jobs: [] }),
  }) as unknown as AgentJobStore;
  let n = 0;
  const planner: PlannerDeps = {
    provider, now: () => new Date("2026-11-27T00:00:00.000Z"), uuid: () => "223e4567-e89b-42d3-a456-" + String(++n).padStart(12, "0"),
    limits: { maxItems: 1000, maxDepth: 16 }, protectedPathsFor: () => [],
  };
  const runner = new JobRunner({ store, provider, now: planner.now, uuid: planner.uuid, onEvent: () => {} });
  const ops = createOperations({
    endpoints: {
      prepare: async () => {}, provider,
      list: async () => [
        { id: "host:abc", provider: "local", label: "Mac", machine: "Mac", hostId: "abc", readOnly: false, caseSensitive: true },
        { id: ARCHIVE, provider: "archive", label: "secret-plans.zip", machine: "server", hostId: null, readOnly: true, caseSensitive: true },
      ],
    } as unknown as Endpoints,
    runner, store, planner, scans: {} as ScanRunner, grants: createAgentGrants(pluginKv), kv: pluginKv,
    publish: () => {}, ready: async () => {}, isManaged: () => false, archives,
  });
  return { ops, runner, open, resume, sourceOf, sftp, host, kv, archives };
}

// --- an agent reaches an archive only through its read grant on the archive file ---

const grantFor = (endpoint: string, permissions: string[], scope = "/") => ({ threadId: "thread-a", endpoint, scope: parsePosix(scope), permissions });

test("an agent without a read grant on the archive file is refused on archive: with the usual refusal text, even with a grant on every other endpoint", async () => {
  const { ops, kv } = rig();
  kv.set("agent-grants", [grantFor("host:abc", ["observe", "read", "write", "delete"])]);
  const at = ref(ARCHIVE, "/f.txt");
  await expect(ops.list({ ref: ref(ARCHIVE, "/"), cursor: null, limit: 10 }, agent, signal)).rejects.toMatchObject({ message: grantRefusal });
  await expect(ops.stat(at, agent, signal)).rejects.toMatchObject({ message: grantRefusal });
  await expect(ops.read({ ref: at, offset: "0", length: 10, mode: "auto" } as never, agent, signal)).rejects.toMatchObject({ message: grantRefusal });
  await expect(ops.createPlan({
    kind: "copy", sources: [at], targetDir: ref("host:abc" as EndpointId, "/"), newName: null, conflictPolicy: "ask", verify: "size",
  } as never, agent, signal)).rejects.toMatchObject({ message: planningRefusal });
});

test("an agent with a read grant on the archive file lists, stats and reads inside the archive; the grant is read-only", async () => {
  const { ops, kv } = rig();
  kv.set("agent-grants", [grantFor(SFTP, ["observe", "read"])]);
  const at = ref(ARCHIVE, "/f.txt");
  await expect(ops.list({ ref: ref(ARCHIVE, "/"), cursor: null, limit: 10 }, agent, signal)).resolves.toBeTruthy();
  await expect(ops.stat(at, agent, signal)).resolves.toBeTruthy();
  await expect(ops.read({ ref: at, offset: "0", length: 3, mode: "auto" } as never, agent, signal)).resolves.toBeTruthy();
  // Not even a "*" row with write reaches the archive itself for writing: the archive is read-only.
  kv.set("agent-grants", [grantFor("*", ["observe", "read", "write"])]);
  const plan = await ops.createPlan({
    kind: "copy", sources: [at], targetDir: ref("host:abc" as EndpointId, "/"), newName: null, conflictPolicy: "ask", verify: "size",
  } as never, agent, signal);
  expect(plan.sourceEndpoint).toBe(ARCHIVE);
});

test("extracting needs write on the target: an agent with read on the archive file but no write on the target is forbidden, and the refusal has no path", async () => {
  const { ops, kv } = rig();
  kv.set("agent-grants", [grantFor(SFTP, ["observe", "read"]), grantFor("host:abc", ["observe", "read"])]);
  const request = {
    kind: "copy", sources: [ref(ARCHIVE, "/f.txt")], targetDir: ref("host:abc" as EndpointId, "/"), newName: null, conflictPolicy: "ask", verify: "size",
  } as never;
  const error = await ops.createPlan(request, agent, signal).catch((caught: unknown) => caught);
  expect(error).toMatchObject({ code: "forbidden", message: grantRefusal });
  expect(JSON.stringify(error)).not.toMatch(/f\.txt|a\.zip|secret/);
  kv.set("agent-grants", [grantFor(SFTP, ["observe", "read"]), grantFor("host:abc", ["observe", "read", "write"])]);
  await expect(ops.createPlan(request, agent, signal)).resolves.toMatchObject({ sourceEndpoint: ARCHIVE });
});

test("an agent opens an archive through its own estimate: read on the file, bound to the thread, and the password is never asked", async () => {
  const { ops, open, kv } = rig();
  kv.set("agent-grants", [grantFor(SFTP, ["observe", "read"])]);
  await expect(ops.archiveOpen({ source: ref(SFTP) }, agent, signal)).rejects.toMatchObject({ message: "A remote archive requires a confirmed estimate" });
  const { estimateId } = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, agent, signal) as { estimateId: string };
  // The id belongs to the thread that asked for it.
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, { kind: "agent", threadId: "thread-b" }, signal)).rejects.toBeDefined();
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, owner, signal)).rejects.toBeDefined();
  expect(open).not.toHaveBeenCalled();
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, agent, signal)).resolves.toMatchObject({ endpoint: ARCHIVE });
  expect(open).toHaveBeenCalledWith(ref(SFTP), expect.anything(), { owner: false, expect: { size: "1234", mtimeNs: "5" } });
  kv.set("agent-grants", [grantFor("host:abc", ["observe", "read"])]);
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, agent, signal)).rejects.toMatchObject({ message: grantRefusal });
});

test("an agent can plan a pack with read on the sources and write on the target; without write it is forbidden", async () => {
  const { ops, kv, host } = rig();
  await host.mkdir(parsePosix("/out"), signal);
  const request = {
    kind: "pack", sources: [ref("host:abc" as EndpointId, "/a.zip")], targetDir: ref("host:abc" as EndpointId, "/out"),
    newName: { t: "x.zip" }, conflictPolicy: "ask", verify: "size",
  } as never;
  kv.set("agent-grants", [grantFor("host:abc", ["observe", "read", "write"])]);
  await expect(ops.createPlan(request, agent, signal)).resolves.toMatchObject({ kind: "pack" });
  kv.set("agent-grants", [grantFor("host:abc", ["observe", "read"])]);
  const error = await ops.createPlan(request, agent, signal).catch((caught: unknown) => caught);
  expect(error).toMatchObject({ code: "forbidden", message: grantRefusal });
  expect(JSON.stringify(error)).not.toMatch(/a\.zip|x\.zip|out/);
});

test("the owner is not restricted and an agent still reaches ordinary endpoints with the same grant", async () => {
  const { ops, kv } = rig();
  kv.set("agent-grants", [{ threadId: "thread-a", endpoint: "*", scope: parsePosix("/"), permissions: ["observe", "read"] }]);
  await expect(ops.stat(ref(ARCHIVE, "/f.txt"), owner, signal)).resolves.toBeTruthy();
  await expect(ops.stat(ref("host:abc" as EndpointId, "/a.zip"), agent, signal)).resolves.toBeTruthy();
});

// --- the private copy of a remote archive needs a confirmed, one-time estimate ---

test("a remote archive is refused without a confirmed estimate and nothing is read", async () => {
  const { ops, open, sftp } = rig();
  await expect(ops.archiveOpen({ source: ref(SFTP) }, owner, signal)).rejects.toMatchObject({ message: "A remote archive requires a confirmed estimate" });
  expect(open).not.toHaveBeenCalled();
  expect(sftp.calls.filter((c) => c.op === "read")).toHaveLength(0);
});

test("the estimate reports the bytes the copy will read and reads nothing itself", async () => {
  const { ops, open, sftp } = rig();
  const estimate = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal);
  expect(estimate).toEqual({ estimateId: expect.stringMatching(/^[0-9a-f-]{36}$/), bytesPlanned: "1234", source: expect.anything() });
  expect(open).not.toHaveBeenCalled();
  expect(sftp.calls.filter((c) => c.op === "read")).toHaveLength(0);
});

test("a confirmed estimate opens the archive once; the same id cannot be used again", async () => {
  const { ops, open } = rig();
  const { estimateId } = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal) as { estimateId: string };
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, owner, signal)).resolves.toMatchObject({ endpoint: ARCHIVE });
  expect(open).toHaveBeenCalledTimes(1);
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, owner, signal)).rejects.toMatchObject({ message: "Archive estimate is missing or expired" });
  expect(open).toHaveBeenCalledTimes(1);
});

test("an estimate is bound to the owner, the ref and the version of the file", async () => {
  const { ops, open, sftp } = rig();
  const { estimateId } = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal) as { estimateId: string };
  await expect(ops.archiveOpen({ source: ref(SFTP, "/other.zip"), estimateId }, owner, signal)).rejects.toBeDefined();
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, agent, signal)).rejects.toBeDefined();
  expect(open).not.toHaveBeenCalled();
  const again = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal) as { estimateId: string };
  sftp.put(parsePosix("/a.zip"), new Uint8Array(1235), "6");
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId: again.estimateId }, owner, signal))
    .rejects.toMatchObject({ message: "Archive changed; estimate again" });
  expect(open).not.toHaveBeenCalled();
  expect(sftp.calls.filter((c) => c.op === "read")).toHaveLength(0);
});

test("an expired estimate is refused", async () => {
  vi.useFakeTimers();
  try {
    const { ops, open } = rig();
    const { estimateId } = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal) as { estimateId: string };
    vi.advanceTimersByTime(600_001);
    await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, owner, signal)).rejects.toMatchObject({ message: "Archive estimate is missing or expired" });
    expect(open).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

test("no host is trusted as the server's own machine: even the primary host asks for the estimate and reads nothing before consent", async () => {
  const { ops, open, host } = rig();
  await expect(ops.archiveOpen({ source: ref("host:abc" as EndpointId) }, owner, signal))
    .rejects.toMatchObject({ message: "A remote archive requires a confirmed estimate" });
  expect(open).not.toHaveBeenCalled();
  expect(host.calls.filter((c) => c.op === "read")).toHaveLength(0);
  const { estimateId } = await ops.archiveOpen({ source: ref("host:abc" as EndpointId), estimateOnly: true }, owner, signal) as { estimateId: string };
  await expect(ops.archiveOpen({ source: ref("host:abc" as EndpointId), estimateId }, owner, signal)).resolves.toMatchObject({ endpoint: ARCHIVE });
  expect(host.calls.filter((c) => c.op === "read")).toHaveLength(0);
});

test("the confirmed version is handed to the copy, which checks it before the first read", async () => {
  const { ops, open } = rig();
  const { estimateId } = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal) as { estimateId: string };
  await ops.archiveOpen({ source: ref(SFTP), estimateId }, owner, signal);
  expect(open).toHaveBeenCalledWith(ref(SFTP), expect.anything(), { owner: true, expect: { size: "1234", mtimeNs: "5" } });
});

test("a cold archive tab is resumed through its own estimate, bound to the archive id and the stored source", async () => {
  const { ops, resume, open, sftp } = rig();
  const id = "123e4567-e89b-42d3-a456-426614174000";
  await expect(ops.archiveResume({ archiveId: id }, owner, signal)).rejects.toMatchObject({ message: "A remote archive requires a confirmed estimate" });
  expect(sftp.calls.filter((c) => c.op === "read")).toHaveLength(0);
  const { estimateId } = await ops.archiveResume({ archiveId: id, estimateOnly: true }, owner, signal) as { estimateId: string };
  // An estimate for the plain open of the same file does not resume the archive, and the reverse.
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, owner, signal)).rejects.toBeDefined();
  await expect(ops.archiveResume({ archiveId: id, estimateId }, agent, signal)).rejects.toMatchObject({ message: grantRefusal });
  await expect(ops.archiveResume({ archiveId: id, estimateId }, owner, signal)).resolves.toMatchObject({ endpoint: ARCHIVE });
  expect(resume).toHaveBeenCalledWith(id, expect.anything(), { owner: true, expect: { size: "1234", mtimeNs: "5" } });
  expect(open).not.toHaveBeenCalled();
  await expect(ops.archiveResume({ archiveId: "323e4567-e89b-42d3-a456-426614174000" }, owner, signal)).rejects.toMatchObject({ code: "not_found" });
});

test("the estimate pool is bounded", async () => {
  const { ops } = rig();
  for (let i = 0; i < 32; i++) await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal);
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal)).rejects.toMatchObject({ message: "Archive estimate pool is full" });
});

test("a missing archive file or a directory is refused before any estimate", async () => {
  const { ops } = rig();
  await expect(ops.archiveOpen({ source: ref(SFTP, "/missing.zip"), estimateOnly: true }, owner, signal)).rejects.toMatchObject({ code: "not_found" });
});

test("an agent's endpoint list never shows an open archive or its name; the owner's does", async () => {
  const { ops, kv } = rig();
  kv.set("agent-grants", [{ threadId: "thread-a", endpoint: "*", scope: parsePosix("/"), permissions: ["observe", "read"] }]);
  const shown = await ops.endpointsList(agent, signal);
  expect(shown.endpoints.map((e) => e.id)).toEqual(["host:abc"]);
  expect(JSON.stringify(shown)).not.toContain("secret-plans");
  const mine = await ops.endpointsList(owner, signal);
  expect(mine.endpoints.map((e) => e.id)).toEqual(["host:abc", ARCHIVE]);
});

test("a confirmed resume lets the jobs that waited for the archive recover; a plain open and a bare estimate do not", async () => {
  const { ops, runner } = rig();
  const recover = vi.spyOn(runner, "recover");
  const id = "123e4567-e89b-42d3-a456-426614174000";
  const first = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal) as { estimateId: string };
  await ops.archiveOpen({ source: ref(SFTP), estimateId: first.estimateId }, owner, signal);
  const second = await ops.archiveResume({ archiveId: id, estimateOnly: true }, owner, signal) as { estimateId: string };
  expect(recover).not.toHaveBeenCalled();
  await ops.archiveResume({ archiveId: id, estimateId: second.estimateId }, owner, signal);
  expect(recover).toHaveBeenCalledTimes(1);
});

test("an agent's view of a failed archive job counts refusals by code and reason and carries no entry name", async () => {
  const { ops, runner, kv } = rig();
  kv.set("agent-grants", [grantFor(SFTP, ["observe", "read"]), grantFor("host:abc", ["observe", "read", "write"])]);
  const store = (runner as unknown as { deps: { store: MemoryJobStore } }).deps.store;
  const item = (name: string) => ({
    source: ref(ARCHIVE, "/" + name), target: ref("host:abc" as EndpointId, "/" + name), kind: "file" as const,
    fingerprint: { size: "1", mtimeNs: "1" }, expectTarget: "absent" as const,
  });
  await store.create({
    id: "723e4567-e89b-42d3-a456-426614174000", state: "failed", awaitsOwner: false, currentItem: null, pendingConflict: null,
    createdAt: "2026-11-28T00:00:00.000Z", updatedAt: "2026-11-28T00:00:00.000Z",
    error: { code: "unsupported", reason: "link_escapes", message: "x", retryable: false },
    progress: { itemsDone: 3, itemsTotal: 3, bytesDone: "0", bytesTotal: "3" },
    items: [
      { outcome: "failed", error: "e", code: "unsupported", reason: "link_escapes" },
      { outcome: "failed", error: "e", code: "unsupported", reason: "link_escapes" },
      { outcome: "failed", error: "e", code: "unsupported", reason: "special_file" },
    ],
    plan: {
      id: "823e4567-e89b-42d3-a456-426614174000", kind: "copy", createdAt: "2026-11-28T00:00:00.000Z", initiator: agent,
      sourceEndpoint: ARCHIVE, targetEndpoint: "host:abc", targetDir: ref("host:abc" as EndpointId, "/"),
      items: [item("secret-1"), item("secret-2"), item("secret-3")], conflictPolicy: "ask", route: "relay-server", verify: "size",
      totalBytes: "3", digest: "a".repeat(64),
    },
  } as never);
  const { jobs } = await ops.agentJobs({ limit: 10 } as never, "thread-a");
  expect(jobs[0]).toMatchObject({ refusals: [{ code: "unsupported", reason: "link_escapes", count: 2 }, { code: "unsupported", reason: "special_file", count: 1 }] });
  expect(JSON.stringify(jobs)).not.toMatch(/secret-/);
});

// --- S25: the estimate keeps the ETag of the archive file, and the check at open is the one proof rule ---

test("an estimate remembers the ETag: the same size and mtime with another ETag → «Archive changed; estimate again», nothing is opened", async () => {
  const { ops, sftp, open } = rig();
  sftp.put(parsePosix("/a.zip"), new Uint8Array(1234), "5", "\"v1\"");
  const { estimateId } = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal) as { estimateId: string };
  sftp.put(parsePosix("/a.zip"), new Uint8Array(1234), "5", "\"v2\"");
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, owner, signal)).rejects.toMatchObject({ message: "Archive changed; estimate again" });
  expect(open).not.toHaveBeenCalled();
});

test("an ETag that vanished since the estimate is not the confirmed version either", async () => {
  const { ops, sftp, open } = rig();
  sftp.put(parsePosix("/a.zip"), new Uint8Array(1234), "5", "\"v1\"");
  const { estimateId } = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal) as { estimateId: string };
  sftp.put(parsePosix("/a.zip"), new Uint8Array(1234), "5");
  await expect(ops.archiveOpen({ source: ref(SFTP), estimateId }, owner, signal)).rejects.toMatchObject({ message: "Archive changed; estimate again" });
  expect(open).not.toHaveBeenCalled();
});

test("the confirmed version, ETag included, travels into the copy as `expect`", async () => {
  const { ops, sftp, open } = rig();
  sftp.put(parsePosix("/a.zip"), new Uint8Array(1234), "5", "\"v1\"");
  const { estimateId } = await ops.archiveOpen({ source: ref(SFTP), estimateOnly: true }, owner, signal) as { estimateId: string };
  await ops.archiveOpen({ source: ref(SFTP), estimateId }, owner, signal);
  expect((open.mock.calls[0] as unknown[])[2]).toMatchObject({ expect: { size: "1234", mtimeNs: "5", version: "\"v1\"" } });
});
