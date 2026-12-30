import { SPECIALIST_DUTIES, SPECIALIST_ROLE } from "../domain/pipeline-specialist.ts";
// Ревизия профиля среза (P6A-10b (6), (7)): чистая сборка из роли, модели, инструментов Империума, host и своего узла.
// Всё, чего владелец не выбирает, закреплено здесь и сравнивается при публикации целиком: черновик, изменённый в обход,
// не совпадёт. MCP, навыки и иные инструменты в ревизию не попадают (D674).
import { contentHash, type AgentProfileRevision } from "./revision.ts";

/** Закрытая таблица «инструмент исполнителя — действия». */
export const S1_TOOL_ACTIONS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "result.report": Object.freeze(["result.report"]),
  // Переход своей задачи, включая передачу на проверку.
  "task.transition": Object.freeze(["task.update", "review.request"]),
  // К5 (T1575): вердикт по чужой задаче; чьей именно — решает поручение назначения, не ревизия.
  "review.verify": Object.freeze(["review.verify"]),
});

/** Права ревизии: права роли в её порядке, затем действия инструментов без повторов. */
export function s1Rights(permissions: readonly string[], tools: readonly string[]): string[] {
  return [...new Set([...permissions, ...tools.flatMap((tool) => S1_TOOL_ACTIONS[tool] ?? [])])];
}

export interface S1Input {
  readonly role: { readonly id?: string; readonly name: string; readonly permissions: readonly string[] };
  readonly model: { readonly provider_id: string; readonly model_id: string };
  readonly tools: readonly string[];
  readonly hostId: string;
  readonly nodeId: string;
  readonly meta: {
    readonly id: string;
    readonly profile_id: string;
    readonly rev_no: number;
    readonly created_at: string;
    readonly created_by: string;
    readonly supersedes_rev: string | null;
  };
}

/** Черновик с посчитанным хэшем содержимого. */
export function buildS1Revision({ role, model, tools, hostId, nodeId, meta }: S1Input): AgentProfileRevision {
  const specialist = role.id === SPECIALIST_ROLE.id;
  const wall = specialist ? 1_800_000 : 3_600_000;
  const body: AgentProfileRevision = {
    ...meta,
    state: "draft",
    content_hash: null,
    role: {
      purpose: role.name, duties: specialist ? [...SPECIALIST_DUTIES] : ["Выполнить задачу и сдать отчёт"],
      independence: { cannot_accept_own_work: true, reviewer_of: [] }, teams: [], project_scope: { mode: "all" },
    },
    model: { provider_id: model.provider_id, model_id: model.model_id, session_params: {}, fallbacks: [] },
    instructions: {
      language: "ru-RU", sections: [],
      templates: { assignment: "assignment", result: "result", handoff: "handoff", report: "report", review: "review" }, constraints: [],
    },
    skills: [],
    mcp: { grants: [] },
    knowledge: { scopes: [], limits: { addressable_read_bytes: 1_048_576, brief_chars: 8000 }, inherit_other_project_history: false },
    execution: {
      allowed_nodes: [nodeId], hosts: [hostId], workspace: "worktree",
      // «Вся рабочая копия выделенного проекта» без гарантии изоляции: режим П.
      write_scope: ["."], network: { mode: "none" }, commands: [],
      timeouts: { per_call_ms: 600_000, per_attempt_ms: wall }, parallelism: { per_profile: 1, per_campaign: 1 },
    },
    authority: {
      permissions: s1Rights(role.permissions, tools).map((action) => ({ action })),
      delegation: { max_depth: 0, max_children: 0, create_tasks: false }, accept_ops: [], change_requirements: "forbid", approvals: [],
      budget: { wall_ms: wall }, stop_rules: [{ id: "owner_stop", when: "owner_request" }],
    },
    isolation: { requires_enforced: false, profile: "advisory" },
    delivery: { mcp: "either" },
  };
  return { ...body, content_hash: contentHash(body) };
}
