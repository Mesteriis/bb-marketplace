// P3B-04: операции задач — create, update, transition, assign, cancel, archive. Ожидаемые значения — литералы из карточки и ADR.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isSuccess } from "../../domain/index.ts";
import { appendEvent } from "../../storage/journal.ts";
import { failed, type Result } from "../result.ts";
import type { OperationError } from "../errors.ts";
import { createOperationRegistry } from "../registry.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import type { ChannelEvidence, CommandActor } from "../envelope.ts";
import { recordExecutor, resultAuthors } from "./authors.ts";
import { actionOf } from "./operation-actions.ts";
import type { RightEntry } from "../permissions/effective.ts";
import { check } from "../permissions/guard.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "./register.ts";
import { createSubjectBoundary, type SubjectBoundaryDeps } from "../transports/actor-resolution.ts";
import { createSnapshotLoader } from "./snapshot.ts";
import { agent, ANON, createOpsKit, OPEN_LAYERS as OPEN, OWNER, type DescribedApplication, type Kit, type KitOptions, REAL_FREEZE, PINNED, REAL_ATTEMPTS } from "../../../../tests/support/ops-kit.ts";
import { taskAccept } from "./task.ts";
import { reviewReject } from "./review.ts";
import type { TargetContext } from "./scope.ts";
import { shownPayload } from "../../../../tests/support/shown-payload.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
});
afterEach(() => k.close());

const phase = (id: string) => k.row<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [id])?.phase;
const payloadOf = (action: string) => JSON.parse((k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = ? ORDER BY seq DESC", [action]) as { payload_json: string }).payload_json);
const code = (r: { error?: { code: string } }) => r.error?.code;
/** `task.accept` — в полной области и с текущей ревизией (P7-06b). */
const takeIn = (actor: Parameters<typeof k.execute>[1]["actor"], task = "t1", command_id?: string) => k.execute("task.accept", {
  scope: { task, project: "p1", campaign: "c1" }, payload: shownPayload(k.st.port, task), actor,
  expected_rev: k.row<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev, ...(command_id === undefined ? {} : { command_id }),
});
const denied = (reason: string, retryable = false) => ({ status: "rejected", error: { code: "permission_denied", retryable, params: { reason } } });
/** Допущенному приёмщику без источника качества — временный отказ самого обработчика. */
const NO_QUALITY = { status: "rejected", error: { code: "acceptance_not_permitted", retryable: true, params: { reason: "snapshot_unavailable" } } };
const CLOSED = "transition_not_available";
let links = 0;
/** Связь «попытка — исполнитель», которую пишет пуск (P3D-11): без неё история авторства недоказуема. */
const bind = (attempt = "att-dev", actor = "dev") => {
  k.st.port.run("INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) SELECT 'rev-1', 'prof-exec', 1, 'published', ?, '{}', 1, 1, 'seed' WHERE NOT EXISTS (SELECT 1 FROM agent_profile_revision WHERE id = 'rev-1')", ["a".repeat(64)]);
  expect(k.uow.run((tx) => recordExecutor(tx, {
    id: `link-${++links}`, originNodeId: "node-1", sourceTs: 1, receivedTs: 1, actor: { kind: "user", id: "dispatcher" }, correlationId: "corr",
  }, { task_id: "t1", assignment_id: "as-t1", attempt_id: attempt, actor_id: actor }))).toMatchObject({ ok: true });
};

describe("task.create", () => {
  it("создаёт задачу в inbox, готовую к запуску, в проекте кампании", () => {
    const r = k.execute("task.create", { scope: { campaign: "c1" }, payload: { title: "Новая задача" } });
    expect(r.status).toBe("ok");
    expect(r.entity_refs).toHaveLength(1);
    const ref = r.entity_refs[0] as { type: string; id: string; rev: number };
    expect([ref.type, ref.rev, r.new_rev]).toEqual(["task", 1, 1]);
    expect(k.row("SELECT campaign_id, project_id, title, phase, availability, block_reason, created_by FROM task WHERE id = ?", [ref.id])).toEqual({
      campaign_id: "c1", project_id: "p1", title: "Новая задача", phase: "inbox", availability: "runnable", block_reason: null, created_by: "owner",
    });
  });
  it("время записи — время ядра (литерал 10000), не клиентское", () => {
    const r = k.execute("task.create", { scope: { campaign: "c1" }, payload: { title: "T" } });
    expect(k.row("SELECT created_at, updated_at FROM task WHERE id = ?", [(r.entity_refs[0] as { id: string }).id])).toEqual({ created_at: 10000, updated_at: 10000 });
  });
  it("проект в теле не подменяет проект кампании и области (T558-06)", () => {
    expect(code(k.execute("task.create", { scope: { campaign: "c1" }, payload: { title: "x", project_id: "p9" } }))).toBe("scope_mismatch");
    expect(code(k.execute("task.create", { scope: { campaign: "c1", project: "p2" }, payload: { title: "x" } }))).toBe("scope_mismatch");
    expect(k.execute("task.create", { scope: { campaign: "c1", project: "p1" }, payload: { title: "x", project_id: "p1" } }).status).toBe("ok");
  });
  it("отказы: нет области, нет кампании, пустое имя, завершённая кампания", () => {
    expect(code(k.execute("task.create", { payload: { title: "x" } }))).toBe("scope_required");
    expect(code(k.execute("task.create", { scope: { campaign: "zz" }, payload: { title: "x" } }))).toBe("campaign_not_found");
    expect(code(k.execute("task.create", { scope: { campaign: "c1" }, payload: { title: "   " } }))).toBe("invalid_payload");
    k.seedCampaign("c2", { state: "completed" });
    expect(code(k.execute("task.create", { scope: { campaign: "c2" }, payload: { title: "x" } }))).toBe("campaign_completed");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM task")?.n).toBe(0);
  });
  it("кампания без проекта и без project_id в теле — отказ", () => {
    k.seedCampaign("c3", { project_id: null });
    expect(code(k.execute("task.create", { scope: { campaign: "c3" }, payload: { title: "x" } }))).toBe("invalid_payload");
    expect(k.execute("task.create", { scope: { campaign: "c3" }, payload: { title: "x", project_id: "p9" } }).status).toBe("ok");
  });
});

describe("task.update", () => {
  beforeEach(() => k.seedTask("t1"));
  it("меняет имя и приоритет, растит ревизию", () => {
    const r = k.execute("task.update", { scope: { task: "t1" }, payload: { title: "Новое имя", priority: 5 }, expected_rev: 1 });
    expect([r.status, r.new_rev]).toEqual(["ok", 2]);
    expect(k.row("SELECT title, priority, rev FROM task WHERE id = 't1'")).toEqual({ title: "Новое имя", priority: 5, rev: 2 });
  });
  it("устаревшая ревизия — conflict, запись не изменена", () => {
    const r = k.execute("task.update", { scope: { task: "t1" }, payload: { title: "X" }, expected_rev: 5 });
    expect([r.status, code(r)]).toEqual(["conflict", "rev_conflict"]);
    expect(k.row("SELECT title, rev FROM task WHERE id = 't1'")).toEqual({ title: "Задача t1", rev: 1 });
  });
  it("отказы: пустое тело, нет задачи, чужой проект, закрытая задача", () => {
    expect(code(k.execute("task.update", { scope: { task: "t1" }, payload: {} }))).toBe("invalid_payload");
    expect(code(k.execute("task.update", { scope: { task: "zz" }, payload: { title: "X" } }))).toBe("task_not_found");
    expect(code(k.execute("task.update", { scope: { task: "t1", project: "p2" }, payload: { title: "X" } }))).toBe("scope_mismatch");
    k.seedTask("t2", { phase: "cancelled" });
    expect(code(k.execute("task.update", { scope: { task: "t2" }, payload: { title: "X" } }))).toBe("task_closed");
  });
});

it("task.assign отклоняет сохранённый идентификатор ревизии архивного агента", () => {
  k.seedTask("t1", { phase: "ready" });
  k.st.port.run("INSERT INTO agent_profile (id, name, slug, department, kind, archived, current_published_rev, created_at, updated_at, created_by) VALUES ('pf', 'Автор', 'author', 'mechanicus', 'specialist', 1, 'rv', 1, 1, 'seed')");
  k.st.port.run("INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) VALUES ('rv', 'pf', 1, 'published', ?, '{}', 1, 1, 'seed')", ["a".repeat(64)]);
  const assign = () => k.execute("task.assign", { scope: { task: "t1" }, payload: { profile_revision_id: "rv", assignee_node_id: "node-2" }, expected_rev: 1 });
  expect(assign()).toMatchObject({ status: "rejected", error: { code: "profile_archived" } });
  expect(k.rows("SELECT id FROM assignment")).toEqual([]);
  k.st.port.run("UPDATE agent_profile SET archived = 0 WHERE id = 'pf'");
  expect(assign()).toMatchObject({ status: "ok", new_rev: 2 });
});

describe("task.transition (проверка 3 и §0a.7 №5–№6)", () => {
  const go = (id: string, to: string, actor = OWNER, extra: Record<string, unknown> = {}) =>
    k.execute("task.transition", { scope: { task: id }, payload: { to, ...extra }, actor });

  it("work→review допускается автору; переходом в accepted не ходят ни автор, ни ревьюер; task.accept автору закрыт", () => {
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-dev", "running");
    bind();
    const dev = agent("dev");
    expect(go("t1", "review", dev).status).toBe("ok");
    const r = go("t1", "accepted", dev);
    expect([r.status, code(r)]).toEqual(["rejected", CLOSED]);
    expect(phase("t1")).toBe("review");
    expect(go("t1", "accepted", agent("rev")).error?.code).toBe(CLOSED);
    expect(takeIn(dev)).toMatchObject(denied("separation_violation"));
    expect(phase("t1")).toBe("review");
  });
  it("переход владельца A2 в accepted закрыт; агент A1 claimed — закрытый набор (guard) на обоих входах", () => {
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-dev", "running");
    bind();
    go("t1", "review", agent("dev"));
    expect(go("t1", "accepted", agent("x", "A1claimed"))).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "claimed_closed_set" } } });
    expect(go("t1", "accepted").error?.code).toBe(CLOSED);
    expect(takeIn(agent("x", "A1claimed"))).toMatchObject(denied("claimed_closed_set"));
    expect(takeIn(OWNER)).toMatchObject(NO_QUALITY);
  });
  it("запрещённые пары: ready→review, accepted→work, work→work", () => {
    k.seedTask("t1", { phase: "ready" });
    expect(code(go("t1", "review"))).toBe("transition_denied");
    k.seedTask("t2", { phase: "accepted" });
    expect(code(go("t2", "work"))).toBe("transition_denied");
    k.seedTask("t3", { phase: "work" });
    expect(code(go("t3", "work"))).toBe("transition_denied");
    expect([phase("t1"), phase("t2"), phase("t3")]).toEqual(["ready", "accepted", "work"]);
  });
  it("§0a.1: inbox→analysis и ready→analysis — обычные переходы без change_request (T558-03)", () => {
    k.seedTask("t1", { phase: "inbox" });
    k.seedTask("t2", { phase: "ready" });
    expect(go("t1", "analysis").status).toBe("ok");
    expect(go("t2", "analysis").status).toBe("ok");
    expect([phase("t1"), phase("t2")]).toEqual(["analysis", "analysis"]);
  });
  it("§0a.7 №5: work→analysis и review→analysis — только после применённого change_request той же кампании", () => {
    k.seedTask("t1", { phase: "work" });
    k.seedTask("t2", { phase: "review" });
    const cr = (id: string, campaign: string, state: string) =>
      k.st.port.run("INSERT INTO change_request (id, campaign_id, kind, state, created_at, updated_at, created_by) VALUES (?, ?, 'directive', ?, 1, 1, 'seed')", [id, campaign, state]);
    k.seedCampaign("c9");
    cr("cr-ok", "c1", "applied");
    cr("cr-new", "c1", "received");
    cr("cr-alien", "c9", "applied");
    expect(code(go("t1", "analysis"))).toBe("change_request_required");
    expect(code(go("t1", "analysis", OWNER, { change_request_id: "cr-new" }))).toBe("change_request_required");
    expect(code(go("t1", "analysis", OWNER, { change_request_id: "cr-alien" }))).toBe("change_request_required");
    expect(code(go("t1", "analysis", OWNER, { change_request_id: "nope" }))).toBe("change_request_required");
    expect(phase("t1")).toBe("work");
    expect(go("t1", "analysis", OWNER, { change_request_id: "cr-ok" }).status).toBe("ok");
    expect(go("t2", "analysis", OWNER, { change_request_id: "cr-ok" }).status).toBe("ok");
    expect([phase("t1"), phase("t2")]).toEqual(["analysis", "analysis"]);
  });
  it("§0a.7 №6: review→work создаёт новую попытку; прежняя сохранена для fencing; цикла зависимостей нет", () => {
    k.seedTask("t1", { phase: "review" });
    k.seedAttempt("t1", "att-old", "finished", { fenceAttempt: 3 });
    expect(go("t1", "work").status).toBe("ok");
    const rows = k.rows<{ id: string }>("SELECT id, attempt_no, execution_state, fence_epoch, fence_attempt, assignment_id, node_id FROM execution_attempt ORDER BY attempt_no");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: "att-old", attempt_no: 1, execution_state: "finished", fence_attempt: 3 });
    expect(rows[1]).toMatchObject({ attempt_no: 2, execution_state: "queued", fence_epoch: 4, fence_attempt: 4, assignment_id: "as-t1", node_id: "node-2" });
    expect(k.row("SELECT phase, current_attempt_id FROM task WHERE id = 't1'")).toEqual({ phase: "work", current_attempt_id: rows[1]?.id });
    expect(payloadOf("task.transition")).toMatchObject({ from: "review", to: "work", previous_attempt_id: "att-old", new_attempt_id: rows[1]?.id });
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM task_dependency")?.n).toBe(0);
  });
  it("review→work при незавершённой прежней попытке — отказ, фаза и попытки не изменены", () => {
    k.seedTask("t1", { phase: "review" });
    k.seedAttempt("t1", "att-old", "running");
    const r = go("t1", "work");
    expect([r.status, code(r), r.error?.params.state]).toEqual(["rejected", "attempt_still_open", "running"]);
    expect(phase("t1")).toBe("review");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM execution_attempt")?.n).toBe(1);
  });
  it("review→work без прежней попытки, но с назначением: создаётся первая попытка нового этапа (T596-05)", () => {
    k.seedTask("t1", { phase: "review" });
    k.execute("task.assign", { scope: { task: "t1" }, payload: { profile_revision_id: "rev-1", assignee_node_id: "node-2" } });
    const as = k.row<{ id: string }>("SELECT id FROM assignment") as { id: string };
    expect(go("t1", "work").status).toBe("ok");
    const rows = k.rows<{ id: string }>("SELECT id, attempt_no, execution_state, fence_epoch, fence_attempt, assignment_id, node_id FROM execution_attempt");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ attempt_no: 1, execution_state: "queued", fence_epoch: 0, fence_attempt: 1, assignment_id: as.id, node_id: "node-2" });
    expect(k.row("SELECT phase, current_attempt_id FROM task WHERE id = 't1'")).toEqual({ phase: "work", current_attempt_id: rows[0]?.id });
    expect(payloadOf("task.transition")).toMatchObject({ previous_attempt_id: null, new_attempt_id: rows[0]?.id });
  });
  describe("P3D-11: возврат закрепляет исполнителя за новой попыткой", () => {
    type Pin = NonNullable<KitOptions["executorPin"]>;
    const returning = (executorPin: Pin | null) => {
      k.close();
      k = createOpsKit({ executorPin });
      k.seedCampaign("c1");
      k.seedTask("t1", { phase: "review" });
      k.seedAttempt("t1", "att-old", "finished", { fenceAttempt: 3 });
      return go("t1", "work");
    };
    const unchanged = () => expect([phase("t1"), k.row<{ n: number }>("SELECT COUNT(*) AS n FROM execution_attempt")?.n]).toEqual(["review", 1]);

    it("порт получает идентификаторы созданной попытки в транзакции команды", () => {
      const seen: unknown[] = [];
      const result = returning((tx, stamp, link) => {
        seen.push({ link, actor: stamp.actor.id, stored: tx.get("SELECT execution_state FROM execution_attempt WHERE id = ?", [link.attemptId]) });
        return undefined;
      });
      expect(result.status).toBe("ok");
      const created = k.row<{ id: string }>("SELECT id FROM execution_attempt WHERE attempt_no = 2")!.id;
      expect(seen).toEqual([{ link: { taskId: "t1", assignmentId: "as-t1", attemptId: created }, actor: "owner", stored: { execution_state: "queued" } }]);
    });

    it("порт не подан → executor_unresolved, фаза и попытки не изменены", () => {
      const result = returning(null);
      expect([result.status, code(result), result.error?.params]).toEqual(["rejected", "executor_unresolved", {}]);
      unchanged();
    });

    it("исполнителя установить не по чему → executor_unresolved с причиной, фаза и попытки не изменены", () => {
      const result = returning(() => ({ reason: "profile_archived" }));
      expect([result.status, code(result), result.error?.params]).toEqual(["rejected", "executor_unresolved", { reason: "profile_archived" }]);
      unchanged();
    });
  });
  it("review→work без попытки и без назначения — отказ, фаза и попытки не изменены", () => {
    k.seedTask("t1", { phase: "review" });
    const r = go("t1", "work");
    expect([r.status, code(r)]).toEqual(["rejected", "attempt_not_creatable"]);
    expect(phase("t1")).toBe("review");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM execution_attempt")?.n).toBe(0);
  });
  it("cancelled, archived и work→ready идут не через transition", () => {
    k.seedTask("t1", { phase: "work" });
    for (const to of ["cancelled", "archived", "ready"]) expect(code(go("t1", to)), to).toBe("transition_not_available");
    k.seedTask("t2", { phase: "accepted" });
    expect(code(go("t2", "archived"))).toBe("transition_not_available");
  });
  it("значение вне словаря фаз — invalid_payload", () => {
    k.seedTask("t1");
    expect(code(go("t1", "done"))).toBe("invalid_payload");
  });
  it("A0 через CLI не меняет фазу: право на изменение задачи — от A1", () => {
    k.seedTask("t1", { phase: "ready" });
    expect(go("t1", "work", ANON)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "assurance_too_low" } } });
  });
});

describe("task.assign", () => {
  const assign = (id = "t1", actor = OWNER, over: Record<string, unknown> = {}) =>
    k.execute("task.assign", { scope: { task: id }, payload: { profile_revision_id: "rev-1", assignee_node_id: "node-2", ...over }, actor });
  beforeEach(() => k.seedTask("t1"));

  it("создаёт назначение offered и связывает его с задачей", () => {
    const r = assign();
    expect(r.status).toBe("ok");
    expect(r.entity_refs.map((e) => [e.type, e.rev])).toEqual([["task", 2], ["assignment", 1]]);
    const a = k.row<{ id: string }>("SELECT id FROM assignment WHERE task_id = 't1'") as { id: string };
    expect(k.row("SELECT current_assignment_id FROM task WHERE id = 't1'")).toEqual({ current_assignment_id: a.id });
    expect(k.row("SELECT state, assignee_node_id, profile_revision_id, side_effecting, retry_on_absence FROM assignment")).toEqual({
      state: "offered", assignee_node_id: "node-2", profile_revision_id: "rev-1", side_effecting: 0, retry_on_absence: 0,
    });
  });
  it("второе назначение — task_has_owner, одно живое назначение", () => {
    assign();
    expect(code(assign())).toBe("task_has_owner");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM assignment")?.n).toBe(1);
  });
  it("завершённое назначение не мешает новому", () => {
    assign();
    k.st.port.run("UPDATE assignment SET state = 'withdrawn'");
    expect(assign().status).toBe("ok");
  });
  describe("переназначение на опубликованную ревизию (T1572)", () => {
    const revision = (id: string, profile: string, state = "published") => k.st.port.run(
      "INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, body_json, created_at, updated_at, created_by) VALUES (?, ?, (SELECT COUNT(*) + 1 FROM agent_profile_revision WHERE profile_id = ?), ?, ?, '{}', 1, 1, 'seed')",
      [id, profile, profile, state, "a".repeat(64)],
    );
    const publish = (id: string, profile = "prof-a") => {
      k.st.port.run(
        "INSERT OR IGNORE INTO agent_profile (id, name, slug, department, kind, archived, created_at, updated_at, created_by) VALUES (?, ?, ?, 'mechanicus', 'specialist', 0, 1, 1, 'seed')",
        [profile, profile, profile],
      );
      revision(id, profile);
      k.st.port.run("UPDATE agent_profile SET current_published_rev = ? WHERE id = ?", [id, profile]);
    };
    const attempt = (state: string) => k.st.port.run(
      "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('att-1', 't1', (SELECT current_assignment_id FROM task WHERE id = 't1'), 1, 'node-2', 0, 1, ?, 1, 1, 'seed')",
      [state],
    );
    const live = () => k.st.port.all("SELECT profile_revision_id AS revision, state FROM assignment WHERE task_id = 't1' ORDER BY rowid");
    const again = (over: Record<string, unknown> = {}, extra: { actor?: typeof OWNER; expected_rev?: number; command_id?: string } = {}) => k.execute("task.assign", {
      scope: { task: "t1" }, payload: { profile_revision_id: "pr-2", assignee_node_id: "node-2", ...over }, actor: OWNER, expected_rev: 2, ...extra,
    });
    beforeEach(() => {
      publish("pr-1");
      assign("t1", OWNER, { profile_revision_id: "pr-1" });
      publish("pr-2");
    });

    it("прежнее назначение снимается, новое — offered на новой ревизии; ревизия задачи растёт", () => {
      const r = again();
      expect(r.status).toBe("ok");
      expect(r.entity_refs.map((e) => [e.type, e.rev])).toEqual([["task", 3], ["assignment", 1]]);
      expect(live()).toEqual([{ revision: "pr-1", state: "superseded" }, { revision: "pr-2", state: "offered" }]);
      expect(k.row("SELECT a.profile_revision_id AS revision FROM task t JOIN assignment a ON a.id = t.current_assignment_id WHERE t.id = 't1'")).toEqual({ revision: "pr-2" });
      expect(payloadOf("task.assign")).toMatchObject({ profile_revision_id: "pr-2", superseded_assignment_id: expect.any(String) });
    });
    it("можно взять и другого агента — его текущую опубликованную ревизию", () => {
      publish("pr-b", "prof-b");
      expect(again({ profile_revision_id: "pr-b" }).status).toBe("ok");
      expect(live()).toEqual([{ revision: "pr-1", state: "superseded" }, { revision: "pr-b", state: "offered" }]);
    });
    it.each(["queued", "running", "stopped", "failed_infra", "failed_agent", "finished"])("была попытка (%s) — прежний отказ task_has_owner", (state) => {
      attempt(state);
      expect(code(again())).toBe("task_has_owner");
      expect(live()).toEqual([{ revision: "pr-1", state: "offered" }]);
    });
    it("ревизия не текущая опубликованная или профиль в архиве — task_has_owner", () => {
      expect(code(again({ profile_revision_id: "pr-1" }))).toBe("task_has_owner");
      revision("pr-3", "prof-a", "draft");
      expect(code(again({ profile_revision_id: "pr-3" }))).toBe("task_has_owner");
      k.st.port.run("UPDATE agent_profile SET archived = 1");
      expect(code(again())).toBe("task_has_owner");
      expect(live()).toEqual([{ revision: "pr-1", state: "offered" }]);
    });
    it("агент себя не переназначает: только владелец", () => {
      expect(code(again({}, { actor: agent("x") }))).toBe("task_has_owner");
      expect(live()).toEqual([{ revision: "pr-1", state: "offered" }]);
    });
    it("устаревшая ревизия задачи — отказ без записей; повтор по command_id не назначает второй раз", () => {
      expect(code(again({}, { expected_rev: 1 }))).toBe("rev_conflict");
      expect(live()).toEqual([{ revision: "pr-1", state: "offered" }]);
      const first = again({}, { command_id: "01930000-0000-7000-8000-000000001572" });
      const second = again({}, { command_id: "01930000-0000-7000-8000-000000001572" });
      expect([first.status, second.status]).toEqual(["ok", "ok"]);
      expect(second.entity_refs).toEqual(first.entity_refs);
      expect(live()).toEqual([{ revision: "pr-1", state: "superseded" }, { revision: "pr-2", state: "offered" }]);
    });
  });
  it("отказы: тело, закрытая задача, приостановленная кампания", () => {
    expect(code(k.execute("task.assign", { scope: { task: "t1" }, payload: { assignee_node_id: "n" } }))).toBe("invalid_payload");
    k.seedTask("t2", { phase: "archived" });
    expect(code(assign("t2"))).toBe("task_closed");
    k.st.port.run("UPDATE campaign SET state = 'paused'");
    expect(code(assign())).toBe("campaign_paused");
  });
  it("узел назначения не выходит за область: scope.node против тела (T558-06)", () => {
    expect(code(k.execute("task.assign", { scope: { task: "t1", node: "node-3" }, payload: { profile_revision_id: "r", assignee_node_id: "node-2" } }))).toBe("scope_mismatch");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM assignment")?.n).toBe(0);
    expect(k.execute("task.assign", { scope: { task: "t1", node: "node-2" }, payload: { profile_revision_id: "r", assignee_node_id: "node-2" } }).status).toBe("ok");
  });
  it("A1 claimed не назначает: закрытый набор (guard)", () => {
    expect(assign("t1", agent("x", "A1claimed"))).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "claimed_closed_set" } } });
  });
});

describe("task.cancel", () => {
  it("(6) ставит request_stop в outbox с классом idempotent; результат — accepted_pending", () => {
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-1", "running");
    k.st.port.run("UPDATE task SET current_assignment_id=NULL WHERE id='t1'");
    const r = k.execute("task.cancel", { scope: { task: "t1" } });
    expect(r.status).toBe("accepted_pending");
    expect(phase("t1")).toBe("cancelled");
    const out = k.rows<{ kind: string; effect_class: string; payload_json: string; dedupe_key: string; state: string }>("SELECT kind, effect_class, payload_json, dedupe_key, state FROM outbox");
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "request_stop", effect_class: "idempotent", dedupe_key: "request_stop:t1", state: "pending" });
    expect(JSON.parse((out[0] as { payload_json: string }).payload_json)).toEqual({ task_id: "t1", attempt_id: "att-1", assignment_id: null });
  });
  it("принятую, закрытую и отменённую задачу не отменить; намерения нет", () => {
    k.seedTask("t1", { phase: "accepted" });
    k.seedTask("t2", { phase: "cancelled" });
    for (const id of ["t1", "t2"]) expect(code(k.execute("task.cancel", { scope: { task: id } })), id).toBe("transition_denied");
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")?.n).toBe(0);
  });
});

describe("task.archive", () => {
  it("accepted→archived: фаза archived, намерений нет; archived не успех", () => {
    k.seedTask("t1", { phase: "accepted" });
    expect(k.execute("task.archive", { scope: { task: "t1" } }).status).toBe("ok");
    expect(phase("t1")).toBe("archived");
    expect(isSuccess("archived")).toBe(false);
    expect(isSuccess("cancelled")).toBe(false);
    expect(isSuccess("accepted")).toBe(true);
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")?.n).toBe(0);
  });
  it("негативная: архив задачи на ревью отклонён и фазу в accepted не переводит", () => {
    k.seedTask("t1", { phase: "review" });
    const r = k.execute("task.archive", { scope: { task: "t1" } });
    expect([r.status, code(r)]).toEqual(["rejected", "transition_denied"]);
    expect(phase("t1")).toBe("review");
  });
});

describe("приёмка переходом закрыта; task.accept — под acceptance.record (T558-01, P7-06b)", () => {
  beforeEach(() => {
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-dev", "running");
    bind();
  });
  const withProfile = (profile: NonNullable<KitOptions["profile"]>) => {
    k.close();
    k = createOpsKit({ profile });
    k.seedCampaign("c1");
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-dev", "running");
    bind();
  };
  const narrow = { allow: [{ action: "task.update" as const }, { action: "task.view" as const }] };
  const open = { allow: "all" as const };
  const layers = (role: typeof narrow | typeof open) => ({ organization: open, project: open, role, task: open, platform: open });
  const accept = (actor: Parameters<typeof k.execute>[1]["actor"]) => k.execute("task.transition", { scope: { task: "t1" }, payload: { to: "accepted" }, actor });
  const toReview = (actor = agent("dev")) => k.execute("task.transition", { scope: { task: "t1" }, payload: { to: "review" }, actor });

  it("субъект с task.update, но без acceptance.record, задачу принять не может", () => {
    withProfile((a) => ({ layers: layers(a.id === "rev" ? narrow : open), invariantClass: "ordinary", profileId: `prof-${a.id}` }));
    toReview();
    const r = accept(agent("rev"));
    expect(r).toMatchObject({ status: "rejected", error: { code: CLOSED, retryable: false } });
    expect(takeIn(agent("rev"))).toMatchObject(denied("not_granted"));
    expect(phase("t1")).toBe("review");
  });
  it("агент через инструмент без профиля не принимает: фактов о профиле нет", () => {
    withProfile((a) => ({ layers: OPEN, invariantClass: "ordinary", ...(a.id === "rev" ? {} : { profileId: `prof-${a.id}` }) }));
    toReview();
    expect(accept(agent("rev"))).toMatchObject({ status: "rejected", error: { code: CLOSED } });
    expect(takeIn(agent("rev"))).toMatchObject(denied("snapshot_unavailable", true));
    expect(phase("t1")).toBe("review");
  });
  it("тот же профиль под другим субъектом и другой попыткой — не независимая приёмка", () => {
    withProfile((a) => ({ layers: OPEN, invariantClass: "ordinary", profileId: a.id.startsWith("dev") ? "prof-shared" : `prof-${a.id}` }));
    toReview(agent("dev"));
    expect(code(accept(agent("dev2")))).toBe(CLOSED);
    expect(takeIn(agent("dev2"))).toMatchObject(denied("separation_violation"));
    expect(phase("t1")).toBe("review");
    expect(accept(agent("rev")).error?.code).toBe(CLOSED);
  });
  it("тот же субъект с новой попыткой — автор, а не приёмщик", () => {
    toReview(agent("dev"));
    // Прежняя попытка завершается после передачи на ревью: две идущие попытки одного треда — конфликт оснований.
    k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'att-dev'");
    expect(code(accept({ ...agent("dev"), attempt_id: "att-new" }))).toBe(CLOSED);
    expect(takeIn({ ...agent("dev"), attempt_id: "att-new" })).toMatchObject(denied("separation_violation"));
  });
  it("переход владельца в accepted закрыт; task.accept без подтверждённого OwnerProof не проходит", () => {
    toReview();
    expect(accept(OWNER).error?.code).toBe(CLOSED);
    expect(takeIn(OWNER)).toMatchObject(NO_QUALITY);
    k.close();
    k = createOpsKit();
    k.seedCampaign("c1");
    k.seedTask("t1", { phase: "review" });
    expect(code(accept({ ...OWNER, assurance: "A0" }))).toBe("permission_denied");
    expect(code(takeIn({ ...OWNER, assurance: "A0" }))).toBe("permission_denied");
    expect(phase("t1")).toBe("review");
  });
});

describe("независимость приёмки: исполнитель и координатор (T596-01, T595-03)", () => {
  /** Задачу передаёт координатор: его попытка становится текущей после действий исполнителя. */
  const toReview = (actor = agent("coord")) => {
    k.seedAttempt("t1", "att-coord", "running", { no: 2 });
    bind("att-coord", "coord");
    return k.execute("task.transition", { scope: { task: "t1" }, payload: { to: "review" }, actor });
  };
  /** Исполнитель после передачи действует от попытки своей служебной задачи; идентификатор тот же. */
  const devLater = { ...agent("dev"), attempt_id: "att-dev-own" };
  const accept = (actor: Parameters<typeof k.execute>[1]["actor"], command_id?: string) =>
    k.execute("task.transition", { scope: { task: "t1" }, payload: { to: "accepted" }, actor, ...(command_id === undefined ? {} : { command_id }) });
  const reportBy = (actor = { ...agent("dev", "A1claimed"), id_permanent: true }) => k.execute("result.report", { scope: { task: "t1" }, payload: { result: "pass" }, actor });
  beforeEach(() => {
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-dev", "running");
    bind();
  });

  it("исполнитель, приславший отчёт, не принимает свою работу, даже если на ревью её передал координатор", () => {
    expect(reportBy().status).toBe("ok");
    expect(toReview().status).toBe("ok");
    const r = accept(devLater);
    expect([r.status, code(r)]).toEqual(["rejected", CLOSED]);
    expect(takeIn(devLater)).toMatchObject(denied("separation_violation"));
    expect(phase("t1")).toBe("review");
    expect(accept(agent("qa")).error?.code).toBe(CLOSED);
    expect(takeIn(agent("qa"))).toMatchObject(NO_QUALITY);
    expect(phase("t1")).toBe("review");
  });
  it("исполнитель попытки задачи не принимает её и без отчёта", () => {
    toReview();
    expect(code(accept(devLater))).toBe(CLOSED);
    expect(takeIn(devLater)).toMatchObject(denied("separation_violation"));
  });
  it("профиль назначения, под которым шла работа, не принимает её другим субъектом и другой попыткой", () => {
    k.close();
    k = createOpsKit({ profile: (a) => ({ layers: OPEN, invariantClass: "ordinary", profileId: a.id === "twin" ? "prof-exec" : `prof-${a.id}` }) });
    k.seedCampaign("c1");
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-dev", "finished");
    bind();
    toReview();
    expect(code(accept(agent("twin")))).toBe(CLOSED);
    expect(takeIn(agent("twin"))).toMatchObject(denied("separation_violation"));
    expect(accept(agent("qa")).error?.code).toBe(CLOSED);
  });
  it("у агента нет фактов об авторе (результат не от этой операции) — приёмка отказана как временная, владельцу также отказано", () => {
    k.seedTask("t2", { phase: "review" });
    const r = k.execute("task.transition", { scope: { task: "t2" }, payload: { to: "accepted" }, actor: agent("qa") });
    expect(r).toMatchObject({ status: "rejected", error: { code: CLOSED, retryable: false } });
    expect(k.execute("task.transition", { scope: { task: "t2" }, payload: { to: "accepted" }, actor: OWNER }).error?.code).toBe(CLOSED);
    expect(takeIn(agent("qa"), "t2")).toMatchObject(denied("snapshot_unavailable", true));
    expect(takeIn(OWNER, "t2")).toMatchObject(denied("snapshot_unavailable", true));
  });
  it("в журнале нет приёмки", () => {
    toReview();
    accept(agent("qa"));
    const ev = JSON.parse((k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'task.transition' ORDER BY seq DESC") as { payload_json: string }).payload_json);
    expect(ev.acceptance).toBeUndefined();
  });
});

describe("временный отказ приёмки не хранится как исход (T596-06)", () => {
  it("та же команда после восстановления профиля исполняется заново", () => {
    let missing = true;
    k.close();
    k = createOpsKit({ profile: (a) => ({ layers: OPEN, invariantClass: "ordinary", ...(a.id === "qa" && missing ? {} : { profileId: `prof-${a.id}` }) }) });
    k.seedCampaign("c1");
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-dev", "running");
    bind();
    k.execute("task.transition", { scope: { task: "t1" }, payload: { to: "review" }, actor: agent("dev") });
    const id = "01930000-0000-7000-8000-0000000000aa";
    const send = () => takeIn(agent("qa"), "t1", id);
    expect(send()).toMatchObject(denied("snapshot_unavailable", true));
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM command_log WHERE command_id = ?", [id])?.n).toBe(0);
    missing = false;
    expect(send()).toMatchObject(NO_QUALITY);
    expect(phase("t1")).toBe("review");
  });
  it("приёмка без источника качества не оставляет исхода", () => {
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-dev", "running");
    bind();
    k.execute("task.transition", { scope: { task: "t1" }, payload: { to: "review" }, actor: agent("dev") });
    const id = "01930000-0000-7000-8000-0000000000bb";
    const send = () => takeIn(OWNER, "t1", id);
    expect(send()).toMatchObject(NO_QUALITY);
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM command_log WHERE command_id = ?", [id])?.n).toBe(0);
  });
});

describe("область выданного разрешения применима к каждой сущности (T596-02)", () => {
  const lim = (role: unknown) => (a: { id: string }) => ({ layers: { ...OPEN, role: a.id === "lim" ? (role as never) : { allow: "all" as const } }, invariantClass: "ordinary" as const, profileId: `prof-${a.id}` });
  const only = (action: string, scope: Record<string, string>) => ({ allow: [{ action, scope }] });
  const reopen = (role: unknown) => {
    k.close();
    k = createOpsKit({ profile: lim(role) });
    k.seedCampaign("c1");
    k.seedCampaign("c2", { project_id: "p2" });
  };
  it("разрешение task.create в области одной задачи не создаёт задач в другой кампании", () => {
    reopen(only("task.create", { task: "a" }));
    k.seedTask("a");
    const r = k.execute("task.create", { scope: { task: "a", campaign: "c2" }, payload: { title: "x" }, actor: agent("lim") });
    expect([r.status, code(r), r.error?.params]).toEqual(["rejected", "scope_mismatch", {}]);
    expect(k.row<{ n: number }>("SELECT COUNT(*) AS n FROM task")?.n).toBe(2);
  });
  it("разрешение campaign.finish в проекте не завершает кампанию без проекта", () => {
    reopen(only("campaign.finish", { project: "p1" }));
    k.seedCampaign("c9", { project_id: null });
    const r = k.execute("campaign.finish", { scope: { project: "p1", campaign: "c9" }, actor: agent("lim") });
    expect([r.status, code(r), r.error?.params]).toEqual(["rejected", "scope_mismatch", {}]);
    expect(k.row("SELECT state FROM campaign WHERE id = 'c9'")).toEqual({ state: "active" });
  });
  it("субъект с областью одной задачи не меняет другую задачу и кампанию", () => {
    reopen(only("task.update", { task: "a" }));
    k.seedTask("a");
    k.seedTask("b");
    k.seedTask("x", { campaign_id: "c2", project_id: "p2" });
    const upd = (scope: Record<string, string>) => k.execute("task.update", { scope, payload: { title: "Чужое" }, actor: agent("lim") });
    expect(upd({ task: "b" }).error?.params.reason).toBe("not_granted");
    expect(upd({ task: "a", campaign: "c2" }).error?.code).toBe("scope_mismatch");
    expect(code(k.execute("campaign.pause", { scope: { campaign: "c1" }, actor: agent("lim") }))).toBe("permission_denied");
    expect(upd({ task: "a" }).status).toBe("ok");
    expect(k.rows("SELECT id, title FROM task WHERE title = 'Чужое'")).toEqual([{ id: "a", title: "Чужое" }]);
  });
  it("ключ области, не относящийся к сущности операции (узел у не-назначения), отвергается", () => {
    k.seedTask("a");
    expect(k.execute("task.update", { scope: { task: "a", node: "node-2" }, payload: { title: "x" } }).error?.code).toBe("scope_mismatch");
    expect(k.execute("view.filter", { scope: { project: "p1", node: "node-2" }, actor: ANON }).error?.code).toBe("scope_mismatch");
  });
});

describe("D122 — проверка всех целей до раскрытия сведений", () => {
  function restricted(scope: { task: string } | { project: string }) {
    k.close();
    k = createOpsKit({ profile: () => ({
      invariantClass: "ordinary", layers: { ...OPEN, role: { allow: [{ action: "task.create", scope }] } },
    }) });
    k.seedCampaign("c1");
    k.seedCampaign("other", { project_id: "p2" });
    k.seedCampaign("done", { project_id: "p2", state: "completed" });
    k.seedTask("alpha");
  }

  it.each(["other", "done", "missing"])("T638-02 — право только на alpha, кампания %s", (campaign) => {
    restricted({ task: "alpha" });
    const r = k.execute("task.create", { scope: { task: "alpha", campaign }, payload: { title: "x" }, actor: agent("lim") });
    expect(r).toMatchObject({ status: "rejected", entity_refs: [], error: { code: "scope_mismatch" } });
    expect(r.error?.params).toEqual({});
    expect(k.rows("SELECT id FROM task")).toEqual([{ id: "alpha" }, { id: "seat-att-lim" }]);
  });

  it.each(["other", "done", "missing"])("T638-02 — право только на p1, кампания %s", (campaign) => {
    restricted({ project: "p1" });
    const r = k.execute("task.create", { scope: { project: "p1", campaign }, payload: { title: "x" }, actor: agent("lim") });
    expect(r.error?.code).toBe("scope_mismatch");
    expect(r.error?.params).toEqual({});
  });

  it.each(["beta", "missing"])("T638-02 — общая кампания, недоступный родитель %s", (parent_id) => {
    restricted({ project: "p1" });
    k.seedCampaign("common", { project_id: null });
    k.seedTask("beta", { campaign_id: "common", project_id: "p2" });
    const input = { scope: { campaign: "common", project: "p1" }, actor: agent("lim") };
    const r = k.execute("task.create", { ...input, payload: { title: "x", project_id: "p1", parent_id } });
    expect(r.error?.code).toBe("scope_mismatch");
    expect(r.error?.params).toEqual({});
    expect(k.rows("SELECT id FROM task WHERE parent_id IS NOT NULL")).toEqual([]);
    k.seedTask("local", { campaign_id: "common" });
    expect(k.execute("task.create", { ...input, payload: { title: "x", project_id: "p1", parent_id: "local" } }).status).toBe("ok");
  });
});

describe("T638-04 — возврат из review", () => {
  it("отказ закрепления специалиста откатывает назначение, попытку, маркер и круг", () => {
    k.seedTask("alpha", { phase: "review" });
    k.seedAttempt("alpha", "a", "finished");
    k.st.port.run(`INSERT INTO pipeline_card (task_id, campaign_id, stage_key, kind, round, returns, created_at, updated_at, created_by)
      VALUES ('alpha', 'c1', 'build', 'work', 2, 1, 1, 1, 'test')`);
    const actor = { kind: "automation", id: "pipeline", via: "scheduler", assurance: "internal" } as const;
    const envelope = {
      actor, name: "review.reject", command_id: "test-command", correlation_id: "test-correlation",
      scope: { campaign: "c1", task: "alpha" }, issued_at: 1, expected_rev: 1,
      payload: { pipeline_return: { round: 2, cause: { reason: "verdict" }, specialist: {
        previous_attempt: "a", previous_assignment: "as-alpha",
        packet: { schema: 1, cause: "verdict", head: "a".repeat(40), base: "b".repeat(40), runHead: "c".repeat(40), facts: "Не прошёл пустой случай" },
      } } },
    };
    const seen: unknown[] = [];
    let id = 0;
    const handler = reviewReject({
      freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, specialistProfile: () => "rev-specialist",
      executorPin: (tx, _stamp, link) => {
        seen.push(tx.get("SELECT profile_revision_id FROM assignment WHERE id = ?", [link.assignmentId]));
        return { reason: "profile_archived" };
      },
    });
    expect(() => k.uow.run((tx) => {
      const target: TargetContext = {
        tx, envelope, actor, now: 1, attemptId: undefined, newId: () => `test-${++id}`, checkRev: (rev) => expect(rev).toBe(1),
        allowsTarget: ({ task, campaign, project }) => task === "alpha" && campaign === "c1" && project === "p1",
      };
      return handler(target);
    })).toThrow(expect.objectContaining({ body: expect.objectContaining({
      code: "executor_unresolved", params: { reason: "profile_archived" },
    }) }));
    expect(seen).toEqual([{ profile_revision_id: "rev-specialist" }]);
    expect(k.rows("SELECT id, state FROM assignment WHERE task_id = 'alpha'")).toEqual([{ id: "as-alpha", state: "active" }]);
    expect(k.rows("SELECT id FROM execution_attempt WHERE task_id = 'alpha'")).toEqual([{ id: "a" }]);
    expect(k.rows("SELECT key FROM meta WHERE key LIKE 'specialist:%'")).toEqual([]);
    expect(k.row("SELECT round, returns FROM pipeline_card WHERE task_id = 'alpha'")).toEqual({ round: 2, returns: 1 });
  });

  it.each(["missing", "as-beta", "as-alpha"])("несогласованное назначение %s даже при прежней попытке", (id) => {
    k.seedTask("alpha", { phase: "review" });
    k.seedTask("beta");
    k.seedAttempt("beta", "b", "finished");
    k.seedAttempt("alpha", "a", "finished", { fenceAttempt: 7 });
    k.st.port.run("UPDATE assignment SET state='withdrawn' WHERE id='as-alpha'");
    k.st.port.run("UPDATE task SET current_assignment_id=? WHERE id='alpha'", [id]);
    const r = k.execute("task.transition", { scope: { task: "alpha" }, payload: { to: "work" } });
    expect(r.error?.code).toBe("attempt_not_creatable");
    expect(k.row("SELECT phase, rev, current_assignment_id, current_attempt_id FROM task WHERE id='alpha'"))
      .toEqual({ phase: "review", rev: 1, current_assignment_id: id, current_attempt_id: "a" });
    expect(k.rows("SELECT id FROM execution_attempt WHERE task_id='alpha'")).toEqual([{ id: "a" }]);
  });

  it("действующее назначение другой задачи без прежней попытки", () => {
    k.seedTask("alpha", { phase: "review" });
    k.seedTask("beta");
    k.seedAttempt("beta", "b", "finished");
    k.st.port.run("UPDATE task SET current_assignment_id='as-beta' WHERE id='alpha'");
    expect(code(k.execute("task.transition", { scope: { task: "alpha" }, payload: { to: "work" } }))).toBe("attempt_not_creatable");
    expect(k.rows("SELECT id FROM execution_attempt WHERE task_id='alpha'")).toEqual([]);
  });

  it("предыдущая попытка с fence 7 без текущего назначения", () => {
    k.seedTask("alpha", { phase: "review" });
    k.seedAttempt("alpha", "a", "finished", { fenceAttempt: 7 });
    k.st.port.run("UPDATE task SET current_assignment_id=NULL WHERE id='alpha'");
    expect(k.execute("task.transition", { scope: { task: "alpha" }, payload: { to: "work" } }).status).toBe("ok");
    expect(k.row("SELECT execution_state, fence_attempt FROM execution_attempt WHERE attempt_no=2")).toEqual({ execution_state: "queued", fence_attempt: 8 });
  });
});

describe("T638-02 — все операции в области p1", () => {
  beforeEach(() => {
    k.close();
    k = createOpsKit({ profile: () => ({ invariantClass: "ordinary", layers: { ...OPEN, role: { allow: ([
      "task.create", "task.update", "task.cancel", "task.archive", "task.assign", "task.pause", "campaign.pause", "campaign.finish",
      "task.view", "history.view", "context.request", "result.report",
    ] as const).map((action) => ({ action, scope: { project: "p1" } })) } } }) });
    k.seedCampaign("foreign", { project_id: "p2" });
    k.seedTask("beta", { campaign_id: "foreign", project_id: "p2" });
    k.seedTask("broken", { campaign_id: "foreign", project_id: "p1" });
    k.seedCampaign("common", { project_id: null });
    k.seedTask("child", { campaign_id: "common" });
    k.st.port.run("UPDATE task SET parent_id='beta' WHERE id='child'");
  });

  it.each([
    ["task.update", { title: "x" }], ["task.transition", { to: "analysis" }],
    ["task.assign", { profile_revision_id: "r", assignee_node_id: "n" }],
    ["task.pause", {}], ["task.cancel", {}], ["task.archive", {}],
    ["context.request", { missing: ["x"] }], ["result.report", { result: "pass" }],
  ] as const)("%s не раскрывает состояние и ревизию", (name, payload) => {
    for (const task of ["beta", "missing", "broken", "child"]) {
      const r = k.execute(name, { scope: { project: "p1", task }, payload, expected_rev: 9, actor: agent("lim") });
      expect(r).toMatchObject({ status: "rejected", entity_refs: [], error: { code: "scope_mismatch" } });
      expect(r.error?.params).toEqual({});
    }
  });

  function historyCounts() {
    return k.row<{ commands: number; events: number }>(
      "SELECT (SELECT COUNT(*) FROM command_log) AS commands, (SELECT COUNT(*) FROM event) AS events",
    )!;
  }

  it("view.history без ревизии не раскрывает состояние", () => {
    const s = '{"status":"rejected","entity_refs":[],"event_id":null,"error":{"code":"scope_mismatch","i18n_key":"error.scope_mismatch","params":{},"retryable":false}}';
    for (const task of ["beta", "missing", "broken", "child"]) {
      const before = historyCounts();
      const r = k.execute("view.history", { scope: { project: "p1", task }, actor: agent("lim") });
      const after = historyCounts();
      expect(JSON.stringify(r), task).toBe(s);
      expect([after.commands - before.commands, after.events - before.events], task).toEqual([1, 0]);
    }
  });

  it("view.history с expected_rev=9 даёт одинаковый V до выборки", () => {
    const v = '{"status":"rejected","entity_refs":[],"event_id":null,"error":{"code":"rev_unchecked","i18n_key":"error.rev_unchecked","params":{},"retryable":false}}';
    for (const task of ["beta", "missing", "broken", "child"]) {
      const before = historyCounts();
      const r = k.execute("view.history", { scope: { project: "p1", task }, actor: agent("lim"), expected_rev: 9 });
      const after = historyCounts();
      expect(JSON.stringify(r), task).toBe(v);
      expect([after.commands - before.commands, after.events - before.events], task).toEqual([0, 0]);
    }
  });

  it.each(["beta", "missing"])("история %s при нескольких ключах не раскрывает совпадение кампании", (task) => {
    const r = k.execute("view.history", { scope: { project: "p1", campaign: "foreign", task }, actor: agent("lim") });
    expect(r.error?.code).toBe("scope_mismatch");
    expect(r.error?.params).toEqual({});
  });

  it.each(["campaign.pause", "campaign.finish"])("%s не раскрывает наличие и ревизию", (name) => {
    for (const campaign of ["foreign", "missing"]) {
      const r = k.execute(name, { scope: { project: "p1", campaign }, expected_rev: 9, actor: agent("lim") });
      expect(r.error?.code).toBe("scope_mismatch");
      expect(r.error?.params).toEqual({});
    }
  });

  it.each([["view.filter", {}], ["view.search", { query: "Задача" }]] as const)("%s исключает несогласованную кампанию", (name, payload) => {
    const r = k.execute(name, { scope: { project: "p1" }, payload, actor: agent("lim") });
    expect(r).toMatchObject({ status: "ok", entity_refs: [] });
  });
});

describe("проба T1258: исполнитель не принимает свою работу под производным идентификатором (D376)", () => {
  let serial = 0;
  const next = () => "01930000-0000-7000-8005-" + String(++serial).padStart(12, "0");

  const QUALITY = { acceptanceQuality: () => ({ review_complete: true, evidence_complete: true }), recordAcceptance: () => ({}) };
  const AREA_X = { task: "x", project: "p1", campaign: "c1" };
  const revOfX = () => k.row<{ rev: number }>("SELECT rev FROM task WHERE id = 'x'")!.rev;

  /** Настоящие guard, загрузчик авторов и приёмка; профиль субъекта назван по его попытке. */
  function composed() {
    const loadSnapshot = createSnapshotLoader({
      controllerNodeId: "node-1",
      profileLayers: ({ actor }) => ({ layers: OPEN, invariantClass: "ordinary", profileId: `prof-${actor.attempt_id ?? actor.id}` }),
    });
    const guard = createPermissionGuard({ loadSnapshot, ownerConfigured: () => true, ownerProofEnabled: true }).forExecute;
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED,
      authorize: authorizeWithGuard(guard), ...QUALITY,
      profileIdOf: (ctx) => `prof-${ctx.actor.attempt_id}`,
    }));
    const deps = { uow: k.uow, registry, guard, originNodeId: "node-1", now: () => 10_000, newId: next, reportPersistFailure: () => undefined };
    return { registry, guard, app: k.application(deps) };
  }

  const executorActor = (id: string, attempt: string, id_permanent: boolean): CommandActor => ({
    kind: "agent", id, via: "tool", assurance: "A1attested", attempt_id: attempt, env_mode: "P", id_permanent,
    thread_ref: { nodeId: "node-1", localId: `th-${attempt}` },
  });

  /**
   * Обработчик `task.accept` без обёртки права на цель, с настоящей вложенной проверкой: для субъектов, чьё описание
   * обвязка свидетельством не выражает. Через `execute` эти отказы приходят раньше — от первичного допуска (часть 1).
   */
  function directAccept(guard: ReturnType<typeof composed>["guard"], actor: CommandActor): Result {
    let refused: Result | undefined;
    k.uow.run((tx) => {
      const envelope = { command_id: next(), name: "task.accept", scope: AREA_X, payload: shownPayload(k.st.port, "x"), expected_rev: revOfX(), issued_at: 1, correlation_id: "corr", actor };
      try {
        taskAccept({ authorize: authorizeWithGuard(guard), ...QUALITY } as never)({ tx, envelope, actor, now: 10_000, attemptId: actor.attempt_id, checkRev: () => undefined, newId: next, allowsTarget: () => true } as never);
      } catch (error) {
        refused = failed("rejected", (error as OperationError).body);
      }
    });
    if (refused === undefined) throw new Error("приёмка не отклонена");
    return refused;
  }

  /** Задача x на ревью: работу делал `exec-7` в попытке att-dev, связь записана; отправил на ревью координатор. */
  function reviewed() {
    k.seedTask("x", { phase: "work" });
    k.seedAttempt("x", "att-dev", "running", { assignment: "as-x" });
    k.st.port.run("INSERT INTO agent_profile_revision (id,profile_id,rev_no,state,content_hash,body_json,created_at,updated_at,created_by) VALUES ('rev-1','prof-exec',1,'published',?,'{}',1,1,'seed')", ["a".repeat(64)]);
    k.uow.run((tx) => recordExecutor(tx, {
      id: next(), originNodeId: "node-1", sourceTs: 1, receivedTs: 1, actor: { kind: "user", id: "dispatcher" }, correlationId: "corr",
    }, { task_id: "x", assignment_id: "as-x", attempt_id: "att-dev", actor_id: "exec-7" }));
    const { app, guard } = composed();
    const send = (actor: CommandActor | ChannelEvidence) => app.execute(
      { command_id: next(), name: "task.accept", scope: AREA_X, payload: shownPayload(k.st.port, "x"), expected_rev: revOfX(), issued_at: 1, correlation_id: "corr" }, actor);
    expect(app.execute(
      { command_id: next(), name: "task.transition", scope: { task: "x" }, payload: { to: "review" }, issued_at: 1, correlation_id: "corr" },
      executorActor("coord", "att-dev", true)).status).toBe("ok");
    // Координатор передал работу на ревью, пока попытка шла; приёмка идёт уже после её завершения.
    k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = 'att-dev'");
    return Object.assign((actor: CommandActor) => send(actor), {
      direct: (actor: CommandActor) => directAccept(guard, actor),
      issued: (evidence: ChannelEvidence) => send(evidence),
    });
  }
  const untouchedReview = () => {
    expect(phase("x")).toBe("review");
    expect(k.row("SELECT COUNT(*) AS n FROM event WHERE action = 'task.transition'")).toEqual({ n: 1 });
  };

  it("постоянный exec-7 из другой попытки, треда и профиля → separation_violation, вложенной проверкой — self_acceptance_denied", () => {
    const accept = reviewed();
    expect(accept(executorActor("exec-7", "att-9", true))).toMatchObject(denied("separation_violation"));
    expect(code(accept.direct(executorActor("exec-7", "att-9", true)))).toBe("self_acceptance_denied");
    untouchedReview();
  });

  /** Приёмщик из другой попытки и треда: свидетельство обвязки, постоянного идентификатора порт не называет. */
  function derived(accept: ReturnType<typeof reviewed>): ChannelEvidence {
    k.seedTask("y", { phase: "work" });
    k.seedAttempt("y", "att-9", "running");
    k.subjects.bindThread("att-9", "th-9");
    return k.subjects.tool("th-9");
  }

  it("производный attempt:att-9 → permission_denied, identity_not_permanent, записей приёмки 0", () => {
    const accept = reviewed();
    expect(accept.issued(derived(accept))).toMatchObject(denied("identity_not_permanent"));
    untouchedReview();
  });

  it("помощник ops-kit без признака постоянного идентификатора → identity_not_permanent", () => {
    const accept = reviewed();
    expect(accept.direct(agent("qa"))).toMatchObject({
      status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "identity_not_permanent" } },
    });
    untouchedReview();
  });

  // Понижение снято (P3B-05c): работу такого приёмщика не пропускает одно правило независимости (P3B-05b).
  it.each<[string, SubjectBoundaryDeps["actorIdOf"]]>([["порта нет", undefined], ["порт не знает попытку", () => undefined]])(
    "через разрешатель, %s: attested, работа не принята правилом независимости", (_case, actorIdOf) => {
      const accept = reviewed();
      k.seedTask("y", { phase: "work" });
      k.seedAttempt("y", "att-9", "running");
      k.st.port.run("UPDATE execution_attempt SET thread_node_id = 'node-1', thread_id = 'th-9' WHERE id = 'att-9'");
      const boundary = createSubjectBoundary({ nodeId: "node-1", ownerId: "owner", attestedProviders: () => ["claude-code"], actorIdOf });
      const issued = boundary.evidence("tool", { threadId: "th-9", provider: "claude-code" });
      if (!issued.ok) throw new Error(issued.error.code);
      const found = boundary.establish(k.st.port, issued.evidence);
      if (!found.ok) throw new Error(found.code);
      expect(found.subject.actor).toMatchObject({ id: "attempt:att-9", assurance: "A1attested" });
      expect(found.subject.actor).not.toHaveProperty("id_permanent");
      expect(accept.direct(found.subject.actor)).toMatchObject({
        status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "identity_not_permanent" } },
      });
      untouchedReview();
    });

  it("отказ приёмщику без признака постоянный: identity_not_permanent, записан один раз (D417)", () => {
    const accept = reviewed();
    expect(accept.issued(derived(accept))).toMatchObject(denied("identity_not_permanent"));
    expect(k.row("SELECT COUNT(*) AS n FROM command_log WHERE name = 'task.accept' AND outcome_json LIKE '%identity_not_permanent%'")).toEqual({ n: 1 });
    untouchedReview();
  });

  it("независимый приёмщик с постоянным exec-8 приёмку проходит", () => {
    const accept = reviewed();
    expect(accept(executorActor("exec-8", "att-9", true)).status).toBe("ok");
    expect(phase("x")).toBe("accepted");
  });
});

describe("P3B-13: свои действия отмены, архивации и сдачи", () => {
  const AREA = { project: "p1", campaign: "c1", task: "t1" };
  const role = (...allow: RightEntry[]) => {
    k.close();
    k = createOpsKit({ profile: () => ({ layers: { ...OPEN, role: { allow } }, invariantClass: "ordinary", profileId: "p" }) });
    k.seedCampaign("c1");
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-d", "running");
  };
  const run = (name: string, payload: unknown = {}, scope = AREA) => k.execute(name, { scope, payload, actor: agent("d") });
  const byRole = { status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted", layer: "role" } } };

  it("с одним task.cancel правка и архивация закрыты, отмена принята как до карточки", () => {
    role({ action: "task.cancel" });
    expect(run("task.update", { title: "x" })).toMatchObject(byRole);
    expect(run("task.archive")).toMatchObject(byRole);
    expect(run("task.cancel").status).toBe("accepted_pending");
  });

  it("с одним review.request переход в review отклонён первичным действием, отмена — своим", () => {
    role({ action: "review.request" });
    expect(run("task.transition", { to: "review" })).toMatchObject(byRole);
    expect(run("task.cancel")).toMatchObject(byRole);
    expect(phase("t1")).toBe("work");
  });

  it("прямая review.request не зарегистрирована; право на неё — своё действие", () => {
    role({ action: "task.update" });
    expect(run("review.request")).toMatchObject({ status: "rejected", error: { code: "unknown_operation" } });
    expect(actionOf("review.request")).toBe("review.request");
    const result = check({
      action: actionOf("review.request"), actor: agent("d"), scope: AREA, now: 1, attemptId: "att-d",
      snapshot: { layers: { ...OPEN, role: { allow: [{ action: "task.update" }] } }, invariantClass: "ordinary" },
    });
    expect(result).toEqual({ allowed: false, code: "not_granted", layer: "role" });
  });

  it("с task.update и review.request сдача своей задачи принята, в событии автор с попыткой", () => {
    role({ action: "task.update" }, { action: "review.request" });
    expect(run("task.transition", { to: "review" }).status).toBe("ok");
    expect(payloadOf("task.transition")).toEqual({ from: "work", to: "review", author: { actor_id: "d", profile_id: "p", attempt_id: "att-d" } });
  });

  it("агент с попыткой другой задачи сдачу не записывает: attempt_mismatch, история авторов затем собирается", () => {
    role({ action: "task.update" }, { action: "review.request" });
    // Попытку агента `d` переносим на соседнюю задачу; у t1 — своя попытка с записанным исполнителем.
    k.seedTask("t2", { phase: "work" });
    k.st.port.run("UPDATE execution_attempt SET id = 'att-1' WHERE id = 'att-d'");
    k.st.port.run("UPDATE task SET current_attempt_id = 'att-1' WHERE id = 't1'");
    k.seedAttempt("t2", "att-d", "running");
    k.st.port.run("INSERT INTO agent_profile_revision (id,profile_id,rev_no,state,content_hash,body_json,created_at,updated_at,created_by) VALUES ('rev-1','prof-exec',1,'published',?,'{}',1,1,'seed')", ["a".repeat(64)]);
    k.uow.run((tx) => recordExecutor(tx, {
      id: "01930000-0000-7000-8006-0000000000e1", originNodeId: "node-1", sourceTs: 1, receivedTs: 1, actor: { kind: "user", id: "dispatcher" }, correlationId: "corr",
    }, { task_id: "t1", assignment_id: "as-t1", attempt_id: "att-1", actor_id: "exec-7" }));
    expect(code(run("task.transition", { to: "review" }))).toBe("attempt_mismatch");
    expect(phase("t1")).toBe("work");
    expect(k.row("SELECT COUNT(*) AS n FROM event WHERE action = 'task.transition'")).toEqual({ n: 0 });
    expect(k.execute("task.transition", { scope: AREA, payload: { to: "review" } }).status).toBe("ok");
    expect(resultAuthors(k.st.port, "t1", "node-1")?.map((author) => author.actor_id)).toContain("exec-7");
  });

  it("агент без основания «попытка» не сдаёт и обработчиком напрямую", () => {
    role({ action: "task.update" });
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED, authorize: () => ({ allowed: true }) }));
    const actor: CommandActor = { kind: "agent", id: "d", via: "tool", assurance: "A1attested" };
    let refused: unknown;
    k.uow.run((tx) => {
      const envelope = { command_id: "01930000-0000-7000-8006-000000000001", name: "task.transition", scope: AREA, payload: { to: "review" }, issued_at: 1, correlation_id: "corr", actor };
      try {
        registry.get("task.transition")!.handler({ tx, envelope, actor, now: 1, attemptId: undefined, checkRev: () => undefined, newId: () => "n-1" });
      } catch (error) {
        refused = (error as OperationError).body.code;
      }
    });
    expect([refused, phase("t1")]).toEqual(["attempt_mismatch", "work"]);
  });
});
