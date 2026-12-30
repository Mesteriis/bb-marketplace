// T724. Ожидания по ADR-0006 §4 и data-schema §0a.7.
import { factHandler, transitionDefinition } from "./register.ts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agent, createOpsKit, OPEN_LAYERS, type Kit, REAL_FREEZE, PINNED } from "../../../../tests/support/ops-kit.ts";
import { OperationError } from "../errors.ts";
import type { OperationContext } from "../registry.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedCampaign("c2", { project_id: "p2" });
  k.seedTask("alpha", { phase: "review" });
  k.seedTask("beta", { campaign_id: "c2", project_id: "p2" });
});
afterEach(() => k.close());
const scope = { project: "p1", task: "alpha" };
const actor = agent("dev");

describe("T706-02/03 — принадлежность целей исполнения", () => {
  it.each(["as-beta", "missing"])("прежняя попытка с назначением %s, прямой ссылки нет", (assignment) => {
    k.seedAttempt("beta", "b", "running");
    k.seedAttempt("alpha", "a", "finished", { fenceAttempt: 7 });
    k.st.port.run("UPDATE execution_attempt SET assignment_id=? WHERE id='a'", [assignment]);
    k.st.port.run("UPDATE task SET current_assignment_id=NULL WHERE id='alpha'");
    const r = k.execute("task.transition", { scope, actor, payload: { to: "work" } });
    expect(r.error?.code).toBe("attempt_not_creatable");
    expect(k.row("SELECT phase, rev, current_attempt_id, current_assignment_id FROM task WHERE id='alpha'"))
      .toEqual({ phase: "review", rev: 1, current_attempt_id: "a", current_assignment_id: null });
    expect(k.rows("SELECT id FROM execution_attempt WHERE task_id='alpha'")).toEqual([{ id: "a" }]);
  });

  it("mut02 — другое действующее назначение той же задачи", () => {
    k.seedAttempt("alpha", "a", "finished", { fenceAttempt: 7 });
    k.st.port.run("UPDATE assignment SET state='withdrawn'");
    k.seedAttempt("alpha", "next", "finished", { assignment: "next-as", no: 2 });
    k.st.port.run("UPDATE task SET current_attempt_id='a' WHERE id='alpha'");
    expect(k.execute("task.transition", { scope, actor, payload: { to: "work" } }).error?.code).toBe("attempt_not_creatable");
    expect(k.row("SELECT phase, rev FROM task WHERE id='alpha'")).toEqual({ phase: "review", rev: 1 });
    expect(k.rows("SELECT id FROM execution_attempt")).toHaveLength(3);
  });

  it.each([["b", "as-beta"], ["b", null], [null, "as-beta"], ["missing", null], [null, "missing"], ["a", null]])(
    "отмена с повреждёнными ссылками %s/%s", (attempt, assignment) => {
      k.seedAttempt("beta", "b", "running");
      k.seedAttempt("alpha", "a", "finished", { assignment: "as-beta" });
      k.st.port.run("UPDATE task SET current_attempt_id=?, current_assignment_id=? WHERE id='alpha'", [attempt, assignment]);
      const r = k.execute("task.cancel", { scope, actor });
      expect(r).toMatchObject({ status: "rejected", error: { code: "scope_mismatch" }, entity_refs: [] });
      expect(k.row("SELECT phase, rev FROM task WHERE id='alpha'")).toEqual({ phase: "review", rev: 1 });
      expect(k.rows("SELECT id FROM outbox")).toEqual([]);
    });
});

describe("T705-02 — независимые условия", () => {
  it.each([["p2", "common"], ["p1", "other"]])("mut06/16/17 — родитель %s/%s", (project_id, campaign_id) => {
    k.seedCampaign("common", { project_id: null });
    k.seedCampaign("other", { project_id: null });
    k.seedTask("x", { campaign_id: "common" });
    k.seedTask("y", { campaign_id, project_id });
    k.st.port.run("UPDATE task SET parent_id='y' WHERE id='x'");
    const target = { task: "x", project: "p1" };
    expect(k.execute("view.history", { scope: target }).error?.code).toBe("scope_mismatch");
    expect(k.execute("view.filter", { scope: target }).entity_refs).toEqual([]);
    expect(k.execute("task.create", { scope: { campaign: "common", project: "p1" }, payload: { title: "x", project_id: "p1", parent_id: "y" } }).error?.code).toBe("scope_mismatch");
  });

  it("mut12 — право только на alpha, общая кампания без project_id", () => {
    k.close();
    k = createOpsKit({ profile: () => ({ invariantClass: "ordinary", layers: { ...OPEN_LAYERS, role: { allow: [{ action: "task.create", scope: { task: "alpha" } }] } } }) });
    k.seedCampaign("common", { project_id: null });
    k.seedTask("alpha", { campaign_id: "common" });
    expect(k.execute("task.create", { scope: { campaign: "common", task: "alpha" }, actor, payload: { title: "x" } }).error?.code).toBe("scope_mismatch");
  });

  it("mut15 — родитель и отсутствующая кампания", () => {
    expect(k.execute("task.create", { scope: { campaign: "missing" }, payload: { title: "x", parent_id: "alpha" } }).error?.code).toBe("scope_mismatch");
  });

  it("mut24 — peer_node закрыт guard, сам обработчик также не допускает приёмку", () => {
    const peer = { kind: "peer_node", via: "federation", id: "n", assurance: "A3" } as const;
    const payload = { to: "accepted" };
    expect(k.execute("task.transition", { actor: peer, scope, payload }).error?.code).toBe("permission_denied");
    const full = { ...scope, project: "p1", campaign: "c1" };
    expect(k.execute("task.accept", { actor: peer, scope: full, payload: {}, expected_rev: 1 }).error?.code).toBe("permission_denied");
  });
});

it.each([["task.cancel", {}, "scope_mismatch"], ["task.transition", { to: "work" }, "attempt_not_creatable"]] as const)(
  "%s — повреждённая цель не раскрывает ревизию", (name, payload, code) => {
    k.seedAttempt("beta", "b", "running");
    k.st.port.run("UPDATE task SET current_attempt_id='b' WHERE id='alpha'");
    const r = k.execute(name, { actor, scope, payload, expected_rev: 9 });
    expect(r.error?.code).toBe(code);
    expect(k.rows("SELECT id FROM outbox")).toEqual([]);
  });

it("отмена с подтверждёнными ссылками останавливает свою попытку", () => {
  k.seedAttempt("alpha", "a", "running");
  expect(k.execute("task.cancel", { actor, scope }).status).toBe("accepted_pending");
  const out = k.row<{ payload_json: string }>("SELECT payload_json FROM outbox WHERE kind='request_stop'");
  expect(JSON.parse(out!.payload_json)).toEqual({ task_id: "alpha", attempt_id: "a", assignment_id: "as-alpha" });
});
