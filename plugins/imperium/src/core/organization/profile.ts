// `AgentProfile` (agent-profiles/schema.md §2): идентичность и ведомство профиля агента. Здесь же общие типы результата
// организации (ошибки с путём поля) — остальные файлы модуля импортируют их отсюда.
import { z } from "zod";
import { ref } from "../domain/vocab.ts";

export type OrgErrorCode =
  | "validation_failed"
  | "immutable_revision"
  | "profile_archived"
  | "profile_mismatch"
  | "revision_not_published"
  | "revision_not_current"
  | "content_hash_mismatch"
  | "revision_not_validated"
  | "previous_mismatch"
  | "grant_expand_required"
  | "model_unavailable"
  | "OutOfScope"
  | "transition_denied"
  | "delegation_depth_exceeded"
  | "not_independent"
  | "not_found";

/** Одна ошибка проверки: путь поля через точку (`model.fallbacks.0.confirmed`) и машинный код. */
export interface Issue {
  readonly path: string;
  readonly code: "invalid" | "model_unavailable" | "unknown_action";
  readonly message: string;
}

export interface OrgError {
  readonly code: OrgErrorCode;
  /** Сообщение для владельца, по-русски. */
  readonly message: string;
  /** Для `validation_failed`, `model_unavailable` при проверке ревизии. */
  readonly issues?: readonly Issue[];
  /** Для `grant_expand_required`: какие права расширились (токены, см. `widenedRights`). */
  readonly widened?: readonly string[];
}

export type OrgResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: OrgError };

export const orgOk = <T>(value: T): OrgResult<T> => ({ ok: true, value });
export const orgFail = (code: OrgErrorCode, message: string, extra: { issues?: readonly Issue[]; widened?: readonly string[] } = {}): OrgResult<never> => ({
  ok: false,
  error: { code, message, ...extra },
});

/** Переводит ошибки zod в `Issue` с путём через точку. */
export function issuesFromZod(error: z.ZodError, prefix = ""): Issue[] {
  return error.issues.map((i) => ({
    path: [...prefix.split(".").filter(Boolean), ...i.path.map(String)].join("."),
    code: "invalid" as const,
    message: i.message,
  }));
}

export const DEPARTMENT_IDS = ["hq", "administratum", "free_traders", "mechanicus", "inquisition", "commissariat", "munitorum", "assassinorum"] as const;
export type DepartmentId = (typeof DEPARTMENT_IDS)[number] | `custom:${string}`;
const CUSTOM_DEPARTMENT = /^custom:[a-z0-9][a-z0-9-]*$/;

/** Ведомство: начальный набор или `custom:<slug>`. Имена и состав настраиваются (R07); на модель не влияет. */
export const DepartmentIdSchema = z.string().refine((s) => (DEPARTMENT_IDS as readonly string[]).includes(s) || CUSTOM_DEPARTMENT.test(s), {
  message: "Ведомство вне набора и не custom:<slug>.",
});

export const PROFILE_KINDS = ["specialist", "coordinator", "commissar", "reviewer", "assassin_specialist"] as const;

export const AgentProfileSchema = z
  .object({
    id: ref,
    name: ref,
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, { message: "Машинный slug: строчные латинские буквы, цифры и дефис." }),
    department: DepartmentIdSchema,
    description: z.string(),
    kind: z.enum(PROFILE_KINDS),
    archived: z.boolean(),
    current_published_rev: ref.nullable(),
    created_by: ref,
  })
  .strict();
export type AgentProfile = z.infer<typeof AgentProfileSchema>;

export type CreateProfileResult = OrgResult<AgentProfile>;

/** Создаёт профиль из сырого ввода. Ошибки — `validation_failed` с путём поля (ведомство, slug, имя и т. д.). */
export function createProfile(raw: unknown): CreateProfileResult {
  const parsed = AgentProfileSchema.safeParse(raw);
  if (!parsed.success) return orgFail("validation_failed", "Профиль не прошёл проверку.", { issues: issuesFromZod(parsed.error) });
  return orgOk(parsed.data);
}
