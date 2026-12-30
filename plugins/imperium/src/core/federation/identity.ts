// Идентичность узла федерации (P31-01; ADR-0008 §2, ADR-0002 §5): пара Ed25519, отпечаток, `key_state`.
//  - Идентичность = отпечаток публичного ключа + `instance_uuid`. Адрес и внешний идентификатор сервера ключом не служат.
//  - Приватный материал живёт только в ключнице (файл 0600), в БД — публичный ключ и отпечаток (`node_key`).
//  - Файл ключа пропал → `meta.key_state='key_missing'`, собственный узел в `cluster_node` → `quarantined`; повторный запуск
//    ключ не создаёт и не читает: возврат узла — новый допуск владельцем (ADR-0002 §5, P31-04).
import type { AdapterError } from "../ports/index.ts";
import { putMeta, readMeta, type MetaRecord, type NodeRole } from "../storage/meta.ts";
import { appendEvent } from "../storage/journal.ts";
import type { SafeModeState } from "../storage/safe-mode.ts";
import type { Tx, UnitOfWork } from "../storage/unit-of-work.ts";
import { fingerprintOf } from "./fingerprint.ts";
import type { NodeCryptoPort, NodeKeyStorePort } from "./key-store-port.ts";

export interface NodeIdentity {
  readonly nodeId: string;
  readonly fingerprint: string;
  readonly instanceUuid: string;
}

export type IdentityState =
  | { readonly status: "ready"; readonly identity: NodeIdentity }
  | { readonly status: "key_missing"; readonly nodeId: string; readonly instanceUuid: string };

export type IdentityErrorCode =
  | "identity_missing"
  | "meta_unreadable"
  | "storage_failed"
  | "key_store_unavailable"
  | "key_file_rejected"
  | "key_malformed"
  | "key_mismatch";

export interface IdentityError {
  readonly code: IdentityErrorCode;
  /** Без значений ключей. */
  readonly message: string;
}

export type IdentityResult = { readonly ok: true; readonly value: IdentityState } | { readonly ok: false; readonly error: IdentityError };

export interface IdentityDeps {
  readonly uow: UnitOfWork;
  /** Единое состояние безопасного режима (то же, что читает `uow`): собственного флага у идентичности нет. */
  readonly state: SafeModeState;
  readonly keys: NodeKeyStorePort;
  /** Источник идентификаторов (в ядре нет `node:crypto`): для события `node.key_reissued`. */
  readonly newId: () => string;
  readonly crypto: NodeCryptoPort;
  readonly now: () => number;
  readonly createdBy: string;
}

const fail = (code: IdentityErrorCode, message: string): IdentityResult => ({ ok: false, error: { code, message } });

const keyStoreFailure = (error: AdapterError): IdentityResult =>
  error.reason === "key_file_mode"
    ? fail("key_file_rejected", "Файл ключа узла не обычный файл режима 0600: ключ не прочитан.")
    : fail("key_store_unavailable", "Хранилище ключа узла недоступно.");

interface KeyRow {
  readonly fingerprint: string;
  readonly public_key: string;
}

const activeKey = (uow: UnitOfWork, nodeId: string): KeyRow | undefined =>
  uow.read((rd) => rd.get<KeyRow>("SELECT fingerprint, public_key FROM node_key WHERE node_id = ? AND state = 'active'", [nodeId]));

/** Переводит собственный узел кластера (если он там есть) в `quarantined`; идемпотентно. */
const quarantineSelf = (tx: Tx, nodeId: string, now: number): void => {
  tx.run(
    "UPDATE cluster_node SET admission = 'quarantined', rev = rev + 1, updated_at = ? WHERE node_id = ? AND admission <> 'quarantined'",
    [now, nodeId],
  );
};

/**
 * `key_missing` — причина карантина ADR-0002 §5: запись в `meta` и перевод собственного узла в `quarantined` одной единицей,
 * затем (всегда, и при сбое записи) включение общего безопасного режима. Если режим уже включён (по этой или другой причине),
 * запись невозможна и не нужна: причина режима не заменяется, `key_state` в базе на следующем старте выставит стартовая проверка.
 */
const markKeyMissing = (deps: IdentityDeps, meta: MetaRecord): IdentityResult => {
  const missing: IdentityResult = { ok: true, value: { status: "key_missing", nodeId: meta.nodeId, instanceUuid: meta.instanceUuid } };
  if (deps.state.current() !== null) return missing;
  let written: ReturnType<UnitOfWork["run"]>;
  try {
    if (meta.keyState === "key_missing") {
      written = { ok: true, value: undefined };
    } else {
      const now = deps.now();
      written = deps.uow.run((tx) => {
        putMeta(tx, "key_state", "key_missing", { now, createdBy: deps.createdBy });
        quarantineSelf(tx, meta.nodeId, now);
      });
    }
  } finally {
    deps.state.enter("key_missing");
  }
  return written.ok ? missing : fail("storage_failed", "Состояние key_missing не записано в базу; безопасный режим включён.");
};

/**
 * Членство (ADR-0002 §5, T257 F-3): роль участника/controller либо своя строка `cluster_node` чужого кластера. Строка допуска
 * самой одиночной установки (`cluster_id` = `instance_uuid`) членством не является: потеря ключа в карантин не уводит (D1181).
 */
export const isMember = (uow: UnitOfWork, meta: MetaRecord): boolean =>
  meta.role !== "standalone" || uow.read((rd) =>
    rd.get("SELECT 1 AS present FROM cluster_node WHERE node_id = ?", [meta.nodeId]) !== undefined &&
    rd.get("SELECT 1 AS present FROM cluster_node WHERE node_id = ? AND cluster_id = ?", [meta.nodeId, meta.instanceUuid]) === undefined);

const hasAnyKeyRow = (uow: UnitOfWork): boolean => uow.read((rd) => rd.get("SELECT 1 AS present FROM node_key LIMIT 1") !== undefined);

/** Последняя своя `retired`-строка (по времени выхода из обращения): отпечаток для `old_fingerprint` при перевыпуске (S-1). */
const lastRetiredOwn = (uow: UnitOfWork, nodeId: string): KeyRow | undefined =>
  uow.read((rd) =>
    rd.get<KeyRow>(
      "SELECT fingerprint, public_key FROM node_key WHERE node_id = ? AND state = 'retired' ORDER BY retired_at DESC, created_at DESC, rowid DESC LIMIT 1",
      [nodeId],
    ),
  );

/**
 * standalone без членства потерял ключ: прежняя строка → `retired`, новая → `active`, событие `node.key_reissued` — одной единицей;
 * файл пишется после коммита (сбой записи лечится следующим запуском: активная строка без файла → ещё одно пересоздание).
 */
async function reissueKey(deps: IdentityDeps, meta: MetaRecord, old: KeyRow | undefined): Promise<IdentityResult> {
  if (deps.state.current() !== null) {
    return { ok: true, value: { status: "key_missing", nodeId: meta.nodeId, instanceUuid: meta.instanceUuid } };
  }
  const pair = deps.crypto.generateKeyPair();
  const fingerprint = fingerprintOf(deps.crypto, pair.publicKeyHex);
  if (fingerprint === null) return fail("key_malformed", "Криптографический порт вернул недопустимый публичный ключ.");
  const now = deps.now();
  const saved = deps.uow.run((tx) => {
    tx.run("UPDATE node_key SET state = 'retired', retired_at = ? WHERE node_id = ? AND state = 'active'", [now, meta.nodeId]);
    tx.run("INSERT INTO node_key (fingerprint, node_id, public_key, state, created_at, created_by) VALUES (?, ?, ?, 'active', ?, ?)", [
      fingerprint, meta.nodeId, pair.publicKeyHex, now, deps.createdBy,
    ]);
    appendEvent(tx, {
      id: deps.newId(),
      originNodeId: meta.nodeId,
      sourceTs: now,
      receivedTs: now,
      confidence: "observed",
      actor: { kind: "system", id: deps.createdBy },
      action: "node.key_reissued",
      reason: "key_missing",
      correlationId: deps.newId(),
      entityRefs: [{ type: "node_key", id: fingerprint, rev: 0 }],
      result: "ok",
      payload: { old_fingerprint: old?.fingerprint ?? null, new_fingerprint: fingerprint, reason: "key_missing" },
    });
  });
  if (!saved.ok) return fail("storage_failed", "Пересозданный ключ узла не записан в базу.");
  const written = await deps.keys.writeNodeKey(pair.privateMaterial);
  if (!written.ok) return keyStoreFailure(written.error);
  return ready(meta, fingerprint);
}

const insertKey = (deps: IdentityDeps, nodeId: string, publicKey: string, fingerprint: string): IdentityError | null => {
  const now = deps.now();
  const written = deps.uow.run((tx) =>
    tx.run(
      "INSERT INTO node_key (fingerprint, node_id, public_key, state, created_at, created_by) VALUES (?, ?, ?, 'active', ?, ?)",
      [fingerprint, nodeId, publicKey, now, deps.createdBy],
    ),
  );
  return written.ok ? null : { code: "storage_failed", message: "Публичная часть ключа узла не записана в базу." };
};

/**
 * Старт идентичности: создаёт пару при первом запуске, иначе сверяет файл ключа с записью в БД.
 * Порядок при создании — сначала файл, потом строка `node_key`: сбой между ними лечится «усыновлением» файла при следующем старте.
 */
async function ensureNodeIdentityOnce(deps: IdentityDeps): Promise<IdentityResult> {
  const read = deps.uow.read((rd) => readMeta(rd));
  if (!read.ok) return fail("meta_unreadable", "Запись meta повреждена: идентичность узла не прочитана.");
  const meta = read.value;
  if (meta === null) return fail("identity_missing", "Идентичность экземпляра не создана.");

  if (meta.keyState === "key_missing" || deps.state.current() === "key_missing") {
    // Состояние закреплено: без нового допуска ключ не читается и не создаётся заново.
    deps.state.enter("key_missing");
    return { ok: true, value: { status: "key_missing", nodeId: meta.nodeId, instanceUuid: meta.instanceUuid } };
  }

  return resolveNodeKey(deps, meta);
}

async function resolveNodeKey(deps: IdentityDeps, meta: MetaRecord): Promise<IdentityResult> {
  const stored = activeKey(deps.uow, meta.nodeId);
  const file = await deps.keys.readNodeKey();
  if (!file.ok) {
    if (file.error.reason === "key_missing") return markKeyMissing(deps, meta);
    // Права шире 0600 / ссылка / недоступное хранилище: ключ не прочитан и не принят; гейт при ошибке закрыт (`outboundGate(undefined)`).
    return keyStoreFailure(file.error);
  }

  // Файл принимается как действующий ключ ТОЛЬКО при совпадении отпечатка с активной строкой `node_key` (N-1).
  const publicKey = file.value === null || file.value === "" ? null : deps.crypto.publicKeyOf(file.value);
  const fingerprint = publicKey === null ? null : fingerprintOf(deps.crypto, publicKey);
  if (stored !== undefined && fingerprint === stored.fingerprint) return ready(meta, fingerprint);

  return recoverNodeKey(deps, meta, stored, file);
}

function recoverNodeKey(deps: IdentityDeps, meta: MetaRecord, stored: KeyRow | undefined, file: { readonly value: string | null }): Promise<IdentityResult> | IdentityResult {
  // Дальше действующего ключа нет: файла нет, он повреждён, чужой либо нет активной строки. Решает членство (ADR-0002 §5, T257).
  // Член кластера — всегда key_missing (общий безопасный режим, карантин, новый допуск); молчаливой подмены идентичности нет.
  if (isMember(deps.uow, meta)) return markKeyMissing(deps, meta);
  // Активная строка есть: перевыпуск с нею как old.
  if (stored !== undefined) return reissueKey(deps, meta, stored);
  // Активной строки нет. Порядок обращений фиксирован трассой QD-07 (T614-R1): сначала история, потом файл.
  // Истории нет вовсе: файла нет → первый запуск; файл есть → перевыпуск без old. Есть след (своя retired, чужая строка) →
  // перевыпуск с old = последняя своя retired, иначе null (ADR-0002 §5 S-1). retired не активируется: новая пара — новая строка.
  if (!hasAnyKeyRow(deps.uow)) return file.value === null ? createFirstKey(deps, meta) : reissueKey(deps, meta, undefined);
  return reissueKey(deps, meta, lastRetiredOwn(deps.uow, meta.nodeId));
}

/** Самый первый запуск: ни строк `node_key`, ни файла, роль standalone, членства нет. Файл — первым, строка — вторым. */
async function createFirstKey(deps: IdentityDeps, meta: MetaRecord): Promise<IdentityResult> {
  const pair = deps.crypto.generateKeyPair();
  const fingerprint = fingerprintOf(deps.crypto, pair.publicKeyHex);
  if (fingerprint === null) return fail("key_malformed", "Криптографический порт вернул недопустимый публичный ключ.");
  const written = await deps.keys.writeNodeKey(pair.privateMaterial);
  if (!written.ok) return keyStoreFailure(written.error);
  const saved = insertKey(deps, meta.nodeId, pair.publicKeyHex, fingerprint);
  if (saved !== null) return { ok: false, error: saved };
  return ready(meta, fingerprint);
}

const queues = new WeakMap<UnitOfWork, Promise<unknown>>();

/**
 * Идентичность узла. Вызовы на одной единице работы идут строго по очереди: два одновременных старта не создают две пары и не
 * оставляют файл без строки (гонка первого запуска, QA D-05).
 */
export function ensureNodeIdentity(deps: IdentityDeps): Promise<IdentityResult> {
  const run = (queues.get(deps.uow) ?? Promise.resolve()).then(() => ensureNodeIdentityOnce(deps));
  queues.set(deps.uow, run.catch(() => undefined));
  return run;
}

const ready = (meta: MetaRecord, fingerprint: string): IdentityResult => ({
  ok: true,
  value: { status: "ready", identity: { nodeId: meta.nodeId, fingerprint, instanceUuid: meta.instanceUuid } },
});

export type GateResult = { readonly ok: true } | { readonly ok: false; readonly error: { readonly code: "key_missing" } };

const CLOSED: GateResult = { ok: false, error: { code: "key_missing" } };

/**
 * Исходящее сообщение федерации допустимо только при готовом ключе и невключённом безопасном режиме (то же состояние,
 * что запрещает запись). Нет состояния идентичности (ошибка запуска) — закрыто.
 */
export function outboundGate(state: IdentityState | undefined, safeMode: Pick<SafeModeState, "current">): GateResult {
  return state?.status === "ready" && safeMode.current() === null ? { ok: true } : CLOSED;
}

/** Роль `participant`/`controller` без ключа не включается; `standalone` ключа не требует. */
export function assertRoleAllowed(state: IdentityState | undefined, role: NodeRole, safeMode: Pick<SafeModeState, "current">): GateResult {
  return role === "standalone" ? { ok: true } : outboundGate(state, safeMode);
}

export interface DuplicateScan {
  /** Владение ключом узла проверено подписью (T257 F-6, protocol §6(б)); непроверенные узлы в поиске дублей не участвуют. */
  readonly ownershipProven: (nodeId: string) => boolean;
}

/**
 * Два и более узла одного кластера (кроме `revoked`) с одним отпечатком и проверенным владением → все `quarantined`
 * (protocol §6, threat-model §4.1). Чужой `pending` с известным отпечатком не отправляет допущенный узел в карантин.
 * Возвращает идентификаторы узлов, чьё состояние изменено, по возрастанию. Повтор ничего не меняет.
 */
/** Признак принимается только как `true`; не передан, вернул иное или бросил — узел не проверен (N-5). */
const isProven = (scan: DuplicateScan | undefined, nodeId: string): boolean => {
  try {
    return scan?.ownershipProven?.(nodeId) === true;
  } catch {
    return false;
  }
};

export function quarantineDuplicateFingerprints(tx: Tx, now: number, scan: DuplicateScan): string[] {
  const rows = tx.all<{ node_id: string; cluster_id: string; key_fingerprint: string; admission: string }>(
    "SELECT node_id, cluster_id, key_fingerprint, admission FROM cluster_node WHERE admission <> 'revoked' ORDER BY node_id",
  );
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    if (!isProven(scan, row.node_id)) continue;
    const key = `${row.cluster_id}\u0000${row.key_fingerprint}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  const changed: string[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    for (const row of group) {
      if (row.admission === "quarantined") continue;
      tx.run("UPDATE cluster_node SET admission = 'quarantined', rev = rev + 1, updated_at = ? WHERE node_id = ?", [now, row.node_id]);
      changed.push(row.node_id);
    }
  }
  return changed.sort();
}
