// P4-05b (2)–(4): списки карточки доски. Только чтение, событий нет. Пригодность пары решает сервер при назначении —
// здесь отсекается лишь то, что назначить нечем: архив, неопубликованное, недопущенный узел, host без текущей среды.
import { isIdeasProject } from "../projects/ideas.ts";
import { z } from "zod";
import { ref } from "../../domain/vocab.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { ParentLink } from "../ops/scope.ts";
import { readableProjects, type BoardAccess } from "./board-access.ts";
import { readCurrentEnvironment } from "./environment-read.ts";
import { INVALID_INPUT, NOT_FOUND, type ReadResult } from "./journal-read.ts";

/** Строк в каждом списке не больше. */
export const LIST_LIMIT = 500;

interface Shown {
  readonly total: number;
  readonly truncated: boolean;
}

const limited = <T>(rows: readonly T[]): { rows: T[]; total: Shown } =>
  ({ rows: rows.slice(0, LIST_LIMIT), total: { total: rows.length, truncated: rows.length > LIST_LIMIT } });

/** `CreateTarget` порта интерфейса. */
export interface CreateTargetRow {
  readonly projectId: string;
  readonly projectName: string;
  readonly campaignId: string;
  readonly campaignTitle: string;
}

export interface CreateTargets {
  readonly targets: readonly CreateTargetRow[];
  readonly total: Shown;
}

/** `task.view`. Кампании без проекта не предлагаются: задаче нужен проект. */
export function readCreateTargets(reader: SqlReader, access: BoardAccess): ReadResult<CreateTargets> {
  const found = readableProjects(reader, access).filter(({ id }) => !isIdeasProject(reader, id)).flatMap((project) =>
    reader
      .all<{ id: string; title: string }>(
        // Закрытые состояния — те, в которых `task.create` отказывает `campaign_completed` (ops/task.ts).
        "SELECT id, title FROM campaign WHERE project_id = ? AND state NOT IN ('completed', 'cancelled') ORDER BY created_at, id", [project.id],
      )
      .filter(({ id }) => access.allowsTarget({ project: project.id, campaign: id }))
      .map(({ id, title }) => ({ projectId: project.id, projectName: project.name, campaignId: id, campaignTitle: title })),
  );
  const { rows, total } = limited(found);
  return { ok: true, value: { targets: rows, total } };
}

/** `AssignOption` порта интерфейса. */
export interface AssignOptionRow {
  readonly profileRevisionId: string;
  readonly profileName: string;
  readonly nodeId: string;
  readonly hostId: string;
}

export interface AssignOptions {
  readonly options: readonly AssignOptionRow[];
  readonly total: Shown;
  /** Профили, чью опубликованную ревизию не прочитать: в пары не входят. */
  readonly corrupt: number;
}

export interface AssignPorts {
  /** Запуск, записи среды которого считаются текущими (P3C-10). */
  readonly bootId: string;
}

const InputSchema = z.strictObject({ taskId: ref });
const HostsSchema = z.object({ execution: z.object({ hosts: z.array(z.string()) }) });

interface Published {
  readonly revisionId: string;
  readonly profileName: string;
  readonly hosts: readonly string[];
}

function hostsOf(body: string | null): readonly string[] | undefined {
  try {
    return HostsSchema.safeParse(JSON.parse(body ?? "")).data?.execution.hosts;
  } catch {
    return undefined;
  }
}

/** Опубликованные ревизии неархивных профилей; `corrupt` — указатель или тело не читаются. Архивная ревизия — не порча. */
function published(reader: SqlReader): { revisions: Published[]; corrupt: number } {
  const rows = reader.all<{ revisionId: string; profileName: string; body: string | null }>(
    `SELECT p.current_published_rev AS revisionId, p.name AS profileName, r.body_json AS body FROM agent_profile p
     LEFT JOIN agent_profile_revision r ON r.id = p.current_published_rev AND r.profile_id = p.id
       AND r.state IN ('published', 'archived')
     WHERE p.archived = 0 AND p.current_published_rev IS NOT NULL AND r.state IS NOT 'archived' ORDER BY p.name, p.id`,
  );
  const revisions = rows.flatMap(({ revisionId, profileName, body }) => {
    const hosts = hostsOf(body);
    return hosts === undefined ? [] : [{ revisionId, profileName, hosts }];
  });
  return { revisions, corrupt: rows.length - revisions.length };
}

/** Есть ли у host узла запись среды этого запуска; каждая пара читается один раз. */
function currentHosts(reader: SqlReader, bootId: string): (nodeId: string, hostId: string) => boolean {
  const known = new Map<string, boolean>();
  return (nodeId, hostId) => {
    const key = JSON.stringify([nodeId, hostId]);
    const found = known.get(key) ?? readCurrentEnvironment(reader, nodeId, bootId, hostId) !== null;
    known.set(key, found);
    return found;
  };
}

function pairs(reader: SqlReader, revisions: readonly Published[], bootId: string): AssignOptionRow[] {
  const nodes = reader.all<{ nodeId: string }>("SELECT node_id AS nodeId FROM cluster_node WHERE admission = 'admitted' ORDER BY node_id");
  const current = currentHosts(reader, bootId);
  return revisions.flatMap(({ revisionId, profileName, hosts }) =>
    nodes.flatMap(({ nodeId }) => {
      const hostId = hosts.find((host) => current(nodeId, host));
      return hostId === undefined ? [] : [{ profileRevisionId: revisionId, profileName, nodeId, hostId }];
    }));
}

/** Видна ли субъекту названная задача тем же правилом, что строка доски. */
function taskVisible(reader: SqlReader, access: BoardAccess, taskId: string): boolean {
  const row = reader.get<ParentLink & { id: string }>("SELECT id, project_id, campaign_id, parent_id FROM task WHERE id = ?", [taskId]);
  if (row === undefined) return false;
  return readableProjects(reader, access).some((project) => project.id === row.project_id && project.visible(row));
}

/** `task.view`. Задача чужая и отсутствующая неразличимы. */
export function readAssignOptions(reader: SqlReader, access: BoardAccess, ports: AssignPorts, input: unknown): ReadResult<AssignOptions> {
  const request = InputSchema.safeParse(input);
  if (!request.success) return INVALID_INPUT;
  if (!taskVisible(reader, access, request.data.taskId)) return NOT_FOUND;
  const { revisions, corrupt } = published(reader);
  const { rows, total } = limited(pairs(reader, revisions, ports.bootId));
  return { ok: true, value: { options: rows, total, corrupt } };
}
