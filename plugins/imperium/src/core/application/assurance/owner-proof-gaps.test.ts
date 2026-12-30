// P3B-03d (возврат T605, мутации T544): отказы канала без оракула, форма доказательства, выбор ключа, повтор команды, запись approval и события отказа.
// Ожидания — литералы из карточки P3B-03/P3B-03d и ADR-0006 §2, ADR-0011 §2.3.
import { beforeEach, describe, expect, it } from "vitest";
import { buildProof, count, createEnv, dump, envelope, KDF, MIN, ownerKey, PHRASE_2, T0, verifierDeps, type Env } from "../../../../tests/support/assurance-kit.ts";
import { recordCommand } from "../../storage/command-log.ts";
import type { CommandEnvelope } from "../envelope.ts";
import { giveOwnerKey } from "../../../../tests/support/owner-key.ts";
import { recordFailure } from "./lockout.ts";
import { settleApproval, verifyOwnerProof, verifyOwnerProofTx, type OwnerKey, type OwnerProof } from "./owner-proof.ts";
import { ownerChannel } from "../../../../tests/support/ops-kit.ts";

/** Свидетельства панели для настройки и разблокировки: владелец экземпляра — `owner`. */
const owners = ownerChannel();

let env: Env;
let key: OwnerKey;
const HASH = "a".repeat(64);
const STORED_OK = { status: "ok" as const, entity_refs: [], event_id: "ev-1" };
const WRONG_SALT = "ffeeddccbbaa99887766554433221100";
const via = (v: "cli" | "tool" | "federation" | "ui") => envelope({ actor: { kind: "user", id: "owner", via: v, assurance: "A0" } });
const notify: unknown[] = [];
const verify = (proof: unknown, e: CommandEnvelope, action: string) =>
  verifyOwnerProof({ ...verifierDeps(env), notifyProofFailureUnrecorded: (i: unknown) => { notify.push(i); } }, proof as OwnerProof, e, action as never, env.clock.now);
const txDeps = () => { const { uow: _u, ...rest } = verifierDeps(env); return rest; };
const wrongKey = (): OwnerKey => ownerKey(env, PHRASE_2, { ...KDF, salt: WRONG_SALT });

beforeEach(() => {
  env = createEnv();
  key = ownerKey(env);
  giveOwnerKey(env.uow, key.public_key, KDF, T0);
});

describe("C4: не-ui канал отвергается до формы, срока и подписи — оракула нет", () => {
  it.each(["cli", "tool", "federation"] as const)("%s: неверная подпись и просроченное доказательство → transport_not_allowed; счётчика и событий нет", (channel) => {
    const e = via(channel);
    const before = dump(env);
    expect(verify(buildProof(env, wrongKey(), e), e, "grant.expand")).toEqual({ ok: false, code: "transport_not_allowed" });
    expect(verify(buildProof(env, key, e, { ttl: -MIN }), e, "grant.expand")).toEqual({ ok: false, code: "transport_not_allowed" });
    expect(count(env, "approval_lockout")).toBe(0);
    expect(count(env, "event", "action='approval.failed'")).toBe(0);
    expect(dump(env)).toBe(before);
  });
});

describe("E9: форма доказательства (proof_malformed)", () => {
  it.each([["null", null], ["строка", "proof"], ["пустой объект", {}], ["массив", []]])("%s → proof_malformed без исключения", (_n, bad) => {
    const e = via("ui");
    const before = dump(env);
    expect(verify(bad, e, "grant.expand")).toEqual({ ok: false, code: "proof_malformed" });
    expect(dump(env)).toBe(before);
  });
  it.each([["signature — число", { signature: 5 }], ["not_after — строка", { not_after: "1" }], ["nonce — число", { nonce: 7 }], ["kind неизвестен", { kind: "other" }]])("%s → proof_malformed", (_n, patch) => {
    const e = via("ui");
    expect(verify({ ...buildProof(env, key, e), ...patch }, e, "grant.expand")).toEqual({ ok: false, code: "proof_malformed" });
  });
});

describe("B4: берётся последний действующий ключ", () => {
  it("два действующих ключа: доказательство ключа owner-2 принимается, owner-1 — credential_revoked", () => {
    env.st.port.run("INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) SELECT 'owner-2', kind, public_key, kdf_params, NULL, created_at + 1, updated_at + 1, created_by FROM owner_credential WHERE id = 'owner-1'");
    const e = via("ui");
    expect(verify(buildProof(env, key, e, { credentialId: "owner-1" }), e, "grant.expand")).toEqual({ ok: false, code: "credential_revoked" });
    expect(verify(buildProof(env, key, e, { credentialId: "owner-2" }), e, "grant.expand")).toMatchObject({ ok: true });
  });
});

describe("F6: предел 30 минут — только у govern", () => {
  it("действие класса operate (task.update) со сроком 60 минут → ok", () => {
    const e = via("ui");
    expect(verify(buildProof(env, key, e, { ttl: 60 * MIN }), e, "task.update")).toMatchObject({ ok: true, value: { assurance: "A2", proof_kind: "primary" } });
  });
});

describe("K4, K5: запись approval", () => {
  it("первичное доказательство: proof_kind = primary, created_by = id актора", () => {
    const e = via("ui");
    expect(verify(buildProof(env, key, e), e, "grant.expand").ok).toBe(true);
    expect(env.st.port.get("SELECT proof_kind, created_by, env_mode FROM approval")).toEqual({ proof_kind: "primary", created_by: "owner", env_mode: "P" });
  });
});

describe("L8: учёт неверной подписи несёт актора запроса", () => {
  it("событие approval.failed и строка счётчика — актор owner-x, ключ счётчика owner-1|ui", () => {
    const e = envelope({ actor: { kind: "user", id: "owner-x", via: "ui", assurance: "A0" } });
    expect(verify(buildProof(env, wrongKey(), e), e, "grant.expand")).toEqual({ ok: false, code: "bad_signature" });
    expect(env.st.port.get<{ actor_json: string }>("SELECT actor_json FROM event WHERE action='approval.failed'")?.actor_json).toBe('{"id":"owner-x","kind":"user"}');
    expect(env.st.port.get("SELECT id, failures, created_by FROM approval_lockout")).toEqual({ id: "owner-1|ui", failures: 1, created_by: "owner-x" });
  });
});

describe("M1: хранилище недоступно", () => {
  it("единица работы не выполнена → storage_unavailable (не bad_signature)", () => {
    const e = via("ui");
    const uow = { ...env.uow, run: () => ({ ok: false, error: { code: "storage_unavailable", message: "x" } }) as never };
    expect(verifyOwnerProof({ ...verifierDeps(env), uow, notifyProofFailureUnrecorded: () => undefined }, buildProof(env, key, e), e, "grant.expand", T0)).toEqual({ ok: false, code: "storage_unavailable" });
  });
});

describe("A4, W1, W11: повтор команды раньше блокировки, выбора ключа и канала", () => {
  const stored = (): { e: CommandEnvelope; proof: OwnerProof } => {
    const e = via("ui");
    const proof = buildProof(env, key, e, { nonce: "n-same" });
    env.uow.run((tx) => {
      verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0, HASH);
      recordCommand(tx, { commandId: e.command_id, name: e.name, actor: { ...e.actor }, issuedAt: T0 }, { request_hash: HASH, result: STORED_OK });
      settleApproval(tx, e.command_id, "ok", T0);
    });
    return { e, proof };
  };
  const again = (proof: OwnerProof, e: CommandEnvelope) => env.uow.run((tx) => verifyOwnerProofTx(tx, txDeps(), proof, e, "grant.expand", T0 + 1, HASH));
  const REPLAYED = { ok: true, value: { ok: false, code: "command_replayed", stored: STORED_OK } };
  it("A4: владелец заблокирован (5 неверных) → всё равно command_replayed", () => {
    const { e, proof } = stored();
    for (let i = 0; i < 5; i += 1) env.uow.run((tx) => { recordFailure(tx, "owner-1|ui", T0, "t"); });
    expect(again(proof, e)).toMatchObject(REPLAYED);
  });
  it("W1: все ключи отозваны → command_replayed, а не no_active_credential", () => {
    const { e, proof } = stored();
    env.st.port.run("UPDATE owner_credential SET revoked_at = ?", [T0]);
    expect(again(proof, e)).toMatchObject(REPLAYED);
  });
  it("W11: повтор через cli с тем же command_id и хэшем → command_replayed, а не transport_not_allowed", () => {
    const { e, proof } = stored();
    expect(again(proof, { ...e, actor: { ...e.actor, via: "cli" } })).toMatchObject(REPLAYED);
  });
});
