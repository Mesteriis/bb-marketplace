// The FTP provider under the real job runner when the store of marks fails before the rename: the runner calls abort, a cleanup
// that cannot be confirmed is outcome_unknown, and the queue names the temporary file.
import { afterEach, expect, it, vi } from "vitest";
import { JobRunner } from "../../core/job-runner.ts";
import { planDigest, type OperationJob, type OperationPlan } from "../../core/model.ts";
import { parsePosix } from "../../core/path.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { MemoryJobStore } from "../../core/testing/memory-job-store.ts";
import { tempNameHint } from "../../ui/queue.tsx";
import { markStore, type MarkStorage } from "./ftp-endpoint.ts";
import { startFakeFtpServer, type FakeFtpServer } from "./testing/fake-ftp-server.ts";
import { FTP_ENDPOINT, makeFtpProvider } from "./testing/ftp-kit.ts";

const date = "2026-11-29T13:00:00.000Z";
const MTIME = "1700000000000000000";
const JOB = "123e4567-e89b-42d3-a456-426614174101";
let fake: FakeFtpServer | null = null;
afterEach(async () => { await fake?.close(); fake = null; });

it("the store of marks fails before RNTO, the cleanup cannot be confirmed: the item is unknown and the queue shows the .part path", async () => {
  fake = await startFakeFtpServer({ now: () => new Date(date), mdtmSet: "refuse" });
  const down: MarkStorage = { get: async () => undefined, set: async () => { throw new Error("kv down"); }, list: async () => [] };
  const provider = makeFtpProvider(fake, { now: () => new Date(date), unproven: markStore(down, "a".repeat(64)) });
  await provider.mkdir(parsePosix("/d"), new AbortController().signal);
  const from = new FakeProvider("host:from");
  from.put(parsePosix("/a.bin"), new TextEncoder().encode("abc"), MTIME);
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: JOB, createdAt: date, initiator: { kind: "owner" }, kind: "copy", sourceEndpoint: "host:from", targetEndpoint: FTP_ENDPOINT.id,
    targetDir: { endpoint: FTP_ENDPOINT.id, path: parsePosix("/d") },
    items: [{
      source: { endpoint: "host:from", path: parsePosix("/a.bin") }, target: { endpoint: FTP_ENDPOINT.id, path: parsePosix("/d/a.bin") },
      kind: "file", fingerprint: { size: "3", mtimeNs: MTIME }, expectTarget: "absent",
    }],
    route: "relay-server", conflictPolicy: "ask", verify: "size", totalBytes: "3",
  };
  const plan = { ...unsigned, digest: await planDigest(unsigned) };
  const store = new MemoryJobStore();
  let n = 0;
  const runner = new JobRunner({
    store, provider: (id) => (id === "host:from" ? from : provider), now: () => new Date(date),
    uuid: () => "223e4567-e89b-42d3-a456-" + String(++n).padStart(12, "0"), chunkBytes: 4 * 1024 * 1024,
    retryDelay: vi.fn(async () => {}), onEvent: () => {},
  });
  // the temp cannot be removed: DELE is refused from the moment the mark fails
  fake.refuse("DELE", "550 Permission denied.");
  const { id } = await runner.submit(plan);
  const job: OperationJob = await vi.waitFor(async () => {
    const found = (await store.get(id))!;
    expect(["completed", "failed", "unknown"]).toContain(found.state);
    return found;
  }, { timeout: 30_000, interval: 50 });
  provider.close();
  expect(job.state).toBe("unknown");
  expect(job.items[0].outcome).toBe("unknown");
  // nothing was published, no RNTO went out, the temp is on the server
  expect(fake.exists("/d/a.bin")).toBe(false);
  expect(fake.commands().some((command) => command.startsWith("RNTO"))).toBe(false);
  const temp = `/d/.commander-${id}-0.part`;
  expect(fake.exists(temp)).toBe(true);
  expect(tempNameHint(job)).toContain(temp);
});
