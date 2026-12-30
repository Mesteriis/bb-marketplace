// Единое правило «не доказано, пока не доказано» (P7-05, заход 3).
// Любое отсутствующее, пустое, неизвестное или не совпавшее значение означает «доказательство не применимо».
// Через эту одну функцию идут оценка критерия, отбор для релиза и снятие `blocks`; второго правила в модуле нет.
// Чистая функция: фактов извне не читает, времени и окружения не знает; вход считается недоверенным.
import { assessedAt, dense, type EvidenceRecord, validateEvidence } from "./evidence.ts";

export type ProofReason =
  | "subject_invalid" | "record_invalid" | "task_mismatch" | "state_not_proven" | "candidate_mismatch" | "not_live_pass"
  | "criterion_mismatch";

export type ProofVerdict = { readonly applicable: true } | { readonly applicable: false; readonly reason: ProofReason };

export interface ProofCriterion {
  readonly id: string;
  readonly version: number;
  readonly text: string;
  readonly task_id: string;
}

/** Что требуется доказать: задача, целевой кандидат (SHA), допустимые состояния записи, строгость и (при оценке критерия) сам критерий. */
export interface ProofSubject {
  readonly task_id: string;
  readonly candidate_sha: string;
  readonly states: "current" | "current_or_reaffirmed";
  /** true: нужен живой `verified_by_run` + `pass` без имитации; false: судится только применимость. */
  readonly live_pass: boolean;
  readonly criterion?: ProofCriterion;
}

interface Ctx {
  readonly rec: EvidenceRecord;
  readonly cover: unknown;
  readonly s: ProofSubject;
}

const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

const criterionValid = (c: ProofCriterion | undefined): boolean =>
  c === undefined || (typeof c === "object" && c !== null && !Array.isArray(c) && text(c.id) && text(c.text) && text(c.task_id) && Number.isSafeInteger(c.version) && c.version > 0);

const subjectValid = (s: ProofSubject): boolean =>
  typeof s === "object" && s !== null && !Array.isArray(s) && text(s.task_id) && text(s.candidate_sha) && criterionValid(s.criterion) &&
  (s.states === "current" || s.states === "current_or_reaffirmed") && typeof s.live_pass === "boolean";

const taskCheck = ({ rec, s }: Ctx): ProofReason | undefined =>
  rec.task_id === s.task_id && (s.criterion === undefined || s.criterion.task_id === s.task_id) ? undefined : "task_mismatch";

const stateCheck = ({ rec, s }: Ctx): ProofReason | undefined => {
  if (rec.applicability === "current") return undefined;
  return rec.applicability === "reaffirmed" && s.states === "current_or_reaffirmed" ? undefined : "state_not_proven";
};

const candidateCheck = ({ rec, s }: Ctx): ProofReason | undefined => (assessedAt(rec) === s.candidate_sha ? undefined : "candidate_mismatch");

const liveCheck = ({ rec, s }: Ctx): ProofReason | undefined =>
  !s.live_pass || (rec.level === "verified_by_run" && rec.result === "pass" && rec.simulated === false) ? undefined : "not_live_pass";

const covers = (cover: unknown, c: ProofCriterion): boolean =>
  !!dense(cover as readonly unknown[])?.some((x: unknown) => {
    const e = x as { criterion_id?: unknown; criterion_version?: unknown; criterion_text?: unknown } | null;
    return e !== null && typeof e === "object" && !Array.isArray(e) && e.criterion_id === c.id && e.criterion_version === c.version && e.criterion_text === c.text;
  });

const coverCheck = ({ cover, s }: Ctx): ProofReason | undefined =>
  s.criterion === undefined || covers(cover, s.criterion) ? undefined : "criterion_mismatch";

const CHECKS: readonly ((c: Ctx) => ProofReason | undefined)[] = [taskCheck, stateCheck, candidateCheck, liveCheck, coverCheck];

const no = (reason: ProofReason): ProofVerdict => ({ applicable: false, reason });

/**
 * Решение: факты → вердикт с причиной. Применимо только когда предмет и запись полны (запись проходит валидацию целиком),
 * задача, состояние, кандидат, живой pass и покрытие критерия (id, версия, текст) совпали.
 */
export function decideProof(record: unknown, cover: unknown, subject: ProofSubject): ProofVerdict {
  if (!subjectValid(subject)) return no("subject_invalid");
  const parsed = validateEvidence(record);
  if (!parsed.ok) return no("record_invalid");
  const ctx: Ctx = { rec: parsed.value, cover, s: subject };
  for (const check of CHECKS) {
    const reason = check(ctx);
    if (reason !== undefined) return no(reason);
  }
  return { applicable: true };
}
