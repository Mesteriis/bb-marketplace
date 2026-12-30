// P7-14, выход (6) и D925 (3): читающая проверка доказательства для предварительного допуска — та же функция проверки, что
// у записывающей, но без записи `approval`, без сброса счётчика и без расхода одноразового значения.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildProof, createEnv, KDF, ownerKey, type Env } from "../../../../tests/support/assurance-kit.ts";
import type { CommandEnvelope } from "../envelope.ts";
import { inspectOwnerProof, verifyOwnerProofTx } from "./owner-proof.ts";

let env: Env;
let key: ReturnType<typeof ownerKey>;
beforeEach(() => {
  env = createEnv();
  key = ownerKey(env);
  env.st.port.run(
    "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-1', 'passphrase_scrypt', ?, ?, NULL, 1, 1, 'seed')",
    [key.public_key, JSON.stringify(KDF)],
  );
  env.st.port.run("INSERT INTO approval_lockout (id, until, failures, created_at, updated_at, created_by) VALUES ('owner-1|ui', NULL, 3, 1, 1, 'seed')");
});
afterEach(() => env.st.close());

const envelope = (over: Partial<CommandEnvelope> = {}): CommandEnvelope => ({
  command_id: "01930000-0000-7000-9000-000000000001", name: "check.run", scope: { task: "t1" }, payload: {}, expected_rev: 1, issued_at: 1,
  correlation_id: "c", actor: { kind: "user", id: "owner", via: "ui", assurance: "A2" }, ...over,
});
const deps = () => ({
  crypto: env.crypto, clusterId: "cluster-1", nodeId: "node-1", envMode: () => "P" as const,
  notifyProofFailureUnrecorded: () => undefined, originNodeId: "node-1", newId: env.newId,
});
const dump = () => ["approval", "approval_lockout", "event", "command_log"].map((table) => env.st.port.all(`SELECT * FROM ${table}`));
const inspect = (proof: ReturnType<typeof buildProof>, body = envelope()) =>
  env.uow.read((rd) => inspectOwnerProof(rd, deps(), proof, body, "check.run", env.clock.now));

describe("inspectOwnerProof", () => {
  it("годное доказательство: среда и срок, база не изменилась, значение не израсходовано", () => {
    const proof = buildProof(env, key, envelope());
    const before = dump();
    expect(inspect(proof)).toEqual({ ok: true, envMode: "P", term: { kind: "primary", not_after: proof.not_after } });
    expect(inspect(proof)).toMatchObject({ ok: true });
    expect(dump()).toEqual(before);
    const real = env.uow.run((tx) => verifyOwnerProofTx(tx, deps(), proof, envelope(), "check.run", env.clock.now));
    expect(real).toMatchObject({ ok: true, value: { ok: true } });
    expect(env.st.port.all("SELECT nonce FROM approval")).toHaveLength(1);
  });

  it("успех читающей не заменяет настоящую: чужое тело настоящая отклоняет и после него", () => {
    const proof = buildProof(env, key, envelope());
    expect(inspect(proof)).toMatchObject({ ok: true });
    const real = env.uow.run((tx) => verifyOwnerProofTx(tx, deps(), proof, envelope({ payload: { x: 1 } }), "check.run", env.clock.now));
    expect(real).toMatchObject({ ok: true, value: { ok: false, code: "payload_mismatch" } });
  });

  it("неверная подпись: отказ без счётчика и события", () => {
    const proof = { ...buildProof(env, key, envelope()), signature: "00" };
    const before = dump();
    expect(inspect(proof)).toEqual({ ok: false, code: "bad_signature" });
    expect(dump()).toEqual(before);
  });

  it("израсходованное значение — proof_replayed", () => {
    const proof = buildProof(env, key, envelope());
    env.uow.run((tx) => verifyOwnerProofTx(tx, deps(), proof, envelope(), "check.run", env.clock.now));
    expect(inspect(proof)).toEqual({ ok: false, code: "proof_replayed" });
  });

  it.each([
    ["панель не та", envelope({ actor: { kind: "user", id: "owner", via: "cli", assurance: "A0" } }), "transport_not_allowed"],
    ["другая ревизия", envelope({ expected_rev: 2 }), "payload_mismatch"],
  ])("%s → %s", (_name, body, code) => {
    expect(inspect(buildProof(env, key, envelope()), body)).toEqual({ ok: false, code });
  });
});
