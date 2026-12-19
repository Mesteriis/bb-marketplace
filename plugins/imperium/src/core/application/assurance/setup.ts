// Первичная настройка владельца и режим `unconfigured` (ADR-0011 §2.3 п.1, §2.4; ASR-T5, ASR-T6).
// Сервер получает от интерфейса только публичный ключ и параметры KDF; пассфраза и seed сюда не приходят и не хранятся.
import { appendEvent } from "../../storage/journal.ts";
import { sha256Hex } from "../../storage/hash-chain.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import type { Tx, UnitOfWork } from "../../storage/unit-of-work.ts";
import type { ActorVia } from "../envelope.ts";
import type { CryptoPort, KdfParams } from "./crypto-port.ts";
import { kdfParamsValid } from "./owner-proof.ts";

export type OwnerState = "unconfigured" | "configured" | "no_active_credential";

/**
 * Состояние владельца (M-11, одно понятие на весь модуль): записей `owner_credential` нет — `unconfigured`; есть действующий ключ —
 * `configured`; записи есть, но все отозваны — `no_active_credential` (достижимо только правкой БД; выход — `owner.recover`).
 */
export function ownerState(reader: SqlReader): OwnerState {
  if (reader.get("SELECT 1 AS x FROM owner_credential LIMIT 1") === undefined) return "unconfigured";
  return reader.get("SELECT 1 AS x FROM owner_credential WHERE revoked_at IS NULL LIMIT 1") === undefined ? "no_active_credential" : "configured";
}

export const fingerprintOf = (publicKey: string): string => sha256Hex(publicKey).slice(0, 16);

const HEX = /^[0-9a-f]+$/;
/** sha256 кода восстановления: код создаёт и показывает интерфейс, сервер видит только хэш (T301, B-01). */
export const recoveryHashValid = (h: unknown): h is string => typeof h === "string" && /^[0-9a-f]{64}$/.test(h);
export const publicKeyValid = (k: unknown): k is string => typeof k === "string" && k.length === 64 && HEX.test(k);

/** Хэш кода восстановления лежит в `meta`; сам код нигде не хранится. */
export const RECOVERY_HASH_KEY = "owner_recovery_hash";
export function putMetaValue(tx: Tx, key: string, value: string, now: number, by: string): void {
  tx.run(
    "INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    [key, value, now, now, by],
  );
}

export interface SetupDeps {
  readonly uow: UnitOfWork;
  readonly crypto: CryptoPort;
  readonly originNodeId: string;
  readonly newId: () => string;
}
export interface SetupInput {
  readonly public_key: string;
  readonly kdf_params: KdfParams;
  /** `sha256(код восстановления)`, 64 hex; сам код создаёт и показывает интерфейс. */
  readonly recovery_hash: string;
  /** Транспорт: настройку выполняет только панель (`ui`). */
  readonly via: ActorVia;
  readonly actor_id: string;
  /** Субъект: ключ задаёт пользователь в панели; агент и автоматизация — нет. */
  readonly actor_kind: "user" | "agent" | "automation" | "peer_node";
  readonly correlation_id: string;
  readonly now: number;
}
export type SetupError = "transport_not_allowed" | "public_key_invalid" | "kdf_params_invalid" | "recovery_hash_invalid" | "already_configured" | "storage_unavailable";
export interface SetupValue {
  readonly credential_id: string;
  readonly fingerprint: string;
}
export type SetupResult = { readonly ok: true; readonly value: SetupValue } | { readonly ok: false; readonly code: SetupError };

/** Создаёт первичные данные ключа в единице работы. Две одновременные настройки дают ровно один `owner_credential`. */
export function setupOwner(deps: SetupDeps, input: SetupInput): SetupResult {
  if (input.via !== "ui" || input.actor_kind !== "user") return { ok: false, code: "transport_not_allowed" };
  if (!publicKeyValid(input.public_key)) return { ok: false, code: "public_key_invalid" };
  if (!kdfParamsValid(input.kdf_params)) return { ok: false, code: "kdf_params_invalid" };
  if (!recoveryHashValid(input.recovery_hash)) return { ok: false, code: "recovery_hash_invalid" };
  const outcome = deps.uow.run((tx): SetupError | SetupValue => {
    // M-11: «все ключи отозваны» — тоже настроено; первичная настройка не может подменить восстановление.
    if (ownerState(tx) !== "unconfigured") return "already_configured";
    const { salt, N, r, p } = input.kdf_params;
    const fingerprint = fingerprintOf(input.public_key);
    // Фиксированный идентификатор первой записи: PRIMARY KEY страхует от второй настройки, даже если проверка выше обойдена.
    tx.run(
      "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-1', 'passphrase_scrypt', ?, ?, NULL, ?, ?, ?)",
      [input.public_key, JSON.stringify({ salt, N, r, p }), input.now, input.now, input.actor_id],
    );
    putMetaValue(tx, RECOVERY_HASH_KEY, input.recovery_hash, input.now, input.actor_id);
    appendEvent(tx, {
      id: deps.newId(), originNodeId: deps.originNodeId, sourceTs: input.now, receivedTs: input.now, confidence: "observed",
      actor: { kind: input.actor_kind, id: input.actor_id }, action: "owner.configured", correlationId: input.correlation_id,
      entityRefs: [{ type: "owner_credential", id: "owner-1", rev: 1 }], result: "ok",
      payload: { credential_id: "owner-1", fingerprint, kdf: { N, r, p } },
    });
    return { credential_id: "owner-1", fingerprint };
  });
  if (!outcome.ok) return { ok: false, code: "storage_unavailable" };
  return typeof outcome.value === "string" ? { ok: false, code: outcome.value } : { ok: true, value: outcome.value };
}
