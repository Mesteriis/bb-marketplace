import { expect, it, vi } from "vitest";
import { agent, createOpsKit, OPEN_LAYERS, type Kit } from "../../../../tests/support/ops-kit.ts";
import type { PermissionLayers } from "../permissions/effective.ts";
import type { CommandScope } from "../envelope.ts";
import type { PermissionAction } from "../permissions/vocab.ts";

const cases = [
  ["task.update", "task.update", { title: "x" }],
  ["task.transition", "task.update", { to: "review" }],
  ["task.cancel", "task.cancel", {}],
  ["task.archive", "task.archive", {}],
  ["task.assign", "task.assign", { profile_revision_id: "r", assignee_node_id: "n" }],
  ["task.pause", "task.pause", {}],
  ["context.request", "context.request", { missing: ["x"] }],
  ["result.report", "result.report", { result: "pass" }],
  ["view.history", "history.view", {}],
  ["view.filter", "task.view", {}],
  ["view.search", "task.view", { query: "alpha" }],
  ["task.create", "task.create", { title: "x", parent_id: "beta" }],
  ["campaign.pause", "campaign.pause", {}],
  ["campaign.finish", "campaign.finish", {}],
  ["task.resume", "task.resume", {}],
  ["campaign.resume", "task.resume", {}],
] as const;

const states = ["missing", "hidden", "foreign", "finished", "deleted"] as const;
type State = typeof states[number];

function seedCampaignTarget(k: Kit, state: State) {
  if (state === "missing") return;
  k.seedCampaign("c1", {
    project_id: state === "foreign" ? "p3" : "p2",
    state: state === "finished" ? "completed" : "active",
  });
  if (state === "deleted") k.st.port.run("DELETE FROM campaign WHERE id='c1'");
}

function seedTaskTarget(k: Kit, state: State) {
  k.seedCampaign("c1");
  k.seedCampaign("c2");
  const campaign_id = state === "foreign" ? "c2" : "c1";
  k.seedTask("beta", { campaign_id });
  if (state === "missing") return;
  k.seedTask("alpha", { phase: state === "finished" ? "accepted" : "work", campaign_id });
  k.st.port.run("UPDATE task SET parent_id='beta' WHERE id='alpha'");
  if (state === "deleted") k.st.port.run("DELETE FROM task WHERE id='alpha'");
}

function trace(k: Kit) {
  const spies = (["get", "all", "run"] as const).map(method => vi.spyOn(k.st.port, method));
  return () => spies.flatMap(({ mock }) => mock.calls.map(([sql], i) => ({
    order: mock.invocationCallOrder[i], sql,
  }))).sort((a, b) => a.order - b.order).map(call => call.sql);
}

function observe(name: string, payload: unknown, scope: CommandScope, role: PermissionLayers["role"], state: State) {
  const k = createOpsKit({ profile: () => ({ invariantClass: "ordinary", layers: { ...OPEN_LAYERS, role } }) });
  try {
    if (scope.task === undefined) seedCampaignTarget(k, state);
    else seedTaskTarget(k, state);
    const calls = trace(k);
    const result = k.execute(name, { actor: agent("dev"), scope, payload });
    const sql = calls();
    const log = k.rows("SELECT * FROM command_log");
    const events = k.rows("SELECT * FROM event");
    expect(sql.length).toBeGreaterThan(0);
    expect(result.entity_refs).toEqual([]);
    return { result, bytes: JSON.stringify([result, log, events]), sql };
  } finally {
    vi.restoreAllMocks();
    k.close();
  }
}

function policy(action: PermissionAction, mode: string, scope: CommandScope): PermissionLayers["role"] {
  if (mode === "direct") return { allow: [] };
  if (mode === "deny") return { allow: "all", deny: [{ action, scope: { task: "beta" } }] };
  return { allow: [{ action, scope: scope.task ? { task: "alpha" } : { project: "p1" } }] };
}

for (const [name, action, payload] of cases) {
  const campaign = name.startsWith("campaign.") || name === "task.create";
  const scopes = campaign ? [{ campaign: "c1", project: "p1" }] :
    [{ task: "alpha" }, { task: "alpha", campaign: "c1" }, { task: "alpha", campaign: "c2" }];
  for (const scope of scopes) for (const mode of ["direct", "allow", "deny"]) {
    it([name, mode, JSON.stringify(scope)].join(" "), () => {
      const role = policy(action, mode, scope);
      const results = states.map(state => observe(name, payload, scope, role, state));
      const first = results[0]!;
      if (name.endsWith(".resume")) expect(first.result.error?.code).toBe("unknown_operation");
      else if (mode === "direct" || (campaign && mode === "deny")) expect(first.result.error?.code).toBe("permission_denied");
      else if (["view.filter", "view.search"].includes(name)) expect(first.result.status).toBe("ok");
      else expect(first.result.error?.code).toBe("scope_mismatch");
      for (const next of results.slice(1)) {
        expect(next.bytes).toBe(first.bytes);
        expect(next.sql).toEqual(first.sql);
      }
    });
  }
}

it("T737-01 — подбор кампании при скрытом родителе", () => {
  const role = policy("history.view", "allow", { task: "alpha" });
  const read = (campaign: string) => observe("view.history", {}, { task: "alpha", campaign }, role, "hidden");
  const actual = read("c1");
  const other = read("c2");
  expect(JSON.stringify(actual.result)).toBe(JSON.stringify(other.result));
  expect(actual.sql).toEqual(other.sql);
  expect(actual.result.error).toEqual({
    code: "scope_mismatch", params: {}, retryable: false, i18n_key: "error.scope_mismatch",
  });
});
