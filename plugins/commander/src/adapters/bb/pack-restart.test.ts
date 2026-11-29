import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CommanderError } from "../../core/errors.ts";
import { JobRunner } from "../../core/job-runner.ts";
import type { JobState } from "../../core/model.ts";
import { PACK_STAGING_ENDPOINT, type PackPort } from "../../core/pack-port.ts";
import { parsePosix } from "../../core/path.ts";
import { buildPlan } from "../../core/planner.ts";
import type { FileProvider, WriteSession } from "../../core/provider.ts";
import { FakeProvider } from "../../core/testing/fake-provider.ts";
import { createEditStore } from "./edit-store.ts";
import { createSqliteJobStore } from "./job-store-sqlite.ts";
import { MIGRATIONS } from "./migrations.ts";

// A pack job whose commit took effect but whose answer was lost, then a restart: the staging directory is empty, the
// first source is gone, and recovery decides from the target's SHA-256 alone.
const signal = new AbortController().signal;
const ABC_SHA = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
const abc = new TextEncoder().encode("abc");

// Commits for real, then never answers (until the runner shuts down): the answer is lost.
class LossyTarget extends FakeProvider {
  override async openWrite(...args: Parameters<FileProvider["openWrite"]>): Promise<WriteSession> {
    const session = await super.openWrite(...args);
    return {
      ...session,
      commit: async (opts, stepSignal) => {
        await session.commit(opts, stepSignal);
        await new Promise<never>((_, reject) => stepSignal.addEventListener("abort", () => reject(new Error("lost")), { once: true }));
        throw new Error("unreachable");
      },
    };
  }
}

let directory: string;
let file: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "commander-pack-restart-"));
  file = join(directory, "jobs.sqlite");
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

function open(migrate: boolean) {
  const db = new Database(file);
  if (migrate) db.transaction(() => { for (const sql of MIGRATIONS) db.exec(sql); })();
  return { db, store: createSqliteJobStore(db, createEditStore(db)) };
}

async function lostAnswer(replaceTarget: boolean, sourceDown: false | "unavailable" | "cold" = false, sourceEndpoint = "host:from") {
  const from = new FakeProvider(sourceEndpoint);
  const to = new LossyTarget("host:to");
  await from.mkdir(parsePosix("/in"), signal);
  await to.mkdir(parsePosix("/out"), signal);
  to.enableChecksum();
  from.put(parsePosix("/in/a.txt"), abc, "1");
  const stage = vi.fn(async (request: { jobId: string }) => {
    const staging = new FakeProvider(PACK_STAGING_ENDPOINT);
    staging.enableChecksum();
    const path = parsePosix("/" + request.jobId + "/archive");
    staging.put(path, abc, "7");
    return { provider: staging, path, fingerprint: { size: "3", mtimeNs: "7", sha256: ABC_SHA }, dispose: async () => {} };
  });
  const provider = (id: string) => (id === sourceEndpoint ? from : to);
  let n = 0;
  const uuid = () => "a23e4567-e89b-42d3-a456-" + String(++n).padStart(12, "0");
  const now = () => new Date("2026-11-28T00:00:00.000Z");
  const first = open(true);
  const plan = await buildPlan({
    kind: "pack", initiator: { kind: "owner" }, sources: [{ endpoint: sourceEndpoint as never, path: parsePosix("/in/a.txt") }],
    targetDir: { endpoint: "host:to", path: parsePosix("/out") }, newName: { t: "x.zip" }, conflictPolicy: "ask", verify: "size",
  }, { provider, now, uuid, limits: { maxItems: 100, maxDepth: 8 }, protectedPathsFor: () => [] }, signal);
  const runner = new JobRunner({ store: first.store, provider, now, uuid, onEvent: () => {}, retryDelay: async () => {}, packer: { stage } as PackPort });
  const { id } = await runner.submit(plan);
  // The commit has happened (the archive is in place) and its answer never comes.
  await vi.waitFor(() => expect(to.contents(parsePosix("/out/x.zip"))).toEqual(abc), { timeout: 5000 });
  await runner.shutdown();
  first.db.close();
  // The restart: the first source is gone and the stage must not be asked again.
  await from.remove(parsePosix("/in/a.txt"), { kind: "file" }, signal);
  if (replaceTarget) to.put(parsePosix("/out/x.zip"), new TextEncoder().encode("xyz"), "9");
  const second = open(false);
  const stageAgain = vi.fn(async () => { throw new Error("the archive must not be built again"); });
  // The endpoint of the first source may be unreachable after the restart: asking it for anything throws.
  const providerAfter = (id: string): FileProvider => {
    if (sourceDown === "unavailable" && id === sourceEndpoint) throw new Error("the source endpoint is unavailable");
    // A cold archive: its copy is gone after the restart and needs the owner's new estimate.
    if (sourceDown === "cold" && id === sourceEndpoint) throw new CommanderError("consent_required", "The archive must be estimated again", false, "archive_copy");
    return provider(id);
  };
  const restarted = new JobRunner({ store: second.store, provider: providerAfter, now, uuid, onEvent: () => {}, retryDelay: async () => {}, packer: { stage: stageAgain } as PackPort });
  await restarted.recover();
  const at = (state: JobState) => vi.waitFor(async () => {
    const job = (await second.store.get(id))!;
    expect(job.state).toBe(state);
    return job;
  }, { timeout: 5000 });
  return { at, to, stageAgain, second, restarted, id };
}

test("the answer lost after commitIntent, then a restart: the target's SHA-256 matches, so the job is done and nothing is published again", async () => {
  const { at, to, stageAgain, second } = await lostAnswer(false);
  const job = await at("completed");
  expect(job.items.map((item) => item.outcome)).toEqual(["done"]);
  expect(to.contents(parsePosix("/out/x.zip"))).toEqual(abc);
  expect(to.temporaryCount).toBe(0);
  expect(stageAgain).not.toHaveBeenCalled();
  second.db.close();
});

test("the same restart with a target of the same size but other bytes is unknown, and the target is left as it is", async () => {
  const { at, to, stageAgain, second } = await lostAnswer(true);
  const job = await at("unknown");
  expect(job.items.map((item) => item.outcome)).toEqual(["unknown"]);
  expect(to.contents(parsePosix("/out/x.zip"))).toEqual(new TextEncoder().encode("xyz"));
  expect(stageAgain).not.toHaveBeenCalled();
  second.db.close();
});

test("the source endpoint is unreachable after the restart and the target matches the intent: done, the source is never asked", async () => {
  const { at, to, stageAgain, second } = await lostAnswer(false, "unavailable");
  const job = await at("completed");
  expect(job.items.map((item) => item.outcome)).toEqual(["done"]);
  expect(to.contents(parsePosix("/out/x.zip"))).toEqual(abc);
  expect(stageAgain).not.toHaveBeenCalled();
  second.db.close();
});

test("the source endpoint is unreachable and the target does not match the intent: unknown", async () => {
  const { at, to, second } = await lostAnswer(true, "unavailable");
  const job = await at("unknown");
  expect(job.items.map((item) => item.outcome)).toEqual(["unknown"]);
  expect(to.contents(parsePosix("/out/x.zip"))).toEqual(new TextEncoder().encode("xyz"));
  second.db.close();
});

const COLD = "archive:123e4567-e89b-42d3-a456-426614174000";

test("a pack from an archive whose copy is gone after the restart still confirms its intent: the target matches, so done, not held for a copy", async () => {
  const { at, to, stageAgain, second } = await lostAnswer(false, "cold", COLD);
  const job = await at("completed");
  expect(job.items.map((item) => item.outcome)).toEqual(["done"]);
  expect(job.error).toBeNull();
  expect(to.contents(parsePosix("/out/x.zip"))).toEqual(abc);
  expect(stageAgain).not.toHaveBeenCalled();
  second.db.close();
});

test("the same cold archive with a target that does not match is unknown, not a wait for a copy", async () => {
  const { at, second } = await lostAnswer(true, "cold", COLD);
  const job = await at("unknown");
  expect(job.items.map((item) => item.outcome)).toEqual(["unknown"]);
  second.db.close();
});
