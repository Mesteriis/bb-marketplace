// Доменные инварианты и разделение обязанностей (ADR-0006 §4): не настраиваются профилем и не зависят от названия роли.
// Проверка идёт по идентичности (`actor_id`, `profile_id`, `attempt_id`), не по названию. Нет нужных фактов — отказ (fail-closed).
import type { DenyCode, InvariantClass, PermissionSubject } from "./effective.ts";
import type { PermissionAction } from "./vocab.ts";

export interface Identity {
  readonly actor_id?: string;
  readonly profile_id?: string;
  readonly attempt_id?: string;
}

export interface PauseFact {
  /** `owner_signed` — пауза подписана владельцем (A2); `unverified` — пауза A0 (`permissions.md` §5б). */
  readonly by: "owner_signed" | "unverified";
  readonly setBy: Identity;
}

/** Факты состояния для проверки; загружает вызывающий (по сущности команды) в той же единице работы. */
export interface SeparationFacts {
  /** Автор задачи — для `criteria.modify`. */
  readonly taskAuthor?: Identity;
  /** Авторы проверяемой работы — для `review.verify` и `acceptance.record` (пустой список допустим). */
  readonly resultAuthors?: readonly Identity[];
  /** Обязателен для `task.resume`: `null` — загрузчик проверил, что паузы нет; `undefined` — факт не загружен (отказ). */
  readonly pause?: PauseFact | null;
}

/** Действия, которых у класса субъекта нет никогда (ADR-0006 §4). */
const FORBIDDEN: Readonly<Record<InvariantClass, readonly PermissionAction[]>> = {
  ordinary: [],
  supervision: ["criteria.weaken", "budget.raise", "pause.override", "retry.unbounded"],
  assassinorum: ["secret.read", "criteria.modify", "criteria.weaken", "task.assign", "budget.raise", "pause.override", "retry.unbounded"],
};

/** Имена, которых нет в словаре и которых Ассасинорум не получает (R29, A82): вызов — `unknown_action`. */
export const ASSASSINORUM_NEVER: readonly string[] = ["root", "secret.read", "audit.disable", "acceptance.self"];

export function invariantDenial(subject: PermissionSubject, action: PermissionAction): DenyCode | undefined {
  return FORBIDDEN[subject.invariantClass].includes(action) ? "unknown_action_for_subject" : undefined;
}

const ID_FIELDS = ["actor_id", "profile_id", "attempt_id"] as const;
const blank = (v: unknown): boolean => typeof v !== "string" || v.trim() === "";

/** Идентичность пригодна для сравнения: объект, хотя бы одно поле задано, и каждое заданное поле — непустая строка. */
export const completeIdentity = (value: unknown): value is Identity => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  const given = ID_FIELDS.filter((f) => v[f] !== undefined);
  return given.length > 0 && given.every((f) => !blank(v[f]));
};

const completePause = (value: unknown): value is PauseFact => {
  const v = value as { by?: unknown; setBy?: unknown } | null;
  return typeof v === "object" && v !== null && (v.by === "owner_signed" || v.by === "unverified") && completeIdentity(v.setBy);
};

export const sameIdentity = (subject: PermissionSubject, other: Identity): boolean =>
  (!blank(other.actor_id) && other.actor_id === subject.id) ||
  (other.profile_id !== undefined && subject.profileId !== undefined && other.profile_id === subject.profileId) ||
  (other.attempt_id !== undefined && subject.attemptId !== undefined && other.attempt_id === subject.attemptId);

/** Тот же субъект при снятии паузы (`permissions.md` §5б): только идентификатор субъекта; профиль и попытка не в счёт. */
const samePauser = (subject: PermissionSubject, setBy: Identity): boolean => setBy.actor_id !== undefined && setBy.actor_id === subject.id;

/**
 * Независимость сверяется по постоянному идентификатору, профилю и попытке (§5): без них приёмщика-агента сравнить не
 * с чем. Производный от попытки идентификатор с постоянными связями авторов несравним (D376): это свойство самой
 * попытки, повтор его не изменит, поэтому причина отдельная и не временная (D417). Без профиля или попытки фактов не
 * хватает — отказ временный.
 */
function incomparableAcceptor(subject: PermissionSubject): DenyCode | undefined {
  if (subject.kind !== "agent") return undefined;
  if (subject.idPermanent !== true) return "identity_not_permanent";
  return blank(subject.profileId) || blank(subject.attemptId) ? "snapshot_unavailable" : undefined;
}

function reviewDenial(subject: PermissionSubject, facts: SeparationFacts | undefined): DenyCode | undefined {
  const unfit = incomparableAcceptor(subject);
  if (unfit !== undefined) return unfit;
  if (!Array.isArray(facts?.resultAuthors) || !facts.resultAuthors.every(completeIdentity)) return "snapshot_unavailable";
  return facts.resultAuthors.some((a) => sameIdentity(subject, a)) ? "separation_violation" : undefined;
}

function resumeDenial(subject: PermissionSubject, facts: SeparationFacts | undefined): DenyCode | undefined {
  if (facts?.pause === null) return undefined;
  if (!completePause(facts?.pause)) return "snapshot_unavailable";
  const kind = subject.kind;
  if (kind === "user" && subject.assurance === "A2") return undefined;
  if (kind === "automation" && subject.invariantClass === "supervision" && facts.pause.by === "owner_signed") return "separation_violation";
  if (facts.pause.by === "owner_signed") return "pause_owned_by_owner";
  return samePauser(subject, facts.pause.setBy) ? undefined : "pause_owned_by_owner";
}

/** Автор критерии своей задачи не меняет; у владельца с доказательством (A2) этого ограничения нет (ADR-0006 §4, D733). */
function criteriaDenial(subject: PermissionSubject, facts: SeparationFacts | undefined): DenyCode | undefined {
  if (!completeIdentity(facts?.taskAuthor)) return "snapshot_unavailable";
  if (subject.kind === "user" && subject.assurance === "A2") return undefined;
  return sameIdentity(subject, facts.taskAuthor) ? "separation_violation" : undefined;
}

export function separationDenial(subject: PermissionSubject, action: PermissionAction, facts: SeparationFacts | undefined): DenyCode | undefined {
  if (action === "criteria.modify") return criteriaDenial(subject, facts);
  if (action === "review.verify" || action === "acceptance.record") {
    return reviewDenial(subject, facts);
  }
  if (action === "task.resume") {
    return resumeDenial(subject, facts);
  }
  return undefined;
}
