// Входные данные для тестов организации: валидная ревизия и каталог узла. Литералы переписаны из требований, не вычисляются.
import type { NodeModelCatalog } from "./model-policy.ts";
import type { AgentProfile } from "./profile.ts";
import { contentHash, type AgentProfileRevision, type GrantApproval } from "./revision.ts";

/** Решение владельца, привязанное к этой ревизии (id, revision_id, хеш содержимого). Вход теста, не ожидаемое значение. */
export function approvalFor(rev: AgentProfileRevision, id = "owner-decision-1"): GrantApproval {
  return { id, verified: true, revision_id: rev.id, content_hash: contentHash(rev) };
}

/** Каталог узла: реальные ID моделей, уровни reasoning, параметры сессии и словарь действий (P3B-02). */
export const NODE_CATALOG: NodeModelCatalog = {
  models: ["anthropic:claude-sonnet-5-5", "anthropic:claude-opus-5-6", "anthropic:claude-haiku-5-5"],
  reasoning_levels: ["low", "medium", "high"],
  session_params: ["temperature"],
  permission_actions: ["result.report", "review.verify", "task.resume"],
};

/** Валидная черновая ревизия (проходит `validateDraft` на `NODE_CATALOG`). Каждый вызов возвращает новый объект. */
export function validRevisionRaw(): Record<string, unknown> {
  return {
    id: "rev-01",
    profile_id: "prof-01",
    rev_no: 1,
    state: "draft",
    content_hash: null,
    created_at: "2026-12-22T10:00:00.000Z",
    created_by: "owner",
    supersedes_rev: null,
    role: {
      purpose: "Проверка изменений кода",
      duties: ["Проверить дифф по требованиям"],
      independence: { cannot_accept_own_work: true, reviewer_of: [] },
      teams: [],
      project_scope: { mode: "listed", project_ids: ["proj-a"] },
    },
    model: {
      provider_id: "anthropic",
      model_id: "claude-sonnet-5-5",
      reasoning_level: "medium",
      session_params: {},
      fallbacks: [],
      dev_policy: null,
    },
    instructions: {
      language: "ru-RU",
      sections: [{ id: "sec-role", title: "Роль", text: "Текст роли", order: 1, origin: { kind: "own" }, hash: "h-role" }],
      templates: { assignment: "v1", result: "v1", handoff: "v1", report: "v1", review: "v1" },
      constraints: [],
    },
    skills: [],
    mcp: { grants: [] },
    knowledge: {
      scopes: [{ kind: "project", ref: "proj-a" }],
      limits: { addressable_read_bytes: 1000, brief_chars: 500 },
      inherit_other_project_history: false,
    },
    execution: {
      allowed_nodes: ["node-1"],
      hosts: ["host-1"],
      workspace: "worktree",
      write_scope: ["src/feature"],
      network: { mode: "none" },
      commands: [],
      timeouts: { per_call_ms: 60000, per_attempt_ms: 600000 },
      parallelism: { per_profile: 1, per_campaign: 1 },
    },
    authority: {
      permissions: [{ action: "result.report" }],
      delegation: { max_depth: 1, max_children: 2, create_tasks: false },
      accept_ops: [],
      change_requirements: "propose",
      approvals: [],
      budget: { wall_ms: 3600000 },
      stop_rules: [{ id: "stop-budget", when: "budget_exhausted" }],
    },
    isolation: { requires_enforced: false, profile: "advisory" },
    delivery: { mcp: "either" },
  };
}

/** Профиль из хранилища, у которого опубликована ревизия `current` (`null` — ещё ни одной). */
export function profileAt(current: string | null, id = "prof-01"): AgentProfile {
  return { ...(validProfileRaw() as unknown as AgentProfile), id, current_published_rev: current };
}

/** Записывает значение по пути вида `a.b.0.c` (мутирует объект, возвращает его же). */
export function setIn(root: Record<string, unknown>, path: string, value: unknown): Record<string, unknown> {
  const keys = path.split(".");
  let node: Record<string, unknown> = root;
  for (const key of keys.slice(0, -1)) node = node[key] as Record<string, unknown>;
  node[keys[keys.length - 1] as string] = value;
  return root;
}

/** Валидный профиль (сырой вход `createProfile`). */
export function validProfileRaw(): Record<string, unknown> {
  return {
    id: "prof-01",
    name: "Проверяющий",
    slug: "reviewer-one",
    department: "inquisition",
    description: "Независимая проверка результатов",
    kind: "reviewer",
    archived: false,
    current_published_rev: null,
    created_by: "owner",
  };
}
