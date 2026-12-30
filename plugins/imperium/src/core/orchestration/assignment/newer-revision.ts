// T1572: что взять вместо закреплённой ревизии профиля, модель которой не пускается (`view.launch_gate`).
import { AgentProfileRevisionSchema } from "../../organization/revision.ts";
import { neverAttempted } from "../../storage/reassign.ts";
import type { SqlReader } from "../../storage/sql-port.ts";

export interface NewerRevision {
  readonly revisionId: string;
  /** Узел и host нынешнего назначения: их и повторяет переназначение. */
  readonly nodeId: string;
  readonly hostId?: string;
  /** `false` — у задачи была попытка: назначение уже не меняется. */
  readonly canReassign: boolean;
}

interface Offered {
  readonly revisionId: string;
  readonly body: string;
  readonly nodeId: string;
  readonly hostId: string | null;
}

/** Нынешняя опубликованная ревизия того же профиля, если задача держит другую. */
const offeredTo = (reader: SqlReader, taskId: string): Offered | undefined => reader.get<Offered>(
  `SELECT n.id AS revisionId, n.body_json AS body, a.assignee_node_id AS nodeId, a.assignee_host_id AS hostId FROM task t
    JOIN assignment a ON a.id = t.current_assignment_id
    JOIN agent_profile_revision o ON o.id = a.profile_revision_id
    JOIN agent_profile p ON p.id = o.profile_id AND p.archived = 0
    JOIN agent_profile_revision n ON n.id = p.current_published_rev AND n.profile_id = p.id AND n.state = 'published'
    WHERE t.id = ? AND n.id <> o.id`,
  [taskId],
);

/** Модель подтверждается, и ревизия пускается на host назначения; иначе брать её незачем. */
function launchable(body: string, attested: readonly string[], hostId: string | null): boolean {
  const revision = AgentProfileRevisionSchema.safeParse(JSON.parse(body)).data;
  if (revision === undefined || !attested.includes(revision.model.provider_id)) return false;
  return hostId === null || revision.execution.hosts.includes(hostId);
}

/** Что взять вместо закреплённой ревизии, модель которой не пускается; `undefined` — брать нечего. */
export function newerRevision(reader: SqlReader, attested: readonly string[], taskId: string): NewerRevision | undefined {
  const row = offeredTo(reader, taskId);
  if (row === undefined || !launchable(row.body, attested, row.hostId)) return undefined;
  const { revisionId, nodeId, hostId } = row;
  return { revisionId, nodeId, ...(hostId === null ? {} : { hostId }), canReassign: neverAttempted(reader, taskId) };
}
