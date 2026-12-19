// Жизненный цикл ключа владельца (ADR-0011 §2.4): `owner.rotate` и `owner.recover`. Обработчики для `registerOperation`;
// действие права и регистрацию даёт композиция (P3D-01b): в словаре P3B-02 для них действий нет (заявка владельцу пакета).
// Новая пассфраза сюда не приходит: интерфейс присылает публичный ключ и параметры KDF. Код восстановления создаёт и показывает
// интерфейс; сервер получает и хранит только `sha256(код)` (T301, B-01); открытый код предъявляется лишь при `recover`/`unlock`.
import { appendEvent } from "../../storage/journal.ts";
import { sha256Hex } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { OperationError, operationError } from "../errors.ts";
import type { OperationContext, OperationHandler, OperationOutcome } from "../registry.ts";
import type { EnvMode } from "../envelope.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";
import type { ActorVia } from "../envelope.ts";
import { activeLockout, recordFailure } from "./lockout.ts";
import type { CryptoPort } from "./crypto-port.ts";
import { kdfParamsValid, type DelegationStore } from "./owner-proof.ts";
import { fingerprintOf, ownerState, publicKeyValid, putMetaValue, RECOVERY_HASH_KEY, recoveryHashValid } from "./setup.ts";

export const RECOVERY_DELAY_MS = 24 * 60 * 60_000;
const PENDING_KEY = "owner_recovery_pending";

export interface OwnerOperationsDeps {
  readonly originNodeId: string;
  readonly crypto: CryptoPort;
  /**
   * С какого момента операции владельца непрерывно открыты (`ownerProofEnabled`); `undefined` — закрыты. `apply` применяет запрос,
   * только если они открыты с момента запроса: иначе у владельца не было окна для отмены, и запрос снимается (B-03).
   */
  readonly ownerProofEnabledSince: () => number | undefined;
  readonly delegations: DelegationStore;
  readonly envMode: () => EnvMode;
  /** Файл-церемония режима Г (каталог только для владельца ОС, права 0600): проверяет адаптер. */
  readonly fileCeremonyConfirmed: () => boolean;
}

const refuse = (code: string, params: Record<string, string | number> = {}): never => {
  throw new OperationError(operationError(code, params));
};
const record = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const requireOwner = (ctx: OperationContext): void => {
  if (ctx.actor.assurance !== "A2") refuse("owner_not_verified");
};

function newKeyFrom(payload: Record<string, unknown>): { public_key: string; kdf_params: { salt: string; N: number; r: number; p: number } } {
  if (!publicKeyValid(payload.public_key)) return refuse("public_key_invalid");
  if (!kdfParamsValid(payload.kdf_params)) return refuse("kdf_params_invalid");
  const { salt, N, r, p } = payload.kdf_params;
  return { public_key: payload.public_key, kdf_params: { salt, N, r, p } };
}

/** Отзывает действующие ключи и заводит новый (`owner-<n+1>`); возвращает идентификаторы. */
function replaceKey(tx: Tx, key: ReturnType<typeof newKeyFrom>, now: number, by: string): { old: string; next: string } {
  const old = tx.get<{ id: string }>("SELECT id FROM owner_credential WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1")?.id ?? "";
  const n = (tx.get<{ n: number }>("SELECT COUNT(*) AS n FROM owner_credential")?.n ?? 0) + 1;
  const next = `owner-${n}`;
  tx.run("UPDATE owner_credential SET revoked_at = ?, updated_at = ? WHERE revoked_at IS NULL", [now, now]);
  tx.run(
    "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES (?, 'passphrase_scrypt', ?, ?, NULL, ?, ?, ?)",
    [next, key.public_key, JSON.stringify(key.kdf_params), now, now, by],
  );
  return { old, next };
}

interface Pending {
  readonly base_credential_id: string;
  readonly requested_at: number;
  readonly new_recovery_hash: string;
  readonly public_key: string;
  readonly kdf_params: { salt: string; N: number; r: number; p: number };
  readonly effective_at: number;
}
/** Ожидающее восстановление: нет записи, запись испорчена (M2-02) или корректная запись. */
type PendingState = { readonly kind: "none" } | { readonly kind: "malformed" } | { readonly kind: "ok"; readonly value: Pending };

const isTime = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
function pendingShapeValid(v: unknown): v is Pending {
  const r = record(v);
  return typeof r.base_credential_id === "string" && isTime(r.requested_at) && isTime(r.effective_at) && recoveryHashValid(r.new_recovery_hash) &&
    publicKeyValid(r.public_key) && kdfParamsValid(r.kdf_params);
}
const pendingOf = (reader: SqlReader): PendingState => {
  const raw = reader.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [PENDING_KEY])?.value;
  if (raw === undefined) return { kind: "none" };
  try {
    const parsed: unknown = JSON.parse(raw);
    return pendingShapeValid(parsed) ? { kind: "ok", value: parsed } : { kind: "malformed" };
  } catch {
    return { kind: "malformed" };
  }
};

export interface OwnerOperations {
  readonly rotate: OperationHandler;
  readonly reissue: OperationHandler;
  readonly recoverRequest: OperationHandler;
  readonly recoverApply: OperationHandler;
  readonly recoverCancel: OperationHandler;
}

export function createOwnerOperations(deps: OwnerOperationsDeps): OwnerOperations {
  /** Снимает ожидающее восстановление и пишет событие отмены с причиной (ротация, перевыпуск кода). */
  const cancelPending = (ctx: OperationContext, reason: string): void => {
    ctx.tx.run("DELETE FROM meta WHERE key = ?", [PENDING_KEY]);
    appendEvent(ctx.tx, {
      id: ctx.newId(), originNodeId: deps.originNodeId, sourceTs: ctx.now, receivedTs: ctx.now, confidence: "observed",
      actor: { kind: ctx.actor.kind, id: ctx.actor.id }, action: "owner.recover_cancelled", commandId: ctx.envelope.command_id,
      correlationId: ctx.envelope.correlation_id, entityRefs: [{ type: "owner_credential", id: "owner-recovery", rev: 2 }], result: "ok",
      payload: { reason },
    });
  };

  const rotate: OperationHandler = (ctx): OperationOutcome => {
    requireOwner(ctx);
    const payload = record(ctx.envelope.payload);
    const key = newKeyFrom(payload);
    // Испорченная запись тоже считается ожидающей: владелец её снимает ротацией так же, как настоящую (M2-02).
    const hadPending = pendingOf(ctx.tx).kind !== "none";
    // B-02: при ожидающем восстановлении старый код мог утечь — ротация обязана нести хэш нового кода; иначе хэш необязателен.
    if (hadPending && !recoveryHashValid(payload.new_recovery_hash)) return refuse("recovery_hash_invalid");
    if (payload.new_recovery_hash !== undefined && !recoveryHashValid(payload.new_recovery_hash)) return refuse("recovery_hash_invalid");
    const { old, next } = replaceKey(ctx.tx, key, ctx.now, ctx.actor.id);
    if (recoveryHashValid(payload.new_recovery_hash)) putMetaValue(ctx.tx, RECOVERY_HASH_KEY, payload.new_recovery_hash, ctx.now, ctx.actor.id);
    deps.delegations.revokeAll();
    // B-02: смена ключа действующим владельцем отменяет ожидающее восстановление, иначе оно отозвало бы новый ключ через 24 часа.
    if (hadPending) cancelPending(ctx, "rotated");
    return {
      entityRefs: [{ type: "owner_credential", id: next, rev: 1 }], reason: "owner.rotated",
      payload: { old_credential_id: old, new_credential_id: next, fingerprint: fingerprintOf(key.public_key) },
    };
  };

  const recover: OperationHandler = (ctx): OperationOutcome => {
    const payload = record(ctx.envelope.payload);
    const stage = payload.stage;
    const state = pendingOf(ctx.tx);
    if (stage === "request") {
      // X2 (T380): испорченную запись заменяет новый запрос по верному коду (проверка кода и ключа ниже, запись — upsert).
      if (state.kind === "ok") return refuse("recovery_pending");
      const hash = ctx.tx.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [RECOVERY_HASH_KEY])?.value;
      if (hash === undefined || typeof payload.recovery_code !== "string" || !deps.crypto.equal(sha256Hex(payload.recovery_code), hash)) return refuse("recovery_code_invalid");
      const key = newKeyFrom(payload);
      if (!recoveryHashValid(payload.new_recovery_hash)) return refuse("recovery_hash_invalid");
      if (deps.envMode() === "G" && !deps.fileCeremonyConfirmed()) return refuse("ceremony_required");
      const effective_at = ctx.now + RECOVERY_DELAY_MS;
      const base_credential_id = ctx.tx.get<{ id: string }>("SELECT id FROM owner_credential WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1")?.id ?? "";
      putMetaValue(ctx.tx, PENDING_KEY, JSON.stringify({ ...key, base_credential_id, requested_at: ctx.now, new_recovery_hash: payload.new_recovery_hash, effective_at }), ctx.now, ctx.actor.id);
      return {
        entityRefs: [{ type: "owner_credential", id: "owner-recovery", rev: 1 }], reason: "owner.recover_requested",
        payload: { stage: "request", effective_at, notify: "attention" },
      };
    }
    if (stage === "cancel") {
      requireOwner(ctx);
      if (state.kind === "none") return refuse("recovery_not_pending");
      ctx.tx.run("DELETE FROM meta WHERE key = ?", [PENDING_KEY]);
      return {
        entityRefs: [{ type: "owner_credential", id: "owner-recovery", rev: 2 }], reason: "owner.recover_cancelled",
        payload: state.kind === "malformed" ? { stage: "cancel", reason: "malformed" } : { stage: "cancel" },
      };
    }
    if (stage === "apply") {
      if (state.kind === "none") return refuse("recovery_not_pending");
      if (state.kind === "malformed") return refuse("recovery_pending_malformed");
      const pending = state.value;
      // Страховка: ключ владельца сменился после запроса — запрос устарел и действующий ключ не отзывается.
      // M-11: при запросе без действующего ключа `base_credential_id` пуст, и «нет действующего» сравнивается с пустым значением.
      const active = ctx.tx.get<{ id: string }>("SELECT id FROM owner_credential WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1")?.id ?? "";
      if (active !== pending.base_credential_id) {
        ctx.tx.run("DELETE FROM meta WHERE key = ?", [PENDING_KEY]);
        return { entityRefs: [{ type: "owner_credential", id: "owner-recovery", rev: 2 }], reason: "owner.recover_cancelled", payload: { stage: "apply", reason: "key_changed" } };
      }
      // B-03: окно отмены. Операции владельца должны быть открыты непрерывно с момента запроса, иначе запрос снимается.
      const since = deps.ownerProofEnabledSince();
      if (since === undefined || since > pending.requested_at) {
        ctx.tx.run("DELETE FROM meta WHERE key = ?", [PENDING_KEY]);
        return { entityRefs: [{ type: "owner_credential", id: "owner-recovery", rev: 2 }], reason: "owner.recover_cancelled", payload: { stage: "apply", reason: "window_not_continuous" } };
      }
      if (ctx.now < pending.effective_at) return refuse("recovery_too_early", { effective_at: pending.effective_at });
      const { old, next } = replaceKey(ctx.tx, pending, ctx.now, ctx.actor.id);
      // B-01: новый ключ и хэш нового кода — одной единицей работы; после восстановления код существует.
      putMetaValue(ctx.tx, RECOVERY_HASH_KEY, pending.new_recovery_hash, ctx.now, ctx.actor.id);
      ctx.tx.run("DELETE FROM meta WHERE key = ?", [PENDING_KEY]);
      deps.delegations.revokeAll();
      return {
        entityRefs: [{ type: "owner_credential", id: next, rev: 1 }], reason: "owner.recovered",
        payload: { old_credential_id: old, new_credential_id: next, fingerprint: fingerprintOf(pending.public_key) },
      };
    }
    return refuse("invalid_argument");
  };
  const reissue: OperationHandler = (ctx): OperationOutcome => {
    requireOwner(ctx);
    const hash = record(ctx.envelope.payload).new_recovery_hash;
    if (!recoveryHashValid(hash)) return refuse("recovery_hash_invalid");
    putMetaValue(ctx.tx, RECOVERY_HASH_KEY, hash, ctx.now, ctx.actor.id);
    // B-04: код мог утечь — начатое по нему восстановление отменяется, как при ротации.
    if (pendingOf(ctx.tx).kind !== "none") cancelPending(ctx, "reissued");
    return { entityRefs: [{ type: "owner_credential", id: "owner-recovery", rev: 3 }], reason: "owner.recovery_code_reissued", payload: { stage: "reissue" } };
  };
  /** Этап берётся из имени операции, не из тела команды. */
  const staged = (stage: string): OperationHandler => (ctx) => recover({ ...ctx, envelope: { ...ctx.envelope, payload: { ...record(ctx.envelope.payload), stage } } });
  return { rotate, reissue, recoverRequest: staged("request"), recoverApply: staged("apply"), recoverCancel: staged("cancel") };
}

/** Регистрирует операции ключа владельца с действиями права из `permissions.md` §2 (D-02). Реестр — с закрытым словарём. */
export function registerOwnerOperations(registry: { registerOperation(name: string, handler: OperationHandler, action: never): void }, ops: OwnerOperations): void {
  const reg = registry.registerOperation as (name: string, handler: OperationHandler, action: string) => void;
  reg("owner.rotate", ops.rotate, "owner.rotate");
  reg("owner.recovery_code.reissue", ops.reissue, "owner.recovery_code.reissue");
  reg("owner.recover.request", ops.recoverRequest, "owner.recover.request");
  reg("owner.recover.apply", ops.recoverApply, "owner.recover.apply");
  reg("owner.recover.cancel", ops.recoverCancel, "owner.recover.cancel");
}

// ── owner.unlock (T301, S-01) ──────────────────────────────────────────────────────────────────

export interface UnlockDeps {
  readonly crypto: CryptoPort;
  readonly uow: UnitOfWork;
  readonly originNodeId: string;
  readonly newId: () => string;
}
export interface UnlockInput {
  readonly recovery_code: string;
  readonly via: ActorVia;
  readonly actor_kind: string;
  readonly actor_id: string;
  readonly correlation_id: string;
  readonly now: number;
}
export type UnlockError = "transport_not_allowed" | "unconfigured" | "no_active_credential" | "unlock_locked" | "unlock_code_invalid" | "storage_unavailable";
export type UnlockResult = { readonly ok: true } | { readonly ok: false; readonly code: UnlockError; readonly locked_until?: number };

/**
 * Снимает блокировку подписей владельца по коду восстановления. Привилегий не даёт: только повторную попытку подписи.
 * Это не операция `execute`: счётчик ошибок кода должен сохраняться при отказе, а откат единицы его бы стёр.
 * Ошибки кода считаются отдельно (`unlock|<ключ>`): 5 → 15 минут, потолок 1 час.
 */
export function unlockOwner(deps: UnlockDeps, input: UnlockInput): UnlockResult {
  if (input.via !== "ui" || input.actor_kind !== "user") return { ok: false, code: "transport_not_allowed" };
  const run = deps.uow.run((tx): UnlockResult => {
    const state = ownerState(tx);
    if (state === "unconfigured") return { ok: false, code: "unconfigured" };
    if (state === "no_active_credential") return { ok: false, code: "no_active_credential" };
    const credential = tx.get<{ id: string }>("SELECT id FROM owner_credential WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1");
    if (credential === undefined) return { ok: false, code: "no_active_credential" };
    const codeKey = `unlock|${credential.id}`;
    const locked = activeLockout(tx, codeKey, input.now);
    if (locked !== undefined) return { ok: false, code: "unlock_locked", locked_until: locked };
    const hash = tx.get<{ value: string }>("SELECT value FROM meta WHERE key = ?", [RECOVERY_HASH_KEY])?.value;
    if (hash === undefined || typeof input.recovery_code !== "string" || !deps.crypto.equal(sha256Hex(input.recovery_code), hash)) {
      const outcome = recordFailure(tx, codeKey, input.now, input.actor_id);
      appendEvent(tx, {
        id: deps.newId(), originNodeId: deps.originNodeId, sourceTs: input.now, receivedTs: input.now, confidence: "observed",
        actor: { kind: input.actor_kind, id: input.actor_id }, action: "approval.failed", correlationId: input.correlation_id, entityRefs: [], result: "rejected",
        payload: { reason: "unlock_code_invalid", failures: outcome.failures, ...(outcome.lockedUntil === undefined ? {} : { locked_until: outcome.lockedUntil }) },
      });
      return { ok: false, code: "unlock_code_invalid" };
    }
    tx.run("UPDATE approval_lockout SET failures = 0, until = NULL, updated_at = ? WHERE id LIKE ?", [input.now, `${credential.id}|%`]);
    tx.run("UPDATE approval_lockout SET failures = 0, until = NULL, updated_at = ? WHERE id = ?", [input.now, codeKey]);
    appendEvent(tx, {
      id: deps.newId(), originNodeId: deps.originNodeId, sourceTs: input.now, receivedTs: input.now, confidence: "observed",
      actor: { kind: input.actor_kind, id: input.actor_id }, action: "owner.unlocked", correlationId: input.correlation_id, entityRefs: [], result: "ok", payload: {},
    });
    return { ok: true };
  });
  return run.ok ? run.value : { ok: false, code: "storage_unavailable" };
}
