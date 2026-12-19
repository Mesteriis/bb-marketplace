// Доказательство воли владельца (`OwnerProof`, ADR-0011 §2.3, C-ASR-1 версия 3).
// Подпись держится на ключе, выведенном из пассфразы владельца на стороне интерфейса (`deriveOwnerKey`); сервер хранит только
// публичный ключ и проверяет подпись (`verifyOwnerProof`). Единственный конструктор уровня A2 — успешная проверка этой функции.
// В режиме П (`advisory`) проверка не защищает от агента с правами ОС владельца: метка «не гарантировано» несёт `level`.
import { appendEvent } from "../../storage/journal.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { findCommand } from "../../storage/command-log.ts";
import { InvalidArgument, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import type { CommandEnvelope, EnvMode } from "../envelope.ts";
import { actionClass, type ActionClass, type PermissionAction } from "../permissions/vocab.ts";
import { approvalLevel, type OwnerAssuranceLevel } from "./levels.ts";
import { OWNER_KDF, type CryptoPort, type KdfParams } from "./crypto-port.ts";
import { isStoredResult, type Result } from "../result.ts";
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
  "unconfigured", "no_active_credential", "transport_not_allowed", "owner_locked", "proof_malformed", "credential_revoked", "proof_expired", "proof_ttl_too_long", "session_not_allowed",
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

export type TxVerifierDeps = Omit<VerifierDeps, "uow">;
/** Повтор уже исполненной команды: вместо проверки возвращается сохранённый `Result` (S-05). */
export type VerifyTxResult =
  | VerifyResult
  | { readonly ok: false; readonly code: "command_replayed"; readonly stored: Result }
  | { readonly ok: false; readonly code: "bad_signature"; readonly failure: ProofFailure };

/** Данные для учёта неверной подписи вне единицы команды (B-01): счётчик и событие пишет `recordProofFailure`. */
export interface ProofFailure {
  readonly counter_key: string;
  readonly actor: { readonly kind: string; readonly id: string };
  readonly correlation_id: string;
}

/**
 * Проверяет доказательство владельца для команды В ЕДИНИЦЕ РАБОТЫ ВЫЗЫВАЮЩЕГО (P3B-03b, S-05). Порядок: повтор команды →
 * настройка → блокировка → форма → ключ → срок → TTL → привязка → повтор nonce → подпись. Запись `approval` (расход nonce)
 * лежит в той же единице, что и исполнение команды: откат команды откатывает и `approval` — nonce не сгорает, повтор после
 * временного отказа (`snapshot_unavailable`) проходит. `approval.outcome` выставляет `settleApproval` по исходу команды.
 *
 * `requestHash` — хэш значимых элементов конверта (как в `execute`). Если `command_log` уже хранит исход этого `command_id` с тем же
 * хэшем, возвращается `command_replayed` с сохранённым `Result` до любой проверки nonce.
 * Неверная подпись (B-01): функция НИЧЕГО не пишет в `tx` и возвращает `bad_signature` с данными для учёта. Защитный счётчик и событие
 * `approval.failed` пишутся вне единицы команды (ADR-0006 §2, `data-schema.md` §7a): их записывает `recordProofFailure` отдельной
 * короткой единицей ПОСЛЕ отката команды — иначе откат стёр бы счётчик, и подпись можно было бы перебирать без блокировки.
 */
export function verifyOwnerProofTx(
  tx: Tx, deps: TxVerifierDeps, proof: OwnerProof, envelope: CommandEnvelope, permissionAction: PermissionAction, now: number, requestHash?: string,
): VerifyTxResult {
  const fail = (code: ProofErrorCode): VerifyResult => ({ ok: false, code });
  if (requestHash !== undefined) {
    const stored = findCommand(tx, envelope.command_id)?.outcome as { request_hash?: unknown; result?: unknown } | null | undefined;
    if (typeof stored === "object" && stored !== null && stored.request_hash === requestHash && isStoredResult(stored.result)) {
      return { ok: false, code: "command_replayed", stored: stored.result };
    }
  }
  const credential = tx.get<{ id: string; public_key: string }>(
    "SELECT id, public_key FROM owner_credential WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1",
  );
  // M-11: записи есть, действующего ключа нет — одно состояние `no_active_credential`; записей нет — `unconfigured`.
  if (credential === undefined) return fail(tx.get("SELECT 1 AS x FROM owner_credential LIMIT 1") === undefined ? "unconfigured" : "no_active_credential");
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
    return {
      ok: false, code: "bad_signature",
      failure: { counter_key: counterKey, actor: { kind: envelope.actor.kind, id: envelope.actor.id }, correlation_id: envelope.correlation_id },
    };
  }
  const envMode = deps.envMode();
  tx.run(
    "INSERT INTO approval (command_id, env_mode, payload_hash, nonce, not_after, proof_kind, outcome, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)",
    [envelope.command_id, envMode, proof.payload_hash, proof.nonce, proof.not_after, proof.kind, now, now, envelope.actor.id],
  );
  resetFailures(tx, counterKey, now);
  return { ok: true, value: { assurance: "A2", env_mode: envMode, level: approvalLevel(envMode), proof_kind: proof.kind } };
}

/**
 * Проставляет исход команды в `approval` (S-05): значения — статусы `Result`. Записи нет — ошибка программы, а не молчание.
 * На деле живут только `ok` и `accepted_pending`: при `rejected`, `conflict`, `unknown` единица команды откатывается вместе с `approval`,
 * и nonce не расходуется (M-03).
 */
export function settleApproval(tx: Tx, commandId: string, outcome: Result["status"], now: number): void {
  const r = tx.run("UPDATE approval SET outcome = ?, updated_at = ? WHERE command_id = ?", [outcome, now, commandId]);
  if (r.changes === 0) throw new InvalidArgument("approval для команды не найден", "approval_not_found");
}

export interface FailureRecorderDeps {
  readonly uow: UnitOfWork;
  readonly originNodeId: string;
  readonly newId: () => string;
}

/**
 * Учёт неверной подписи СВОЕЙ короткой единицей (B-01): вызывается после отката единицы команды, по образцу записи отказа в `execute`.
 * Пятая неверная подряд (и каждая пятая после) включает блокировку (§2.3 п.3). `false` — единица не записана (хранилище недоступно).
 */
export function recordProofFailure(deps: FailureRecorderDeps, failure: ProofFailure, now: number): boolean {
  return deps.uow.run((tx) => {
    const outcome = recordFailure(tx, failure.counter_key, now, failure.actor.id);
    appendFailureEvent(tx, {
      eventId: deps.newId(), originNodeId: deps.originNodeId, now, correlationId: failure.correlation_id, actor: failure.actor, reason: "bad_signature", outcome,
    });
  }).ok;
}

/**
 * Проверка в собственных единицах работы (разовая операция без исполнения команды: панель, тесты). Для команд `execute` берите
 * `verifyOwnerProofTx` в единице команды: здесь `approval` фиксируется до исполнения и `outcome` остаётся пустым.
 * Неверная подпись учитывается отдельной единицей сразу.
 */
export function verifyOwnerProof(
  deps: VerifierDeps, proof: OwnerProof, envelope: CommandEnvelope, permissionAction: PermissionAction, now: number,
): VerifyResult {
  const { uow, ...txDeps } = deps;
  const run = uow.run((tx): VerifyTxResult => verifyOwnerProofTx(tx, txDeps, proof, envelope, permissionAction, now));
  if (!run.ok) return { ok: false, code: "storage_unavailable" };
  const v = run.value;
  if (v.ok) return v;
  if ("failure" in v) {
    recordProofFailure(deps, v.failure, now);
    return { ok: false, code: "bad_signature" };
  }
  // `command_replayed` без `requestHash` не возникает.
  return v as VerifyResult;
}
