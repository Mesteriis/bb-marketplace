// Проверка права в точках исполнения (ADR-0006 §4): `application.execute`, gateway MCP, ingress федерации, outbox-диспетчер.
// Все точки вызывают один `check`: слои и факты состояния даёт загрузчик (`loadSnapshot`), нет снимка — отказ.
import type { CommandActor, CommandScope, EnvMode } from "../envelope.ts";
import type { Guard, GuardDecision, GuardRequest } from "../execute.ts";
import {
  deny, effectiveRight, type Decision, type InvariantClass, type LayerName, type PermissionLayers, type PermissionSubject,
} from "./effective.ts";
import type { SeparationFacts } from "./separation.ts";
import { ACCEPTANCE_ACTIONS, actionClass, isPermissionAction, OWNER_UI_ONLY_ACTIONS } from "./vocab.ts";
import { approvalLabel, type AssuranceCaveatKey } from "../assurance/approval.ts";
import type { OwnerAssuranceLevel } from "../assurance/levels.ts";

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
   * `OwnerProof` этой команды проверен `verifyOwnerProof` (ADR-0006 §5 п.4, ADR-0011 §2.3). Без него уровень A2 понижается до A0
   * (T257 N-01), а `govern`/`admin` владельца закрыты: `approval_required`.
   */
  readonly ownerProofVerified?: boolean;
  /** Среда, в которой `verifyOwnerProof` принял доказательство (`VerifiedOwner.env_mode`). Единственный источник метки A2: `actor.env_mode` для A2 не читается. */
  readonly ownerEnvMode?: EnvMode;
  /** Только `true` открывает `govern`/`admin`/`recovery`: `false` или отсутствие — режим `unconfigured`, закрыто всем, включая приёмку агентом. */
  readonly ownerConfigured?: boolean;
  /** Только `true` снимает блокировку (ADR-0011 §4: после ASR-T1…T10 и решения владельца Q-21); `false` или отсутствие — закрыто. */
  readonly ownerProofEnabled?: boolean;
}

/** Метка независимости приёмки (`permissions.md` §5в): «с гарантией» — только A2 в режиме Г; для агента в v1 всегда `advisory`. */
export type Independence = "advisory" | "guaranteed";

export interface GrantedPermission {
  readonly action: string;
  readonly class: string;
  readonly layers: readonly LayerName[];
  readonly env_mode?: "P" | "G";
  readonly independence?: Independence;
  /** Метка подтверждения владельца для `govern`/`admin` (ADR-0011 §0): режим П — `advisory`, «не гарантировано». */
  readonly owner_level?: OwnerAssuranceLevel;
  readonly caveat_key?: AssuranceCaveatKey;
}

export type CheckResult =
  | { readonly allowed: true; readonly permission: GrantedPermission }
  | { readonly allowed: false; readonly code: string; readonly layer?: LayerName };

/**
 * Субъект права из субъекта команды: агент без попытки теряет уровень A1 — прав попытки у него нет (ADR-0006 §2); A2 без
 * проверенного `OwnerProof` понижается до A0 (T257 N-01) — единственный источник A2 это `verifyOwnerProof`.
 */
export function subjectFromActor(
  actor: CommandActor, attemptId: string | undefined, snapshot: PermissionSnapshot, ownerProofVerified = false,
): PermissionSubject {
  const lacksAttempt = actor.kind === "agent" && attemptId === undefined && (actor.assurance === "A1attested" || actor.assurance === "A1claimed");
  const unproven = actor.assurance === "A2" && !ownerProofVerified;
  // CLI — всегда A0 (ADR-0011 §2.3 п.6, N-07): приватный ключ не покидает UI, заявленный в CLI уровень и `BB_THREAD_ID` не учитываются.
  const viaCli = actor.via === "cli";
  return {
    kind: actor.kind,
    id: actor.id,
    assurance: lacksAttempt || unproven || viaCli ? "A0" : actor.assurance,
    invariantClass: snapshot.invariantClass,
    ...(snapshot.profileId === undefined ? {} : { profileId: snapshot.profileId }),
    ...(attemptId === undefined ? {} : { attemptId }),
    ...(actor.env_mode === undefined ? {} : { envMode: actor.env_mode }),
  };
}

const toResult = (decision: Decision, subject: PermissionSubject): CheckResult => {
  if (!decision.allowed) return decision.layer === undefined ? { allowed: false, code: decision.code } : { allowed: false, code: decision.code, layer: decision.layer };
  const base = { action: decision.action, class: decision.actionClass, layers: decision.layers };
  if (subject.kind === "user" && subject.assurance === "A2" && (decision.actionClass === "govern" || decision.actionClass === "admin")) {
    // Подтверждение владельца несёт метку среды: без неё уровень («не гарантировано» или с гарантией) не назвать.
    if (subject.envMode === undefined) return { allowed: false, code: "env_mode_required" };
    const label = approvalLabel(subject.envMode);
    const owner = { env_mode: subject.envMode, owner_level: label.level, caveat_key: label.label_key };
    if (!ACCEPTANCE_ACTIONS.has(decision.action)) return { allowed: true, permission: { ...base, ...owner } };
    return { allowed: true, permission: { ...base, ...owner, independence: label.guaranteed ? "guaranteed" : "advisory" } };
  }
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
  const verified = input.ownerProofVerified === true;
  // Владелец без доказательства просит govern/admin: правило решает по существу (разделение обязанностей, слои), а закрывает
  // его гейт `approval_required`; для остальных классов A2 без доказательства — A0 (N-01).
  const ownerGate = input.actor.assurance === "A2" && !verified && isPermissionAction(input.action) &&
    (actionClass(input.action) === "govern" || actionClass(input.action) === "admin");
  const base = subjectFromActor(input.actor, input.attemptId, snapshot, verified || ownerGate);
  // Метка среды A2 — только из результата проверки доказательства, не из данных субъекта (S-02).
  const { envMode: _fromActor, ...rest } = base;
  const subject: PermissionSubject = base.assurance === "A2" ? { ...rest, ...(input.ownerEnvMode === undefined ? {} : { envMode: input.ownerEnvMode }) } : base;
  if (!isPermissionAction(input.action)) return toResult(deny("unknown_action"), subject);
  const decision = effectiveRight(subject, input.action, input.scope, input.now, snapshot.layers, snapshot.facts);
  // Операции ключа владельца выдаются только панели: через cli, tool и federation их нет (permissions.md §2).
  if (decision.allowed && OWNER_UI_ONLY_ACTIONS.has(decision.action) && input.actor.via !== "ui") return { allowed: false, code: "unknown_action_for_subject" };
  if (decision.allowed && (decision.actionClass === "govern" || decision.actionClass === "admin" || decision.actionClass === "recovery")) {
    // Отказ по умолчанию (S2-01): без явного `ownerConfigured` и `ownerProofEnabled` закрыты govern, admin и recovery. Recovery закрыт
    // вместе с cancel/rotate: иначе держатель кода заменял бы ключ там, где владелец не может отменить (B-03). `unconfigured` — тоже закрыто.
    if (ownerGate || input.ownerConfigured !== true || input.ownerProofEnabled !== true) return { allowed: false, code: "approval_required" };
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
  /** Проверен ли `OwnerProof` команды (`verifyOwnerProof`); без зависимости A2 понижается до A0, `govern` и `admin` владельца закрыты. */
  readonly ownerProofVerified?: (request: GuardRequest) => boolean;
  /** Среда принятого доказательства владельца (`VerifiedOwner.env_mode`); без неё метка A2 не ставится: `env_mode_required`. */
  readonly ownerEnvMode?: (request: GuardRequest) => EnvMode | undefined;
  /** Настроен ли ключ владельца (`ownerState`). Отказ по умолчанию: без зависимости считается `unconfigured`, `govern`/`admin` закрыты. */
  readonly ownerConfigured?: (request: GuardRequest) => boolean;
  /**
   * Блокировка `govern`/`admin` снята (ADR-0011 §4, D12): композиция ставит `true` только после приёмки ASR-T1…T3, T6, T9, T10
   * (T8 — `blocked_stand`, на Mac открытие идёт с меткой `advisory`). По умолчанию закрыто.
   */
  readonly ownerProofEnabled?: boolean;
}

export function createPermissionGuard(deps: GuardDeps): PermissionGuard {
  const forExecute: Guard = (request): GuardDecision => {
    const result = check({
      actor: request.actor, attemptId: request.attemptId, action: request.action, scope: request.scope, now: request.now,
      snapshot: deps.loadSnapshot(request), ownerProofVerified: deps.ownerProofVerified?.(request) === true,
      ownerConfigured: deps.ownerConfigured?.(request) === true, ownerProofEnabled: deps.ownerProofEnabled === true,
      ...(deps.ownerEnvMode === undefined ? {} : { ownerEnvMode: deps.ownerEnvMode(request) }),
    });
    if (result.allowed) return { allowed: true, permission: result.permission };
    return { allowed: false, code: result.code, ...(result.layer === undefined ? {} : { params: { layer: result.layer } }) };
  };
  return { check, forExecute };
}
