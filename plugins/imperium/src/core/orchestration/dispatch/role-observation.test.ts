import { afterEach, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { queueRoleObservation, readRoleObservation, saveResourceReport } from "../../storage/role-observation.ts";
import { writeAttemptRoleVersion } from "../../storage/role-versions.ts";
import { createRoleObserver, NO_ROLE_CATALOG } from "./role-observation.ts";

const pin = { roleId: "role", version: 1, roleHash: "hash", briefHash: "brief", profileRevisionId: "pr1", selected: { skills: ["lint"], servers: [] } };
let harness: Harness | undefined;
afterEach(() => harness?.close());

function pending(ids: string[]) {
  const h = harness = createHarness();
  h.uow.run((tx) => {
    ids.forEach((id, i) => {
      tx.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_id, thread_node_id, effective_config_id, created_at, updated_at, created_by)
        VALUES (?, 't1', 'as1', ?, 'n1', 3, 1, 'running', ?, 'n1', 'config', 1, 1, 'seed')`, [id, i + 2, id]);
      writeAttemptRoleVersion(tx, id, pin, { at: 1, by: "seed" });
      queueRoleObservation(tx, id, 100_000);
    });
  });
  return h;
}

it("четыре наблюдения идут одновременно, освободившееся место принимает следующее", async () => {
  const h = pending(["a1", "a2", "a3", "a4", "a5"]);
  const reads = new Map<string, () => void>();
  const tick = createRoleObserver({ uow: h.uow, now: () => 101_000, ready: () => true, changed: () => undefined,
    read: ({ id }) => new Promise((resolve) => reads.set(id, () => resolve(NO_ROLE_CATALOG))) });
  const first = tick();
  expect([...reads.keys()]).toEqual(["a1", "a2", "a3", "a4"]);
  await tick();
  expect([...reads.keys()]).toEqual(["a1", "a2", "a3", "a4"]);
  reads.get("a2")!();
  await vi.waitFor(() => expect(h.one("SELECT key FROM meta WHERE key = 'attempt-role-catalog:a2'")).toEqual({ key: "attempt-role-catalog:a2" }));
  const next = tick();
  expect([...reads.keys()]).toEqual(["a1", "a2", "a3", "a4", "a5"]);
  for (const complete of reads.values()) complete();
  await Promise.all([first, next]);
  expect(h.sql("SELECT key FROM meta WHERE key LIKE 'attempt-role-pending:%'")).toEqual([]);
});

it("время снимка берётся по завершению, 10 секунд ещё не поздно", async () => {
  const h = pending(["a1", "a2"]);
  let now = 109_000;
  const complete = new Map<string, () => void>();
  const tick = createRoleObserver({ uow: h.uow, now: () => now, ready: () => true, changed: () => undefined,
    read: ({ id }) => new Promise((resolve) => complete.set(id, () => resolve(NO_ROLE_CATALOG))) });
  const work = tick();
  const catalog = (id: string) => h.uow.read((reader) => readRoleObservation(reader, id, pin, { providerId: null, model: null })?.catalog);
  now = 110_000;
  complete.get("a1")!();
  await vi.waitFor(() => expect(catalog("a1")).toMatchObject({ at: 110_000, late: false }));
  now = 110_001;
  complete.get("a2")!();
  await work;
  expect(catalog("a2")).toMatchObject({ at: 110_001, late: true });
});

it("снимок и отчёт перечитывают заявку по счётчику изменений без смены её ревизии", async () => {
  const h = pending(["a1"]);
  h.st.port.run("INSERT INTO pipeline_run (campaign_id, pipeline_id, branch, state, seq, rev, created_at, updated_at, created_by) VALUES ('cm1', 'p1', 'branch', 'backlog', 8, 3, 1, 1, 'seed')");
  h.st.port.run("INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, round, created_at, updated_at, created_by) VALUES ('t1', 'cm1', 'dev', 'work', 1, 1, 1, 'seed')");
  const run = () => h.one("SELECT seq, rev FROM pipeline_run WHERE campaign_id = 'cm1'");
  const tick = createRoleObserver({ uow: h.uow, now: () => 101_000, ready: () => true,
    read: async () => NO_ROLE_CATALOG, changed: () => undefined });
  expect(run()).toEqual({ seq: 8, rev: 3 });
  await tick();
  expect(run()).toEqual({ seq: 9, rev: 3 });
  h.uow.run((tx) => saveResourceReport(tx, "a1", { nodeId: "n1", localId: "a1" }, [{ index: 1, status: "used" }], 102_000));
  expect(run()).toEqual({ seq: 10, rev: 3 });
});
