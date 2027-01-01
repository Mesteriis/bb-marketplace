import { readJson } from "./json-read.ts";
import type { SqlValue } from "./sql-port.ts";

type Guard = readonly [column: string, ...acceptable: string[]];
export type JsonRef = readonly [column: string, path: string, type: string, when?: Guard];

// Закрытые пути в рабочих записях. "*" обходит только элементы массива.
export const REQUEST_JSON_REFS: Readonly<Record<string, readonly JsonRef[]>> = {
  live_run: [["report_json", "*.shot", "live_shot"]],
  question: [
    ["blocks_json", "*", "task"],
    ["options_json", "detail.attemptId", "execution_attempt"], ["options_json", "detail.dispatchId", "remote_dispatch"],
    ["options_json", "detail.outboxId", "outbox"], ["options_json", "detail.threadId", "thread"],
    ["options_json", "detail.thread.threadId", "thread"], ["options_json", "detail.threadIds.*", "thread"],
    ["options_json", "detail.threads.*", "thread"],
  ],
  decision: [
    ["subject_json", "question_id", "question", ["kind", "question.answer"]],
    ["subject_json", "draft_id", "product_contract_revision", ["kind", "contract_accept", "requirement_withdraw"]],
    ["subject_json", "requirement_id", "requirement", ["kind", "requirement_withdraw"]],
    ["subject_json", "changeId", "change_request", ["kind", "change_apply", "change_reject", "contract_reword"]],
    ["affected_json", "*", "task", ["kind", "question.answer"]],
    ["affected_json", "*", "product_contract_revision", ["kind", "contract_accept"]],
    ["affected_json", "*", "requirement", ["kind", "requirement_withdraw"]],
    ["affected_json", "*", "change_request", ["kind", "change_apply", "change_reject", "contract_reword"]],
  ],
  change_request: [
    ["impact_json", "source.threadId", "thread"],
    ["impact_json", "basis.contractRevisionId", "product_contract_revision"],
    ["impact_json", "basis.requirements.taskId", "task"], ["impact_json", "basis.plan.taskId", "task"],
    ["impact_json", "proposal.questionId", "question"], ["impact_json", "proposal.preparations.*.taskId", "task"],
    ["impact_json", "proposal.positions.*.fact.taskId", "task"],
    ["impact_json", "proposal.positions.*.fact.attemptId", "execution_attempt"],
    ["impact_json", "proposal.positions.*.fact.bundles.*", "context_bundle"],
    ["impact_json", "proposal.positions.*.fact.evidence.*", "evidence"],
    ["impact_json", "proposal.alternatives.*.preview.positions.*.fact.taskId", "task"],
  ],
  plan_revision: [
    ["diff_json", "from", "product_contract_revision"], ["diff_json", "to", "product_contract_revision"],
    ["diff_json", "added.*", "requirement"], ["diff_json", "withdrawn.*", "requirement"],
  ],
  product_contract_revision: [
    ["scope_json", "change_request_id", "change_request"], ["scope_json", "requirements.*.id", "requirement"],
  ],
  pipeline_card: [
    ["plan_json", "requirementsRevision.taskId", "task"], ["return_cause_json", "from_task_id", "task"],
    ["wait_params_json", "task", "task"], ["wait_params_json", "specialist_thread", "thread"],
  ],
  pipeline_run: [
    ["wait_params_json", "task", "task"],
    ["wait_params_json", "id", "change_request", ["wait_reason", "change_damaged"]],
  ],
  assignment: [["authority_json", "review_tasks.*", "task"]],
  outbox: [
    ["payload_json", "parentThreadId", "thread", ["kind", "thread.spawn"]],
    ["payload_json", "lifecycleOwnerThreadId", "thread", ["kind", "thread.spawn"]],
  ],
  evidence: [["requirement_ids_json", "*", "requirement"]],
  effective_agent_config: [["snapshot_json", "attempt_id", "execution_attempt"]],
};

export function jsonRefColumns(rules: readonly JsonRef[]): string[] {
  return rules.flatMap(([column, , , when]) => when ? [column, when[0]] : [column]);
}

function valuesAt(value: unknown, path: readonly string[]): readonly unknown[] {
  const [key, ...tail] = path;
  if (key === undefined) return [value];
  if (key === "*") return Array.isArray(value) ? value.flatMap(item => valuesAt(item, tail)) : [];
  if (!value || typeof value !== "object" || !Object.hasOwn(value, key)) return [];
  return valuesAt((value as Record<string, unknown>)[key], tail);
}

function accepts(row: Readonly<Record<string, SqlValue>>, when: Guard | undefined): boolean {
  if (!when) return true;
  const [column, ...acceptable] = when;
  const value = row[column];
  return typeof value === "string" && acceptable.includes(value);
}

export function jsonPointsInto(
  row: Readonly<Record<string, SqlValue>>, rules: readonly JsonRef[],
  matches: (type: string, id: unknown) => boolean,
): boolean {
  const documents = new Map<string, unknown>();
  return rules.some(([column, path, type, when]) => {
    if (!accepts(row, when)) return false;
    const raw = row[column];
    if (typeof raw !== "string") return false;
    if (!documents.has(column)) documents.set(column, readJson(raw));
    return valuesAt(documents.get(column), path.split(".")).some(id => matches(type, id));
  });
}
