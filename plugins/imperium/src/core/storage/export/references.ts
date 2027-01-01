import type { RequestSnapshot } from "../../domain/request-transfer.ts";

type Ref = RequestSnapshot["journal"][number]["refs"][number];
const keyOf = ({ type, id }: Ref) => type + ":" + id;

export function localReferences(one: RequestSnapshot): Ref[] {
  return [
    { type: "campaign", id: one.request.id }, { type: "pipeline_run", id: one.request.id },
    ...one.cards.flatMap(({ id }) => [{ type: "task", id }, { type: "pipeline_card", id }]),
    ...one.requirements.map(({ id }) => ({ type: "requirement", id })),
    ...one.contracts.map(({ id }) => ({ type: "product_contract_revision", id })),
    ...one.decisions.map(({ id }) => ({ type: "decision", id })),
    ...one.changes.map(({ id }) => ({ type: "change_request", id })),
    ...one.journal.map(({ id }) => ({ type: "event", id })),
    ...one.questions.map(({ id }) => ({ type: "question", id })),
    ...one.executions.map(({ id }) => ({ type: "execution_attempt", id })),
    ...one.evidence.map(({ id }) => ({ type: "evidence", id })),
    ...one.artifacts.map(({ id }) => ({ type: "artifact", id })),
    ...one.acceptance.map(({ id }) => ({ type: "acceptance", id })),
    ...one.checkResults.map(({ criterionId: id }) => ({ type: "criterion", id })),
    ...one.profiles.map(({ id }) => ({ type: "profile_revision", id })),
  ];
}

const maybe = (type: string, id: string | null): Ref[] => id === null ? [] : [{ type, id }];

export function missingReferences(one: RequestSnapshot, local = new Set(localReferences(one).map(keyOf))): Ref[] {
  const edges = [
    ...(one.reviewFindings ?? []).map(({ taskId: id }) => ({ type: "pipeline_card", id })),
    ...one.cards.flatMap(({ parentId }) => maybe("task", parentId)),
    ...one.dependencies.map(({ dependsOn: id }) => ({ type: "task", id })),
    ...one.requirements.flatMap(({ contractId }) => maybe("product_contract_revision", contractId)),
    ...one.requirementLinks.flatMap(({ requirementId, taskId, evidenceId }) => [
      { type: "requirement", id: requirementId }, ...maybe("task", taskId), ...maybe("evidence", evidenceId),
    ]),
    ...one.questions.flatMap(({ blockTaskIds }) => blockTaskIds.map((id) => ({ type: "task", id }))),
    ...one.evidence.flatMap(({ requirementIds }) => requirementIds.map((id) => ({ type: "requirement", id }))),
    ...one.checkResults.flatMap(({ evidenceId }) => maybe("evidence", evidenceId)),
    ...one.executions.flatMap(({ profileId }) => maybe("profile_revision", profileId)),
    ...one.journal.flatMap(({ refs }) => refs),
  ];
  return [...new Map(edges.filter((ref) => !local.has(keyOf(ref))).map((ref) => [keyOf(ref), ref])).values()];
}

export function linkSnapshot(one: RequestSnapshot): RequestSnapshot {
  return { ...one, missing: missingReferences(one) };
}
