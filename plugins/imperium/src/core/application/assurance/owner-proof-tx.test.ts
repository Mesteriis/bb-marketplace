// P3B-03b: S-05 (проверка доказательства и `approval` — в единице работы команды) и K8b (граница `DelegationStore.add`).
import { beforeEach, describe, expect, it } from "vitest";
import { buildProof, count, createEnv, KDF, makeDelegation, MIN, ownerKey, PHRASE_2, RECOVERY_HASH, T0, envelope, verifierDeps, type Env } from "../../../../tests/support/assurance-kit.ts";
import { recordCommand } from "../../storage/command-log.ts";
import { InvalidArgument } from "../../storage/unit-of-work.ts";
import { createApplication } from "../execute.ts";
import { OperationError, operationError } from "../errors.ts";
import { createOperationRegistry } from "../registry.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createDelegationStore, recordProofFailure, settleApproval, verifyOwnerProofTx, type OwnerKey, type ProofFailure } from "./owner-proof.ts";
import { setupOwner } from "./setup.ts";

let env: Env;
let key: OwnerKey;

const HASH = "a".repeat(64);
const STORED_OK = { status: "ok" as const, entity_refs: [], event_id: "ev-1" };
const txDeps = () => {
  const { uow: _u, ...rest } = verifierDeps(env);
  return rest;
};

beforeEach(() => {
  env = createEnv();
  key = ownerKey(env);
  const r = setupOwner({ uow: env.uow, crypto: env.crypto, originNodeId: "node-1", newId: env.newId }, {
    public_key: key.public_key, kdf_params: KDF, via: "ui", actor_id: "owner", actor_kind: "user", recovery_hash: RECOVERY_HASH, correlation_id: "c0", now: T0,
  });
  if (!r.ok) throw new Error("setup");
});

describe("S-05: verifyOwnerProofTx — в единице работы команды", () => {
  it("успех в единице команды: approval записан, outcome по исходу команды (ok), метка среды П", () => {
    const e = envelope();
    const run = env.uow.run((tx) => {
      const v = verifyOwnerProofTx(tx, txDeps(), buildProof(env, key, e, { nonce: "n-1" }), e, "grant.expand", T0, HASH);
      expect(v).toMatchObject({ ok: true, value: { assurance: "A2", env_mode: "P", level: "advisory" } });
      settleApproval(tx, e.command_id, "ok", T0);
    });
    expect(run.ok).toBe(true);
    expect(env.st.port.all("SELECT command_id, env_mode, nonce, outcome FROM approval")).toEqual([
      { command_id: "01930000-0000-7000-8000-000000000001", env_mode: "P", nonce: "n-1", outcome: "ok" },
    ]);
  });
  it("до settleApproval outcome пуст; settleApproval с неизвестным command_id — отказ, а не молчание", () => {
    const e = envelope();
    const run = env.uow.run((tx) => {
      verifyOwnerProofTx(tx, txDeps(), buildProof(env, key, e), e, "grant.expand", T0, HASH);
      expect(tx.get("SELECT outcome FROM approval WHERE command_id = ?", [e.command_id])).toEqual({ outcome: null });
      expect(() => settleApproval(tx, "no-such-command", "ok", T0)).toThrow(InvalidArgument);
    });
    expect(run.ok).toBe(false);
  });
  it("команда отказала после проверки (откат единицы): approval нет, nonce не сожжён, повтор того же доказательства проходит", () => {
    const e = envelope();
    const proof = buildProof(env, key, e, { nonce: "n-roll" });
    expect(() =>
      env.uow.run((tx) => {
        expect(verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0, HASH).ok).toBe(true);
        throw new Error("snapshot_unavailable");
      }),
    ).toThrow("snapshot_unavailable");
    expect(count(env, "approval")).toBe(0);
    const second = env.uow.run((tx) => verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0, HASH));
    expect(second).toMatchObject({ ok: true, value: { ok: true } });
    expect(count(env, "approval")).toBe(1);
  });
  it("повтор того же command_id с тем же хэшем запроса возвращает сохранённый Result ДО проверки nonce", () => {
    const e = envelope();
    const proof = buildProof(env, key, e, { nonce: "n-same" });
    env.uow.run((tx) => {
      verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0, HASH);
      recordCommand(tx, { commandId: e.command_id, name: e.name, actor: { ...e.actor }, issuedAt: T0 }, { request_hash: HASH, result: STORED_OK });
      settleApproval(tx, e.command_id, "ok", T0);
    });
    // тот же конверт и то же доказательство (nonce уже занят): не proof_replayed, а сохранённый исход
    const again = env.uow.run((tx) => verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0 + 1, HASH));
    expect(again).toMatchObject({ ok: true, value: { ok: false, code: "command_replayed", stored: STORED_OK } });
    expect(count(env, "approval")).toBe(1);
  });
  it("тот же command_id, но иной хэш запроса — сохранённый исход не отдаётся: proof_replayed", () => {
    const e = envelope();
    const proof = buildProof(env, key, e, { nonce: "n-diff" });
    env.uow.run((tx) => {
      verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0, HASH);
      recordCommand(tx, { commandId: e.command_id, name: e.name, actor: { ...e.actor }, issuedAt: T0 }, { request_hash: HASH, result: STORED_OK });
    });
    const other = env.uow.run((tx) => verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0 + 1, "b".repeat(64)));
    expect(other).toMatchObject({ ok: true, value: { ok: false, code: "proof_replayed" } });
  });
  it("повреждённый сохранённый исход не выдаётся за Result: идёт обычная проверка (proof_replayed)", () => {
    const e = envelope();
    const proof = buildProof(env, key, e, { nonce: "n-bad" });
    env.uow.run((tx) => {
      verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0, HASH);
      recordCommand(tx, { commandId: e.command_id, name: e.name, actor: { ...e.actor }, issuedAt: T0 }, { request_hash: HASH, result: { status: "ok" } as never });
    });
    const again = env.uow.run((tx) => verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0 + 1, HASH));
    expect(again).toMatchObject({ ok: true, value: { ok: false, code: "proof_replayed" } });
  });
  it("B-01: при bad_signature функция ничего не пишет в tx и возвращает данные для учёта", () => {
    const e = envelope();
    const wrong = ownerKey(env, PHRASE_2);
    const run = env.uow.run((tx) => verifyOwnerProofTx(tx, txDeps(), buildProof(env, wrong, e), e, "grant.expand", T0, HASH));
    expect(run).toMatchObject({
      ok: true,
      value: { ok: false, code: "bad_signature", failure: { counter_key: "owner-1|ui", actor: { kind: "user", id: "owner" }, correlation_id: "corr-1" } },
    });
    expect(count(env, "approval_lockout")).toBe(0);
    expect(count(env, "event", "action='approval.failed'")).toBe(0);
    expect(count(env, "approval")).toBe(0);
  });
  it("B-01: 5 неверных подписей через операцию, отказывающую в единице команды → шестая даёт owner_locked; одна строка failures=5; 5 событий approval.failed", () => {
    const wrong = ownerKey(env, PHRASE_2);
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    let failure: ProofFailure | undefined;
    let lastCode = "";
    registry.registerOperation("owner.rotate", (ctx) => {
      const proof = buildProof(env, wrong, ctx.envelope);
      const v = verifyOwnerProofTx(ctx.tx, txDeps(), proof, ctx.envelope, "grant.expand", ctx.now);
      if (v.ok) return { entityRefs: [], payload: {} };
      lastCode = v.code;
      if ("failure" in v) failure = v.failure;
      throw new OperationError(operationError("bad_proof", { reason: v.code }));
    }, "owner.rotate" as never);
    const app = createApplication({
      uow: env.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => env.clock.now, newId: env.newId, reportPersistFailure: () => undefined,
    });
    const attempt = (i: number) => {
      failure = undefined;
      const r = app.execute({ command_id: `01930000-0000-7000-8000-${String(100 + i).padStart(12, "0")}`, name: "owner.rotate", scope: {}, payload: { what: "x" }, issued_at: T0, correlation_id: "c" },
        { kind: "user", id: "owner", via: "ui", assurance: "A0" });
      expect(r.status).toBe("rejected");
      // вызывающий (композиция) учитывает неверную подпись СВОЕЙ единицей после отката команды
      if (failure !== undefined) recordProofFailure({ uow: env.uow, originNodeId: "node-1", newId: env.newId }, failure, env.clock.now);
    };
    for (let i = 1; i <= 5; i += 1) {
      attempt(i);
      expect(lastCode).toBe("bad_signature");
    }
    attempt(6);
    expect(lastCode).toBe("owner_locked");
    expect(env.st.port.all("SELECT id, failures FROM approval_lockout")).toEqual([{ id: "owner-1|ui", failures: 5 }]);
    expect(count(env, "event", "action='approval.failed'")).toBe(5);
  });
  it("recordProofFailure: пятая неверная подряд включает блокировку на 15 минут; событие без подписи и содержимого доказательства", () => {
    const failure: ProofFailure = { counter_key: "owner-1|ui", actor: { kind: "user", id: "owner" }, correlation_id: "corr-1" };
    const deps = { uow: env.uow, originNodeId: "node-1", newId: env.newId };
    for (let i = 0; i < 5; i += 1) recordProofFailure(deps, failure, T0);
    expect(env.st.port.get("SELECT failures, until FROM approval_lockout WHERE id = 'owner-1|ui'")).toEqual({ failures: 5, until: T0 + 15 * MIN });
    const ev = env.st.port.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action='approval.failed' ORDER BY seq DESC LIMIT 1");
    expect(JSON.parse(ev[0]!.payload_json)).toEqual({ reason: "bad_signature", failures: 5, locked_until: T0 + 15 * MIN });
  });
  it("канал не ui → transport_not_allowed до счётчика (как у verifyOwnerProof)", () => {
    const e = envelope({ actor: { kind: "user", id: "owner", via: "cli", assurance: "A0" } });
    const run = env.uow.run((tx) => verifyOwnerProofTx(tx, txDeps(), buildProof(env, key, e), e, "grant.expand", T0, HASH));
    expect(run).toMatchObject({ ok: true, value: { ok: false, code: "transport_not_allowed" } });
    expect(count(env, "approval_lockout")).toBe(0);
  });
});

describe("F-2: settleApproval пишет переданный исход", () => {
  it.each(["ok", "accepted_pending", "rejected", "conflict", "unknown"] as const)("исход %s записывается как есть", (status) => {
    const e = envelope();
    env.uow.run((tx) => {
      verifyOwnerProofTx(tx, txDeps(), buildProof(env, key, e), e, "grant.expand", T0);
      settleApproval(tx, e.command_id, status, T0 + 5);
    });
    expect(env.st.port.get("SELECT outcome, updated_at FROM approval")).toEqual({ outcome: status, updated_at: T0 + 5 });
  });
});

describe("K8b: DelegationStore.add — граница действующего делегирования", () => {
  it("current.not_after == now → перезапись отклонена; now = not_after + 1 → принята", () => {
    const store = createDelegationStore();
    const session = ownerKey(env, PHRASE_2);
    const first = makeDelegation(env, key, session, 10 * MIN);
    expect(store.add(first, T0)).toBe(true);
    const second = makeDelegation(env, key, session, 20 * MIN, T0 + 1);
    expect(store.add(second, first.not_after)).toBe(false);
    expect(store.get(session.public_key)).toEqual(first);
    expect(store.add(second, first.not_after + 1)).toBe(true);
    expect(store.get(session.public_key)).toEqual(second);
  });
});
