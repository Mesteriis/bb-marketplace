// P4-14: от писателя сверки до чтения панели — без двойников: вопрос и раунд пишут функции P3D-03e.
import { afterEach, describe, expect, it } from "vitest";
import { readAttention } from "../src/core/application/view/attention-read.ts";
import { openRounds } from "../src/core/orchestration/dispatch/open-rounds.ts";
import { reconcile } from "../src/core/orchestration/dispatch/reconcile.ts";
import { bindObservedThread, openReconcileRound, raiseQuestion, readDispatch, restoreDuplicateQuestion } from "../src/core/orchestration/dispatch/registry.ts";
import { createHarness, FULL, META, type Harness } from "./support/dispatch-harness.ts";

let h: Harness;
afterEach(() => h.close());

describe("view.attention на настоящей записи сверки", () => {
  it("раунд с вопросом читается с текстом вопроса, после закрытия вопроса пропадает", async () => {
    h = createHarness();
    h.st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'П', 1, 1, 'seed')");
    h.st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('cm1', 'p1', 'К', 'active', 1, 1, 'seed')");
    await h.hang();
    h.uow.run((tx) => {
      raiseQuestion(tx, h.deps, { key: "k", taskId: "t1", code: "dispatch.binding_conflict", text: "Два треда", detail: { path: "/Users/secret" } });
      openReconcileRound(tx, h.deps, {
        intent: { kind: "spawn", dispatchId: "d1" }, row: readDispatch(tx, "d1"), attemptId: "at1", questionId: "question:k",
        candidates: [{ node_id: "n1", thread_id: "th1", verdict: "owned", deleted: false }],
      });
    });
    const read = () => readAttention(h.st.port, new Set(["p1"]), { projectId: "p1" }, openRounds);
    const before = read();
    if (!before.ok) throw new Error(before.code);
    expect(before.value.items).toHaveLength(1);
    expect(before.value.items[0]).toMatchObject({ text: "Два треда", blockedTaskIds: ["t1"], reconcile: { intentKind: "spawn", candidates: [{ nodeId: "n1", threadId: "th1" }] } });
    expect(JSON.stringify(before)).not.toContain("/Users/secret");
    h.st.port.run("UPDATE question SET status = 'answered' WHERE id = 'question:k'");
    expect(read()).toEqual({ ok: true, value: { items: [], total: 0, truncated: false } });
  });
  it("привязка закрыла вопрос последнего раунда — прежний открытый вопрос о дубликате остаётся виден (D979)", async () => {
    h = createHarness({ sideEffecting: true });
    h.st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'П', 1, 1, 'seed')");
    h.st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('cm1', 'p1', 'К', 'active', 1, 1, 'seed')");
    await h.hang();
    h.uow.run((tx) => restoreDuplicateQuestion(tx, h.deps, readDispatch(tx, "d1")!, ["n1:th-a", "n1:th-b"]));
    const run = async () => {
      const result = await reconcile(h.deps, "d1");
      if (!result.ok) throw new Error(result.error.code);
      return result.value.result;
    };
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toBe("unknown_attempt_state");
    await h.threads.spawnThread(FULL);
    const listed = await h.threads.listThreads({ originPluginId: "imperium", includeHidden: true });
    if (!listed.ok) throw new Error("no threads");
    expect(bindObservedThread(h.deps, {
      dispatchId: "d1", threadNodeId: "n1", threadId: listed.value[0]!.id, threadProjectId: "p1", threadMetadata: { state: "dispatch", value: META }, source: "event",
    })).toMatchObject({ value: { outcome: "bound" } });
    expect(h.sql<{ status: string }>("SELECT status FROM question").map((row) => row.status).sort()).toEqual(["open", "superseded"]);
    const read = readAttention(h.st.port, new Set(["p1"]), { projectId: "p1" }, openRounds);
    if (!read.ok) throw new Error(read.code);
    expect(read.value.items).toHaveLength(1);
    expect(read.value.items[0]!.text).toContain("Возможный дубликат запуска");
  });
});
