// Публичный порт модуля quality (P7-05). Остальные экспорты файлов — внутренние, совместимость по ним не обещана.
export type { EvidenceApplicability, EvidenceRecord, QResult, QualityError, QualityErrorCode, ProofKind, ProofProperty, Reaffirmation } from "./evidence.ts";
export type { EvidenceStage, ObligationKind } from "./simulated-flag.ts";
export type { ActorRef, ChangeFacts, FactedRecord, ReaffirmRequest, ReleaseTarget, Verdict } from "./applicability.ts";
export type {
  ChangeContext, CriteriaChangeResult, Criterion, CriterionChange, CriterionCover, CriterionDecision, EvidenceCompleteProjection,
  LinkedEvidence, NewCriterion, TaskEvidenceView,
} from "./criteria.ts";
export type { ProofCriterion, ProofReason, ProofSubject, ProofVerdict } from "./proof.ts";
export type { CriterionWrite } from "./criterion-write.ts";

import { Snapshot, schema } from "./input-snapshot.ts";
import * as evidence from "./evidence.ts";
import * as review from "./applicability.ts";
import * as criteria from "./criteria.ts";
import * as proof from "./proof.ts";
import { checkSimulation as simulation } from "./simulated-flag.ts";
import { writeCriterionChange as write } from "./criterion-write.ts";

const unavailable = (fields?: string[]) => evidence.qfail("snapshot_unavailable", "Не удалось получить достоверный снимок.", fields);
const invalid = () => evidence.qfail("invalid_evidence", "Неверная запись доказательства.");
const wrongChange = () => evidence.qfail("invalid_criterion", "Неверное изменение критерия.");
const no = (reason: proof.ProofReason): proof.ProofVerdict => ({ applicable: false, reason });

export const validateEvidence: typeof evidence.validateEvidence = input => {
  const e = new Snapshot().read(input, schema.evidenceFields);
  return e.ok ? evidence.validateEvidence(e.value) : invalid();
};
export const validateNewEvidence: typeof evidence.validateNewEvidence = input => {
  const e = new Snapshot().read(input, schema.evidenceFields);
  return e.ok ? evidence.validateNewEvidence(e.value) : invalid();
};
export const checkSimulation: typeof simulation = (input, kind, stage) => {
  const s = new Snapshot();
  const e = s.read(input, schema.evidenceFields);
  if (!e.ok) return invalid();
  const validated = evidence.validateEvidence(e.value);
  if (!validated.ok) return validated;
  const k = s.read(kind, schema.kind);
  const at = s.read(stage, schema.stage);
  if (!k.ok || !at.ok) return evidence.qfail("simulated_evidence_denied", "Неизвестный вид или этап проверки.");
  return simulation(validated.value, k.value, at.value);
};
export const checkProofSufficiency: typeof evidence.checkProofSufficiency = (property, kinds) => {
  const s = new Snapshot();
  const p = s.read(property, schema.property);
  const k = s.read(kinds, schema.kinds);
  if (!p.ok || !k.ok) return evidence.qfail("insufficient_check_type", "Недостоверный вид проверки.");
  return evidence.checkProofSufficiency(p.value, k.value);
};

function assessment<T>(apply: (e: evidence.EvidenceRecord, f: review.ChangeFacts) => T) {
  return (record: evidence.EvidenceRecord, facts: review.ChangeFacts) => {
    const s = new Snapshot();
    const e = s.read(record, schema.evidence);
    const f = s.read(facts, schema.facts);
    return e.ok && f.ok ? apply(e.value, f.value) : unavailable();
  };
}
export const assessApplicability: typeof review.checkedAssessment = assessment(review.checkedAssessment);
export const reassess: typeof review.checkedReassessment = assessment(review.checkedReassessment);

export const markNeedsReview: typeof review.checkedBatch = items => {
  const batch = new Snapshot().read(items, schema.batch);
  if (batch.ok) return review.checkedBatch(batch.value);
  const i = batch.error.index;
  return unavailable(i === undefined ? undefined : ["#" + i]);
};
export const reaffirm: typeof review.reaffirm = (record, request) => {
  const s = new Snapshot();
  const e = s.read(record, schema.evidence);
  if (!e.ok) return unavailable();
  const r = s.read(request, schema.request);
  if (r.ok) return review.reaffirm(e.value, r.value);
  if (r.error.access || r.error.part !== "confirmation") return unavailable();
  return evidence.qfail("invalid_reaffirmation", "Неполные данные подтверждения.");
};
export const supersede: typeof review.supersede = (record, id) => {
  const e = new Snapshot().read(record, schema.evidenceFields);
  return e.ok && typeof id === "string" ? review.supersede(e.value, id) : invalid();
};
export const checkApplicabilityForRelease: typeof review.checkApplicabilityForRelease = (records, target) => {
  const s = new Snapshot();
  const list = s.read(records, schema.release);
  const scope = s.read(target, schema.target);
  return list.ok && scope.ok ? review.checkApplicabilityForRelease(list.value, scope.value) : unavailable();
};

export const applyCriterionChange: typeof criteria.applyCriterionChange = (list, change, context) => {
  const s = new Snapshot();
  const active = s.read(list, schema.active);
  if (!active.ok) return unavailable();
  const x = s.read(change, schema.change);
  if (!x.ok) return x.error.access ? unavailable() : wrongChange();
  const h = s.read(context, schema.context);
  return h.ok ? criteria.applyCriterionChange(active.value, x.value, h.value) : unavailable();
};
export const writeCriterionChange: typeof write = (unit, input) => {
  const w = new Snapshot().read(input, schema.write);
  if (w.ok) return write(unit, w.value);
  return !w.error.access && w.error.part === "change" ? wrongChange() : unavailable();
};

export const decideProof: typeof proof.decideProof = (record, cover, subject) => {
  const s = new Snapshot();
  const goal = s.read(subject, schema.subject);
  if (!goal.ok) return no("subject_invalid");
  const e = s.read(record, schema.evidence);
  if (!e.ok) return no("record_invalid");
  if (cover === undefined && !goal.value.criterion) return proof.decideProof(e.value, undefined, goal.value);
  const links = s.read(cover, schema.covers);
  return links.ok ? proof.decideProof(e.value, links.value, goal.value) : no("criterion_mismatch");
};

function member(task: criteria.TaskEvidenceView, c: criteria.Criterion) {
  const matches = task.criteria.filter(item => item.id === c.id);
  const row = matches[0];
  return matches.length === 1 && c.task_id === task.task_id && row.task_id === c.task_id &&
    row.version === c.version && row.text === c.text && row.mandatory === c.mandatory &&
    row.changed_by === c.changed_by && row.obligation_kind === c.obligation_kind;
}

export const criterionVerdict: typeof criteria.criterionVerdict = (task, criterion) => {
  const s = new Snapshot();
  const t = s.read(task, schema.task);
  if (!t.ok) {
    if (t.error.part === "record") return no("record_invalid");
    return no(t.error.part === "cover" ? "criterion_mismatch" : "subject_invalid");
  }
  const c = s.read(criterion, schema.criterion);
  if (!c.ok) return no("subject_invalid");
  if (!member(t.value, c.value)) return no("criterion_mismatch");
  return criteria.criterionVerdict(t.value, c.value);
};

export const evidenceCompleteProjection: typeof criteria.evidenceCompleteProjection = task => {
  const s = new Snapshot();
  const view = s.read(task, schema.view);
  if (!view.ok) return { evidence_complete: false, missing: [] };
  const t = s.read(task, schema.task);
  if (t.ok) return criteria.evidenceCompleteProjection(t.value);
  return { evidence_complete: false, missing: view.value.criteria.filter(c => c.mandatory).map(c => c.id) };
};
export const missingEvidence: typeof criteria.missingEvidence = task => [...evidenceCompleteProjection(task).missing];
export const evidenceComplete: typeof criteria.evidenceComplete = task => evidenceCompleteProjection(task).evidence_complete;

export const blockerSatisfied: typeof criteria.blockerSatisfied = (kind, taskId, sha, records) => {
  const s = new Snapshot();
  const k = s.read(kind, schema.text);
  if (!k.ok) return "unresolved";
  if (k.value !== "blocks") return "not_applicable";
  const task = s.read(taskId, schema.text);
  const candidate = s.read(sha, schema.text);
  const list = s.read(records, schema.records);
  if (!task.ok || !candidate.ok || !list.ok) return "unresolved";
  return criteria.blockerSatisfied(k.value, task.value, candidate.value, list.value);
};
