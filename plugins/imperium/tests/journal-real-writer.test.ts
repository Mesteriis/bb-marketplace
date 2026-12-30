// P4-13: чтения сходятся с настоящими писателями из `orchestration` — событие приёма результата видно в журнале
// (QA T1368), `frozen` совпадает с тем, что пишет `freezeNew` и чем `assign` отклоняет назначение (T1410).
// Файл вне `src`: модулю `application` импорт `orchestration` запрещён и в тестах.
import { describe, expect, it } from "vitest";
import { readJournal } from "../src/core/application/view/journal-read.ts";
import { readTaskDetails } from "../src/core/application/view/task-details-read.ts";
import { readWorkspace } from "../src/core/application/view/workspace-read.ts";
import { acceptResult } from "../src/core/orchestration/fencing/accept-result.ts";
import { assign, freezeNew, type FreezeScope } from "../src/core/orchestration/stop/freeze.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage } from "./support/sqlite-port.ts";

describe("приём результата виден в журнале задачи", () => {
  it("строка несёт задачу и попытку из ссылки execution_attempt", () => {
    const st = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    const audit = "created_at, updated_at, created_by";
    st.port.run(`INSERT INTO project (id, name, ${audit}) VALUES ('p1', 'п', 1, 1, 'x')`);
    st.port.run(`INSERT INTO campaign (id, project_id, title, state, ${audit}) VALUES ('c1', 'p1', 'к', 'active', 1, 1, 'x')`);
    st.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, ${audit}) VALUES ('t1', 'c1', 'p1', 'т', 'work', 'runnable', 'a1', 'at1', 1, 1, 'x')`);
    st.port.run(`INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, ${audit}) VALUES ('a1', 't1', 'pr1', 'n1', '{}', 'active', 1, 1, 1, 'x')`);
    st.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, ${audit}) VALUES ('at1', 't1', 'a1', 1, 'n1', 1, 1, 'running', 1, 1, 'x')`);
    let id = 0;
    const done = createUnitOfWork(st.port, () => null).run((tx) =>
      acceptResult(tx, { clock: { now: () => 9 }, nodeId: "n1", newId: () => `id-${++id}` }, {
        attempt_id: "at1", assignment_id: "a1", epoch: 1, fence_epoch: 1, fence_attempt: 1, outcome: "finished", correlation_id: "cr1",
      }),
    );
    expect(done).toEqual({ ok: true, value: { outcome: "accepted" } });

    const expected = [["fencing.result_accepted", ["t1"], "at1"]];
    const journal = readJournal(st.port, new Set(["p1"]), { projectId: "p1" });
    const details = readTaskDetails(st.port, new Set(["p1"]), { taskId: "t1" });
    const brief = (rows: readonly { action: string; taskIds: readonly string[]; attemptId: string | null }[]) => rows.map((r) => [r.action, r.taskIds, r.attemptId]);
    expect(journal.ok && brief(journal.value.rows)).toEqual(expected);
    expect(details.ok && brief(details.value.events.rows)).toEqual(expected);
    st.close();
  });
});

describe("frozen сходится с заморозкой новых назначений", () => {
  it.each<[FreezeScope, boolean]>([
    [{ kind: "campaign", id: "c1" }, true], [{ kind: "project", id: "p1" }, true], [{ kind: "campaign", id: "c2" }, false], [{ kind: "project", id: "p2" }, false],
  ])("%j → %s", (scope, expected) => {
    const st = createTestStorage();
    expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
    const audit = "created_at, updated_at, created_by";
    st.port.run(`INSERT INTO project (id, name, ${audit}) VALUES ('p1', 'п', 1, 1, 'x')`);
    st.port.run(`INSERT INTO campaign (id, project_id, title, state, ${audit}) VALUES ('c1', 'p1', 'к', 'active', 1, 1, 'x')`);
    st.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, ${audit}) VALUES ('t1', 'c1', 'p1', 'т', 'ready', 'runnable', 1, 1, 'x')`);
    createUnitOfWork(st.port, () => null).run((tx) => freezeNew(tx, scope, 5));
    const read = readWorkspace(st.port, new Set(["p1"]), { projectId: "p1" });
    expect(read.ok && read.value.campaigns[0]?.frozen).toBe(expected);
    expect(assign(st.port, "t1", "n1", () => "назначено")).toEqual(expected ? { status: "rejected", code: "frozen" } : "назначено");
    st.close();
  });
});
