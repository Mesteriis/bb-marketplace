// Evidence (R16, data-schema.md §6): запись о проверке с полным набором полей и отказ неполных записей.
// Чистые функции: хранение, журнал и права — у вызывающей команды; записи неизменяемы, пересчёт создаёт новую запись.
import { z } from "zod";
import { EVIDENCE_LEVELS, EVIDENCE_RESULTS } from "../domain/index.ts";

export const EVIDENCE_APPLICABILITY = ["current", "needs_review", "reaffirmed", "superseded"] as const;
export type EvidenceApplicability = (typeof EVIDENCE_APPLICABILITY)[number];

export type QualityErrorCode =
  | "invalid_evidence" | "insufficient_check_type" | "simulated_evidence_denied" | "separation_violation"
  | "diff_invalid" | "snapshot_unavailable" | "invalid_reaffirmation" | "release_evidence_not_current" | "release_evidence_empty"
  | "invalid_criterion" | "criterion_not_found" | "criterion_removal_requires_decision"
  | "criterion_weakening_requires_decision";

export interface QualityError {
  readonly code: QualityErrorCode;
  /** Сообщение для пользователя, по-русски. */
  readonly message: string;
  /** Поля записи или идентификаторы, из-за которых отказ. */
  readonly fields?: readonly string[];
}

export type QResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: QualityError };
export const qok = <T>(value: T): QResult<T> => ({ ok: true, value });
export const qfail = (code: QualityErrorCode, message: string, fields?: readonly string[]): Extract<QResult<never>, { ok: false }> => ({
  ok: false,
  error: fields ? { code, message, fields } : { code, message },
});

/** Снимаем только собственные данные. Методы, итератор и прототип поставщика не участвуют. */
export function dense<T>(input: readonly T[], missing?: (index: number) => void): T[] | undefined {
  if (!Array.isArray(input)) return undefined;
  const length: unknown = Object.getOwnPropertyDescriptor(input, "length")?.value;
  if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0) return undefined;
  const result: T[] = [];
  for (let i = 0; i < length; i++) {
    const field = Object.getOwnPropertyDescriptor(input, i);
    if (!field || !("value" in field)) {
      missing?.(i);
      return undefined;
    }
    result.push(field.value);
  }
  return result;
}

export function dataObject(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) return false;
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(d => "value" in d);
}

const filled = (s: string): boolean => s.trim() !== "";
const text = z.string().refine(filled, "пусто");
const optionalText = z.string().nullish().transform((v) => v ?? null);
const timestamp = z.number().int().nonnegative();
const badSegment = (s: string): boolean => s === ".." || s === "." || s === "";
/** Канонический путь: относительный, без «.», «..», пустых сегментов и «\\»; завершающая «/» допустима и означает каталог. */
export const isCanonicalPath = (p: unknown): boolean => {
  if (typeof p !== "string") return false;
  const body = p.endsWith("/") ? p.slice(0, -1) : p;
  return filled(body) && !body.startsWith("/") && !body.includes("\\") && !body.split("/").some(badSegment);
};
const safePath = z.string().refine(isCanonicalPath, "путь должен быть относительным без «..»");
const nonEmptyList = <T extends z.ZodType>(item: T) => z.preprocess(v => dense(v as unknown[]), z.array(item).min(1));

/** Решение ревьюера: кто (`by`), когда (`at`, мс), по какому доказательству (`evidence_id`), на какой фиксации и с какими эталонами. */
const ReaffirmationSchema = z.strictObject({
  by: text, at: timestamp, reason: text, at_commit: text, evidence_id: text,
  contract_rev_id: text, env_fingerprint: text, test_version: text,
});
export type Reaffirmation = z.infer<typeof ReaffirmationSchema>;

const RAN_RESULTS: readonly string[] = ["pass", "fail", "inconclusive"];

const EvidenceSchema = z
  .strictObject({
    id: text, task_id: text,
    level: z.enum(EVIDENCE_LEVELS), applicability: z.enum(EVIDENCE_APPLICABILITY),
    applicability_reason: optionalText, superseded_by: optionalText,
    covers_paths: nonEmptyList(safePath),
    env_fingerprint: text,
    requirement_ids: nonEmptyList(text),
    /** Ревизия ТЗ/требований, под которой выполнена проверка (R16 «revision ТЗ»). */
    contract_rev_id: text,
    source_commit: text, test_version: text, artifact_hash: optionalText,
    node_id: text, thread_node_id: text, thread_id: text,
    profile_rev_ids: nonEmptyList(text),
    effective_config_hash: text,
    environment: z.strictObject({ bb_version: text, sdk_version: text, host_version: text }),
    command: text, started_at: timestamp, finished_at: timestamp,
    result: z.enum(EVIDENCE_RESULTS),
    log_ref: optionalText,
    executor: text, limits: text,
    /** Имитация (двойник хоста, внедрённый отказ) помечается раздельно от живого запуска (R13-10). */
    simulated: z.boolean(),
    /** Кандидат (SHA), для которого применимость последний раз подтверждена; пусто — только фиксация запуска. */
    assessed_candidate: optionalText,
    reaffirmation: ReaffirmationSchema.optional(),
  })
  .superRefine((e, ctx) => {
    const bad = (path: string, message: string): void => void ctx.addIssue({ code: "custom", path: [path], message });
    if (RAN_RESULTS.includes(e.result) && (e.log_ref === null || !filled(e.log_ref))) bad("log_ref", "запуск без лога не считается доказательством");
    if (e.finished_at < e.started_at) bad("finished_at", "раньше начала");
    for (const m of consistency(e)) bad(m.field, m.message);
  });

interface Mismatch {
  readonly field: string;
  readonly message: string;
}

type Consistent = { applicability: string; id: string; superseded_by: string | null; reaffirmation?: z.infer<typeof ReaffirmationSchema> | undefined };

const reaffirmationMismatch = (e: Consistent): Mismatch[] => {
  const field = "reaffirmation";
  if (e.applicability === "reaffirmed" && !e.reaffirmation) return [{ field, message: "подтверждение без решения ревьюера" }];
  if (e.applicability === "current" && e.reaffirmation) return [{ field, message: "решение при действующей записи подменяет базу" }];
  if (e.reaffirmation && e.reaffirmation.evidence_id !== e.id) return [{ field, message: "решение относится к другому доказательству" }];
  return [];
};

const supersededMismatch = (e: Consistent): Mismatch[] => {
  const field = "superseded_by";
  if (e.applicability === "superseded" && e.superseded_by === null) return [{ field, message: "нет ссылки на замену" }];
  if (e.applicability !== "superseded" && e.superseded_by !== null) return [{ field, message: "ссылка на замену у незаменённой записи" }];
  return [];
};

/** Состояние применимости согласовано с решением ревьюера и ссылкой на замену (R16, ADR-0012 §5). */
const consistency = (e: Consistent): Mismatch[] => [...reaffirmationMismatch(e), ...supersededMismatch(e)];

export type EvidenceRecord = Readonly<z.infer<typeof EvidenceSchema>>;

const issueFields = (issue: z.core.$ZodIssue): string[] => {
  if (issue.code === "unrecognized_keys") return issue.keys;
  const [head, second] = issue.path;
  if (head === "environment" && typeof second === "string") return [`environment.${second}`];
  return typeof head === "string" ? [head] : [];
};

/**
 * Эталонная фиксация, от которой считать изменения: у подтверждённой записи и у записи, вернувшейся на пересмотр после
 * подтверждения, — фиксация подтверждения; иначе — фиксация запуска. Вложенное решение при `current` базу не подменяет.
 */
export const baselineCommit = (e: EvidenceRecord): string =>
  (e.applicability === "reaffirmed" || e.applicability === "needs_review") && e.reaffirmation ? e.reaffirmation.at_commit : e.source_commit;

/** Кандидат, для которого применимость записи последний раз подтверждена. */
export const assessedAt = (e: EvidenceRecord): string => e.assessed_candidate ?? baselineCommit(e);

/** Проверяет сохранённую запись целиком (восстановление истории): отсутствие любого обязательного поля или лога у запуска → `invalid_evidence`. */
export function validateEvidence(input: unknown): QResult<EvidenceRecord> {
  if (!dataObject(input)) return qfail("invalid_evidence", "Ожидается запись доказательства.");
  const parsed = EvidenceSchema.safeParse(input);
  if (parsed.success) return qok(parsed.data);
  const fields = [...new Set(parsed.error.issues.flatMap(issueFields))];
  const message = fields.length > 0 ? `Доказательство неполно или неверно: ${fields.join(", ")}.` : "Доказательство неполно или неверно.";
  return qfail("invalid_evidence", message, fields);
}

/** Новая запись (создание): всегда `current`, без решения ревьюера и без отметки проверенного кандидата. */
export function validateNewEvidence(input: unknown): QResult<EvidenceRecord> {
  const r = validateEvidence(input);
  if (!r.ok) return r;
  if (r.value.applicability !== "current") return qfail("invalid_evidence", "Новая запись создаётся действующей: применимость: applicability.", ["applicability"]);
  if (r.value.assessed_candidate !== null) return qfail("invalid_evidence", "Новая запись не несёт отметки проверенного кандидата: assessed_candidate.", ["assessed_candidate"]);
  return r;
}

export type ProofProperty = "ui_visible" | "process_recovery" | "no_rerun";
export type ProofKind = "screenshot" | "log" | "trace" | "exit_code" | "test_report";

/** Скриншот подтверждает видимый UI, но не восстановление процесса и не отсутствие повторного запуска (R16). */
export function checkProofSufficiency(property: ProofProperty, kinds: readonly ProofKind[]): QResult<true> {
  const snapshot = dense(kinds);
  if (!snapshot?.every(k => ["screenshot", "log", "trace", "exit_code", "test_report"].includes(k))) {
    return qfail("insufficient_check_type", "Недостоверный список проверок.");
  }
  const strong = snapshot.some((k) => k !== "screenshot");
  const enough = property === "ui_visible" ? snapshot.length > 0 : strong;
  return enough ? qok(true) : qfail("insufficient_check_type", "Тип проверки не доказывает это свойство: скриншота недостаточно, нужен лог или трасса запуска.");
}
