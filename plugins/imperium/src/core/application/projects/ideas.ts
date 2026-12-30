import type { SqlReader } from "../../storage/sql-port.ts";

export const IDEAS_NAME = "Идеи";
export const IDEAS_PREFIX = "ideas-project:";
export const ideasKey = (nodeId: string, bbProjectId: string) => `${IDEAS_PREFIX}${nodeId}:${bbProjectId}`;

export const ideasPendingKey = (nodeId: string) => `ideas-project.pending:${nodeId}`;
export interface IdeasPending {
  readonly path: string;
  readonly hostId: string;
  readonly automatic: boolean;
  readonly createParent: boolean;
  readonly phase: "directory" | "bb_project";
  readonly staged?: { readonly temp: string; readonly head: string };
}

export function readIdeasPending(reader: SqlReader, nodeId: string): IdeasPending | undefined {
  const row = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [ideasPendingKey(nodeId)]);
  return row === undefined ? undefined : JSON.parse(row.value) as IdeasPending;
}

/** Метка принадлежит паре, включая снятые привязки и каталоги, которые раньше были настроены. */
export const IDEAS_BINDING = `EXISTS (SELECT 1 FROM meta m WHERE m.key = '${IDEAS_PREFIX}' || b.node_id || ':' || b.bb_project_id)`;
export const IDEAS_PROJECT = `EXISTS (SELECT 1 FROM project_binding b WHERE b.project_id = p.id AND ${IDEAS_BINDING})`;

export function isIdeasProject(reader: SqlReader, projectId: string): boolean {
  return reader.get(`SELECT 1 FROM project p WHERE p.id = ? AND ${IDEAS_PROJECT}`, [projectId]) !== undefined;
}

/** Публичная привязка не может добавить пару к «Идеям» или занять их проект BB. */
export function isIdeasBindingTarget(reader: SqlReader, nodeId: string, bbProjectId: string, projectId?: string): boolean {
  return (projectId !== undefined && isIdeasProject(reader, projectId))
    || reader.get("SELECT 1 FROM meta WHERE key = ?", [ideasKey(nodeId, bbProjectId)]) !== undefined;
}

const HAS_DECISION = `EXISTS (SELECT 1 FROM json_each(v.body_json, '$.stages') s
  WHERE json_extract(s.value, '$.kind') = 'owner' AND json_extract(s.value, '$.decision') = 'new-project')`;

export function pinnedIdeasPipeline(reader: SqlReader, campaignId: string): boolean {
  return reader.get(
    `SELECT 1 FROM pipeline_run r JOIN pipeline_version v ON v.pipeline_id = r.pipeline_id AND v.version = r.version
     WHERE r.campaign_id = ? AND ${HAS_DECISION}`, [campaignId],
  ) !== undefined;
}

/** Признак читается из головы версии. Копии и переименованные конвейеры распознаются наравне со встроенным. */
export function ideasPipelines(reader: SqlReader): string[] {
  return reader.all<{ id: string }>(
    `SELECT p.id FROM pipeline p JOIN pipeline_version v ON v.pipeline_id = p.id AND v.version = p.head_version
     WHERE p.state = 'active' AND ${HAS_DECISION}
     ORDER BY p.created_at, p.id`,
  ).map(({ id }) => id);
}
