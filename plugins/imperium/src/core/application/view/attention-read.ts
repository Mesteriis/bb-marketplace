// P4-14: раунды сверки, ждущие владельца, для панели (`view.attention`) — записи формы `AttentionItem` P4-06. Раунды
// читает сверка (`openRounds`), её подаёт обёртка: `application` оркестрацию не импортирует. Права `task.view` и
// `history.view` вместе проверяет обёртка P3C-06 и подаёт перечень проектов, где есть оба. Тексты вопросов — недоверенные
// данные; из раунда и вопроса отдаются только названные здесь поля.
import { z } from "zod";
import { ref } from "../../domain/vocab.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { INVALID_INPUT, mayRead, NOT_FOUND, type ReadResult } from "./journal-read.ts";
import { readPipelineWaiting, type PipelineWaiting } from "./pipeline-read.ts";

export interface AttentionRound {
  readonly originNodeId: string;
  readonly seq: number;
  readonly intentId: string;
  readonly intentKind: "spawn" | "send";
  readonly attemptId: string | null;
  readonly projectId: string | null;
  readonly candidates: readonly { readonly nodeId: string; readonly threadId: string }[];
  readonly question: { readonly text: string; readonly taskIds: readonly string[]; readonly projectId: string | null } | null;
}

export type RoundsSource = (reader: SqlReader) => { readonly ok: true; readonly rounds: readonly AttentionRound[] } | { readonly ok: false };

/** Вопрос конвейера (T1575): отвечают на него в окне заявки, здесь — куда идти и почему. */
export interface PipelineRecord {
  readonly id: string;
  readonly dedupeKey: string;
  readonly rev: number;
  readonly kind: "pipeline";
  /** Заявка и, у вопроса карточки, её номер и название. */
  readonly text: string;
  readonly options: readonly never[];
  readonly recommendedOptionId: null;
  readonly blockedTaskIds: readonly string[];
  readonly dangerous: false;
  readonly source: "pipeline";
  readonly reconcile: null;
  readonly pipeline: {
    readonly runId: string;
    readonly cardId: string | null;
    readonly reason: string;
    readonly params: Record<string, string | number>;
    readonly since: number;
    readonly actions: readonly string[];
  };
}

export interface ReconcileRecord {
  readonly id: string;
  readonly dedupeKey: string;
  readonly rev: number;
  readonly kind: "reconcile";
  /** Текст открытого вопроса; пусто — вопроса нет, подпись даёт панель. */
  readonly text: string;
  readonly options: readonly never[];
  readonly recommendedOptionId: null;
  readonly blockedTaskIds: readonly string[];
  readonly dangerous: true;
  readonly source: "reconcile";
  readonly reconcile: {
    readonly intentId: string;
    readonly intentKind: "spawn" | "send";
    readonly openedSeq: number;
    readonly candidates: readonly { readonly nodeId: string; readonly threadId: string }[];
    /** Среда host попытки не даёт гарантии (не `G`). */
    readonly advisory: boolean;
  };
}

export type AttentionRecord = ReconcileRecord | PipelineRecord;

export interface AttentionRead {
  readonly items: readonly AttentionRecord[];
  readonly total: number;
  readonly truncated: boolean;
}

const MAX_ITEMS = 50;
const MAX_CANDIDATES = 20;
const MAX_TASKS = 50;
const MAX_TEXT = 4000;

const InputSchema = z.strictObject({ projectId: ref });

const taskOfAttempt = (reader: SqlReader, attemptId: string | null) =>
  attemptId === null ? undefined : reader.get<{ task_id: string; project_id: string }>(
    "SELECT a.task_id, t.project_id FROM execution_attempt a JOIN task t ON t.id = a.task_id WHERE a.id = ?",
    [attemptId],
  );

const inProject = (reader: SqlReader, taskId: string, projectId: string): boolean =>
  reader.get("SELECT 1 AS x FROM task WHERE id = ? AND project_id = ?", [taskId, projectId]) !== undefined;

function advisory(reader: SqlReader, attemptId: string | null): boolean {
  const environment = attemptId === null ? undefined : reader.get<{ mode: string }>(
    "SELECT h.env_mode AS mode FROM execution_attempt a JOIN host_environment h ON h.node_id = a.node_id AND h.host_id = a.host_id WHERE a.id = ?",
    [attemptId],
  );
  return environment?.mode !== "G";
}

/** Вопрос и задачи другого проекта не отдаются, даже если на них ссылается раунд этого проекта. */
function recordOf(reader: SqlReader, round: AttentionRound, projectId: string): ReconcileRecord {
  const question = round.question?.projectId === projectId ? round.question : null;
  const attemptTask = taskOfAttempt(reader, round.attemptId)?.task_id;
  const tasks = [...new Set([...(attemptTask === undefined ? [] : [attemptTask]), ...(question?.taskIds ?? [])])];
  return {
    id: round.intentId,
    dedupeKey: `reconcile:${round.originNodeId}:${round.intentId}`,
    rev: round.seq,
    kind: "reconcile",
    text: [...(question?.text ?? "")].slice(0, MAX_TEXT).join(""),
    options: [],
    recommendedOptionId: null,
    blockedTaskIds: tasks.filter((id) => inProject(reader, id, projectId)).slice(0, MAX_TASKS),
    dangerous: true,
    source: "reconcile",
    reconcile: {
      intentId: round.intentId, intentKind: round.intentKind, openedSeq: round.seq,
      candidates: round.candidates.slice(0, MAX_CANDIDATES), advisory: advisory(reader, round.attemptId),
    },
  };
}

function pipelineRecord({ runId, runTitle, rev, card, cardId, reason, params, since, actions }: PipelineWaiting): PipelineRecord {
  const id = `pipeline:${runId}:${cardId ?? ""}`;
  return {
    id, dedupeKey: `${id}:${since}`, rev, kind: "pipeline",
    text: [...(card === null ? runTitle : `${runTitle}: №${card.no} ${card.title}`)].slice(0, MAX_TEXT).join(""),
    options: [], recommendedOptionId: null, blockedTaskIds: cardId === null ? [] : [cardId], dangerous: false, source: "pipeline", reconcile: null,
    pipeline: { runId, cardId, reason, params, since, actions },
  };
}

export function readAttention(
  reader: SqlReader, allowed: ReadonlySet<string>, input: unknown, rounds: RoundsSource,
): ReadResult<AttentionRead> | { readonly ok: false; readonly code: "projection_invalid" } {
  const request = InputSchema.safeParse(input);
  if (!request.success) return INVALID_INPUT;
  const { projectId } = request.data;
  if (!mayRead(allowed, projectId) || reader.get("SELECT 1 AS x FROM project WHERE id = ?", [projectId]) === undefined) return NOT_FOUND;
  const open = rounds(reader);
  // Испорченную очередь пустой не показывают.
  if (!open.ok) return { ok: false, code: "projection_invalid" };
  // Раунд без проекта и без попытки ничьим не считается.
  const own = open.rounds
    .filter((round) => (round.projectId ?? taskOfAttempt(reader, round.attemptId)?.project_id) === projectId)
    .sort((a, b) => a.seq - b.seq);
  // Раунды сверки впереди: они опасные; вопросы конвейера — по давности.
  const asked = readPipelineWaiting(reader, projectId).map(pipelineRecord);
  const items = [...own.slice(0, MAX_ITEMS).map((round) => recordOf(reader, round, projectId)), ...asked].slice(0, MAX_ITEMS);
  const total = own.length + asked.length;
  return { ok: true, value: { items, total, truncated: total > items.length } };
}
