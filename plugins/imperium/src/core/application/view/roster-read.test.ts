// P4-15: чтения экрана «Агенты» — `view.roster_options` и `view.agents`. Ожидания — литералы; настоящая база в памяти.
import { afterEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import { readAgents, readRosterOptions } from "./roster-read.ts";

const kits: Kit[] = [];
afterEach(() => {
  for (const kit of kits.splice(0)) kit.close();
});

function base() {
  const kit = createOpsKit();
  kits.push(kit);
  return kit.st.port;
}
type Port = ReturnType<typeof base>;

function profile(port: Port, id: string, name: string, over: { rev?: number; archived?: 0 | 1; published?: string | null } = {}) {
  port.run(
    `INSERT INTO agent_profile (id, name, slug, department, description, kind, archived, current_published_rev, rev, created_at, updated_at, created_by)
     VALUES (?, ?, ?, 'mechanicus', '', 'specialist', ?, ?, ?, 1, 1, 'seed')`,
    [id, name, `p-${id}`, over.archived ?? 0, over.published ?? null, over.rev ?? 1],
  );
}
function revision(port: Port, id: string, profileId: string, revNo: number, state: "draft" | "published") {
  port.run(
    `INSERT INTO agent_profile_revision (id, profile_id, rev_no, state, content_hash, supersedes_rev, body_json, created_at, updated_at, created_by)
     VALUES (?, ?, ?, ?, ?, NULL, '{}', 1, 1, 'seed')`,
    [id, profileId, revNo, state, "a".repeat(64)],
  );
}
function source(port: Port, revisionId: string, roleId: string, tools: string, model = "claude-sonnet-5-6") {
  port.run(
    `INSERT INTO agent_profile_revision_source (revision_id, role_id, tools_json, host_id, provider_id, model_id, created_at, updated_at, created_by)
     VALUES (?, ?, ?, 'h1', 'claude-code', ?, 1, 1, 'seed')`,
    [revisionId, roleId, tools, model],
  );
}
const events = (port: Port) => port.get<{ n: number }>("SELECT COUNT(*) AS n FROM event", [])!.n;

describe("view.roster_options", () => {
  it("восемь ведомств; у mechanicus поля равны литералу", () => {
    const { departments } = readRosterOptions();
    expect(departments.map((one) => one.department)).toEqual(
      ["hq", "administratum", "free_traders", "mechanicus", "inquisition", "commissariat", "munitorum", "assassinorum"],
    );
    expect(departments.find((one) => one.department === "mechanicus")).toEqual({
      department: "mechanicus",
      base: ["task.view", "workspace.write", "command.run", "thread.send", "task.estimate.set", "result.report", "task.update", "review.request"],
      denied: ["acceptance.record", "criteria.modify"],
      invariantClass: "ordinary",
    });
  });
  it("каждое действие словаря с классом и тем, выдаётся ли оно агенту", () => {
    const { actions } = readRosterOptions();
    const of = (action: string) => actions.filter((one) => one.action === action);
    expect(of("budget.raise")).toEqual([{ action: "budget.raise", class: "admin", forAgent: false, ownTask: false }]);
    expect(of("result.report")).toEqual([{ action: "result.report", class: "contribute", forAgent: true, ownTask: true }]);
    expect(of("secret.read")).toEqual([{ action: "secret.read", class: "admin", forAgent: false, ownTask: false }]);
    expect(new Set(actions.map((one) => one.action)).size).toBe(actions.length);
  });
  it("«только своя задача» — действия над записью задачи, которые слой задачи ограничивает; команды и файлы — нет", () => {
    expect(readRosterOptions().actions.filter((one) => one.ownTask).map((one) => one.action).sort())
      .toEqual(["question.ask", "result.report", "review.request", "task.estimate.set", "task.handoff", "task.update"]);
  });
  it("инструментов ровно два", () => {
    expect(readRosterOptions().tools).toEqual([
      { id: "result.report", titleKey: "roster.tool.report" },
      { id: "task.transition", titleKey: "roster.tool.handoff" },
    ]);
  });
});

describe("view.agents", () => {
  it("по имени, затем по идентификатору; ревизии по убыванию номера; чтение не пишет", () => {
    const port = base();
    profile(port, "pf3", "Механик", { rev: 3, published: "rv1" });
    profile(port, "pf2", "Аудитор", { archived: 1 });
    profile(port, "pf1", "Механик");
    revision(port, "rv1", "pf3", 1, "published");
    revision(port, "rv2", "pf3", 2, "draft");
    revision(port, "rv9", "pf1", 1, "draft");
    source(port, "rv1", "r-old", "[]", "claude-opus-5-6");
    source(port, "rv2", "r1", '["result.report"]');
    const before = events(port);
    expect(readAgents(port)).toEqual([
      { profileId: "pf2", profileRev: 1, name: "Аудитор", slug: "p-pf2", department: "mechanicus", kind: "specialist", archived: true, publishedRevId: null, current: null, revisions: [] },
      { profileId: "pf1", profileRev: 1, name: "Механик", slug: "p-pf1", department: "mechanicus", kind: "specialist", archived: false, publishedRevId: null, current: null, revisions: [{ id: "rv9", revNo: 1, state: "draft" }] },
      {
        profileId: "pf3", profileRev: 3, name: "Механик", slug: "p-pf3", department: "mechanicus", kind: "specialist", archived: false, publishedRevId: "rv1",
        current: { roleId: "r1", model: { providerId: "claude-code", modelId: "claude-sonnet-5-6" }, tools: ["result.report"] },
        revisions: [{ id: "rv2", revNo: 2, state: "draft" }, { id: "rv1", revNo: 1, state: "published" }],
      },
    ]);
    expect(events(port)).toBe(before);
  });
  it.each(["x", "{}", "[1]"])("порченый перечень инструментов %j — нынешний состав неизвестен", (tools) => {
    const port = base();
    profile(port, "pf1", "М");
    revision(port, "rv1", "pf1", 1, "draft");
    source(port, "rv1", "r1", tools);
    expect(readAgents(port)[0]!.current).toBeNull();
  });
  it("профилей нет — пустой список", () => {
    expect(readAgents(base())).toEqual([]);
  });
});
