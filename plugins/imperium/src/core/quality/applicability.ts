// Применимость доказательств (ADR-0012 §5, R16): правила «факты → вердикт» без чтения времени и окружения.
// Все входы — значения: SHA базы и кандидата, изменённые пути, эталоны, время решения (`at`) подаёт вызывающий.
// `reaffirmed` ставит ревьюер, не автор; прежние записи не изменяются — функции возвращают новую запись.
import { assessedAt, dataObject, dense, baselineCommit, type EvidenceRecord, isCanonicalPath, qfail, qok, type QResult, type QualityError, type Reaffirmation, validateEvidence } from "./evidence.ts";
import { decideProof } from "./proof.ts";

export type ReviewTrigger =
  | "foreign_base" | "candidate_unknown" | "diff_invalid" | "covers_paths" | "contract_rev_id" | "env_fingerprint" | "test_version";

/**
 * Факты «сейчас». `base_sha` — база, от которой посчитан `changed_paths`; она обязана совпасть с фиксацией записи
 * (`baselineCommit`), иначе diff чужой. `candidate_sha` — проверяемый кандидат. Остальные поля — текущие значения
 * для сравнения с записанными.
 */
export interface ChangeFacts {
  readonly base_sha: string;
  readonly candidate_sha: string;
  readonly changed_paths: readonly string[];
  readonly contract_rev_id: string;
  readonly env_fingerprint: string;
  readonly test_version: string;
}

/** Субъект: идентичность по `id`, профилю и попытке (как в разделении обязанностей, ADR-0006 §4). */
export interface ActorRef {
  readonly id: string;
  readonly profile_id?: string;
  readonly attempt_id?: string;
}

const given = (v: string | undefined): v is string => typeof v === "string" && v.trim() !== "";

/** Тот же субъект: совпал `id`, либо профиль, либо попытка (заданные и непустые с обеих сторон). */
export const sameActor = (a: ActorRef, b: ActorRef): boolean =>
  (given(a.id) && a.id === b.id) ||
  (given(a.profile_id) && a.profile_id === b.profile_id) ||
  (given(a.attempt_id) && a.attempt_id === b.attempt_id);

/** Субъект назван: без непустого `id` идентичность не установлена. */
export const knownActor = (a: ActorRef): boolean => dataObject(a) && given(a.id) &&
  (a.profile_id === undefined || given(a.profile_id)) && (a.attempt_id === undefined || given(a.attempt_id));

export interface Verdict {
  readonly applicability: EvidenceRecord["applicability"];
  /** Причины перевода в `needs_review`; пусто — применимость не изменилась. */
  readonly reasons: readonly ReviewTrigger[];
  /** Кандидат, для которого вердикт вынесен; `null` — вердикт не выносился (запись не подлежит пересмотру). */
  readonly assessed_candidate: string | null;
}

const validDiff = (paths: readonly string[]): boolean => dense(paths)?.every(isCanonicalPath) === true;
const complete = (f: ChangeFacts): boolean =>
  [f?.base_sha, f?.candidate_sha, f?.test_version, f?.contract_rev_id, f?.env_fingerprint].every(given);

const REVIEWABLE: readonly string[] = ["current", "reaffirmed"];
const blank = (s: string): boolean => !given(s);

const covers = (coverPath: string, changed: string): boolean => {
  const base = coverPath.endsWith("/") ? coverPath.slice(0, -1) : coverPath;
  return changed === base || changed.startsWith(`${base}/`);
};

const baselineValues = (e: EvidenceRecord): Pick<ChangeFacts, "contract_rev_id" | "env_fingerprint" | "test_version"> =>
  e.applicability === "reaffirmed" && e.reaffirmation ? e.reaffirmation : e;

function intersects(e: EvidenceRecord, f: ChangeFacts): boolean {
  const paths = dense(e.covers_paths);
  const changed = dense(f.changed_paths);
  if (!paths || !changed) return false;
  return changed.some(c => isCanonicalPath(c) && paths.some(p => isCanonicalPath(p) && covers(p, c)));
}

type Rule = readonly [ReviewTrigger, (e: EvidenceRecord, f: ChangeFacts) => boolean];

const RULES: readonly Rule[] = [
  ["foreign_base", (e, f) => !given(f.base_sha) || f.base_sha !== baselineCommit(e)],
  ["candidate_unknown", (_e, f) => !given(f.candidate_sha)],
  ["diff_invalid", (_e, f) => !validDiff(f.changed_paths)],
  ["covers_paths", intersects],
  ["contract_rev_id", (e, f) => f.contract_rev_id !== baselineValues(e).contract_rev_id],
  ["env_fingerprint", (e, f) => f.env_fingerprint !== baselineValues(e).env_fingerprint],
  ["test_version", (e, f) => f.test_version !== baselineValues(e).test_version],
];

/** Какие факты требуют пересмотра этой записи (порядок фиксирован); любое отсутствующее или не совпавшее значение — причина. */
export const reviewTriggers = (e: EvidenceRecord, facts: ChangeFacts): ReviewTrigger[] =>
  RULES.filter(([, hit]) => hit(e, facts)).map(([name]) => name);

interface Refusal {
  readonly ok: false;
  readonly error: QualityError;
}

function rejected(reasons: ReviewTrigger[]): Verdict & Refusal {
  return {
    ok: false, error: { code: "snapshot_unavailable", message: "Запись или снимок пересмотра недостоверны." },
    applicability: "needs_review", reasons, assessed_candidate: null,
  };
}

function diagnosticReasons(e: EvidenceRecord, facts: ChangeFacts): ReviewTrigger[] {
  if (e?.applicability !== "current" || !facts) return [];
  const original = validateEvidence({ ...e, reaffirmation: undefined });
  return original.ok ? reviewTriggers(original.value, facts) : [];
}

/** При отказе причины описывают диагностику, а не разрешённый переход. */
export function assessApplicability(e: EvidenceRecord, facts: ChangeFacts): Verdict | (Verdict & Refusal) {
  if (!dataObject(facts)) return rejected([]);
  const parsed = validateEvidence(e);
  if (!parsed.ok) return rejected(diagnosticReasons(e, facts));
  const record = parsed.value;
  const reasons = facts ? reviewTriggers(record, facts) : [];
  if (!complete(facts) || !dense(facts.changed_paths) || reasons.includes("foreign_base")) return rejected(reasons);
  if (!REVIEWABLE.includes(record.applicability)) return { applicability: record.applicability, reasons: [], assessed_candidate: null };
  if (reasons.length > 0) return { applicability: "needs_review", reasons, assessed_candidate: null };
  return { applicability: record.applicability, reasons: [], assessed_candidate: facts.candidate_sha };
}

/** Отказ с диагностикой совместим по полям с прежним результатом, но не проходит строгую схему Evidence. */
export function reassess(e: EvidenceRecord, facts: ChangeFacts): EvidenceRecord | (EvidenceRecord & Refusal) {
  const v = assessApplicability(e, facts);
  if ("ok" in v) return { ...e, ...v, applicability_reason: v.reasons.join(",") };
  return applyAssessment(e, v);
}

function applyAssessment(e: EvidenceRecord, v: Verdict): EvidenceRecord {
  if (v.reasons.length > 0) return { ...e, applicability: "needs_review", applicability_reason: v.reasons.join(",") };
  if (v.assessed_candidate === null || v.assessed_candidate === assessedAt(e)) return e;
  return { ...e, assessed_candidate: v.assessed_candidate };
}

// Публичный порт не отдаёт диагностическую проекцию вместо записи.
export function checkedAssessment(e: EvidenceRecord, facts: ChangeFacts): Verdict | Refusal {
  const result = assessApplicability(e, facts);
  return "ok" in result ? { ok: false, error: result.error } : result;
}

export function checkedReassessment(e: EvidenceRecord, facts: ChangeFacts): EvidenceRecord | Refusal {
  const verdict = checkedAssessment(e, facts);
  if ("ok" in verdict) return verdict;
  const next = applyAssessment(e, verdict);
  if (validateEvidence(next).ok) return next;
  return { ok: false, error: { code: "snapshot_unavailable", message: "Результат пересмотра недостоверен." } };
}

export interface FactedRecord {
  readonly record: EvidenceRecord;
  readonly facts: ChangeFacts;
}

/** Пакет P5-05 неделим. Номер в fields — индекс исходной пары с нуля. */
export function checkedBatch(items: readonly FactedRecord[]): QResult<EvidenceRecord[]> {
  const fields: string[] = [];
  const snapshot = dense(items, index => fields.push("#" + index));
  if (!snapshot) return qfail("snapshot_unavailable", "Недостоверный список пересмотра.", fields);
  const changed: EvidenceRecord[] = [];
  for (const [index, item] of snapshot.entries()) {
    const next = dataObject(item) ? checkedReassessment(item.record, item.facts) : undefined;
    if (!next || "ok" in next) return qfail("snapshot_unavailable", "Недостоверная пара пересмотра.", ["#" + index]);
    if (next !== item.record && next.applicability === "needs_review") changed.push(next);
  }
  return qok(changed);
}

/** Совместимость внутреннего вызова для уже проверенных пар. Публичный порт возвращает QResult. */
export function markNeedsReview(items: readonly FactedRecord[]): EvidenceRecord[] {
  const batch = checkedBatch(items);
  if (!batch.ok) throw new Error(batch.error.message);
  return batch.value;
}

export interface ReaffirmRequest {
  readonly reviewer: ActorRef;
  readonly taskAuthor: ActorRef;
  readonly reason: string;
  /** Время решения, мс: подаёт вызывающий (ядро часов не читает). */
  readonly at: number;
  /** Факты снимка, который просмотрел ревьюер; его `candidate_sha` становится новой точкой отсчёта. */
  readonly facts: ChangeFacts;
}

const reaffirmDenial = (e: EvidenceRecord, r: ReaffirmRequest) => {
  if (!knownActor(r.reviewer) || !knownActor(r.taskAuthor)) {
    return qfail("snapshot_unavailable", "Не удалось установить автора задачи или ревьюера: подтверждение отклонено.");
  }
  if (sameActor(r.reviewer, r.taskAuthor)) {
    return qfail("separation_violation", "Автор задачи не может подтвердить применимость собственного доказательства.");
  }
  if (e.applicability !== "needs_review") {
    return qfail("invalid_reaffirmation", "Подтвердить можно только доказательство, ожидающее пересмотра.");
  }
  if (blank(r.reason) || !Number.isInteger(r.at) || r.at < 0) {
    return qfail("invalid_reaffirmation", "Подтверждение требует обоснования и времени решения.");
  }
  if (blank(r.facts.candidate_sha) || r.facts.base_sha !== baselineCommit(e)) {
    return qfail("invalid_reaffirmation", "Подтверждение требует снимка от базы записи и известного кандидата.");
  }
  return undefined;
};

/** Ревьюер (не автор задачи) подтверждает применимость с обоснованием → `reaffirmed` и новая точка отсчёта изменений. */
export function reaffirm(e: EvidenceRecord, r: ReaffirmRequest): QResult<EvidenceRecord> {
  if (!validateEvidence(e).ok || !dataObject(r) || !dataObject(r.facts)) return qfail("snapshot_unavailable", "Нет достоверной записи или снимка.");
  if (!validDiff(r.facts.changed_paths)) return qfail("diff_invalid", "Для подтверждения нужен канонический список изменений.");
  if (!complete(r.facts)) return qfail("invalid_reaffirmation", "Неполные факты подтверждения.");
  const denial = reaffirmDenial(e, r);
  if (denial) return denial;
  const reaffirmation: Reaffirmation = {
    by: r.reviewer.id, at: r.at, reason: r.reason, at_commit: r.facts.candidate_sha, evidence_id: e.id,
    contract_rev_id: r.facts.contract_rev_id, env_fingerprint: r.facts.env_fingerprint, test_version: r.facts.test_version,
  };
  const next: EvidenceRecord = { ...e, applicability: "reaffirmed", applicability_reason: r.reason, assessed_candidate: r.facts.candidate_sha, reaffirmation };
  const restored = validateEvidence(next);
  if (restored.ok) return qok(next);
  return qfail("invalid_reaffirmation", "Подтверждение неполно: запись не прошла бы восстановление.", restored.error.fields);
}

/** Заменённая запись: новая запись приходит отдельной вставкой, эта получает ссылку на неё. */
export function supersede(e: EvidenceRecord, by: string): EvidenceRecord | Refusal {
  const input = validateEvidence(e);
  if (!input.ok) return input;
  if (!given(by) || by === e.id) return { ok: false, error: { code: "invalid_evidence", message: "Требуется ссылка на другое доказательство." } };
  const output = validateEvidence({ ...input.value, applicability: "superseded", superseded_by: by });
  return output.ok ? output.value : output;
}

export interface ReleaseTarget {
  /** Целевой кандидат (SHA), для которого собирается набор. */
  readonly candidate_sha: string;
  /** Задачи, чьи доказательства допустимы в наборе; запись другой задачи не допускается. */
  readonly task_ids: readonly string[];
}

const recordId = (r: unknown, index: number): string => {
  if (!dataObject(r)) return `#${index}`;
  const id = (r as { id?: unknown } | null)?.id;
  return typeof id === "string" && id !== "" ? id : `#${index}`;
};

const taskOf = (r: unknown, target: ReleaseTarget): string => {
  if (!dataObject(r)) return "";
  const task = (r as { task_id?: unknown } | null)?.task_id;
  return typeof task === "string" && Array.isArray(target.task_ids) && target.task_ids.includes(task) ? task : "";
};

/**
 * Отбор записей для набора: каждая проходит ту же функцию-решение, что и критерии и `blocks`
 * (задача из списка, целевой кандидат, `current|reaffirmed` с решением ревьюера); пустой набор не доказательство.
 * Это не решение о готовности релиза (результат, уровень, матрица — P7-07).
 */
export function checkApplicabilityForRelease(records: readonly EvidenceRecord[], target: ReleaseTarget): QResult<string[]> {
  const list = dense(records);
  const tasks = dataObject(target) ? dense(target.task_ids) : undefined;
  if (!list || !tasks?.every(given)) return qfail("snapshot_unavailable", "Нет снимка релиза.");
  if (list.length === 0) return qfail("release_evidence_empty", "У кандидата в релиз нет доказательств.");
  const scope = { candidate_sha: target.candidate_sha, task_ids: tasks };
  const bad = list
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !decideProof(r, undefined, { task_id: taskOf(r, scope), candidate_sha: target.candidate_sha, states: "current_or_reaffirmed", live_pass: false }).applicable)
    .map(({ r, i }) => recordId(r, i));
  if (bad.length > 0) return qfail("release_evidence_not_current", "В кандидате есть доказательства, требующие пересмотра, заменённые или не доказанные для целевого кандидата.", bad);
  return qok(list.map((r) => r.id));
}
