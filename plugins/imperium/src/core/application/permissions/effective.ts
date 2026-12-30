// Вычисление эффективного права (ADR-0006 §4, `permissions.md` §6): пересечение слоёв организация ∩ проект ∩ роль ∩ задача ∩
// платформа; явный запрет любого слоя побеждает; название роли ничего не даёт — права берутся только из слоёв (ревизия профиля).
// Функция чистая: слои и субъект приходят снаружи, часы — параметр `now`.
import type { Assurance, CommandScope } from "../envelope.ts";
import { invariantDenial, separationDenial, type SeparationFacts } from "./separation.ts";
import { actionClass, assuranceDenial, isPermissionAction, type ActionClass, type PermissionAction, type SubjectKind, actionOpenTo } from "./vocab.ts";

export const LAYER_NAMES = ["organization", "project", "role", "task", "platform"] as const;
export type LayerName = (typeof LAYER_NAMES)[number];

/** Класс субъекта по доменным инвариантам: задаёт система, не профиль и не название роли. */
export type InvariantClass = "ordinary" | "supervision" | "assassinorum";

export interface RightEntry {
  readonly action: PermissionAction;
  /** Ограничение области: запись действует, если все указанные ключи совпали с областью команды. */
  readonly scope?: CommandScope;
  /** Последний момент действия записи, мс UTC (включительно). */
  readonly not_after?: number;
}

export interface PermissionLayer {
  /** `"all"` — слой не сужает (потолок не задан). */
  readonly allow: readonly RightEntry[] | "all";
  readonly deny?: readonly RightEntry[];
}
export type PermissionLayers = Readonly<Record<LayerName, PermissionLayer>>;

export interface PermissionSubject {
  readonly kind: SubjectKind;
  readonly id: string;
  readonly assurance: Assurance;
  readonly invariantClass: InvariantClass;
  /** Идентичность профиля и попытки — для разделения обязанностей. */
  readonly profileId?: string;
  readonly attemptId?: string;
  /** Идентификатор `id` постоянный (D376); без признака приёмка агентом недоказуема. */
  readonly idPermanent?: boolean;
  /** Среда исполнителя-приёмщика (не controller). */
  readonly envMode?: "P" | "G";
}

export const DENY_CODES = [
  "unknown_action", "unknown_action_for_subject", "assurance_too_low", "claimed_closed_set", "explicit_deny", "not_granted", "expired",
  "separation_violation", "env_mode_required", "pause_owned_by_owner", "snapshot_unavailable", "approval_required", "identity_not_permanent",
] as const;
export type DenyCode = (typeof DENY_CODES)[number];

export type Decision =
  | { readonly allowed: true; readonly action: PermissionAction; readonly actionClass: ActionClass; readonly layers: readonly LayerName[] }
  | { readonly allowed: false; readonly code: DenyCode; readonly layer?: LayerName };

export const deny = (code: DenyCode, layer?: LayerName): Decision => (layer === undefined ? { allowed: false, code } : { allowed: false, code, layer });

const norm = (v: string): string => v.trim().toLowerCase();

/**
 * Разрешение — строго: каждый указанный ключ области записи совпал с ключом команды (точное равенство).
 * Запрет — консервативно (отказ по умолчанию): ключ команды отсутствует, пуст или совпал после обрезки пробелов и без учёта
 * регистра — запрет действует; иначе клиент обходил бы его, не назвав или исказив область (T235 R-01).
 */
const matches = (entry: RightEntry, action: PermissionAction, scope: CommandScope, kind: "allow" | "deny"): boolean => {
  if (entry.action !== action) return false;
  const want = entry.scope;
  if (want === undefined) return true;
  return (Object.keys(want) as (keyof CommandScope)[]).every((k) => {
    const w = want[k];
    if (w === undefined) return true;
    const got = scope[k];
    if (kind === "allow") return w === got;
    return got === undefined || norm(got) === "" || norm(got) === norm(w);
  });
};
const alive = (entry: RightEntry, now: number): boolean => entry.not_after === undefined || now <= entry.not_after;

/** Проверка слоёв: явный запрет побеждает, затем каждый слой должен разрешать действие в этой области в момент `now`. */
export function evaluateLayers(layers: PermissionLayers, action: PermissionAction, scope: CommandScope, now: number): Decision {
  for (const name of LAYER_NAMES) {
    const hit = (layers[name].deny ?? []).some((e) => matches(e, action, scope, "deny") && alive(e, now));
    if (hit) return deny("explicit_deny", name);
  }
  for (const name of LAYER_NAMES) {
    const allow = layers[name].allow;
    if (allow === "all") continue;
    const candidates = allow.filter((e) => matches(e, action, scope, "allow"));
    if (candidates.some((e) => alive(e, now))) continue;
    return deny(candidates.length > 0 ? "expired" : "not_granted", name);
  }
  return { allowed: true, action, actionClass: actionClass(action), layers: LAYER_NAMES };
}

/**
 * Эффективное право субъекта на действие в области в момент `now`. Порядок отказов: неизвестное действие → действие не выдаётся
 * этому субъекту (словарь и инварианты класса) → уровень уверенности → разделение обязанностей → слои.
 */
export function effectiveRight(
  subject: PermissionSubject, action: string, scope: CommandScope, now: number, layers: PermissionLayers, facts?: SeparationFacts,
): Decision {
  if (!isPermissionAction(action)) return deny("unknown_action");
  if (!actionOpenTo(action, subject)) return deny("unknown_action_for_subject");
  const invariant = invariantDenial(subject, action);
  if (invariant !== undefined) return deny(invariant);
  const byAssurance = assuranceDenial(subject.kind, subject.assurance, action);
  if (byAssurance !== undefined) return deny(byAssurance);
  const separated = separationDenial(subject, action, facts);
  if (separated !== undefined) return deny(separated);
  return evaluateLayers(layers, action, scope, now);
}
