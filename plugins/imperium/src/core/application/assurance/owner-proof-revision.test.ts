// P3B-05d, D805 (T1424 §4): владелец подписывает ожидаемую ревизию команды. Иная ревизия отклоняется до проверки подписи.
import { beforeEach, describe, expect, it } from "vitest";
import { buildProof, CLUSTER, count, createEnv, envelope, KDF, NODE, ownerKey, T0, verifierDeps, type Env } from "../../../../tests/support/assurance-kit.ts";
import { ownerChannel, ownerEvidence } from "../../../../tests/support/ops-kit.ts";
import type { CommandEnvelope } from "../envelope.ts";
import { createApplication } from "../execute.ts";
import { createOperationRegistry } from "../registry.ts";
import { proofMessage, verifyOwnerProof, type OwnerKey, type OwnerProof } from "./owner-proof.ts";
import { giveOwnerKey } from "../../../../tests/support/owner-key.ts";

const owners = ownerChannel();
let env: Env;
let key: OwnerKey;

beforeEach(() => {
  env = createEnv();
  key = ownerKey(env);
  giveOwnerKey(env.uow, key.public_key, KDF, T0);
});

/** Команда владельца через панель с ревизией либо без неё; действие `grant.expand` — класса `admin`. */
const command = (rev?: number): CommandEnvelope => envelope({
  actor: { kind: "user", id: "owner", via: "ui", assurance: "A0" }, ...(rev === undefined ? {} : { expected_rev: rev }),
});
const verify = (proof: OwnerProof, sent: CommandEnvelope) => verifyOwnerProof(verifierDeps(env), proof, sent, "grant.expand", T0);
const traces = () => [count(env, "approval"), count(env, "approval_lockout"), count(env, "event", "action='approval.failed'")];
const failures = () => env.st.port.get<{ failures: number }>("SELECT failures FROM approval_lockout")?.failures;
const mismatch = { ok: false, code: "payload_mismatch" };

describe("подписанная ревизия", () => {
  it("(Р1) подписана 1, отправлена 1 — доказательство принято", () => {
    expect(verify(buildProof(env, key, command(1)), command(1))).toMatchObject({ ok: true });
  });

  it.each([
    ["(Р2) подписана 1, отправлена 2", 1, 2],
    ["(Р3) подписано null, отправлена 1", undefined, 1],
    ["(Р4) подписана 1, ревизия в конверте не задана", 1, undefined],
  ])("%s — payload_mismatch без следов", (_name, signed, sent) => {
    expect(verify(buildProof(env, key, command(signed)), command(sent))).toEqual(mismatch);
    expect(traces()).toEqual([0, 0, 0]);
  });

  it("(Р3) null входит в сообщение явно: литерал подписи без ревизии принимается", () => {
    const sent = command();
    const unsigned = buildProof(env, key, sent, { nonce: "n-1" });
    const message = `{"cluster_id":"${CLUSTER}","command_id":"${sent.command_id}","expected_rev":null,"name":"grant.go","node_id":"${NODE}",`
      + `"nonce":"n-1","not_after":${unsigned.not_after},"payload_hash":"${unsigned.payload_hash}","scope":{"project":"p1"}}`;
    expect(proofMessage({ ...unsigned, command_id: sent.command_id, name: sent.name, scope: sent.scope })).toBe(message);
    expect(verify({ ...unsigned, signature: key.sign(message) }, sent)).toMatchObject({ ok: true });
  });

  it("(Р5) в доказательстве и конверте 2, подпись сделана для 1 — bad_signature, счётчик +1", () => {
    const forOne = buildProof(env, key, command(1));
    expect(verify({ ...forOne, expected_rev: 2 }, command(2))).toEqual({ ok: false, code: "bad_signature" });
    expect(failures()).toBe(1);
  });

  it.each([["отрицательная", -1], ["дробь", 1.5], ["строка", "1"], ["не задана", undefined]])("ревизия в доказательстве — %s: proof_malformed", (_name, value) => {
    const proof = { ...buildProof(env, key, command(1)), expected_rev: value } as unknown as OwnerProof;
    expect(verify(proof, command(1))).toEqual({ ok: false, code: "proof_malformed" });
    expect(traces()).toEqual([0, 0, 0]);
  });

  it("(Р7) пять повторов с чужой ревизией владельца не блокируют", () => {
    const proof = buildProof(env, key, command(1));
    for (let i = 0; i < 5; i++) expect(verify(proof, command(2))).toEqual(mismatch);
    expect(traces()).toEqual([0, 0, 0]);
    expect(verify(proof, command(1))).toMatchObject({ ok: true });
  });
});

describe("(Р6) через execute", () => {
  it("конфликт ревизий, затем та же подпись с действительной ревизией — payload_mismatch, цель не изменена", () => {
    let applied = 0;
    const registry = createOperationRegistry();
    registry.registerOperation("grant.go", (ctx) => {
      ctx.checkRev(2);
      applied += 1;
      return { entityRefs: [] };
    }, "grant.expand");
    const { subjects } = ownerEvidence(env);
    let n = 0;
    const app = createApplication({
      uow: env.uow, registry, guard: () => ({ allowed: true }), originNodeId: NODE, now: () => T0, newId: () => `r6-${++n}`,
      reportPersistFailure: () => undefined, boundary: subjects.boundary, ownerProof: subjects.ownerProof,
    });
    const { actor: _actor, ...first } = command(1);
    const evidence = subjects.rpc(subjects.proof(first));
    expect(app.execute(first, evidence)).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect(app.execute({ ...first, expected_rev: 2 }, evidence))
      .toMatchObject({ status: "rejected", error: { code: "permission_denied", retryable: false, params: { reason: "payload_mismatch" } } });
    expect(applied).toBe(0);
    expect([count(env, "approval"), count(env, "command_log"), count(env, "approval_lockout")]).toEqual([0, 0, 0]);
  });
});
