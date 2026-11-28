// S22: the copy loop keeps a bounded window of source reads in flight and writes strictly in offset order.
import { expect, test, vi } from "vitest";
import { CommanderError } from "./errors.ts";
import { JobRunner } from "./job-runner.ts";
import { planDigest, type JobState, type OperationJob, type OperationPlan } from "./model.ts";
import { parsePosix } from "./path.ts";
import { FakeProvider } from "./testing/fake-provider.ts";
import { MemoryJobStore } from "./testing/memory-job-store.ts";

const date = "2026-11-27T00:00:00.000Z";
const source = parsePosix("/a");
const target = parsePosix("/b");
const mib = 1024 * 1024;

/** 10 chunks of 1 MiB; chunk `i` is filled with the byte `i + 1`, so a misplaced write changes the content. */
function patterned(chunks: number): Uint8Array {
  const bytes = new Uint8Array(chunks * mib);
  for (let i = 0; i < chunks; i++) bytes.fill(i + 1, i * mib, (i + 1) * mib);
  return bytes;
}

async function setup(chunks: number, readWindow?: number) {
  const from = new FakeProvider("host:from");
  from.readWindow = readWindow;
  const to = new FakeProvider("host:to");
  const content = patterned(chunks);
  from.put(source, content, "1");
  const unsigned: Omit<OperationPlan, "digest"> = {
    id: "123e4567-e89b-42d3-a456-426614174000",
    createdAt: date,
    initiator: { kind: "owner" },
    kind: "copy",
    sourceEndpoint: "host:from",
    targetEndpoint: "host:to",
    targetDir: { endpoint: "host:to", path: { segments: [] } },
    items: [{
      source: { endpoint: "host:from", path: source },
      target: { endpoint: "host:to", path: target },
      kind: "file",
      fingerprint: { size: String(content.length), mtimeNs: "1" },
      expectTarget: "absent",
    }],
    route: "relay-server",
    conflictPolicy: "ask",
    verify: "size",
    totalBytes: String(content.length),
  };
  const plan = { ...unsigned, digest: await planDigest(unsigned) };
  const store = new MemoryJobStore();
  let nextId = 0;
  const runner = new JobRunner({
    store,
    provider: (id) => id === "host:from" ? from : to,
    now: () => new Date(date),
    uuid: () => "223e4567-e89b-42d3-a456-" + String(++nextId).padStart(12, "0"),
    chunkBytes: mib,
    retryDelay: vi.fn(async () => {}),
    onEvent: () => {},
  });
  const at = (id: string, state: JobState): Promise<OperationJob> =>
    vi.waitFor(async () => {
      const job = (await store.get(id))!;
      expect(job.state).toBe(state);
      return job;
    });
  return { runner, plan, from, to, content, at, store };
}

/** Replaces `read` with one that counts calls in flight and lets the test order the answers. */
function instrument(from: FakeProvider, answerDelay: (call: number) => Promise<void>) {
  const original = from.read.bind(from);
  const state = { started: 0, inFlight: 0, peak: 0, answered: 0 };
  from.read = async (path, offset, length, expect, signal) => {
    const call = state.started++;
    state.inFlight++;
    state.peak = Math.max(state.peak, state.inFlight);
    try {
      await answerDelay(call);
      // The reply is produced even after a cancel: a provider may not honour the signal in time.
      const bytes = await original(path, offset, length, expect, new AbortController().signal);
      state.answered++;
      return bytes;
    } finally {
      state.inFlight--;
    }
  };
  return state;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test("runner keeps at most 4 reads in flight per item and writes in offset order", async () => {
  const { runner, plan, from, to, content, at } = await setup(10, 4);
  // Every fourth answer is slow, so later reads finish before earlier ones.
  const reads = instrument(from, (call) => sleep(call % 4 === 0 ? 30 : 2));
  const offsets: bigint[] = [];
  const write = to.openWrite.bind(to);
  to.openWrite = async (path, opts, signal) => {
    const session = await write(path, opts, signal);
    const inner = session.write.bind(session);
    session.write = async (offset, bytes, stepSignal) => {
      offsets.push(offset);
      return inner(offset, bytes, stepSignal);
    };
    return session;
  };
  const { id } = await runner.submit(plan);
  const job = await at(id, "completed");
  expect(reads.started).toBe(10);
  expect(reads.peak).toBe(4);
  expect(offsets).toEqual([0n, 1048576n, 2097152n, 3145728n, 4194304n, 5242880n, 6291456n, 7340032n, 8388608n, 9437184n]);
  expect(Buffer.from(to.contents(target)!).equals(content)).toBe(true);
  expect(job.progress.bytesDone).toBe("10485760");
});

test("a short read discards the window and the next read starts at the right offset", async () => {
  const { runner, plan, from, to, content, at } = await setup(6, 4);
  const original = from.read.bind(from);
  let first = true;
  from.read = async (path, offset, length, expect, signal) => {
    const bytes = await original(path, offset, length, expect, signal);
    if (first) {
      first = false;
      return bytes.slice(0, 1000);
    }
    return bytes;
  };
  const { id } = await runner.submit(plan);
  await at(id, "completed");
  expect(Buffer.from(to.contents(target)!).equals(content)).toBe(true);
});

test("after cancel: 0 new reads and 0 writes; late read responses are dropped; temp removed", async () => {
  const { runner, plan, from, to, at } = await setup(10, 4);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  // Read 0 answers at once, the rest wait for the gate; the first write blocks until cancelled.
  const reads = instrument(from, (call) => call === 0 ? Promise.resolve() : gate);
  let writing!: () => void;
  const started = new Promise<void>((resolve) => { writing = resolve; });
  to.delay = async (op, _path, signal) => {
    if (op !== "write") return;
    writing();
    await new Promise<void>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
  };
  const { id } = await runner.submit(plan);
  await started;
  await vi.waitFor(() => expect(reads.started).toBe(5));
  await runner.cancel(id);
  await at(id, "cancelled");
  const readsAtCancel = reads.started;
  const writesAtCancel = to.calls.filter(({ op }) => op === "write").length;
  expect(readsAtCancel).toBe(5);
  expect(writesAtCancel).toBe(1);
  release();
  await vi.waitFor(() => expect(reads.inFlight).toBe(0));
  await sleep(20);
  expect(reads.started).toBe(5);
  expect(to.calls.filter(({ op }) => op === "write")).toHaveLength(1);
  expect(to.temporaryCount).toBe(0);
  expect(to.contents(target)).toBeNull();
});

test("a provider without readWindow is read one chunk at a time: peak exactly 1 MiB", async () => {
  const { runner, plan, from, to, content, at } = await setup(10);
  from.trackRelayReads = true;
  const reads = instrument(from, () => sleep(2));
  const { id } = await runner.submit(plan);
  await at(id, "completed");
  expect(reads.started).toBe(10);
  expect(reads.peak).toBe(1);
  expect(from.peakReadBytes).toBe(1048576);
  expect(Buffer.from(to.contents(target)!).equals(content)).toBe(true);
});

test("a provider with readWindow 4 buffers at most five chunks", async () => {
  const { runner, plan, from, at } = await setup(10, 4);
  from.trackRelayReads = true;
  instrument(from, () => sleep(2));
  const { id } = await runner.submit(plan);
  await at(id, "completed");
  expect(from.peakReadBytes).toBeLessThanOrEqual(5 * mib);
});

test("a short answer in the middle of the window keeps its cancelled reads in the count; none is open at finishRead", async () => {
  const { runner, plan, from, to, content, at } = await setup(8, 4);
  const reads = instrument(from, (call) => sleep(call === 1 ? 2 : 25));
  const inner = from.read.bind(from);
  let calls = 0;
  from.read = async (path, offset, length, expect, signal) => {
    const bytes = await inner(path, offset, length, expect, signal);
    return calls++ === 1 ? bytes.slice(0, 1000) : bytes;
  };
  let openAtFinish = -1;
  from.finishRead = async () => { openAtFinish = reads.inFlight; };
  const { id } = await runner.submit(plan);
  await at(id, "completed");
  expect(reads.peak).toBeLessThanOrEqual(4);
  expect(openAtFinish).toBe(0);
  expect(Buffer.from(to.contents(target)!).equals(content)).toBe(true);
});

test("the first failed read in the window stops new reads and every write at once", async () => {
  const { runner, plan, from, to, at } = await setup(10, 4);
  const reads = instrument(from, async (call) => {
    if (call === 1) throw new CommanderError("not_found", "gone");
    await sleep(call === 0 ? 40 : 5);
  });
  const { id } = await runner.submit(plan);
  await at(id, "failed");
  await sleep(80);
  expect(reads.started).toBe(4);
  expect(to.calls.filter(({ op }) => op === "write")).toHaveLength(0);
  expect(to.temporaryCount).toBe(0);
});

test("cancel before the first answer: the runner does not wait for the held reply; temp removed; late reply dropped", async () => {
  const { runner, plan, from, to, at } = await setup(10, 4);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const reads = instrument(from, () => gate);
  const { id } = await runner.submit(plan);
  await vi.waitFor(() => expect(reads.started).toBe(4));
  await runner.cancel(id);
  await at(id, "cancelled");
  expect(to.temporaryCount).toBe(0);
  release();
  await vi.waitFor(() => expect(reads.inFlight).toBe(0));
  await sleep(20);
  expect(reads.started).toBe(4);
  expect(to.calls.filter(({ op }) => op === "write")).toHaveLength(0);
  expect(to.contents(target)).toBeNull();
});

test("answered chunks waiting for their write count in the window: at most five chunks held with the write slow", async () => {
  const { runner, plan, from, to, at } = await setup(10, 4);
  from.trackRelayReads = true;
  to.delay = async (op) => { if (op === "write") await sleep(30); };
  const { id } = await runner.submit(plan);
  await at(id, "completed");
  expect(from.peakReadBytes).toBeLessThanOrEqual(5242880);
});

test("a read that fails while the checkpoint is written: no write starts after it", async () => {
  const { runner, plan, from, to, at, store } = await setup(10, 4);
  instrument(from, async (call) => {
    if (call === 1) { await sleep(10); throw new CommanderError("not_found", "gone"); }
  });
  const checkpoint = store.checkpoint.bind(store);
  store.checkpoint = async (saved) => {
    if (saved.writing) await sleep(60);
    return checkpoint(saved);
  };
  const { id } = await runner.submit(plan);
  await at(id, "failed");
  expect(to.calls.filter(({ op }) => op === "write")).toHaveLength(0);
  expect(to.temporaryCount).toBe(0);
});
