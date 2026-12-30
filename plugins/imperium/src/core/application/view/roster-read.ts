// P4-15: чтения экрана «Агенты» — `view.roster_options` (без базы: шаблоны ведомств, словарь прав и инструменты
// Империума) и `view.agents` (профили с ревизиями). Только чтение. Роли и модели читает `roster-roles.ts` (P6A-10b).
import type { SqlReader } from "../../storage/sql-port.ts";
import { DEPARTMENT_TEMPLATES, DEPARTMENTS, type Department, type DepartmentTemplate } from "../permissions/templates.ts";
import { actionClass, actionSubjects, PERMISSION_ACTIONS, type ActionClass, type PermissionAction } from "../permissions/vocab.ts";
import { limitedToOwnTask } from "../profile-layers.ts";
import type { ModelChoice } from "../../ports/roster.ts";

/** What `view.roles` and `view.models` answer: the screen takes the types from here. */
export type { ModelChoice, RoleView } from "../../ports/roster.ts";

export interface RosterOptions {
  readonly departments: readonly (Omit<DepartmentTemplate, "roleOnly"> & { readonly department: Department })[];
  readonly actions: readonly { readonly action: PermissionAction; readonly class: ActionClass; readonly forAgent: boolean; readonly ownTask: boolean }[];
  readonly tools: readonly { readonly id: "result.report" | "task.transition"; readonly titleKey: "roster.tool.report" | "roster.tool.handoff" }[];
}

export interface AgentRevision {
  readonly id: string;
  readonly revNo: number;
  readonly state: string;
}

export interface AgentSource {
  readonly roleId: string;
  readonly model: ModelChoice;
  readonly tools: readonly string[];
}

export interface ComparedProfile {
  readonly model: ModelChoice;
  readonly nodes: readonly string[];
  readonly permissions: readonly string[];
  readonly tools: readonly string[];
}

export interface AgentView {
  readonly profileId: string;
  /** Ревизия записи профиля — `expected_rev` правки и публикации; номер ревизии тела ей не равен. */
  readonly profileRev: number;
  readonly name: string;
  readonly slug: string;
  readonly department: string;
  readonly kind: string;
  readonly archived: boolean;
  readonly publishedRevId: string | null;
  /** What the latest revision was built from; null: it has no readable source row. */
  readonly current: AgentSource | null;
  readonly revisions: readonly AgentRevision[];
  readonly comparison?: { readonly draft: ComparedProfile; readonly published: ComparedProfile };
}

/**
 * Здесь сервер ограничивает выдачу права, а не само действие: команды, файлы и MCP исполнитель исполняет сам, сообщение
 * в тред задачей не проверяется (ревью D1016). «Только своя задача» о них сказала бы лишнее.
 */
const UNBOUND: ReadonlySet<PermissionAction> = new Set(["command.run", "workspace.write", "mcp.call", "thread.send"]);

/** Инструменты Империума среза (D674): передача на проверку — переход своей задачи, отдельного инструмента нет. */
const TOOLS: RosterOptions["tools"] = [
  { id: "result.report", titleKey: "roster.tool.report" },
  { id: "task.transition", titleKey: "roster.tool.handoff" },
];

export function readRosterOptions(): RosterOptions {
  return {
    // Окну — то, что оно предлагает: `roleOnly` в форме роли не показывается (К5, T1575).
    departments: DEPARTMENTS.map((department) => {
      const { roleOnly: _named, ...offered } = DEPARTMENT_TEMPLATES[department];
      return { department, ...offered };
    }),
    actions: PERMISSION_ACTIONS.map((action) => ({
      action, class: actionClass(action), forAgent: actionSubjects(action).includes("agent"), ownTask: limitedToOwnTask(action) && !UNBOUND.has(action),
    })),
    tools: TOOLS,
  };
}

interface ProfileRow {
  readonly id: string;
  readonly rev: number;
  readonly name: string;
  readonly slug: string;
  readonly department: string;
  readonly kind: string;
  readonly archived: number;
  readonly current_published_rev: string | null;
}

interface RevisionRow {
  readonly profile_id: string;
  readonly id: string;
  readonly rev_no: number;
  readonly state: string;
  readonly role_id: string | null;
  readonly tools_json: string | null;
  readonly provider_id: string | null;
  readonly model_id: string | null;
  readonly comparison_json: string | null;
}

function toolsOf(json: string): readonly string[] | null {
  try {
    const list = JSON.parse(json) as unknown;
    return Array.isArray(list) && list.every((one) => typeof one === "string") ? list : null;
  } catch {
    return null;
  }
}

function sourceOf({ role_id, tools_json, provider_id, model_id }: RevisionRow): AgentSource | null {
  if (role_id === null) return null;
  const tools = toolsOf(tools_json!);
  return tools === null ? null : { roleId: role_id, model: { providerId: provider_id!, modelId: model_id! }, tools };
}

function comparisonOf(row: RevisionRow): ComparedProfile | undefined {
  const source = sourceOf(row);
  if (source === null || row.comparison_json === null) return undefined;
  const { nodes, permissions } = JSON.parse(row.comparison_json) as { nodes?: unknown; permissions?: unknown };
  if (!Array.isArray(nodes) || !nodes.every((node) => typeof node === "string") || !Array.isArray(permissions)) return undefined;
  const actions = permissions.flatMap((item) => typeof item?.action === "string" ? [item.action as string] : []);
  return { model: source.model, tools: source.tools, nodes, permissions: actions };
}

interface Built {
  readonly current: AgentSource | null;
  readonly revisions: AgentRevision[];
  readonly compared: Map<string, ComparedProfile>;
}

/** Ревизии каждого профиля по убыванию номера; источник берётся у последней. */
function revisionsOf(reader: SqlReader): ReadonlyMap<string, Built> {
  const built = new Map<string, Built>();
  for (const row of reader.all<RevisionRow>(
    `SELECT r.profile_id, r.id, r.rev_no, r.state, s.role_id, s.tools_json, s.provider_id, s.model_id,
      CASE WHEN (r.state = 'draft' OR r.id = p.current_published_rev) AND json_valid(r.body_json) THEN
        json_object('nodes', json_extract(r.body_json, '$.execution.allowed_nodes'),
                    'permissions', json_extract(r.body_json, '$.authority.permissions'))
      END AS comparison_json
     FROM agent_profile_revision r JOIN agent_profile p ON p.id = r.profile_id
     LEFT JOIN agent_profile_revision_source s ON s.revision_id = r.id ORDER BY r.profile_id, r.rev_no DESC`,
  )) {
    const of: Built = built.get(row.profile_id) ?? { current: sourceOf(row), revisions: [], compared: new Map() };
    const compared = comparisonOf(row);
    if (compared !== undefined) of.compared.set(row.id, compared);
    of.revisions.push({ id: row.id, revNo: row.rev_no, state: row.state });
    built.set(row.profile_id, of);
  }
  return built;
}

function profileComparison(built: Built | undefined, publishedId: string | null): Pick<AgentView, "comparison"> {
  const first = built?.revisions[0];
  if (first?.state !== "draft" || publishedId === null) return {};
  const draft = built?.compared.get(first.id);
  const published = built?.compared.get(publishedId);
  return draft && published ? { comparison: { draft, published } } : {};
}

/** По имени, затем по идентификатору; ревизии — по убыванию номера. */
export function readAgents(reader: SqlReader): AgentView[] {
  const built = revisionsOf(reader);
  return reader.all<ProfileRow>(
    "SELECT id, rev, name, slug, department, kind, archived, current_published_rev FROM agent_profile ORDER BY name, id",
  ).map((row) => ({
    profileId: row.id, profileRev: row.rev, name: row.name, slug: row.slug, department: row.department, kind: row.kind,
    archived: row.archived !== 0, publishedRevId: row.current_published_rev,
    current: built.get(row.id)?.current ?? null, revisions: built.get(row.id)?.revisions ?? [],
    ...profileComparison(built.get(row.id), row.current_published_rev),
  }));
}
