import type { CheckDigestRenderer } from "../../domain/check-digest.ts";
import { isResearch } from "../../domain/pipeline-research.ts";
import type { RequestBranchPort, RequestBranchTarget } from "../../ports/request-branch.ts";
import { authorAllowsSpecialist, readSpecialist, specialistProfile, type SpecialistPacket } from "../../storage/pipeline-specialist.ts";
import { blockedFindings } from "../../storage/pipeline-quality.ts";
import { lastTaskReport } from "../../storage/task-report.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";
import { isFrozen } from "../stop/freeze.ts";
import { mayReturn } from "./limits.ts";
import { independentSpecialist } from "./resume-roles.ts";
import { specialistPacket } from "./specialist-packet.ts";
import { readCard, readRun, readVersion } from "./store.ts";
import type { PipelineCard, ThreadTurn } from "./types.ts";

interface Origin {
  readonly rev: number;
  readonly attempt: string;
  readonly assignment: string;
  readonly thread: string;
  readonly node: string;
  readonly host: string;
  readonly profile: string;
  readonly provider_id: string;
  readonly model_id: string;
}

export interface SpecialistCause {
  readonly reason: string;
  readonly step?: number;
  readonly kind?: string;
}

export interface PreparedSpecialist extends Origin {
  readonly card: PipelineCard;
  readonly limit: number;
  readonly specialist: string;
}

const ORIGIN = `SELECT t.rev, a.id AS attempt, a.assignment_id AS assignment, a.thread_id AS thread, a.node_id AS node, a.host_id AS host,
    x.profile_revision_id AS profile, s.provider_id, s.model_id
  FROM task t JOIN execution_attempt a ON a.id = t.current_attempt_id
  JOIN assignment x ON x.id = t.current_assignment_id AND x.id = a.assignment_id
  JOIN agent_profile_revision_source s ON s.revision_id = x.profile_revision_id
  WHERE t.id = ? AND t.phase = 'review' AND a.thread_id IS NOT NULL AND a.host_id IS NOT NULL
    AND a.execution_state IN ('running', 'awaiting_input', 'finished', 'stopped')`;
const DEFECTS: ReadonlySet<string> = new Set(["commands", "quality", "verdict", "merge_conflict", "report", "commit"]);
const COMMIT_DEFECTS: ReadonlySet<string> = new Set(["conflict_markers", "required_file_missing", "required_file_unchanged"]);

function commandDefect(reader: SqlReader, card: PipelineCard, step: number | undefined): boolean {
  return reader.get(
    `SELECT 1 FROM pipeline_check p JOIN check_result r ON r.run_id = p.run_id
     JOIN check_command_output o ON o.run_id = r.run_id AND o.criterion_id = r.criterion_id
     WHERE p.task_id = ? AND p.round = ? AND p.step = ? AND p.outcome = 'fail'
       AND r.result = 'fail' AND r.reason = 'command_failed' AND o.timed_out = 0 AND o.exit_code <> 0`,
    [card.task_id, card.round, step ?? -1],
  ) !== undefined;
}

const mergeDefect = (card: PipelineCard): boolean =>
  card.kind === "conflict" && card.merge?.round === card.round && card.merge.outcome === "conflict";

function confirmed(reader: SqlReader, card: PipelineCard, { reason, step, kind }: SpecialistCause): boolean {
  if (reason === "merge_conflict") return mergeDefect(card);
  if (reason === "commands") return commandDefect(reader, card, step);
  if (reason === "quality") return step !== undefined && blockedFindings(reader, { task_id: card.task_id, round: card.round, step }).length > 0;
  if (reason === "verdict") return reader.get(
    `SELECT 1 FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.subject_task_id = ? AND c.kind = 'verify'
      AND c.round = ? AND c.step = ? AND c.verdict = 'fail' AND t.phase = 'accepted'`, [card.task_id, card.round, step ?? -1],
  ) !== undefined;
  if (reason === "report") return lastTaskReport(reader, card.task_id)?.result === "fail";
  return reason === "commit" && COMMIT_DEFECTS.has(kind ?? "");
}

function openCheck(reader: SqlReader, task: string, round: number): boolean {
  return reader.get(
    `SELECT 1 FROM pipeline_card c JOIN task t ON t.id = c.task_id WHERE c.subject_task_id = ? AND c.kind = 'verify'
     AND t.phase NOT IN ('accepted', 'cancelled', 'archived')
     UNION ALL SELECT 1 FROM pipeline_check WHERE task_id = ? AND round = ? AND finished_at IS NULL`, [task, task, round],
  ) !== undefined;
}

function eligible(card: PipelineCard | undefined, cause: SpecialistCause): card is PipelineCard {
  return card !== undefined && (card.kind === "work" || card.kind === "conflict") &&
    card.wait_reason === null && DEFECTS.has(cause.reason);
}

function stageFor(reader: SqlReader, card: PipelineCard, now: number) {
  const run = readRun(reader, card.campaign_id);
  if (run?.state !== "running" || (run.deadline_at ?? 0) <= now || run.stage_key !== card.stage_key || run.version === null) return undefined;
  const version = readVersion(reader, run.pipeline_id, run.version);
  if (version === undefined || isResearch(version)) return undefined;
  const stage = version.stages.find((one) => one.key === card.stage_key);
  return stage?.kind === "fanout" ? stage : undefined;
}

/** Снимок для передачи. Это же правило повторно выполняется в транзакции возврата. */
export function specialistCandidate(reader: SqlReader, taskId: string, cause: SpecialistCause, now: number): PreparedSpecialist | undefined {
  const card = readCard(reader, taskId);
  if (!eligible(card, cause) || card.head_commit === null || readSpecialist(reader, taskId) !== undefined) return undefined;
  const stage = stageFor(reader, card, now);
  if (stage === undefined || mayReturn(card.returns, stage.returns)) return undefined;
  return assignedSpecialist(reader, card, cause, stage);
}

function assignedSpecialist(reader: SqlReader, card: PipelineCard, cause: SpecialistCause, stage: Parameters<typeof independentSpecialist>[0]) {
  const owner = reader.get<Origin>(ORIGIN, [card.task_id]);
  if (owner === undefined || !independentSpecialist(stage, owner) || isFrozen(reader, card.task_id, owner.node)) return undefined;
  if (!authorAllowsSpecialist(reader, owner.profile) || openCheck(reader, card.task_id, card.round) || !confirmed(reader, card, cause)) return undefined;
  const specialist = specialistProfile(reader, owner.host, owner.provider_id, owner.model_id);
  return specialist === undefined ? undefined : { ...owner, card, limit: stage.returns, specialist };
}

interface HandoffPorts {
  readonly renderCheckDigest?: CheckDigestRenderer;
  readonly uow: UnitOfWork;
  readonly branch: Pick<RequestBranchPort, "workspaceOf" | "specialistEvidence">;
  turnStates(ids: readonly string[]): Promise<ReadonlyMap<string, ThreadTurn>>;
}

export type SpecialistIntent = {
  readonly previous_attempt: string;
  readonly previous_assignment: string;
  readonly packet: SpecialistPacket;
};

export async function collectSpecialist(ports: HandoffPorts, candidate: PreparedSpecialist, where: RequestBranchTarget, cause: SpecialistCause): Promise<SpecialistIntent | "merge_moved" | undefined> {
  const workspace = await ports.branch.workspaceOf(candidate.thread);
  const head = candidate.card.head_commit!;
  if (where.hostId !== candidate.host || !workspace.ok || workspace.value.hostId !== where.hostId) return undefined;
  const observed = (await ports.turnStates([candidate.thread])).get(candidate.thread);
  if (observed?.active !== false || (observed.seat !== "idle" && observed.seat !== "failed")) return undefined;
  const git = await ports.branch.specialistEvidence?.(where, workspace.value.path, head);
  if (!git?.ok) return undefined;
  const mergeHead = candidate.card.merge?.requestHead;
  if (cause.reason === "merge_conflict" && mergeHead !== git.value.runHead) return "merge_moved";
  const packet = ports.uow.read((reader) => specialistPacket(reader, candidate.card, cause, git.value, candidate.limit, ports.renderCheckDigest));
  return packet === undefined ? undefined : { previous_attempt: candidate.attempt, previous_assignment: candidate.assignment, packet };
}

export const specialistBaseKey = (taskId: string): string => `specialist-${taskId}`;


/** Пояснение к штатному вопросу у подходящей работы, которой нельзя передать последний заход. */
export function unavailableSpecialist(reader: SqlReader, taskId: string, cause: SpecialistCause, now: number): string | undefined {
  const card = readCard(reader, taskId);
  if (!eligible(card, cause) || readSpecialist(reader, taskId) !== undefined) return undefined;
  const stage = stageFor(reader, card, now);
  if (stage === undefined || !confirmed(reader, card, cause)) return undefined;
  if (card.head_commit === null) return "Нет зафиксированной вершины для последнего захода";
  const owner = reader.get<Origin>(ORIGIN, [taskId]);
  if (owner === undefined) return "Не удалось подтвердить сданную попытку";
  if (!independentSpecialist(stage, owner)) return "Для последнего захода нет независимой проверки";
  if (specialistProfile(reader, owner.host, owner.provider_id, owner.model_id) === undefined) return "На модели автора нет подходящего опубликованного профиля специалиста";
  return "Для последнего захода не удалось подтвердить чистую копию, вершину или права автора";
}

export function preparedSpecialistProfile(reader: SqlReader, taskId: string, round: number, intent: {
  readonly previous_attempt: string;
  readonly previous_assignment: string;
  readonly packet: { readonly cause: string; readonly step?: number | undefined; readonly head: string };
}, now: number, kind?: string): string | undefined {
  const { previous_attempt, previous_assignment, packet } = intent;
  const cause = { reason: packet.cause, ...(packet.step === undefined ? {} : { step: packet.step }), ...(kind === undefined ? {} : { kind }) };
  const next = specialistCandidate(reader, taskId, cause, now);
  return next?.card.round === round && next.card.head_commit === packet.head &&
    next.attempt === previous_attempt && next.assignment === previous_assignment ? next.specialist : undefined;
}
