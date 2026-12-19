// Общая обвязка тестов P3B-03: хранилище, часы, ключ владельца на стороне «интерфейса», сборка доказательства.
import { createTestStorage, type TestStorage } from "./sqlite-port.ts";
import { createFakeCrypto } from "./fake-crypto.ts";
import { canonicalJson, sha256Hex } from "../../src/core/storage/hash-chain.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import type { KdfParams } from "../../src/core/application/assurance/crypto-port.ts";
import type { CommandEnvelope } from "../../src/core/application/envelope.ts";
import { createDelegationStore, deriveOwnerKey, proofMessage, type Delegation, type DelegationStore, type OwnerKey, type OwnerProof }
  from "../../src/core/application/assurance/owner-proof.ts";

export const MIN = 60_000;
export const T0 = 1_800_000_000_000;
export const CLUSTER = "cluster-1";
export const NODE = "node-1";
/** Тестовые значения; настоящих фраз здесь нет. */
export const PHRASE = "альфа браво чарли дельта эхо фокстрот";
export const PHRASE_2 = "голубь ёж жираф зебра игла йод";
export const SALT = "00112233445566778899aabbccddeeff";
export const KDF: KdfParams = { salt: SALT, N: 131072, r: 8, p: 1 };

export interface Env {
  readonly st: TestStorage;
  readonly uow: UnitOfWork;
  readonly crypto: ReturnType<typeof createFakeCrypto>;
  readonly store: DelegationStore;
  readonly clock: { now: number };
  envMode: "P" | "G";
  seq: number;
  readonly newId: () => string;
}

export function createEnv(): Env {
  const st = createTestStorage();
  if (!runMigrations({ port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => T0 }).ok) throw new Error("migrations");
  const env: Env = {
    st, uow: createUnitOfWork(st.port, () => null), crypto: createFakeCrypto(), store: createDelegationStore(), clock: { now: T0 },
    envMode: "P", seq: 0, newId: () => `id-${(env.seq += 1)}`,
  };
  return env;
}

export const ownerKey = (env: Env, phrase = PHRASE, kdf = KDF): OwnerKey => {
  const r = deriveOwnerKey(env.crypto, phrase, kdf);
  if (!r.ok) throw new Error(r.code);
  return r.key;
};

export const verifierDeps = (env: Env) => ({
  crypto: env.crypto, clusterId: CLUSTER, nodeId: NODE, envMode: () => env.envMode, uow: env.uow, originNodeId: NODE, newId: env.newId,
  delegations: env.store,
});

export const envelope = (over: Partial<CommandEnvelope> = {}): CommandEnvelope => ({
  command_id: "01930000-0000-7000-8000-000000000001", name: "grant.go", scope: { project: "p1" }, payload: { what: "x" },
  issued_at: T0, correlation_id: "corr-1",
  actor: { kind: "user", id: "owner", via: "ui", assurance: "A0" }, ...over,
});

export interface ProofOpts {
  readonly nonce?: string; readonly ttl?: number; readonly credentialId?: string; readonly payloadHash?: string;
  readonly cluster?: string; readonly node?: string; readonly sessionOf?: Delegation;
}

/** Строит доказательство «клиентом»: подписывает ключом владельца (или ключом сессии). */
export function buildProof(env: Env, key: OwnerKey, e: CommandEnvelope, o: ProofOpts = {}): OwnerProof {
  const nonce = o.nonce ?? `nonce-${(env.seq += 1)}`;
  const not_after = env.clock.now + (o.ttl ?? 5 * MIN);
  const payload_hash = o.payloadHash ?? sha256Hex(canonicalJson(e.payload));
  const cluster_id = o.cluster ?? CLUSTER;
  const node_id = o.node ?? NODE;
  const message = proofMessage({ command_id: e.command_id, name: e.name, scope: e.scope, payload_hash, nonce, not_after, cluster_id, node_id });
  const base = { credential_id: o.credentialId ?? "owner-1", nonce, not_after, payload_hash, cluster_id, node_id };
  if (o.sessionOf === undefined) return { ...base, kind: "primary", signature: key.sign(message) };
  return { ...base, kind: "session", signature: key.sign(message), delegation: o.sessionOf };
}

export const dump = (env: Env): string => {
  const tables = env.st.port.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
  return tables.map((t) => JSON.stringify(env.st.port.all(`SELECT * FROM ${t.name}`))).join("\n");
};
export const count = (env: Env, table: string, where = "1=1"): number =>
  (env.st.port.get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`) as { n: number }).n;

import { delegationMessage } from "../../src/core/application/assurance/owner-proof.ts";
export function makeDelegation(env: Env, primary: OwnerKey, session: OwnerKey, ttl: number, issuedAt = env.clock.now): Delegation {
  const d = { session_pub: session.public_key, issued_at: issuedAt, not_after: issuedAt + ttl, cluster_id: CLUSTER, node_id: NODE };
  return { session_pub: d.session_pub, issued_at: d.issued_at, not_after: d.not_after, signature: primary.sign(delegationMessage(d)) };
}

/** Коды восстановления создаёт интерфейс; на сервер уходит sha256 (литералы посчитаны вне кода). */
export const RECOVERY_CODE = "ab".repeat(32);
export const RECOVERY_CODE_2 = "cd".repeat(32);
export const RECOVERY_HASH = "271a413bd339c5709fdceaec41f14f11e9fbfb5042d72d331c65f32b284cd09a";
export const RECOVERY_HASH_2 = "3985dac9133f8144ae1ab001dd0a29dffdddb1bf14a5f95aa24c8eed2e5bde2c";
