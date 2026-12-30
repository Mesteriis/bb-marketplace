// Общая обвязка тестов P3B-03: хранилище, часы, ключ владельца на стороне «интерфейса», сборка доказательства.
import { createTestStorage, type TestStorage } from "./sqlite-port.ts";
import { createFakeCrypto } from "./fake-crypto.ts";
import { canonicalJson, sha256Hex } from "../../src/core/storage/hash-chain.ts";
import { runMigrations } from "../../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../src/core/storage/migrations/index.ts";
import { createUnitOfWork, type UnitOfWork } from "../../src/core/storage/unit-of-work.ts";
import type { KdfParams } from "../../src/core/application/assurance/crypto-port.ts";
import type { CommandEnvelope } from "../../src/core/application/envelope.ts";
import { derivePhraseKey, proofMessage, type OwnerKey, type OwnerProof } from "../../src/core/application/assurance/owner-proof.ts";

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
  readonly clock: { now: number };
  envMode: "P" | "G";
  seq: number;
  readonly newId: () => string;
  /** Выведенные ключи по открытому ключу: по строке действующего ключа тестовая граница находит, чем подписать. */
  readonly keys?: Map<string, OwnerKey>;
}

export function createEnv(): Env {
  const st = createTestStorage();
  if (!runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => T0 }).ok) throw new Error("migrations");
  const env: Env = {
    st, uow: createUnitOfWork(st.port, () => null), crypto: createFakeCrypto(), clock: { now: T0 },
    envMode: "P", seq: 0, newId: () => `id-${(env.seq += 1)}`, keys: new Map(),
  };
  return env;
}

export const ownerKey = (env: Env, phrase = PHRASE, kdf = KDF): OwnerKey => {
  const r = derivePhraseKey(env.crypto, phrase, kdf);
  if (!r.ok) throw new Error(r.code);
  env.keys?.set(r.key.public_key, r.key);
  return r.key;
};

export const verifierDeps = (env: Env) => ({
  crypto: env.crypto, clusterId: CLUSTER, nodeId: NODE, envMode: () => env.envMode, uow: env.uow, originNodeId: NODE, newId: env.newId,
  /** Заглушка обязательного порта (P3B-03d, R-02): тесты, не проверяющие уведомление, ничего не слушают. */
  notifyProofFailureUnrecorded: (_info: unknown): void => undefined,
});

export const envelope = (over: Partial<CommandEnvelope> = {}): CommandEnvelope => ({
  command_id: "01930000-0000-7000-8000-000000000001", name: "grant.go", scope: { project: "p1" }, payload: { what: "x" },
  issued_at: T0, correlation_id: "corr-1",
  actor: { kind: "user", id: "owner", via: "ui", assurance: "A0" }, ...over,
});

export interface ProofOpts {
  readonly nonce?: string; readonly ttl?: number; readonly credentialId?: string; readonly payloadHash?: string;
  readonly cluster?: string; readonly node?: string;
  /** Подписанная ревизия вместо ревизии конверта — для отрицательных случаев. */
  readonly expectedRev?: number | null;
}

/** Строит доказательство «клиентом»: подписывает ключом владельца. */
export function buildProof(env: Env, key: OwnerKey, e: CommandEnvelope, o: ProofOpts = {}): OwnerProof {
  const nonce = o.nonce ?? `nonce-${(env.seq += 1)}`;
  const not_after = env.clock.now + (o.ttl ?? 5 * MIN);
  const payload_hash = o.payloadHash ?? sha256Hex(canonicalJson(e.payload));
  const cluster_id = o.cluster ?? CLUSTER;
  const node_id = o.node ?? NODE;
  const expected_rev = o.expectedRev === undefined ? e.expected_rev ?? null : o.expectedRev;
  const message = proofMessage({ command_id: e.command_id, name: e.name, scope: e.scope, payload_hash, expected_rev, nonce, not_after, cluster_id, node_id });
  const base = { credential_id: o.credentialId ?? "owner-1", nonce, not_after, payload_hash, expected_rev, cluster_id, node_id };
  return { ...base, kind: "primary", signature: key.sign(message) };
}

export const dump = (env: Env): string => {
  const tables = env.st.port.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
  return tables.map((t) => JSON.stringify(env.st.port.all(`SELECT * FROM ${t.name}`))).join("\n");
};
export const count = (env: Env, table: string, where = "1=1"): number =>
  (env.st.port.get(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`) as { n: number }).n;
