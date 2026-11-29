// S27 (core): the runner hands the source's time to openWrite, so a provider that can keep it publishes the target with it.
import { expect, test, vi } from "vitest";
import { JobRunner } from "./job-runner.ts";
import { planDigest, type OperationPlan } from "./model.ts";
import { parsePosix } from "./path.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const date = "2026-11-28T00:00:00.000Z";
const SOURCE_MTIME = "1732665600123456789";

async function copyOnce(sourceMtime: string) {
  const from = new FakeProvider("host:from");
  const to = new FakeProvider("host:to");
  from.put(parsePosix("/a.bin"), new TextEncoder().encode("abc"), sourceMtime);
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174002", createdAt: date, initiator: { kind: "owner" }, kind: "copy",
    sourceEndpoint: "host:from", targetEndpoint: "host:to", targetDir: { endpoint: "host:to", path: { segments: [] } },
    items: [{
      source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: "host:to", path: parsePosix("/b.bin") },
      kind: "file", fingerprint: { size: "3", mtimeNs: sourceMtime }, expectTarget: "absent",
    }],
    route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: "3",
  };
  const plan = { ...unsigned, digest: await planDigest(unsigned) };
  const store = new MemoryJobStore();
  const runner = new JobRunner({
    store, provider: (id) => (id === "host:from" ? from : to), now: () => new Date(date),
    uuid: () => "223e4567-e89b-42d3-a456-000000000002", chunkBytes: 4, retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  const { id } = await runner.submit(plan);
  const job = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown"]).toContain(found.state);
    return found;
  });
  return { job, to };
}

test("copy passes the source mtime from the plan fingerprint to openWrite", async () => {
  const { job, to } = await copyOnce(SOURCE_MTIME);
  expect(job.state).toBe("completed");
  expect(to.openWriteOpts).toHaveLength(1);
  expect(to.openWriteOpts[0]).toMatchObject({ size: "3", mtimeNs: "1732665600123456789" });
});
