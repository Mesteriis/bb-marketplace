import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { seedLaunchWorld } from "../../../../tests/support/launch-world.ts";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { pinPlanWithEstimate } from "./plan-estimate-events.ts";
import type { EstimateTriple } from "./plan-estimates.ts";
import { currentPlanEstimateRound } from "./plans.ts";
import { readCardFacts } from "./facts.ts";

let st: TestStorage;

const storage = () => ({ uow: createUnitOfWork(st.port, () => null), nodeId: "n1", report: vi.fn() });
const pin = (round: number, now: number, author: EstimateTriple, port = storage()) => pinPlanWithEstimate(port, {
  card: { task_id: "t1", campaign_id: "c1", stage_key: "plan", round }, threadId: `thread-${round}`, pipelineVersion: 1,
  fanoutKey: "build", eventId: `estimate-${round}`, by: { actor: "pipeline", now },
  plan: { ok: true, cards: [{
    key: "api", title: "Заголовок", what: "Свободный текст", role: null, label: null, after: [], commands: ["true"],
    estimate: { author, verify: [], finish: [1, 2, 5] }, estimateGaps: [],
  }] },
});

function submission(round: number) {
  st.port.run(
    `INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by)
     VALUES (?, 't1', 'as1', ?, 'n1', ?, 3, 1, 'finished', 1, 1, 'seed')`, [`a-${round}`, round, `thread-${round}`],
  );
  st.port.run("UPDATE task SET phase = 'review', current_attempt_id = ? WHERE id = 't1'", [`a-${round}`]);
  st.port.run("UPDATE pipeline_card SET round = ? WHERE task_id = 't1'", [round]);
}

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  expect(storage().uow.run(seedLaunchWorld).ok).toBe(true);
  st.port.run("INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, round, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'plan', 'work', 1, 1, 1, 'seed')");
  st.port.run("INSERT INTO agent_role (id, name, name_key, department, permissions_json, created_at, updated_at, created_by) VALUES ('lead', 'Техлид', 'техлид', 'delivery', '[]', 1, 1, 'seed')");
  st.port.run(`INSERT INTO agent_profile_revision_source (revision_id, role_id, tools_json, host_id, provider_id, model_id, created_at, updated_at, created_by)
    VALUES ('pr1', 'lead', '[]', 'h1', 'claude-code', 'author', 1, 1, 'seed')`);
});
afterEach(() => st?.close());

it("после повторного открытия единицы работы история двух кругов остаётся, текущим становится принятый круг", () => {
  const current = () => currentPlanEstimateRound(readCardFacts(st.port, "c1", new Set())[0]!);
  submission(1);
  pin(1, 1000, [60, 120, 300]);
  expect(current()).toBeUndefined();
  submission(2);
  pin(2, 9000, [100, 100, 100]);
  pin(2, 11000, [500, 500, 500]);
  st.port.run("UPDATE task SET phase = 'accepted' WHERE id = 't1'");
  const afterRestart = storage().uow.read((reader) => reader.all<{ source_ts: number; payload_json: string }>(
    "SELECT source_ts, payload_json FROM event WHERE action = 'pipeline.plan_estimated' ORDER BY seq",
  ));
  expect(afterRestart.map(({ source_ts, payload_json }) => ({ source_ts, ...JSON.parse(payload_json) }))).toEqual([
    { source_ts: 1000, runId: "c1", pipelineVersion: 1, stage_key: "plan", fanoutStage: "build", planTaskId: "t1",
      planRound: 1, author: "Техлид", role: "lead", attempt_id: "a-1", cards: [
        { planPosition: "api", estimate: { author: [60, 120, 300], verify: [], finish: [1, 2, 5] }, gaps: [] },
      ] },
    { source_ts: 9000, runId: "c1", pipelineVersion: 1, stage_key: "plan", fanoutStage: "build", planTaskId: "t1",
      planRound: 2, author: "Техлид", role: "lead", attempt_id: "a-2", cards: [
        { planPosition: "api", estimate: { author: [100, 100, 100], verify: [], finish: [1, 2, 5] }, gaps: [] },
      ] },
  ]);
  expect(current()).toBe(2);
});

it("отказ журнала оценки не откатывает закреплённый план", () => {
  submission(1);
  st.port.run(`CREATE TRIGGER reject_estimate BEFORE INSERT ON event WHEN NEW.action = 'pipeline.plan_estimated'
    BEGIN SELECT RAISE(ABORT, 'estimate unavailable'); END`);
  const port = storage();
  expect(() => pin(1, 1000, [60, 120, 300], port)).not.toThrow();
  expect(st.port.get("SELECT plan_round, returns FROM pipeline_card WHERE task_id = 't1'")).toEqual({ plan_round: 1, returns: 0 });
  expect(st.port.all("SELECT id FROM event WHERE action = 'pipeline.plan_estimated'")).toEqual([]);
  expect(port.report).toHaveBeenCalledOnce();
});
