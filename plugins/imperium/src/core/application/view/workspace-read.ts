// P4-13 (1): рабочая область проекта — привязки, кампании с числом задач по фазам, попытки по состояниям. Только чтение.
// Расход: источника в коде нет (`context_measure` ведёт P7-03), поэтому всегда `null`.
import { z } from "zod";
import { EXECUTION_STATES, ref, TASK_PHASES } from "../../domain/vocab.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { INVALID_INPUT, mayRead, NOT_FOUND, type ReadResult } from "./journal-read.ts";

type Counts<K extends string> = Record<K, number>;

export interface Binding {
  readonly id: string;
  readonly nodeId: string;
  readonly bbProjectId: string;
  readonly sourceRef: string | null;
  readonly baseCommit: string | null;
  readonly state: string;
  readonly rev: number;
}

export interface CampaignSummary {
  readonly id: string;
  readonly title: string;
  readonly goal: string | null;
  readonly state: string;
  readonly rev: number;
  readonly tasksTotal: number;
  readonly tasksByPhase: Counts<(typeof TASK_PHASES)[number]>;
  /** Действует заморозка новых назначений на кампанию либо её проект. */
  readonly frozen: boolean;
  readonly ownFreeze: boolean;
  readonly pipeline: boolean;
}

export interface Workspace {
  readonly project: { readonly id: string; readonly name: string; readonly rev: number };
  readonly bindings: readonly Binding[];
  readonly campaigns: readonly CampaignSummary[];
  readonly attemptsByState: Counts<(typeof EXECUTION_STATES)[number]>;
  readonly spend: null;
  readonly frozenScopes: { readonly project: boolean; readonly node: string | null };
}

const zeros = <K extends string>(keys: readonly K[]): Counts<K> => Object.fromEntries(keys.map((key) => [key, 0])) as Counts<K>;

/** Считаются только задачи этого проекта: задача другого проекта в его кампании не раскрывается. */
function campaigns(reader: SqlReader, projectId: string): CampaignSummary[] {
  const phases = new Map<string, Counts<(typeof TASK_PHASES)[number]>>();
  const counted = reader.all<{ campaign_id: string; phase: (typeof TASK_PHASES)[number]; n: number }>(
    "SELECT campaign_id, phase, COUNT(*) AS n FROM task WHERE project_id = ? GROUP BY campaign_id, phase",
    [projectId],
  );
  for (const { campaign_id, phase, n } of counted) {
    const of = phases.get(campaign_id) ?? zeros(TASK_PHASES);
    of[phase] = n;
    phases.set(campaign_id, of);
  }
  type Row = Omit<CampaignSummary, "tasksTotal" | "tasksByPhase" | "frozen" | "ownFreeze" | "pipeline"> & {
    frozen: number; ownFreeze: number; pipeline: number;
  };
  const rows = reader.all<Row>(
    `SELECT c.id, c.title, c.goal, c.state, c.rev,
       EXISTS (SELECT 1 FROM meta m WHERE m.key IN ('freeze_new:campaign:' || c.id, 'freeze_new:project:' || c.project_id)) AS frozen,
       EXISTS (SELECT 1 FROM meta m WHERE m.key = 'freeze_new:campaign:' || c.id) AS ownFreeze,
       EXISTS (SELECT 1 FROM pipeline_run r WHERE r.campaign_id = c.id) AS pipeline
     FROM campaign c WHERE c.project_id = ? ORDER BY c.created_at, c.id`, [projectId],
  );
  return rows.map(({ frozen, ownFreeze, pipeline, ...row }) => {
    const tasksByPhase = phases.get(row.id) ?? zeros(TASK_PHASES);
    return {
      ...row, tasksTotal: Object.values(tasksByPhase).reduce((sum, n) => sum + n, 0), tasksByPhase,
      frozen: frozen === 1, ownFreeze: ownFreeze === 1, pipeline: pipeline === 1,
    };
  });
}

/** Какие состояния считаются занятыми, чтение не решает: это правило допуска запуска (P3D-10). */
function attemptsByState(reader: SqlReader, projectId: string): Workspace["attemptsByState"] {
  const out = zeros(EXECUTION_STATES);
  const counted = reader.all<{ state: (typeof EXECUTION_STATES)[number]; n: number }>(
    "SELECT a.execution_state AS state, COUNT(*) AS n FROM execution_attempt a JOIN task t ON t.id = a.task_id WHERE t.project_id = ? GROUP BY a.execution_state",
    [projectId],
  );
  for (const { state, n } of counted) out[state] = n;
  return out;
}

const InputSchema = z.strictObject({ projectId: ref });

/** `campaign.view` и `task.view`. */
export function readWorkspace(reader: SqlReader, allowed: ReadonlySet<string>, input: unknown): ReadResult<Workspace> {
  const request = InputSchema.safeParse(input);
  if (!request.success) return INVALID_INPUT;
  const { projectId } = request.data;
  if (!mayRead(allowed, projectId)) return NOT_FOUND;
  const project = reader.get<{ id: string; name: string; rev: number }>("SELECT id, name, rev FROM project WHERE id = ?", [projectId]);
  if (!project) return NOT_FOUND;
  const bindings = reader.all<Binding>(
    "SELECT id, node_id AS nodeId, bb_project_id AS bbProjectId, source_ref AS sourceRef, base_commit AS baseCommit, state, rev FROM project_binding WHERE project_id = ? ORDER BY id",
    [projectId],
  );
  return {
    ok: true,
    value: {
      project, bindings, campaigns: campaigns(reader, projectId), attemptsByState: attemptsByState(reader, projectId), spend: null,
      frozenScopes: {
        project: reader.get("SELECT 1 FROM meta WHERE key = 'freeze_new:project:' || ?", [projectId]) !== undefined,
        node: reader.get<{ value: string }>(
          "SELECT n.value FROM meta n JOIN meta m ON m.key = 'freeze_new:node:' || n.value WHERE n.key = 'node_id'",
        )?.value ?? null,
      },
    },
  };
}
