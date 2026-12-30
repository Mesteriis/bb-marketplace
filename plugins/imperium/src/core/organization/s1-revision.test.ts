// P6A-10b (6), (7), (14): первая ревизия среза из роли, модели и инструментов. Ожидаемое тело набрано по карточке целиком.
import { describe, expect, it } from "vitest";
import { createProfile } from "./profile.ts";
import { contentHash, validateDraft, type AgentProfileRevision } from "./revision.ts";
import { buildS1Revision, S1_TOOL_ACTIONS, s1Rights } from "./s1-revision.ts";

const ROLE = { name: "Исполнитель", permissions: ["task.view", "workspace.write"] };
const INPUT = {
  role: ROLE,
  model: { provider_id: "claude-code", model_id: "claude-sonnet-5-6" },
  tools: ["result.report", "task.transition"],
  hostId: "h1",
  nodeId: "n1",
  meta: { id: "rv1", profile_id: "pf1", rev_no: 1, created_at: "2026-12-25T00:00:00.000Z", created_by: "owner", supersedes_rev: null },
};

const EXPECTED = {
  id: "rv1", profile_id: "pf1", rev_no: 1, state: "draft", created_at: "2026-12-25T00:00:00.000Z", created_by: "owner", supersedes_rev: null,
  role: {
    purpose: "Исполнитель", duties: ["Выполнить задачу и сдать отчёт"],
    independence: { cannot_accept_own_work: true, reviewer_of: [] }, teams: [], project_scope: { mode: "all" },
  },
  model: { provider_id: "claude-code", model_id: "claude-sonnet-5-6", session_params: {}, fallbacks: [] },
  instructions: {
    language: "ru-RU", sections: [],
    templates: { assignment: "assignment", result: "result", handoff: "handoff", report: "report", review: "review" }, constraints: [],
  },
  skills: [],
  mcp: { grants: [] },
  knowledge: { scopes: [], limits: { addressable_read_bytes: 1_048_576, brief_chars: 8000 }, inherit_other_project_history: false },
  execution: {
    allowed_nodes: ["n1"], hosts: ["h1"], workspace: "worktree", write_scope: ["."], network: { mode: "none" }, commands: [],
    timeouts: { per_call_ms: 600_000, per_attempt_ms: 3_600_000 }, parallelism: { per_profile: 1, per_campaign: 1 },
  },
  authority: {
    permissions: [{ action: "task.view" }, { action: "workspace.write" }, { action: "result.report" }, { action: "task.update" }, { action: "review.request" }],
    delegation: { max_depth: 0, max_children: 0, create_tasks: false }, accept_ops: [], change_requirements: "forbid", approvals: [],
    budget: { wall_ms: 3_600_000 }, stop_rules: [{ id: "owner_stop", when: "owner_request" }],
  },
  isolation: { requires_enforced: false, profile: "advisory" },
  delivery: { mcp: "either" },
};

const CATALOG = {
  models: ["claude-code:claude-sonnet-5-6"], reasoning_levels: [], session_params: [],
  permission_actions: ["task.view", "workspace.write", "result.report", "task.update", "review.request"],
};

describe("инструменты и права", () => {
  it("закрытая таблица инструментов", () => {
    expect(S1_TOOL_ACTIONS).toEqual({ "result.report": ["result.report"], "task.transition": ["task.update", "review.request"], "review.verify": ["review.verify"] });
  });

  it("права роли в её порядке, затем действия инструментов без повторов", () => {
    expect(s1Rights(["task.view", "workspace.write"], ["result.report", "task.transition"]))
      .toEqual(["task.view", "workspace.write", "result.report", "task.update", "review.request"]);
    expect(s1Rights(["review.request", "task.view"], ["task.transition"])).toEqual(["review.request", "task.view", "task.update"]);
    expect(s1Rights(["task.view"], [])).toEqual(["task.view"]);
  });

  it("снятие инструмента не убирает действие, которое даёт сама роль", () => {
    expect(s1Rights(["task.update"], [])).toEqual(["task.update"]);
  });
});

describe("buildS1Revision", () => {
  it("тело равно литералу карточки, хэш посчитан по телу", () => {
    const { content_hash, ...body } = buildS1Revision(INPUT);
    expect(body).toEqual(EXPECTED);
    expect(content_hash).toBe(contentHash({ ...EXPECTED, content_hash: null } as unknown as AgentProfileRevision));
    expect(content_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("проходит проверку черновика без замечаний", () => {
    const checked = validateDraft({ ...buildS1Revision(INPUT) }, CATALOG);
    expect(checked).toMatchObject({ ok: true, value: { state: "validated", execution: { workspace: "worktree" } } });
  });

  it("slug вида p-<16 знаков> проходит схему профиля", () => {
    expect(createProfile({
      id: "pf1", name: "Механик-1", slug: "p-0123456789abcdef", department: "mechanicus", description: "", kind: "specialist",
      archived: false, current_published_rev: null, created_by: "owner",
    })).toMatchObject({ ok: true });
  });

  it("одни и те же входы дают то же тело; другой host — другое", () => {
    expect(buildS1Revision(INPUT)).toEqual(buildS1Revision({ ...INPUT }));
    expect(buildS1Revision({ ...INPUT, hostId: "h2" }).content_hash).not.toBe(buildS1Revision(INPUT).content_hash);
  });
});
