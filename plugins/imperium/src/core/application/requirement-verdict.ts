// T1576 T2: наблюдения — кандидаты для проверки применимости в T3, сами по себе ничего не подтверждают.
import type { ReadTesterSubject, TestRequirements } from "../ports/test-requirements.ts";
import { requirementVerdictKey } from "../storage/pipeline-requirements.ts";
import { sha256Hex } from "../storage/hash-chain.ts";
import { cleanerOf } from "../storage/sanitizer.ts";
import type { SqlReader } from "../storage/sql-port.ts";
import type { Tx } from "../storage/unit-of-work.ts";
import { operationError, OperationError } from "./errors.ts";
import type { RequirementProof, ReviewVerifyPayload } from "./review-verify-payload.ts";
import { readRequirementVerdict, type Recorded } from "../storage/pipeline-requirement-verdict.ts";
export { readRequirementVerdict } from "../storage/pipeline-requirement-verdict.ts";

/** Проверка применимости смотрит на тот же круг предмета, запись старой проверки остаётся в истории. */
export function requirementChecks(reader: SqlReader, verifyTaskId: string): readonly RequirementProof[] {
  const saved = readRequirementVerdict(reader, verifyTaskId);
  if (saved === undefined) return [];
  const current = reader.get(
    `SELECT 1 FROM pipeline_card v JOIN pipeline_card s ON s.task_id = v.subject_task_id JOIN task t ON t.id = v.task_id
     JOIN execution_attempt a ON a.id = t.current_attempt_id AND a.task_id = t.id
     WHERE v.task_id = ? AND s.task_id = ? AND v.round = ? AND s.round = v.round AND v.verdict IS NOT NULL
       AND a.id = ? AND t.phase NOT IN ('cancelled', 'archived')`,
    [verifyTaskId, saved.subjectTaskId, saved.round, saved.attemptId],
  );
  if (current === undefined) return [];
  return saved.proofs.filter(({ state }) => state === "pass" || state === "prepared");
}

export function normalizedProofs(reader: SqlReader, proofs: readonly RequirementProof[]): RequirementProof[] {
  const clean = cleanerOf(reader as Tx);
  return proofs.map(({ id, state, command, neighbor, observed }) => ({
    id, state, ...(command === undefined ? {} : { command }), ...(neighbor === undefined ? {} : { neighbor }), observed: clean?.text(observed.trim()) ?? observed.trim(),
  })).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

const invalid = (id?: string): never => {
  throw new OperationError(operationError("invalid_payload", { field: "proofs", ...(id === undefined ? {} : { id }) }));
};

function validateProofs(proofs: readonly RequirementProof[], result: ReviewVerifyPayload["result"], plan: TestRequirements, count: number): void {
  if (new Set(proofs.map(({ id }) => id)).size !== proofs.length) invalid();
  for (const proof of proofs) {
    if (!plan.covers.includes(proof.id) || (proof.command ?? 0) > count || (result === "pass" && proof.state === "fail")) invalid(proof.id);
    if ((proof.state === "pass" || proof.state === "fail") && plan.related.some((card) => card.id === proof.id && !card.included)) invalid(proof.id);
  }
}

export function prepareRequirementVerdict(
  tx: Tx, ids: Pick<Recorded, "verifyTaskId" | "attemptId" | "subjectTaskId">, result: ReviewVerifyPayload["result"],
  supplied: readonly RequirementProof[], read: ReadTesterSubject<SqlReader> | undefined,
): Recorded {
  const subject = read?.(tx, ids.verifyTaskId, ids.subjectTaskId);
  if (subject === undefined) throw new OperationError(operationError("acceptance_not_permitted", { reason: "verify_work_required" }));
  const plan = subject.requirements ?? invalid();
  const head = subject.head ?? invalid();
  const pinned = subject.commands;
  validateProofs(supplied, result, plan, pinned.length);
  const proofs = normalizedProofs(tx, supplied);
  const numbers = new Set(proofs.flatMap(({ command }) => command === undefined ? [] : [command]));
  const commands = [...numbers].map((number) => ({ number, hash: sha256Hex(pinned[number - 1]!) }));
  return { ...ids, runId: subject.runId, round: subject.round, head, plan: plan.plan, proofs, commands };
}

export function saveRequirementVerdict(tx: Tx, verdict: Recorded, now: number): void {
  tx.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, 'pipeline')",
    [requirementVerdictKey(verdict.verifyTaskId), JSON.stringify(verdict), now, now]);
}
