// Проверка права в точках исполнения (ADR-0006 §4): `application.execute`, gateway MCP, ingress федерации, outbox-диспетчер.
// Все точки вызывают один `check`: слои и факты состояния даёт загрузчик (`loadSnapshot`), нет снимка — отказ.
import type { CommandActor, CommandScope, EnvMode } from "../envelope.ts";
import { proofClassError } from "../assurance/owner-proof.ts";
import { attemptOfBasis } from "../subject.ts";
import type { Guard, GuardDecision, GuardRequest } from "../execute.ts";
import {
  deny, effectiveRight, type Decision, type InvariantClass, type LayerName, type PermissionLayers, type PermissionSubject,
} from "./effective.ts";
import type { SeparationFacts } from "./separation.ts";
import { type PermissionAction, ACCEPTANCE_ACTIONS, actionClass, isPermissionAction, OWNER_UI_ONLY_ACTIONS, OWNER_UI_ONLY_TRANSPORT_ACTIONS } from "./vocab.ts";
import { approvalLabel, type AssuranceCaveatKey } from "../assurance/approval.ts";
import type { OwnerAssuranceLevel } from "../assurance/levels.ts";

/** Состояние, на котором вычисляется право; читается в той же единице работы, что и команда. */
export interface PermissionSnapshot {
  readonly layers: PermissionLayers;
  readonly invariantClass: InvariantClass;
  readonly profileId?: string;
  readonly facts?: SeparationFacts;
  /** Только после допуска исходной области и проверки уровня субъекта. */
  readonly resumeScopeOnly?: boolean;
  readonly loadResume?: () => SeparationFacts | undefined;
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
  /** Только предметный допуск после проверки формы и источника паузы. */
  readonly resumeChecked?: true;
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

function mustDowngrade(actor: CommandActor, attemptId: string | undefined, ownerProofVerified: boolean): boolean {
  const lacksAttempt = actor.kind === "agent" && attemptId === undefined && (actor.assurance === "A1attested" || actor.assurance === "A1claimed");
  const unproven = actor.assurance === "A2" && !ownerProofVerified;
  // CLI — всегда A0 (ADR-0011 §2.3 п.6, N-07): приватный ключ не покидает UI, заявленный в CLI уровень и `BB_THREAD_ID` не учитываются.
  const viaCli = actor.via === "cli";
  return lacksAttempt || unproven || viaCli;
}

function actorAssurance(actor: CommandActor, downgrade: boolean): CommandActor["assurance"] {
  return downgrade ? "A0" : actor.assurance;
}

/**
 * Субъект права из субъекта команды: агент без попытки теряет уровень A1 — прав попытки у него нет (ADR-0006 §2); A2 без
 * проверенного `OwnerProof` понижается до A0 (T257 N-01) — единственный источник A2 это `verifyOwnerProof`.
 */
export function subjectFromActor(
  actor: CommandActor, attemptId: string | undefined, snapshot: PermissionSnapshot, ownerProofVerified = false,
): PermissionSubject {
  const downgrade = mustDowngrade(actor, attemptId, ownerProofVerified);
  return {
    kind: actor.kind,
    id: actor.id,
    assurance: actorAssurance(actor, downgrade),
    invariantClass: snapshot.invariantClass,
    ...(snapshot.profileId === undefined ? {} : { profileId: snapshot.profileId }),
    ...(attemptId === undefined ? {} : { attemptId }),
    ...(actor.env_mode === undefined ? {} : { envMode: actor.env_mode }),
    // Признак постоянного идентификатора читает только проверка независимости (`separation.ts`).
    ...(actor.id_permanent === undefined ? {} : { idPermanent: actor.id_permanent }),
  };
}

type PermissionBase = Pick<GrantedPermission, "class" | "layers"> & { readonly action: PermissionAction };

function ownerResult(base: PermissionBase, subject: PermissionSubject): CheckResult {
  // Подтверждение владельца несёт метку среды: без неё уровень («не гарантировано» или с гарантией) не назвать.
  if (subject.envMode === undefined) return { allowed: false, code: "env_mode_required" };
  const label = approvalLabel(subject.envMode);
  const owner = { env_mode: subject.envMode, owner_level: label.level, caveat_key: label.label_key };
  if (!ACCEPTANCE_ACTIONS.has(base.action)) return { allowed: true, permission: { ...base, ...owner } };
  return { allowed: true, permission: { ...base, ...owner, independence: label.guaranteed ? "guaranteed" : "advisory" } };
}

const toResult = (decision: Decision, subject: PermissionSubject): CheckResult => {
  if (!decision.allowed) return decision.layer === undefined ? { allowed: false, code: decision.code } : { allowed: false, code: decision.code, layer: decision.layer };
  const base = { action: decision.action, class: decision.actionClass, layers: decision.layers };
  if (subject.kind === "user" && subject.assurance === "A2" && (decision.actionClass === "govern" || decision.actionClass === "admin")) {
    return ownerResult(base, subject);
  }
  return acceptanceResult(base, subject);
};

function acceptanceResult(base: PermissionBase, subject: PermissionSubject): CheckResult {
  if (!ACCEPTANCE_ACTIONS.has(base.action)) return { allowed: true, permission: base };
  // Запись приёмки несёт среду исполнителя-приёмщика; без неё метку поставить нельзя.
  if (subject.envMode === undefined) return { allowed: false, code: "env_mode_required" };
  const guaranteed = subject.kind === "user" && subject.assurance === "A2" && subject.envMode === "G";
  return { allowed: true, permission: { ...base, env_mode: subject.envMode, independence: guaranteed ? "guaranteed" : "advisory" } };
}

/** Действие ограничено транспортом `ui` (данные словаря), а вызов пришёл иным каналом. */
const transportDenied = (input: CheckInput): boolean => OWNER_UI_ONLY_TRANSPORT_ACTIONS.has(input.action as never) && input.actor.via !== "ui";

function needsOwnerProof(input: CheckInput, verified: boolean): boolean {
  // Владелец без доказательства просит govern/admin: правило решает по существу (разделение обязанностей, слои), а закрывает
  // его гейт `approval_required`; для остальных классов A2 без доказательства — A0 (N-01).
  return input.actor.assurance === "A2" && !verified && isPermissionAction(input.action) &&
    (actionClass(input.action) === "govern" || actionClass(input.action) === "admin");
}

function checkedSubject(input: CheckInput, snapshot: PermissionSnapshot, verified: boolean): PermissionSubject {
  const base = subjectFromActor(input.actor, input.attemptId, snapshot, verified);
  // Метка среды A2 — только из результата проверки доказательства, не из данных субъекта (S-02).
  const { envMode: _fromActor, ...rest } = base;
  return base.assurance === "A2" ? { ...rest, ...(input.ownerEnvMode === undefined ? {} : { envMode: input.ownerEnvMode }) } : base;
}

function finishCheck(input: CheckInput, subject: PermissionSubject, decision: Decision, ownerGate: boolean): CheckResult {
  if (!decision.allowed) return toResult(decision, subject);
  // Операции ключа владельца выдаются только панели: через cli, tool и federation их нет (permissions.md §2).
  if (OWNER_UI_ONLY_ACTIONS.has(decision.action) && input.actor.via !== "ui") return { allowed: false, code: "unknown_action_for_subject" };
  if (decision.actionClass === "govern" || decision.actionClass === "admin" || decision.actionClass === "recovery") {
    // Отказ по умолчанию (S2-01): без явного `ownerConfigured` и `ownerProofEnabled` закрыты govern, admin и recovery. Recovery закрыт
    // вместе с cancel/rotate: иначе держатель кода заменял бы ключ там, где владелец не может отменить (B-03). `unconfigured` — тоже закрыто.
    if (ownerGate || input.ownerConfigured !== true || input.ownerProofEnabled !== true) return { allowed: false, code: "approval_required" };
  }
  return toResult(decision, subject);
}

function confirmedResume(result: CheckResult): CheckResult {
  if (!result.allowed) return result;
  return { allowed: true, permission: { ...result.permission, resumeChecked: true } };
}

/** Единая проверка права для всех точек исполнения. */
export function check(input: CheckInput): CheckResult {
  const snapshot = input.snapshot;
  if (snapshot === undefined) return { allowed: false, code: "snapshot_unavailable" };
  const verified = input.ownerProofVerified === true;
  const ownerGate = needsOwnerProof(input, verified);
  const subject = checkedSubject(input, snapshot, verified || ownerGate);
  const action = input.action;
  if (!isPermissionAction(action)) return toResult(deny("unknown_action"), subject);
  // Восстановление ключа — только панель: отказ по каналу раньше флагов, субъекта и кода (ADR-0011 §2.4, P3B-03c).
  if (transportDenied(input)) return { allowed: false, code: "transport_not_allowed" };
  if (action === "task.resume" && snapshot.loadResume) {
    const initial = effectiveRight(subject, action, input.scope, input.now, snapshot.layers, { pause: null });
    if (!initial.allowed || snapshot.resumeScopeOnly) return toResult(initial, subject);
    const resumed = effectiveRight(subject, action, input.scope, input.now, snapshot.layers, snapshot.loadResume());
    return confirmedResume(finishCheck(input, subject, resumed, ownerGate));
  }
  const decision = effectiveRight(subject, input.action, input.scope, input.now, snapshot.layers, snapshot.facts);
  return finishCheck(input, subject, decision, ownerGate);
}

export interface PermissionGuard {
  check(input: CheckInput): CheckResult;
  /** Адаптер для `createApplication`: отказ даёт `permission_denied` с причиной в `params.reason`. */
  readonly forExecute: Guard;
}

export interface GuardDeps {
  /** Слои и факты для этой команды; `undefined` — состояние недоступно, право не выдаётся. */
  readonly loadSnapshot: (request: GuardRequest) => PermissionSnapshot | undefined;
  /** Настроен ли ключ владельца (`ownerState`). Отказ по умолчанию: без зависимости считается `unconfigured`, `govern`/`admin` закрыты. */
  readonly ownerConfigured?: (request: GuardRequest) => boolean;
  /**
   * Блокировка `govern`/`admin` снята (ADR-0011 §4, D12): композиция ставит `true` только после приёмки ASR-T1…T3, T6, T9, T10
   * (T8 — `blocked_stand`, на Mac открытие идёт с меткой `advisory`). По умолчанию закрыто.
   */
  readonly ownerProofEnabled?: boolean;
}

type OwnerInput = Pick<CheckInput, "actor" | "ownerProofVerified" | "ownerEnvMode">;

/**
 * Что известно о владельце: только проверенное доказательство этой команды из её фактов. Панель без доказательства — A0, но
 * на govern и admin отвечает `approval_required`: проверка идёт как запрос владельца без подписи (`needsOwnerProof`),
 * разрешения это не даёт, для прочих классов понижает тот же N-01. Без фактов доказательства нет.
 */
function ownerInput({ actor, facts }: GuardRequest): OwnerInput {
  if (facts?.ownerProof !== undefined) return { actor, ownerProofVerified: true, ownerEnvMode: facts.ownerProof.envMode };
  const unsigned = facts !== undefined && actor.kind === "user" && actor.via === "ui";
  return { actor: unsigned ? { ...actor, assurance: "A2" } : actor, ownerProofVerified: false };
}

/**
 * Предел класса доказательства — по каждому проверяемому действию, первичному и вложенному: та же функция, что при проверке
 * подписи, на времени команды.
 */
function withProofLimit(result: CheckResult, { actor, action, facts, now }: GuardRequest): CheckResult {
  const proof = facts?.ownerProof;
  if (!result.allowed || proof === undefined || actor.kind !== "user" || !isPermissionAction(action)) return result;
  const over = proofClassError(proof, actionClass(action), now);
  return over === undefined ? result : { allowed: false, code: over };
}

export function createPermissionGuard(deps: GuardDeps): PermissionGuard {
  const forExecute: Guard = (incoming): GuardDecision => {
    // При фактах команды попытка выводится из основания: поле запроса — вторая проекция, её не читают (QA-07).
    const request = incoming.facts === undefined ? incoming : { ...incoming, attemptId: attemptOfBasis(incoming.facts.basis) };
    const result = withProofLimit(check({
      ...ownerInput(request), attemptId: request.attemptId, action: request.action, scope: request.scope, now: request.now,
      snapshot: deps.loadSnapshot(request),
      ownerConfigured: deps.ownerConfigured?.(request) === true, ownerProofEnabled: deps.ownerProofEnabled === true,
    }), request);
    if (result.allowed) return { allowed: true, permission: result.permission };
    return { allowed: false, code: result.code, ...(result.layer === undefined ? {} : { params: { layer: result.layer } }) };
  };
  return { check, forExecute };
}
