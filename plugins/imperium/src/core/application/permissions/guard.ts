// Проверка права в точках исполнения (ADR-0006 §4): `application.execute`, gateway MCP, ingress федерации, outbox-диспетчер.
// Все точки вызывают один `check`: слои и факты состояния даёт загрузчик (`loadSnapshot`), нет снимка — отказ.
import type { CommandActor, CommandScope } from "../envelope.ts";
import type { Guard, GuardDecision, GuardRequest } from "../execute.ts";
import {
  deny, effectiveRight, type Decision, type InvariantClass, type LayerName, type PermissionLayers, type PermissionSubject,
} from "./effective.ts";
import type { SeparationFacts } from "./separation.ts";
import { ACCEPTANCE_ACTIONS, isPermissionAction } from "./vocab.ts";

/** Состояние, на котором вычисляется право; читается в той же единице работы, что и команда. */
export interface PermissionSnapshot {
  readonly layers: PermissionLayers;
  readonly invariantClass: InvariantClass;
  readonly profileId?: string;
  readonly facts?: SeparationFacts;
}

export interface CheckInput {
  readonly actor: CommandActor;
  /** Только у агента с активной попыткой; иначе прав попытки нет. */
  readonly attemptId: string | undefined;
  readonly action: string;
  readonly scope: CommandScope;
  readonly now: number;
  readonly snapshot: PermissionSnapshot | undefined;
  /**
   * Проверенный `OwnerProof` для этой команды (ADR-0006 §5 п.4, ADR-0011). Пока P3B-03 не дал проверку, зависимость не передаётся
   * и все `govern` и `admin` блокированы: `approval_required`.
   */
  readonly ownerProofVerified?: boolean;
}

/** Метка независимости приёмки (`permissions.md` §5в): «с гарантией» — только A2 в режиме Г; для агента в v1 всегда `advisory`. */
export type Independence = "advisory" | "guaranteed";

export interface GrantedPermission {
  readonly action: string;
  readonly class: string;
  readonly layers: readonly LayerName[];
  readonly env_mode?: "P" | "G";
  readonly independence?: Independence;
}

export type CheckResult =
  | { readonly allowed: true; readonly permission: GrantedPermission }
  | { readonly allowed: false; readonly code: string; readonly layer?: LayerName };

/** Субъект права из субъекта команды: агент без попытки теряет уровень A1 — прав попытки у него нет (ADR-0006 §2). */
export function subjectFromActor(actor: CommandActor, attemptId: string | undefined, snapshot: PermissionSnapshot): PermissionSubject {
  const lacksAttempt = actor.kind === "agent" && attemptId === undefined && (actor.assurance === "A1attested" || actor.assurance === "A1claimed");
  return {
    kind: actor.kind,
    id: actor.id,
    assurance: lacksAttempt ? "A0" : actor.assurance,
    invariantClass: snapshot.invariantClass,
    ...(snapshot.profileId === undefined ? {} : { profileId: snapshot.profileId }),
    ...(attemptId === undefined ? {} : { attemptId }),
    ...(actor.env_mode === undefined ? {} : { envMode: actor.env_mode }),
  };
}

const toResult = (decision: Decision, subject: PermissionSubject): CheckResult => {
  if (!decision.allowed) return decision.layer === undefined ? { allowed: false, code: decision.code } : { allowed: false, code: decision.code, layer: decision.layer };
  const base = { action: decision.action, class: decision.actionClass, layers: decision.layers };
  if (!ACCEPTANCE_ACTIONS.has(decision.action)) return { allowed: true, permission: base };
  // Запись приёмки несёт среду исполнителя-приёмщика; без неё метку поставить нельзя.
  if (subject.envMode === undefined) return { allowed: false, code: "env_mode_required" };
  const guaranteed = subject.kind === "user" && subject.assurance === "A2" && subject.envMode === "G";
  return { allowed: true, permission: { ...base, env_mode: subject.envMode, independence: guaranteed ? "guaranteed" : "advisory" } };
};

/** Единая проверка права для всех точек исполнения. */
export function check(input: CheckInput): CheckResult {
  const snapshot = input.snapshot;
  if (snapshot === undefined) return { allowed: false, code: "snapshot_unavailable" };
  const subject = subjectFromActor(input.actor, input.attemptId, snapshot);
  if (!isPermissionAction(input.action)) return toResult(deny("unknown_action"), subject);
  const decision = effectiveRight(subject, input.action, input.scope, input.now, snapshot.layers, snapshot.facts);
  if (decision.allowed && (decision.actionClass === "govern" || decision.actionClass === "admin") && input.ownerProofVerified !== true) {
    return { allowed: false, code: "approval_required" };
  }
  return toResult(decision, subject);
}

export interface PermissionGuard {
  check(input: CheckInput): CheckResult;
  /** Адаптер для `createApplication`: отказ даёт `permission_denied` с причиной в `params.reason`. */
  readonly forExecute: Guard;
}

export interface GuardDeps {
  /** Слои и факты для этой команды; `undefined` — состояние недоступно, право не выдаётся. */
  readonly loadSnapshot: (request: GuardRequest) => PermissionSnapshot | undefined;
  /** Проверен ли `OwnerProof` команды; без зависимости `govern` и `admin` закрыты (заменяет P3B-03). */
  readonly ownerProofVerified?: (request: GuardRequest) => boolean;
}

export function createPermissionGuard(deps: GuardDeps): PermissionGuard {
  const forExecute: Guard = (request): GuardDecision => {
    const result = check({
      actor: request.actor, attemptId: request.attemptId, action: request.action, scope: request.scope, now: request.now,
      snapshot: deps.loadSnapshot(request), ownerProofVerified: deps.ownerProofVerified?.(request) === true,
    });
    if (result.allowed) return { allowed: true, permission: result.permission };
    return { allowed: false, code: result.code, ...(result.layer === undefined ? {} : { params: { layer: result.layer } }) };
  };
  return { check, forExecute };
}
