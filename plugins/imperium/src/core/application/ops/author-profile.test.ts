// P3D-01f: профиль автора по попытке команды — цепочка «попытка → назначение той же задачи → ревизия → профиль».
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { profileOfAttempt } from "./author-profile.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

const revision = (id: string, profile: string) =>
  st.port.run("INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) VALUES (?, ?, 1, 'draft', ?, '{}', 1, 1, 'x')", [id, profile, "a".repeat(64)]);
/** Живое назначение у задачи одно (индекс схемы): прочие — `superseded`. */
const assignment = (id: string, task: string, rev: string, state = "superseded") =>
  st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES (?, ?, ?, 'n', '{}', ?, 1, 1, 'x')", [id, task, rev, state]);
const attempt = (id: string, task: string, as: string, no = 1) =>
  st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'n', 0, 1, 'running', 1, 1, 'x')", [id, task, as, no]);
const profileOf = (attemptId: string | undefined) => createUnitOfWork(st.port, () => null).read((tx) => profileOfAttempt({ tx: tx as never, attemptId }));

describe("profileOfAttempt: первая подходящая строка", () => {
  beforeEach(() => {
    revision("r1", "p-exec");
    revision("r-empty", "  ");
    assignment("as1", "t1", "r1");
    assignment("as-other-task", "t9", "r1");
    assignment("as-no-rev", "t1", "");
    assignment("as-lost-rev", "t1", "r-none");
    assignment("as-empty", "t1", "r-empty");
    attempt("at1", "t1", "as1", 1);
    attempt("at-no-assignment", "t1", "as-none", 2);
    attempt("at-foreign", "t1", "as-other-task", 3);
    attempt("at-no-rev", "t1", "as-no-rev", 4);
    attempt("at-lost-rev", "t1", "as-lost-rev", 5);
    attempt("at-empty", "t1", "as-empty", 6);
  });

  it("(1) у команды нет попытки — undefined", () => {
    expect(profileOf(undefined)).toBeUndefined();
  });

  it.each([
    ["попытки нет", "at-none"], ["у попытки нет назначения", "at-no-assignment"], ["назначение другой задачи", "at-foreign"],
    ["у назначения нет ревизии профиля", "at-no-rev"], ["ревизии нет", "at-lost-rev"], ["профиль пуст", "at-empty"],
  ])("(2) %s — undefined", (_label, id) => {
    expect(profileOf(id)).toBeUndefined();
  });

  it("(3) иначе — идентификатор профиля ревизии назначения попытки", () => {
    expect(profileOf("at1")).toBe("p-exec");
  });

  it("(9) профиль — по назначению попытки, а не по текущему назначению задачи", () => {
    revision("r3", "p-other");
    assignment("as3", "t1", "r3", "active");
    attempt("at3", "t1", "as3", 7);
    st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t1', 'c', 'p', 'т', 'work', 'runnable', 'as3', 'at3', 1, 1, 'x')");
    expect([profileOf("at1"), profileOf("at3")]).toEqual(["p-exec", "p-other"]);
  });
});
