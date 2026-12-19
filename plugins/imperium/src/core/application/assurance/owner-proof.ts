// Доказательство воли владельца (`OwnerProof`, ADR-0011 §2.3, C-ASR-1 версия 3).
// Подпись держится на ключе, выведенном из пассфразы владельца на стороне интерфейса (`deriveOwnerKey`); сервер хранит только
// публичный ключ и проверяет подпись (`verifyOwnerProof`). Единственный конструктор уровня A2 — успешная проверка этой функции.
// В режиме П (`advisory`) проверка не защищает от агента с правами ОС владельца: метка «не гарантировано» несёт `level`.
import { appendEvent } from "../../storage/journal.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import type { UnitOfWork } from "../../storage/unit-of-work.ts";
import type { CommandEnvelope, EnvMode } from "../envelope.ts";
import { actionClass, type ActionClass, type PermissionAction } from "../permissions/vocab.ts";
import { approvalLevel, type OwnerAssuranceLevel } from "./levels.ts";
import { OWNER_KDF, type CryptoPort, type KdfParams } from "./crypto-port.ts";
import { activeLockout, appendFailureEvent, recordFailure, resetFailures } from "./lockout.ts";

export const SESSION_MAX_MS = 30 * 60_000;
export const ADMIN_PROOF_MAX_MS = 10 * 60_000;
export const MIN_PASSPHRASE_WORDS = 6;

export interface Delegation {
  readonly session_pub: string;
  readonly issued_at: number;
  readonly not_after: number;
  /** Подпись основным ключом над `delegationMessage`. */
  readonly signature: string;
}

export interface OwnerProof {
  readonly kind: "primary" | "session";
  readonly credential_id: string;
  readonly nonce: string;
  readonly not_after: number;
  readonly payload_hash: string;
  readonly cluster_id: string;
  readonly node_id: string;
  readonly signature: string;
  /** Только при `kind = session`. */
  readonly delegation?: Delegation;
}

/** Что именно подписывается: `{command_id, name, scope, payload_hash, nonce, not_after, cluster_id, node_id}` (§2.3 п.3). */
export interface ProofFields {
  readonly command_id: string;
  readonly name: string;
  readonly scope: unknown;
  readonly payload_hash: string;
  readonly nonce: string;
  readonly not_after: number;
  readonly cluster_id: string;
  readonly node_id: string;
}
export const proofMessage = (f: ProofFields): string =>
  canonicalJson({
    command_id: f.command_id, name: f.name, scope: f.scope, payload_hash: f.payload_hash, nonce: f.nonce, not_after: f.not_after,
    cluster_id: f.cluster_id, node_id: f.node_id,
  });
export const delegationMessage = (d: { session_pub: string; issued_at: number; not_after: number; cluster_id: string; node_id: string }): string =>
  canonicalJson({ delegation: { session_pub: d.session_pub, issued_at: d.issued_at, not_after: d.not_after, cluster_id: d.cluster_id, node_id: d.node_id } });

// ── сторона интерфейса: ключ из пассфразы ───────────────────────────────────────────────────────

export interface OwnerKey {
  readonly public_key: string;
  sign(message: string): string;
}
export type DeriveResult = { readonly ok: true; readonly key: OwnerKey } | { readonly ok: false; readonly code: "passphrase_too_weak" | "kdf_params_invalid" };

const HEX = /^[0-9a-f]+$/;
export const kdfParamsValid = (k: unknown): k is KdfParams => {
  const v = k as Partial<KdfParams> | null;
  return typeof v === "object" && v !== null && v.N === OWNER_KDF.N && v.r === OWNER_KDF.r && v.p === OWNER_KDF.p &&
    typeof v.salt === "string" && v.salt.length >= 32 && v.salt.length % 2 === 0 && HEX.test(v.salt);
};

/** Слова фразы в канонической форме: NFKC, нижний регистр, любые пробельные разделители (D-04): ввод в другой раскладке пробелов или форме юникода даёт тот же ключ. */
export const normalizePassphrase = (phrase: string): string[] => phrase.normalize("NFKC").toLowerCase().split(/\s+/).filter((w) => w !== "");

/** Выводит ключ владельца. Пассфраза живёт только внутри этого вызова и не возвращается; слабая (менее 6 различных слов) отвергается. */
export function deriveOwnerKey(crypto: CryptoPort, passphrase: string, kdf: unknown): DeriveResult {
  if (!kdfParamsValid(kdf)) return { ok: false, code: "kdf_params_invalid" };
  const words = normalizePassphrase(passphrase);
  if (new Set(words).size < MIN_PASSPHRASE_WORDS) return { ok: false, code: "passphrase_too_weak" };
  const seed = crypto.deriveSeed(words.join(" "), kdf);
  return { ok: true, key: { public_key: crypto.publicKey(seed), sign: (message) => crypto.sign(seed, message) } };
}

// ── делегирования сессий (в памяти сервера) ────────────────────────────────────────────────────

export interface DelegationStore {
  /**
   * Регистрирует делегирование; `false` — не принято: срок больше 30 минут либо для этой сессии уже есть действующее на момент
   * `now` (M-08: чужая запись не портит сессию владельца). Подпись проверяется при использовании.
   */
  add(delegation: Delegation, now: number): boolean;
  has(sessionPub: string): boolean;
  get(sessionPub: string): Delegation | undefined;
  revokeAll(): void;
  size(): number;
}

export function createDelegationStore(): DelegationStore {
  const map = new Map<string, Delegation>();
  return {
    add(d, now) {
      if (!(d.not_after > d.issued_at) || d.not_after - d.issued_at > SESSION_MAX_MS) return false;
      const current = map.get(d.session_pub);
      if (current !== undefined && current.not_after >= now) return false;
      map.set(d.session_pub, d);
      return true;
    },
    has: (k) => map.has(k),
    get: (k) => map.get(k),
    revokeAll: () => map.clear(),
    size: () => map.size,
  };
}

// ── проверка на сервере ────────────────────────────────────────────────────────────────────────

export const PROOF_ERROR_CODES = [
  "unconfigured", "transport_not_allowed", "owner_locked", "proof_malformed", "credential_revoked", "proof_expired", "proof_ttl_too_long", "session_not_allowed",
  "payload_mismatch", "proof_replayed", "delegation_invalid", "bad_signature", "storage_unavailable",
] as const;
export type ProofErrorCode = (typeof PROOF_ERROR_CODES)[number];

export interface VerifiedOwner {
  readonly assurance: "A2";
  readonly env_mode: EnvMode;
  readonly level: OwnerAssuranceLevel;
  readonly proof_kind: "primary" | "session";
}
export type VerifyResult =
  | { readonly ok: true; readonly value: VerifiedOwner }
  | { readonly ok: false; readonly code: ProofErrorCode; readonly locked_until?: number };

export interface VerifierDeps {
  readonly crypto: CryptoPort;
  readonly clusterId: string;
  readonly nodeId: string;
  /** Среда экземпляра из preflight (`host_environment`, P3B-06); при сомнении — `P`. */
  readonly envMode: () => EnvMode;
  readonly uow: UnitOfWork;
  readonly originNodeId: string;
  readonly newId: () => string;
  readonly delegations: DelegationStore;
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const wellFormed = (p: OwnerProof): boolean =>
  (p.kind === "primary" || p.kind === "session") && nonEmpty(p.credential_id) && nonEmpty(p.nonce) && isTime(p.not_after) && nonEmpty(p.payload_hash) &&
  nonEmpty(p.cluster_id) && nonEmpty(p.node_id) && nonEmpty(p.signature) &&
  (p.kind === "primary" || (p.delegation !== undefined && nonEmpty(p.delegation.session_pub) && isTime(p.delegation.issued_at) && isTime(p.delegation.not_after) && nonEmpty(p.delegation.signature)));

/**
 * Проверяет доказательство владельца для команды. Порядок: настройка → блокировка → форма → ключ → срок → TTL → привязка → повтор
 * → подпись. Неверная подпись увеличивает счётчик блокировки и пишет `approval.failed`; остальные отказы счётчик не меняют.
 * Успех в той же единице работы записывает `approval` (расходует nonce) и сбрасывает счётчик.
 */
export function verifyOwnerProof(
  deps: VerifierDeps, proof: OwnerProof, envelope: CommandEnvelope, permissionAction: PermissionAction, now: number,
): VerifyResult {
  const run = deps.uow.run((tx): VerifyResult => {
    const fail = (code: ProofErrorCode): VerifyResult => ({ ok: false, code });
    const credential = tx.get<{ id: string; public_key: string }>(
      "SELECT id, public_key FROM owner_credential WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1",
    );
    if (credential === undefined) return fail("unconfigured");
    // T301, S-01: доказательство принимается только через панель; другие каналы отклоняются ДО счётчика и владельца не блокируют.
    if (envelope.actor.via !== "ui") return fail("transport_not_allowed");
    const counterKey = `${credential.id}|${envelope.actor.via}`;
    const locked = activeLockout(tx, counterKey, now);
    if (locked !== undefined) return { ok: false, code: "owner_locked", locked_until: locked };
    if (typeof proof !== "object" || proof === null || !wellFormed(proof)) return fail("proof_malformed");
    if (proof.credential_id !== credential.id) return fail("credential_revoked");
    if (now > proof.not_after) return fail("proof_expired");
    const cls: ActionClass = actionClass(permissionAction);
    if (cls === "admin") {
      if (proof.kind === "session") return fail("session_not_allowed");
      if (proof.not_after - now > ADMIN_PROOF_MAX_MS) return fail("proof_ttl_too_long");
    } else if (cls === "govern" && proof.not_after - now > SESSION_MAX_MS) {
      // M-01: срок доказательства govern не больше 30 минут, как у сессии.
      return fail("proof_ttl_too_long");
    }
    if (proof.cluster_id !== deps.clusterId || proof.node_id !== deps.nodeId) return fail("payload_mismatch");
    if (proof.payload_hash !== sha256Hex(canonicalJson(envelope.payload))) return fail("payload_mismatch");
    if (tx.get("SELECT 1 AS x FROM approval WHERE nonce = ? OR command_id = ?", [proof.nonce, envelope.command_id]) !== undefined) return fail("proof_replayed");

    const message = proofMessage({
      command_id: envelope.command_id, name: envelope.name, scope: envelope.scope, payload_hash: proof.payload_hash, nonce: proof.nonce,
      not_after: proof.not_after, cluster_id: proof.cluster_id, node_id: proof.node_id,
    });
    let signer = credential.public_key;
    if (proof.kind === "session") {
      const d = proof.delegation as Delegation;
      const registered = deps.delegations.get(d.session_pub);
      const delegationOk = registered !== undefined && registered.signature === d.signature && registered.not_after === d.not_after && registered.issued_at === d.issued_at &&
        d.not_after - d.issued_at <= SESSION_MAX_MS && now <= d.not_after &&
        deps.crypto.verify(credential.public_key, delegationMessage({ ...d, cluster_id: deps.clusterId, node_id: deps.nodeId }), d.signature);
      if (!delegationOk) return fail("delegation_invalid");
      signer = d.session_pub;
    }
    if (!deps.crypto.verify(signer, message, proof.signature)) {
      const outcome = recordFailure(tx, counterKey, now, envelope.actor.id);
      appendFailureEvent(tx, {
        eventId: deps.newId(), originNodeId: deps.originNodeId, now, correlationId: envelope.correlation_id,
        actor: { kind: envelope.actor.kind, id: envelope.actor.id }, reason: "bad_signature", outcome,
      });
      return fail("bad_signature");
    }
    const envMode = deps.envMode();
    tx.run(
      "INSERT INTO approval (command_id, env_mode, payload_hash, nonce, not_after, proof_kind, outcome, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)",
      [envelope.command_id, envMode, proof.payload_hash, proof.nonce, proof.not_after, proof.kind, now, now, envelope.actor.id],
    );
    resetFailures(tx, counterKey, now);
    return { ok: true, value: { assurance: "A2", env_mode: envMode, level: approvalLevel(envMode), proof_kind: proof.kind } };
  });
  return run.ok ? run.value : { ok: false, code: "storage_unavailable" };
}
