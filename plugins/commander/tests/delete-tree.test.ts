// Task 3c: deleting a directory tree. The job removes the children first (post-order), which changes the time of
// their directory; that change is the job's own and must not stop the directory as source_changed. A change by
// someone else (a new child, the directory replaced) must still stop it.
import { mkdir, readFile, readdir, rename, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { OperationJob, OperationPlan } from "../src/core/model.ts";
import { localStand, waitForJob } from "./s19b-fixture.ts";

type Stand = Awaited<ReturnType<typeof localStand>>;

async function planDelete(stand: Stand, name: string) {
  return OperationPlan.parse(await stand.rpc("plan_create", {
    kind: "delete", sources: [stand.ref(name)], targetDir: null, newName: null,
    conflictPolicy: "ask", verify: "size",
  }));
}

async function run(stand: Stand, plan: OperationPlan) {
  return OperationJob.parse(await stand.rpc("plan_run", { planId: plan.id, digest: plan.digest })).id;
}

/** Waits until the job stops for good or asks the owner, then returns it: a stuck conflict fails the test by its state. */
async function settled(stand: Stand, jobId: string) {
  await waitForJob(stand.rpc, jobId, { state: expect.stringMatching(/^(completed|failed|cancelled|unknown|awaiting_decision)$/) });
  return OperationJob.parse(await stand.rpc("job_get", { jobId }));
}

test("deleting d with d/e/f.txt removes the whole tree and raises no conflict", async () => {
  const stand = await localStand();
  try {
    await mkdir(join(stand.root, "d", "e"), { recursive: true });
    await writeFile(join(stand.root, "d", "e", "f.txt"), "abc");
    const plan = await planDelete(stand, "d");
    expect(plan.items.map((item) => item.kind)).toEqual(["file", "dir", "dir"]);
    const jobId = await run(stand, plan);
    const job = await settled(stand, jobId);
    expect({ state: job.state, conflict: job.pendingConflict?.reason ?? null }).toEqual({ state: "completed", conflict: null });
    expect((await readdir(stand.root)).sort()).toEqual(["a.txt", "jobs.sqlite", "out"]);
  } finally {
    await stand.close();
  }
});

test("a file someone adds to d between plan and run stops the delete at d: the planned children go, the new file stays", async () => {
  const stand = await localStand();
  try {
    await mkdir(join(stand.root, "d", "e"), { recursive: true });
    await writeFile(join(stand.root, "d", "e", "f.txt"), "abc");
    const plan = await planDelete(stand, "d");
    await writeFile(join(stand.root, "d", "x.txt"), "foreign");
    const job = await settled(stand, await run(stand, plan));
    expect({ state: job.state, reason: job.pendingConflict?.reason, item: job.pendingConflict?.itemIndex })
      .toEqual({ state: "awaiting_decision", reason: "source_changed", item: 2 });
    expect(job.items.map(({ outcome }) => outcome)).toEqual(["done", "done", "pending"]);
    expect(await readdir(join(stand.root, "d"))).toEqual(["x.txt"]);
  } finally {
    await stand.close();
  }
});

test("an empty d replaced by a file named d is a conflict and the file stays", async () => {
  const stand = await localStand();
  try {
    await mkdir(join(stand.root, "d"));
    const plan = await planDelete(stand, "d");
    await rmdir(join(stand.root, "d"));
    await writeFile(join(stand.root, "d"), "file now");
    const job = await settled(stand, await run(stand, plan));
    expect({ state: job.state, reason: job.pendingConflict?.reason }).toEqual({ state: "awaiting_decision", reason: "source_changed" });
    expect(await readFile(join(stand.root, "d"), "utf8")).toBe("file now");
  } finally {
    await stand.close();
  }
});

// No provider's entry names its node, so a directory made again under the same name is the same directory to the plan.
// Made again empty it carries no data and is removed; made again with content, the provider refuses and it is a conflict.
test("an empty d removed and made again empty is removed: it carries no data", async () => {
  const stand = await localStand();
  try {
    await mkdir(join(stand.root, "d"));
    const plan = await planDelete(stand, "d");
    await rename(join(stand.root, "d"), join(stand.root, "kept"));
    await mkdir(join(stand.root, "d"));
    const job = await settled(stand, await run(stand, plan));
    expect({ state: job.state, conflict: job.pendingConflict?.reason ?? null }).toEqual({ state: "completed", conflict: null });
    expect((await readdir(stand.root)).sort()).toEqual(["a.txt", "jobs.sqlite", "kept", "out"]);
  } finally {
    await stand.close();
  }
});

test("an empty d removed and made again with a file is a conflict, and the file stays", async () => {
  const stand = await localStand();
  try {
    await mkdir(join(stand.root, "d"));
    const plan = await planDelete(stand, "d");
    await rmdir(join(stand.root, "d"));
    await mkdir(join(stand.root, "d"));
    await writeFile(join(stand.root, "d", "new.txt"), "new");
    const job = await settled(stand, await run(stand, plan));
    expect({ state: job.state, reason: job.pendingConflict?.reason }).toEqual({ state: "awaiting_decision", reason: "source_changed" });
    expect(await readFile(join(stand.root, "d", "new.txt"), "utf8")).toBe("new");
  } finally {
    await stand.close();
  }
});

async function planMove(stand: Stand, name: string) {
  return OperationPlan.parse(await stand.rpc("plan_create", {
    kind: "move", sources: [stand.ref(name)], targetDir: stand.ref("out"), newName: null, conflictPolicy: "ask", verify: "size",
  }));
}

test("moving d with d/e/f.txt to another directory removes the source tree after the copy without a conflict", async () => {
  const stand = await localStand();
  try {
    await mkdir(join(stand.root, "d", "e"), { recursive: true });
    await writeFile(join(stand.root, "d", "e", "f.txt"), "abc");
    const job = await settled(stand, await run(stand, await planMove(stand, "d")));
    expect({ state: job.state, conflict: job.pendingConflict?.reason ?? null }).toEqual({ state: "completed", conflict: null });
    expect(await readFile(join(stand.out, "d", "e", "f.txt"), "utf8")).toBe("abc");
    expect((await readdir(stand.root)).sort()).toEqual(["a.txt", "jobs.sqlite", "out"]);
  } finally {
    await stand.close();
  }
});

test("a file someone adds to the moved d stops the move at d before anything is copied or removed", async () => {
  // A move plan is pre-order: d comes first and its fingerprint is checked before the copy starts. A foreign child
  // changes d, so the job stops on d at once (stricter than stopping at the source removal); nothing is copied or removed.
  const stand = await localStand();
  try {
    await mkdir(join(stand.root, "d", "e"), { recursive: true });
    await writeFile(join(stand.root, "d", "e", "f.txt"), "abc");
    const plan = await planMove(stand, "d");
    expect(plan.items.map((item) => item.kind)).toEqual(["dir", "dir", "file"]);
    await writeFile(join(stand.root, "d", "x.txt"), "foreign");
    const job = await settled(stand, await run(stand, plan));
    expect({ state: job.state, reason: job.pendingConflict?.reason, item: job.pendingConflict?.itemIndex })
      .toEqual({ state: "awaiting_decision", reason: "source_changed", item: 0 });
    expect(job.items.map(({ outcome }) => outcome)).toEqual(["pending", "pending", "pending"]);
    expect((await readdir(join(stand.root, "d"))).sort()).toEqual(["e", "x.txt"]);
    expect(await readFile(join(stand.root, "d", "e", "f.txt"), "utf8")).toBe("abc");
    expect(await readdir(stand.out)).toEqual([]);
  } finally {
    await stand.close();
  }
});

// Task 3c, sync: the deleting part of a sync with includeDeletes is a delete plan and takes the same light check of a
// directory (ADR 0003 §11). It removes a tree without a false conflict; a foreign child stops it at the directory.
async function planSyncDeletes(stand: Stand) {
  await mkdir(join(stand.root, "L"));
  await mkdir(join(stand.root, "R", "d", "e"), { recursive: true });
  await writeFile(join(stand.root, "R", "d", "e", "f.txt"), "abc");
  const sync = await stand.rpc("sync_create", {
    left: stand.ref("L"), right: stand.ref("R"), direction: "left-to-right", by: "size+mtime", includeDeletes: true,
  }) as { deletes: unknown };
  return OperationPlan.parse(sync.deletes);
}

test("sync with includeDeletes removes a tree only the target holds, with no false conflict", async () => {
  const stand = await localStand();
  try {
    const plan = await planSyncDeletes(stand);
    expect(plan.items.map((item) => item.kind)).toEqual(["file", "dir", "dir"]);
    const job = await settled(stand, await run(stand, plan));
    expect({ state: job.state, conflict: job.pendingConflict }).toEqual({ state: "completed", conflict: null });
    expect(await readdir(join(stand.root, "R"))).toEqual([]);
  } finally {
    await stand.close();
  }
});

test("sync with includeDeletes stops at a directory that got a foreign file before the run, and nothing is removed", async () => {
  const stand = await localStand();
  try {
    const plan = await planSyncDeletes(stand);
    await writeFile(join(stand.root, "R", "d", "x.txt"), "foreign");
    const job = await settled(stand, await run(stand, plan));
    expect({ state: job.state, reason: job.pendingConflict?.reason }).toEqual({ state: "awaiting_decision", reason: "source_changed" });
    // plan_run of a sync plan checks every item again with its full fingerprint before the first remove (planner
    // revalidate): the foreign file is caught there, so the planned tree is still whole.
    expect(job.items.map((item) => item.outcome)).toEqual(["pending", "pending", "pending"]);
    expect(await readFile(join(stand.root, "R", "d", "x.txt"), "utf8")).toBe("foreign");
    expect(await readFile(join(stand.root, "R", "d", "e", "f.txt"), "utf8")).toBe("abc");
  } finally {
    await stand.close();
  }
});
