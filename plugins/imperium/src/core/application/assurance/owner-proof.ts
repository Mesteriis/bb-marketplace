// Доказательство воли владельца (`OwnerProof`, ADR-0011 §2.3, C-ASR-1 версия 3).
// Подпись держится на ключе, выведенном из фразы владельца на стороне интерфейса (`derivePhraseKey`); сервер хранит только
// публичный ключ и проверяет подпись (`verifyOwnerProof`). Единственный конструктор уровня A2 — успешная проверка этой функции.
// В режиме П (`advisory`) проверка не защищает от агента с правами ОС владельца: метка «не гарантировано» несёт `level`.
import { appendEvent } from "../../storage/journal.ts";
import { canonicalJson, sha256Hex } from "../../storage/hash-chain.ts";
import { findCommand } from "../../storage/command-log.ts";
import type { OwnerBinding } from "../../ports/owner-verifier.ts";
import type { SqlReader } from "../../storage/sql-port.ts";
import { TxClosedError, InvalidArgument, type Tx, type UnitOfWork } from "../../storage/unit-of-work.ts";
import type { CommandEnvelope, EnvMode } from "../envelope.ts";
import { actionClass, type ActionClass, type PermissionAction } from "../permissions/vocab.ts";
import { approvalLevel, type OwnerAssuranceLevel } from "./levels.ts";
import { OWNER_KDF, type CryptoPort, type KdfParams, type ServerCryptoPort } from "./crypto-port.ts";
import { isStoredResult, type Result } from "../result.ts";
import { activeLockout, appendFailureEvent, recordFailure, resetFailures, type FailureOutcome } from "./lockout.ts";

export const ADMIN_PROOF_MAX_MS = 10 * 60_000;
export const GOVERN_PROOF_MAX_MS = 30 * 60_000;
/** Счётчик неверных подписей ключа: подписывает только панель. */
export const signatureCounterKey = (credentialId: string): string => `${credentialId}|ui`;

export interface OwnerProof {
  /** Подпись ключом из фразы; иных видов нет. */
  readonly kind: "primary";
  readonly credential_id: string;
  readonly nonce: string;
  readonly not_after: number;
  readonly payload_hash: string;
  /** Ревизия, которую видел владелец: `expected_rev` команды либо `null`, когда команда идёт без неё (D805). */
  readonly expected_rev: number | null;
  readonly cluster_id: string;
  readonly node_id: string;
  readonly signature: string;
}

/**
 * Байты тела команды и их хэш для `OwnerProof`: одна функция для интерфейса (подпись) и сервера (сверка). Тело читается один раз:
 * сверяемый хэш и разбираемые дальше байты — одно и то же.
 */
export function signedPayload(payload: unknown): { readonly json: string; readonly hash: string } {
  const json = canonicalJson(payload);
  return { json, hash: sha256Hex(json) };
}

/** Что именно подписывается: `{command_id, name, scope, payload_hash, expected_rev, nonce, not_after, cluster_id, node_id}` (§2.3 п.3, D805). */
export interface ProofFields {
  readonly command_id: string;
  readonly name: string;
  readonly scope: unknown;
  readonly payload_hash: string;
  readonly expected_rev: number | null;
  readonly nonce: string;
  readonly not_after: number;
  readonly cluster_id: string;
  readonly node_id: string;
}
export const proofMessage = (f: ProofFields): string =>
  canonicalJson({
    command_id: f.command_id, name: f.name, scope: f.scope, payload_hash: f.payload_hash, expected_rev: f.expected_rev, nonce: f.nonce,
    not_after: f.not_after, cluster_id: f.cluster_id, node_id: f.node_id,
  });
// ── сторона интерфейса: ключ из фразы ───────────────────────────────────────────────────────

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

/** Своя фраза владельца (D1204): любая, без требований к словам; длина — после приведения, в знаках. */
export const MIN_PHRASE_CHARS = 4;
/** Как фраза приводится перед выводом ключа: совместимая форма Юникода и без краевых пробелов; регистр и слова — как введены. */
export const normalizePhrase = (phrase: string): string => phrase.normalize("NFKC").trim();

/** Ключ из своей фразы: им панель подписывает приёмку и смену защиты. Сервер хранит только открытый ключ и параметры вывода. */
export function derivePhraseKey(crypto: CryptoPort, phrase: string, kdf: unknown): DeriveResult {
  if (!kdfParamsValid(kdf)) return { ok: false, code: "kdf_params_invalid" };
  const canonical = normalizePhrase(phrase);
  if ([...canonical].length < MIN_PHRASE_CHARS) return { ok: false, code: "passphrase_too_weak" };
  const seed = crypto.deriveSeed(canonical, kdf);
  return { ok: true, key: { public_key: crypto.publicKey(seed), sign: (message) => crypto.sign(seed, message) } };
}

// ── проверка на сервере ────────────────────────────────────────────────────────────────────────

export const PROOF_ERROR_CODES = [
  "unconfigured", "no_active_credential", "transport_not_allowed", "owner_locked", "proof_malformed", "credential_revoked", "proof_expired", "proof_ttl_too_long",
  "payload_mismatch", "proof_replayed", "bad_signature", "storage_unavailable",
] as const;
export type ProofErrorCode = (typeof PROOF_ERROR_CODES)[number];

/**
 * Причины «эта подпись не годится — подпишите заново» (D818): отказ по ним не сохраняется за `command_id`, где бы его ни дала
 * проверка. Канал (`transport_not_allowed`) и состояние ключа сюда не входят.
 */
export const UNFIT_PROOF_REASONS: ReadonlySet<string> = new Set<ProofErrorCode>([
  "owner_locked", "proof_malformed", "credential_revoked", "proof_expired", "proof_ttl_too_long",
  "payload_mismatch", "proof_replayed", "bad_signature",
]);

export interface VerifiedOwner {
  readonly operation: CommandEnvelope["name"];
  readonly assurance: "A2";
  readonly env_mode: EnvMode;
  readonly level: OwnerAssuranceLevel;
  readonly proof_kind: "primary";
}
export type VerifyResult =
  | { readonly ok: true; readonly value: Omit<VerifiedOwner, "operation"> }
  | { readonly ok: false; readonly code: ProofErrorCode; readonly locked_until?: number; readonly proof_failure_unrecorded?: true };

export interface VerifierDeps {
  readonly crypto: ServerCryptoPort;
  readonly clusterId: string;
  readonly nodeId: string;
  /** Среда экземпляра из preflight (`host_environment`, P3B-06); при сомнении — `P`. */
  readonly envMode: () => EnvMode;
  readonly uow: UnitOfWork;
  readonly originNodeId: string;
  readonly newId: () => string;
  /**
   * Порт уведомлений (M-01): вызывается ровно один раз, когда неверная подпись не учтена (`recordProofFailure → false`).
   * Получает только причину, ключ счётчика, субъекта и корреляцию — без подписи и содержимого доказательства.
   */
  readonly notifyProofFailureUnrecorded: (info: UnrecordedProofFailure) => void;
}
export interface UnrecordedProofFailure {
  readonly reason: "proof_failure_unrecorded";
  readonly counter_key: string;
  readonly actor: { readonly kind: string; readonly id: string };
  readonly correlation_id: string;
}

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v !== "";
const isTime = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const wellFormed = (p: OwnerProof): boolean =>
  p.kind === "primary" &&
  nonEmpty(p.credential_id) && nonEmpty(p.nonce) && isTime(p.not_after) && nonEmpty(p.payload_hash) && (p.expected_rev === null || isTime(p.expected_rev)) &&
  nonEmpty(p.cluster_id) && nonEmpty(p.node_id) && nonEmpty(p.signature);

export type TxVerifierDeps = Omit<VerifierDeps, "uow">;
/** Что нужно самой проверке: без идентификаторов записей. */
type CheckDeps = Pick<TxVerifierDeps, "crypto" | "clusterId" | "nodeId" | "envMode">;
/** Повтор уже исполненной команды: вместо проверки возвращается сохранённый `Result` (S-05). */
export type VerifyTxResult =
  /** `term` — вид и срок из того же снимка доказательства, что прошёл проверку: второй раз доказательство не читают. */
  | { readonly ok: true; readonly value: VerifiedOwner; readonly term: Pick<OwnerProof, "kind" | "not_after"> }
  | Extract<VerifyResult, { ok: false }>
  | { readonly ok: false; readonly code: "command_replayed"; readonly stored: Result }
  | { readonly ok: false; readonly code: "bad_signature"; readonly failure: ProofFailure };

/** Данные для учёта неверной подписи вне единицы команды (B-01): счётчик и событие пишет `recordProofFailure`. */
export interface ProofFailure {
  readonly counter_key: string;
  readonly actor: { readonly kind: string; readonly id: string };
  readonly correlation_id: string;
}

interface Right {
  readonly tx: Tx;
  readonly commandId: string;
  readonly nonce: string;
  readonly action: OwnerBinding["action"] | undefined;
  readonly target: Pick<OwnerBinding, "taskId" | "attemptId"> | undefined;
}

function signedTarget(json: string): Right["target"] {
  const payload: unknown = JSON.parse(json);
  if (typeof payload !== "object" || payload === null) return undefined;
  const { taskId, attemptId } = payload as Record<string, unknown>;
  return nonEmpty(taskId) && nonEmpty(attemptId) ? { taskId, attemptId } : undefined;
}

function signedAction(name: string): Right["action"] {
  if (name === "task.reassign") return "reassign";
  if (name === "result.accept_override") return "accept_result";
  return undefined;
}

function pending(right: Right): boolean {
  try {
    return right.tx.get("SELECT 1 FROM approval WHERE command_id = ? AND nonce = ? AND outcome IS NULL",
      [right.commandId, right.nonce]) !== undefined;
  } catch (error) {
    if (error instanceof TxClosedError) return false;
    throw error;
  }
}

type Verify = (proof: OwnerProof, envelope: CommandEnvelope, permission: PermissionAction, requestHash?: string) => VerifyTxResult;

export function createProofScope({ uow, ...deps }: VerifierDeps, now: () => number) {
  const rights = new WeakMap<VerifiedOwner, Right>();
  const verify = bindVerification(rights);
  return {
    run<T>(fn: (tx: Tx, verify: Verify) => T) {
      return uow.run(tx => fn(tx, (proof, envelope, permission, hash) =>
        verify(tx, deps, proof, envelope, permission, now(), hash)));
    },
    take(tx: Tx, value: VerifiedOwner, binding: OwnerBinding): OwnerBinding {
      const right = rights.get(value);
      if (!right?.action) throw new Error("owner_action_mismatch");
      const { taskId, attemptId, action } = binding;
      if (right.action !== action) throw new Error("owner_action_mismatch");
      if (right.tx !== tx || !right.target || right.target.taskId !== taskId || right.target.attemptId !== attemptId || !pending(right)) {
        throw new Error("owner_not_verified");
      }
      // Геттер привязки мог рекурсивно изъять право.
      if (!rights.delete(value)) throw new Error("owner_action_mismatch");
      return { taskId, attemptId, action };
    },
  };
}

function snapshotProof(p: OwnerProof): OwnerProof {
  if (typeof p !== "object" || p === null) return p;
  const { kind, credential_id, nonce, not_after, payload_hash, expected_rev, cluster_id, node_id, signature } = p;
  return { kind, credential_id, nonce, not_after, payload_hash, expected_rev, cluster_id, node_id, signature };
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
export const verifyOwnerProofTx = bindVerification();

/** Свободная проверка не имеет доступа к правам ни одного экземпляра. */
function bindVerification(rights?: WeakMap<VerifiedOwner, Right>) {
  return function verifyOwnerProofTx(
    tx: Tx, deps: TxVerifierDeps, input: OwnerProof, envelope: CommandEnvelope, permissionAction: PermissionAction, now: number, requestHash?: string,
  ): VerifyTxResult {
    const checked = checkProof(tx, deps, input, envelope, permissionAction, now, requestHash);
    if (!checked.ok) return checked;
    const { term, commandId, nonce, json } = checked;
    const value = spend(tx, checked, now);
    const action = signedAction(value.operation);
    rights?.set(value, { tx, commandId, nonce, action, target: action && signedTarget(json) });
    return { ok: true, value, term };
  };
}

type Term = Pick<OwnerProof, "kind" | "not_after">;
/** Проверка пройдена, но ещё ничего не записано: всё, что нужно для расхода значения. */
interface Passed {
  readonly ok: true;
  readonly envMode: VerifiedOwner["env_mode"];
  readonly term: Term;
  readonly commandId: string;
  readonly nonce: string;
  readonly json: string;
  readonly payloadHash: string;
  /** Подписанное имя команды: читается из конверта один раз. */
  readonly operation: string;
  readonly counterKey: string;
  readonly actorId: string;
}
type Checked = Exclude<VerifyTxResult, { ok: true }> | Passed;

export type InspectResult =
  | { readonly ok: true; readonly envMode: VerifiedOwner["env_mode"]; readonly term: Term }
  | { readonly ok: false; readonly code: string };

/**
 * Читающая проверка для предварительного допуска (P7-14): та же функция, что проверяет перед записью, без расхода значения,
 * без счётчика и без `approval`. Права не даёт: успех настоящую проверку команды не заменяет.
 */
export function inspectOwnerProof(
  reader: SqlReader, deps: CheckDeps, input: OwnerProof, envelope: CommandEnvelope, permissionAction: PermissionAction, now: number,
): InspectResult {
  const checked = checkProof(reader, deps, input, envelope, permissionAction, now);
  return checked.ok ? { ok: true, envMode: checked.envMode, term: checked.term } : { ok: false, code: checked.code };
}

/** Расход значения: запись `approval` и сброс счётчика неверных — только после пройденной проверки. */
function spend(tx: Tx, passed: Passed, now: number): VerifiedOwner {
  const { envMode, term, commandId, nonce, payloadHash, counterKey, actorId, operation } = passed;
  tx.run(
    "INSERT INTO approval (command_id, env_mode, payload_hash, nonce, not_after, proof_kind, outcome, created_at, updated_at, created_by) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)",
    [commandId, envMode, payloadHash, nonce, term.not_after, term.kind, now, now, actorId],
  );
  resetFailures(tx, counterKey, now);
  return Object.freeze({ operation, assurance: "A2", env_mode: envMode, level: approvalLevel(envMode), proof_kind: term.kind });
}

function matchesNode(proof: OwnerProof, deps: CheckDeps): boolean {
  return proof.cluster_id === deps.clusterId && proof.node_id === deps.nodeId;
}

/**
 * Отправлено ли то, что подписано: узел, тело и ревизия (D805). Сверяется до подписи: расхождение — не подбор, в счётчик
 * неверных подписей оно не идёт.
 */
function sentAsSigned(proof: OwnerProof, deps: CheckDeps, envelope: CommandEnvelope, hash: string): boolean {
  return matchesNode(proof, deps) && proof.payload_hash === hash && proof.expected_rev === (envelope.expected_rev ?? null);
}

function checkProof(
  tx: SqlReader, deps: CheckDeps, input: OwnerProof, envelope: CommandEnvelope, permissionAction: PermissionAction, now: number,
  requestHash?: string,
): Checked {
  const commandId = envelope.command_id;
  const replayed = requestHash === undefined ? undefined : replayedResult(tx, commandId, requestHash);
  if (replayed !== undefined) return replayed;
  const credential = tx.get<{ id: string; public_key: string }>(
    "SELECT id, public_key FROM owner_credential WHERE revoked_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1",
  );
  // M-11: записи есть, действующего ключа нет — одно состояние `no_active_credential`; записей нет — `unconfigured`.
  if (credential === undefined) return { ok: false, code: tx.get("SELECT 1 AS x FROM owner_credential LIMIT 1") === undefined ? "unconfigured" : "no_active_credential" };
  // T301, S-01: доказательство принимается только через панель; другие каналы отклоняются ДО счётчика и владельца не блокируют.
  const { via, kind, id } = envelope.actor;
  if (via !== "ui") return { ok: false, code: "transport_not_allowed" };
  const counterKey = signatureCounterKey(credential.id);
  const locked = activeLockout(tx, counterKey, now);
  if (locked !== undefined) return { ok: false, code: "owner_locked", locked_until: locked };
  const proof = snapshotProof(input);
  const rejected = proofTermError(proof, credential.id, permissionAction, now);
  if (rejected !== undefined) return { ok: false, code: rejected };
  const { json, hash } = signedPayload(envelope.payload);
  if (!sentAsSigned(proof, deps, envelope, hash)) return { ok: false, code: "payload_mismatch" };
  return verifySignature(tx, deps, proof, envelope, {
    commandId, json, publicKey: credential.public_key, counterKey, actor: { kind, id },
  });
}

function verifySignature(
  tx: SqlReader, deps: CheckDeps, proof: OwnerProof, envelope: CommandEnvelope,
  facts: { commandId: string; json: string; publicKey: string; counterKey: string; actor: ProofFailure["actor"] },
): Checked {
  const { commandId, json, publicKey, counterKey, actor } = facts;
  if (tx.get("SELECT 1 AS x FROM approval WHERE nonce = ? OR command_id = ?", [proof.nonce, commandId]) !== undefined) {
    return { ok: false, code: "proof_replayed" };
  }
  const operation = envelope.name;
  const message = proofMessage({ ...proof, command_id: commandId, name: operation, scope: envelope.scope });
  if (!deps.crypto.verify(publicKey, message, proof.signature)) {
    return {
      ok: false, code: "bad_signature",
      failure: { counter_key: counterKey, actor, correlation_id: envelope.correlation_id },
    };
  }
  return {
    ok: true, envMode: deps.envMode(), term: { kind: proof.kind, not_after: proof.not_after }, commandId, nonce: proof.nonce, json,
    payloadHash: proof.payload_hash, operation, counterKey, actorId: actor.id,
  };
}

/** Повтор команды: сохранённый исход с тем же хэшем запроса возвращается до любой проверки nonce. */
function replayedResult(tx: SqlReader, commandId: string, requestHash: string): Extract<VerifyTxResult, { code: "command_replayed" }> | undefined {
  const stored = findCommand(tx, commandId)?.outcome as { request_hash?: unknown; result?: unknown } | null | undefined;
  if (typeof stored === "object" && stored !== null && stored.request_hash === requestHash && isStoredResult(stored.result)) {
    return { ok: false, code: "command_replayed", stored: stored.result };
  }
  return undefined;
}

/** Форма и срок действия доказательства (до привязки к кластеру и узлу). */
function proofTermError(proof: OwnerProof, credentialId: string, permissionAction: PermissionAction, now: number): ProofErrorCode | undefined {
  if (typeof proof !== "object" || proof === null || !wellFormed(proof)) return "proof_malformed";
  if (proof.credential_id !== credentialId) return "credential_revoked";
  if (now > proof.not_after) return "proof_expired";
  return proofClassError(proof, actionClass(permissionAction), now);
}

/** Срок доказательства по классу действия: admin — не больше ADMIN_PROOF_MAX_MS, govern — не больше GOVERN_PROOF_MAX_MS. */
export function proofClassError(proof: Pick<OwnerProof, "not_after">, cls: ActionClass, now: number): ProofErrorCode | undefined {
  if (cls === "admin") return proof.not_after - now > ADMIN_PROOF_MAX_MS ? "proof_ttl_too_long" : undefined;
  return cls === "govern" && proof.not_after - now > GOVERN_PROOF_MAX_MS ? "proof_ttl_too_long" : undefined;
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
 * Пятая неверная подряд (и каждая пятая после) включает блокировку (§2.3 п.3). Отдаёт счётчик и конец паузы; `undefined` — единица не записана (хранилище недоступно).
 */
export function recordProofFailure(deps: FailureRecorderDeps, failure: ProofFailure, now: number): FailureOutcome | undefined {
  const done = deps.uow.run((tx) => {
    const outcome = recordFailure(tx, failure.counter_key, now, failure.actor.id);
    appendFailureEvent(tx, {
      eventId: deps.newId(), originNodeId: deps.originNodeId, now, correlationId: failure.correlation_id, actor: failure.actor, reason: "bad_signature", outcome,
    });
    return outcome;
  });
  return done.ok ? done.value : undefined;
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
  if (v.ok) {
    const { assurance, env_mode, level, proof_kind } = v.value;
    return { ok: true, value: { assurance, env_mode, level, proof_kind } };
  }
  if ("failure" in v) {
    if (recordProofFailure(deps, v.failure, now)) return { ok: false, code: "bad_signature" };
    // M-01: счётчик не записан — подпись можно перебирать без блокировки; не молчим: признак вызывающему и уведомление.
    deps.notifyProofFailureUnrecorded({ reason: "proof_failure_unrecorded", counter_key: v.failure.counter_key, actor: v.failure.actor, correlation_id: v.failure.correlation_id });
    return { ok: false, code: "bad_signature", proof_failure_unrecorded: true };
  }
  // `command_replayed` без `requestHash` не возникает.
  return v as VerifyResult;
}
