import { INTRODUCTION_BINDING_MATCH } from "../../storage/pipeline-introduction.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { appendEvent } from "../../storage/journal.ts";
import { cleanerOf } from "../../storage/sanitizer.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import type { ChannelEvidence, CommandActor } from "../envelope.ts";
import type { Guard } from "../execute.ts";
import type { CommandFacts } from "../registry.ts";
import type { Result } from "../result.ts";
import { readBasis } from "../subject.ts";
import type { CallEnvelope } from "../transports/rpc-schemas.ts";
import { ReportPayload } from "../result-report-payload.ts";

type ToolEvidence = Extract<ChannelEvidence, { channel: "tool" }>;
interface Former {
  id: string;
  rev: number;
  task_rev: number;
  project_id: string;
  campaign_id: string;
  profile_revision_id: string;
}

export function canRecordLateReport(result: Result): boolean {
  const error = result.error;
  return result.status === "rejected" && error?.code === "permission_denied" && !error.retryable
    && error.params.reason === "assurance_too_low";
}

function formerOf(tx: Tx, evidence: ToolEvidence, task: string, bbProjectId: string): Former | undefined {
  const { nodeId, threadId } = evidence;
  if (readBasis(tx, nodeId, threadId).kind !== "none") return undefined;
  return tx.get<Former>(
    `SELECT a.id, a.rev, t.rev AS task_rev, t.project_id, t.campaign_id, s.profile_revision_id
     FROM execution_attempt a JOIN assignment s ON s.id = a.assignment_id AND s.task_id = a.task_id
     JOIN task t ON t.id = a.task_id
     JOIN execution_attempt newer ON newer.id = t.current_attempt_id AND newer.task_id = t.id AND newer.attempt_no > a.attempt_no
     JOIN pipeline_run r ON r.campaign_id = t.campaign_id
     JOIN pipeline_card c ON c.task_id = t.id AND c.campaign_id = r.campaign_id
     WHERE a.thread_node_id = ? AND a.thread_id = ? AND a.node_id = ? AND s.assignee_node_id = ?
       AND t.id = ? AND t.phase NOT IN ('cancelled', 'archived') AND r.state <> 'stopped'
       AND a.execution_state IN ('stop_requested', 'stopped', 'finished', 'failed_agent', 'failed_infra', 'lost', 'superseded')
       AND EXISTS (SELECT 1 FROM project_binding b WHERE b.project_id = t.project_id AND b.node_id = a.node_id
         AND b.bb_project_id = ? AND b.state = 'active'
         AND ${INTRODUCTION_BINDING_MATCH})
       AND NOT EXISTS (SELECT 1 FROM execution_attempt other WHERE other.thread_node_id = a.thread_node_id
         AND other.thread_id = a.thread_id AND other.id <> a.id)`,
    [nodeId, threadId, nodeId, nodeId, task, bbProjectId],
  );
}

interface Delivery {
  readonly envelope: CallEnvelope;
  readonly evidence: ToolEvidence;
  readonly bbProjectId: string;
  readonly now: number;
  readonly guard: Guard;
  readonly newId: () => string;
  readonly touch: (tx: Tx, campaignId: string) => void;
}

/** Прежнее назначение здесь служит только для проверки права на запись в историю. */
function reportActor(tx: Tx, { evidence, envelope, guard, now }: Delivery, task: string, former: Former): CommandActor | undefined {
  const assurance = "A1claimed";
  const actor: CommandActor = {
    kind: "agent", id: `attempt:${former.id}`, via: "tool", assurance, attempt_id: former.id,
    thread_ref: { nodeId: evidence.nodeId, localId: evidence.threadId },
  };
  const facts: CommandFacts = {
    commandId: envelope.command_id, requestHash: sha256Hex(canonicalJson(envelope)), assurance,
    basis: { type: "attempt", id: former.id, taskId: task, profileRevisionId: former.profile_revision_id }, ownerProof: undefined,
  };
  const scope = { project: former.project_id, campaign: former.campaign_id, task };
  const request = { name: envelope.name, actor, scope, attemptId: former.id, now, reader: tx, facts };
  return ["task.view", "result.report"].every((action) => guard({ ...request, action }).allowed) ? actor : undefined;
}

const SUMMARY_LIMIT = 500;

/** Один отпечаток на очищенный текст и результат одной попытки. Журнал и сигнал чтения пишутся вместе. */
export function recordLateReport(tx: Tx, delivery: Delivery): void {
  const { envelope, evidence, bbProjectId, now, newId, touch } = delivery;
  const task = envelope.scope.task;
  const body = ReportPayload.safeParse(envelope.payload);
  if (envelope.name !== "result.report" || task === undefined || !body.success || body.data.proposal !== undefined) return;
  const former = formerOf(tx, evidence, task, bbProjectId);
  if (former === undefined) return;
  const actor = reportActor(tx, delivery, task, former);
  if (actor === undefined) return;
  const clean = cleanerOf(tx)?.text(body.data.summary);
  const summary = clean === undefined ? null : [...clean].slice(0, SUMMARY_LIMIT).join("");
  const payload = { task_id: task, attempt_id: former.id, result: body.data.result, summary };
  const fingerprint = sha256Hex(canonicalJson({ ...payload, summary: clean ?? null }));
  if (tx.get("SELECT 1 FROM event WHERE action = 'attempt.late_report' AND result = 'ok' AND json_extract(payload_json, '$.fingerprint') = ?", [fingerprint])) return;
  appendEvent(tx, {
    id: newId(), originNodeId: evidence.nodeId, sourceTs: now, receivedTs: now,
    confidence: "reported", actor: { ...actor }, action: "attempt.late_report", result: "ok", correlationId: envelope.correlation_id,
    entityRefs: [{ type: "task", id: task, rev: former.task_rev }, { type: "attempt", id: former.id, rev: former.rev }],
    payload: { ...payload, fingerprint },
  });
  touch(tx, former.campaign_id);
}
