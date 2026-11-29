// What the runner hands to a session's commit: a replacement always carries the planned version of the target, never "no expectation"
// (null means "the target was absent"). A provider may therefore hold a replacement to the version it was given.
import { expect, it, vi } from "vitest";
import { JobRunner } from "./job-runner.ts";
import { planDigest, type Fingerprint, type OperationPlan } from "./model.ts";
import { parsePosix } from "./path.ts";
import type { WriteSession } from "./provider.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const date = "2026-11-29T00:00:00.000Z";

async function run(targetExists: boolean, plannedVersion: boolean | "none" = "none", targetVersion?: string) {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  from.put(parsePosix("/a.bin"), Uint8Array.of(1, 2, 3), "1732665600000000000");
  if (targetExists) to.put(parsePosix("/d/a.bin"), Uint8Array.of(9, 9), "1732665500000000000", targetVersion);
  else to.put(parsePosix("/d"), new Uint8Array(), "1732665500000000000");
  const commits: { replace: boolean; expectTarget: Fingerprint | null; expectTargetProof?: string }[] = [];
  const opened = to.openWrite.bind(to);
  to.openWrite = async (path, opts, signal) => {
    const session: WriteSession = await opened(path, opts, signal);
    const commit = session.commit.bind(session);
    session.commit = (options, commitSignal) => { commits.push({ replace: options.replace, expectTarget: options.expectTarget, ...(options.expectTargetProof === undefined ? {} : { expectTargetProof: options.expectTargetProof }) }); return commit(options, commitSignal); };
    return session;
  };
  const targetStat = targetExists ? await to.stat(parsePosix("/d/a.bin"), new AbortController().signal) : null;
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174777", createdAt: date, initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: "host:from", targetEndpoint: "host:to", targetDir: { endpoint: "host:to", path: parsePosix("/d") },
    items: [{
      source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: "host:to", path: parsePosix("/d/a.bin") },
      kind: "file", fingerprint: { size: "3", mtimeNs: "1732665600000000000" },
      expectTarget: targetStat ? { size: targetStat.size, mtimeNs: targetStat.mtimeNs, ...(plannedVersion === true ? { version: targetVersion! } : {}) } : "absent",
    }],
    route: "relay-server", conflictPolicy: "overwrite", verify: "size", totalBytes: "3",
  };
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: (id) => (id === "host:from" ? from : to), now: () => new Date(date), uuid: () => "223e4567-e89b-42d3-a456-000000000001",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit({ ...unsigned, digest: await planDigest(unsigned) });
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown"]).toContain(found.state);
    return found;
  }, { timeout: 10_000, interval: 20 });
  return { job, commits };
}

it("a replacement commits with replace true and the planned fingerprint of the target, never null", async () => {
  const { job, commits } = await run(true);
  expect(job.state).toBe("completed");
  expect(commits).toHaveLength(1);
  expect(commits[0].replace).toBe(true);
  expect(commits[0].expectTarget).toEqual({ size: "2", mtimeNs: "1732665500000000000" });
});

it("a new file commits with replace false and null (the target was absent)", async () => {
  const { job, commits } = await run(false);
  expect(job.state).toBe("completed");
  expect(commits).toEqual([{ replace: false, expectTarget: null }]);
});

// The expectation handed to a provider is the state observed at execution (a fresh version included: the target did not change since
// this execution began); `expectTargetProof` says whether that state is proven against the PLAN.
it("a plan without a version: the observed version is passed, with proof none", async () => {
  const { job, commits } = await run(true, "none", "\"fresh-tag\"");
  expect(job.state).toBe("completed");
  expect(commits).toEqual([{ replace: true, expectTarget: { size: "2", mtimeNs: "1732665500000000000", version: "\"fresh-tag\"" }, expectTargetProof: "none" }]);
});

it("a plan with the same version: the version is passed, with proof version", async () => {
  const { job, commits } = await run(true, true, "\"fresh-tag\"");
  expect(job.state).toBe("completed");
  expect(commits).toEqual([{ replace: true, expectTarget: { size: "2", mtimeNs: "1732665500000000000", version: "\"fresh-tag\"" }, expectTargetProof: "version" }]);
});

// The same for a rename over an existing target (same endpoint): the runner states the proof on every replacing rename, so a provider
// that treats a missing proof as "none" (WebDAV) does not refuse ordinary replacements.
async function renameRun(plannedVersion: boolean) {
  const provider = new FakeProvider("host:one");
  provider.put(parsePosix("/a.bin"), Uint8Array.of(1, 2, 3), "1732665600000000000");
  provider.put(parsePosix("/b.bin"), Uint8Array.of(9, 9), "1732665500000000000", "\"v1\"");
  const renames: { replace: boolean; expectTarget?: unknown; expectTargetProof?: string }[] = [];
  const original = provider.rename.bind(provider);
  provider.rename = (from, to, options, signal) => { renames.push(options); return original(from, to, options, signal); };
  const stat = (await provider.stat(parsePosix("/b.bin"), new AbortController().signal))!;
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174778", createdAt: date, initiator: { kind: "owner" }, kind: "move",
    sourceEndpoint: "host:one", targetEndpoint: "host:one", targetDir: { endpoint: "host:one", path: parsePosix("/") },
    items: [{
      source: { endpoint: "host:one", path: parsePosix("/a.bin") }, target: { endpoint: "host:one", path: parsePosix("/b.bin") },
      kind: "file", fingerprint: { size: "3", mtimeNs: "1732665600000000000" },
      expectTarget: { size: stat.size, mtimeNs: stat.mtimeNs, ...(plannedVersion ? { version: stat.version! } : {}) },
    }],
    route: "same-endpoint", conflictPolicy: "overwrite", verify: "size", totalBytes: "3",
  };
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: () => provider, now: () => new Date(date), uuid: () => "223e4567-e89b-42d3-a456-000000000002",
    chunkBytes: 1024, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit({ ...unsigned, digest: await planDigest(unsigned) });
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown"]).toContain(found.state);
    return found;
  }, { timeout: 10_000, interval: 20 });
  return { job, renames };
}

it("a replacing rename always states its proof: version when the plan held the version, none when it did not", async () => {
  const withVersion = await renameRun(true);
  expect(withVersion.job.state).toBe("completed");
  expect(withVersion.renames.map(({ replace, expectTargetProof }) => [replace, expectTargetProof])).toEqual([[true, "version"]]);
  const without = await renameRun(false);
  expect(without.job.state).toBe("completed");
  expect(without.renames.map(({ replace, expectTargetProof }) => [replace, expectTargetProof])).toEqual([[true, "none"]]);
});
