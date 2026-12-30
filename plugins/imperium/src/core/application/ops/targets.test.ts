import { afterEach, describe, expect, it } from "vitest";
import { agent, createOpsKit, OPEN_LAYERS, type Kit } from "../../../../tests/support/ops-kit.ts";
import type { PermissionLayers } from "../permissions/effective.ts";
import type { CommandScope } from "../envelope.ts";

let k: Kit;
afterEach(() => k.close());
const actor = agent("dev");
const cases = [
  ["task.update", "task.update", { title: "x" }, "ready", "ok"],
  ["task.transition", "task.update", { to: "review" }, "work", "ok"],
  ["task.cancel", "task.cancel", {}, "work", "accepted_pending"],
  ["task.archive", "task.archive", {}, "accepted", "ok"],
  ["task.assign", "task.assign", { profile_revision_id: "r", assignee_node_id: "n" }, "ready", "ok"],
  ["task.pause", "task.pause", {}, "ready", "ok"],
  ["context.request", "context.request", { missing: ["x"] }, "ready", "ok"],
  ["result.report", "result.report", { result: "pass" }, "work", "ok"],
  ["view.history", "history.view", {}, "ready", "ok"],
  ["view.filter", "task.view", {}, "ready", "ok"],
  ["view.search", "task.view", { query: "alpha" }, "ready", "ok"],
  ["task.create", "task.create", { title: "x", parent_id: "beta" }, "ready", "ok"],
  ["campaign.pause", "campaign.pause", {}, "ready", "ok"],
  ["campaign.finish", "campaign.finish", {}, "ready", "ok"],
] as const;

function setup(role: PermissionLayers["role"], phase: string, parent = "beta") {
  k = createOpsKit({ profile: () => ({ invariantClass: "ordinary", layers: { ...OPEN_LAYERS, role } }) });
  k.seedCampaign("c1");
  k.seedTask("alpha", { phase });
  k.seedTask("beta");
  k.st.port.run("UPDATE task SET parent_id=? WHERE id='alpha'", [parent]);
}

for (const [name, action, payload, phase, ok] of cases) describe("T706-01 " + name, () => {
  const campaign = name.startsWith("campaign.");
  const byTask = !campaign && name !== "task.create";
  const list = name === "view.filter" || name === "view.search";
  const scope: CommandScope = byTask ? { task: "alpha", project: "p1", campaign: "c1" } : { project: "p1", campaign: "c1" };
  const send = (target = scope) => k.execute(name, { actor, payload, scope: target });
  function rejected(target = scope) {
    const r = send(target);
    if (list) expect(r).toMatchObject({ status: "ok", entity_refs: [] });
    else expect(r).toMatchObject({ status: "rejected", error: { code: "scope_mismatch" }, entity_refs: [] });
    expect(k.row("SELECT rev FROM task WHERE id='alpha'")).toEqual({ rev: 1 });
    expect(k.rows("SELECT id FROM outbox")).toEqual([]);
  }

  it("разрешены все цели", () => {
    // P3B-13: переход в review требует и права правки, и права сдачи.
    const granted = name === "task.transition" ? [action, "review.request" as const] : [action];
    setup({ allow: granted.map((allowed) => ({ action: allowed, scope: { project: "p1" } })) }, phase);
    if (name === "result.report" || name === "task.transition") k.seedAttempt("alpha", "att-dev", "running");
    const r = send();
    expect(r.status).toBe(ok);
    if (list) expect(r.entity_refs).toEqual([{ type: "task", id: "alpha", rev: 1 }]);
  });

  for (const key of ["project", "campaign", "task"] as const) {
    if (!byTask && key === "task") continue;
    it(key + " — нет разрешения", () => {
      setup({ allow: [{ action, scope: { [key]: "other" } }] }, phase);
      expect(send().error?.params.reason).toBe("not_granted");
    });
    it(key + " — запрет сильнее разрешения", () => {
      setup({ allow: "all", deny: [{ action, scope: { [key]: scope[key] } }] }, phase);
      expect(send().error?.params.reason).toBe("explicit_deny");
    });
    it(key + " — связь отсутствует", () => {
      setup({ allow: "all" }, phase);
      rejected({ ...scope, [key]: "missing" });
    });
  }

  if (campaign) return;
  it("прямой запрет на родителя", () => {
    setup({ allow: "all", deny: [{ action, scope: { task: "beta" } }] }, phase);
    if (!byTask) {
      expect(send().error?.params.reason).toBe("explicit_deny");
      return;
    }
    expect(send({ task: "beta" }).error?.params.reason).toBe("explicit_deny");
    rejected();
  });
  it("родитель отсутствует", () => {
    setup({ allow: "all" }, phase, "missing");
    if (!byTask) k.st.port.run("UPDATE task SET id='other' WHERE id='beta'");
    rejected();
  });
  if (byTask) it("разрешена только дочерняя задача", () => {
    setup({ allow: [{ action, scope: { task: "alpha" } }] }, phase);
    rejected();
  });
});

describe("T705-01 — история внутри задачи", () => {
  it.each([0, 3, 11])("между обновлениями %i скрытых событий", (hidden) => {
    k = createOpsKit({ profile: (a) => ({ invariantClass: "ordinary", layers: a.id === "reader"
      ? { ...OPEN_LAYERS, role: { allow: [{ action: "history.view", scope: { project: "p1" } }] } } : OPEN_LAYERS }) });
    k.seedCampaign("c1");
    k.seedCampaign("c2", { project_id: "p2" });
    k.seedTask("alpha");
    k.seedTask("beta", { campaign_id: "c2", project_id: "p2" });
    const write = (task: string) => expect(k.execute("task.update", { scope: { task }, payload: { title: "x" } }).status).toBe("ok");
    write("alpha");
    for (let i = 0; i < hidden; i++) write("beta");
    write("alpha");
    const read = (id: string, task: string, project: string, limit = 50) =>
      k.execute("view.history", { scope: { task, project }, actor: agent(id), payload: { limit } });
    expect(read("reader", "beta", "p2").error?.code).toBe("permission_denied");
    expect(read("wide", "beta", "p2").status).toBe("ok");
    for (const id of ["reader", "wide"]) {
      expect(read(id, "alpha", "p1").entity_refs.map(r => r.rev)).toEqual([2, 1]);
      expect(read(id, "alpha", "p1", 1).entity_refs.map(r => r.rev)).toEqual([2]);
    }
  });
});
