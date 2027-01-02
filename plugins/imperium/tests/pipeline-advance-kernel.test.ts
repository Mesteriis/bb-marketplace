// К2 (T1575): шаг конвейера читает те состояния, которые пишет настоящее ядро. Карточка проходит настоящий корень: пуск,
// отчёт, сдача на проверку, возврат владельцем; факты для шага берутся из базы.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { booted, seed, unloadWorlds, type World } from "./support/root-world.ts";
import { launchPrepare } from "../src/composition/launch.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import { advance, type CardFacts, type StepAction } from "../src/core/orchestration/pipeline/advance.ts";
import type { PipelineVersion } from "../src/core/orchestration/pipeline/types.ts";

afterAll(() => disposeStorageHosts());
afterEach(unloadWorlds);

const model = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
const version: PipelineVersion = {
  pipeline_id: "p", version: 1, limits: { cards: 40, runHours: 12 },
  stages: [{
    key: "build", title: "build", kind: "agent", roles: [{ role: "developer", model }], permissionMode: "full", parallel: 1,
    verify: [{ kind: "agent", role: "reviewer", model: { ...model, model_id: "claude-opus-5-6" } }], waitOwner: false, returns: 3, cardMinutes: 60,
  }],
};

function ownerOf(t: World) {
  return (name: string, payload: unknown) => {
    const body = t.envelope(name, payload, { expected_rev: t.rev(), ...(name === "attempt.start" ? { scope: { task: "t1" } } : {}) });
    return name === "attempt.start" ? launchPrepare.execute(body, t.signed(body)) : t.application().execute(body, t.signed(body));
  };
}

/** То, что о карточке `t1` записало ядро. `turnActive` ядро не хранит: это чтение треда у хоста. */
function facts(t: World): CardFacts {
  const [row] = t.port.all<{ phase: CardFacts["phase"]; attempt: CardFacts["attempt"]; dispatched: number; assigned: number }>(
    `SELECT t.phase, a.execution_state AS attempt, t.current_assignment_id IS NOT NULL AS assigned,
       EXISTS (SELECT 1 FROM remote_dispatch d WHERE d.attempt_id = t.current_attempt_id AND d.side = 'executor') AS dispatched
     FROM task t LEFT JOIN execution_attempt a ON a.id = t.current_attempt_id WHERE t.id = 't1'`,
  );
  return {
    task_id: "t1", campaign_id: "c1", stage_key: "build", kind: "work", plan_key: null, role: null, label: null, what: null, commands: null,
    subject_task_id: null, step: null, round: 1, merge: null, phase: row!.phase, attempt: row!.attempt, dispatched: row!.dispatched === 1,
    assigned: row!.assigned === 1, after: [], runs: {}, turnActive: false,
    no: null, returns: 0, return_cause: null, asked_round: null, reminded_round: null, relaunched_round: null, head_branch: null, head_commit: null,
    plan: null, plan_round: null, verdict: null, verdict_text: null, verdict_at: null, wait_reason: null, wait_params: null, wait_since: null,
  };
}

const step = (card: CardFacts): readonly StepAction[] => advance({
  run: { campaign_id: "c1", pipeline_id: "p", version: 1, branch: "imperium/c1", state: "running", finish_started: 0, stage_key: "build", limits: version.limits, started_at: 0, ended_at: null, result: null, result_head: null, main_thread: null, prompt: null, merging_head: null, deadline_at: null, paused_at: null, confirmed_stage_key: null, seq: 0, rev: 1, author: null,
    wait_reason: null, wait_params: null, wait_since: null },
  version, cards: [card], plans: {}, caps: { authors: 1, reviewers: 1 }, now: 1,
});

describe("шаг конвейера на состояниях ядра", () => {
  it("сданную карточку проверяет при живой попытке, возвращённую пускает", async () => {
    const t = await booted();
    await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
    seed(t);
    await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
    ownerOf(t)("criteria.modify", { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } });
    expect(step(facts(t)).map((action) => action.kind)).toEqual(["launch"]);

    expect(await ownerOf(t)("attempt.start", {})).toMatchObject({ status: "ok" });
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(t.port.all<{ thread_id: string | null }>("SELECT thread_id FROM execution_attempt")[0]!.thread_id).not.toBeNull();
    });
    const threadId = t.port.all<{ thread_id: string }>("SELECT thread_id FROM execution_attempt")[0]!.thread_id;
    const executor = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task: "t1" } }), t.tool(threadId));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(step(facts(t))).toEqual([]);
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });

    const handedIn = facts(t);
    expect([handedIn.phase, handedIn.attempt]).toEqual(["review", "running"]);
    expect(step(handedIn).map((action) => action.kind)).toEqual(["verify"]);

    expect(ownerOf(t)("review.reject", {})).toMatchObject({ status: "ok" });
    const returned = facts(t);
    expect([returned.phase, returned.attempt, returned.dispatched]).toEqual(["work", "queued", false]);
    expect(step({ ...returned, round: 2 }).map((action) => action.kind)).toEqual(["launch"]);
  });
});
