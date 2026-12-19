// P3B-03b: M-11 (`no_active_credential`), K2 (граница окна отмены), M2-02 (форма ожидающего восстановления).
import { beforeEach, describe, expect, it } from "vitest";
import { buildProof, count, createEnv, KDF, ownerKey, PHRASE_2, RECOVERY_CODE, RECOVERY_HASH, RECOVERY_HASH_2, T0, envelope, verifierDeps, type Env } from "../../../../tests/support/assurance-kit.ts";
import { createApplication, type Application } from "../execute.ts";
import { createOperationRegistry } from "../registry.ts";
import type { ResolvedActor } from "../envelope.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { RECOVERY_DELAY_MS, createOwnerOperations, registerOwnerOperations, unlockOwner } from "./key-lifecycle.ts";
import { ownerState, setupOwner } from "./setup.ts";
import { verifyOwnerProof, type OwnerKey } from "./owner-proof.ts";

let env: Env;
let app: Application;
let key: OwnerKey;
let since: number | undefined;
let n: number;

const OWNER: ResolvedActor = { kind: "user", id: "owner", via: "ui", assurance: "A2", env_mode: "P" };
const NOBODY: ResolvedActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };
const SALT2 = "ffeeddccbbaa99887766554433221100";
const cmd = (name: string, payload: unknown) => ({
  command_id: `01930000-0000-7000-8000-${String((n += 1)).padStart(12, "0")}`, name, scope: {}, payload, issued_at: env.clock.now, correlation_id: "c",
});
const keyPayload = (k: OwnerKey) => ({ public_key: k.public_key, kdf_params: { ...KDF, salt: SALT2 } });
const request = (k: OwnerKey, code = RECOVERY_CODE) =>
  app.execute(cmd("owner.recover.request", { recovery_code: code, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload(k) }), NOBODY);
const apply = () => app.execute(cmd("owner.recover.apply", {}), NOBODY);
const setup = () =>
  setupOwner({ uow: env.uow, crypto: env.crypto, originNodeId: "node-1", newId: env.newId }, {
    public_key: key.public_key, kdf_params: KDF, via: "ui", actor_id: "owner", actor_kind: "user", recovery_hash: RECOVERY_HASH, correlation_id: "c0", now: T0,
  });
/** Состояние «ключ настроен, все ключи отозваны» достижимо только правкой БД (остаток режима П). */
const revokeAll = () => env.st.port.run("UPDATE owner_credential SET revoked_at = ? WHERE revoked_at IS NULL", [T0 - 1]);

beforeEach(() => {
  env = createEnv();
  n = 0;
  since = T0 - 1;
  key = ownerKey(env);
  if (!setup().ok) throw new Error("setup");
  const ops = createOwnerOperations({ crypto: env.crypto, ownerProofEnabledSince: () => since, originNodeId: "node-1", delegations: env.store, envMode: () => env.envMode, fileCeremonyConfirmed: () => false });
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerOwnerOperations(registry, ops);
  app = createApplication({
    uow: env.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => env.clock.now, newId: env.newId, reportPersistFailure: () => undefined,
  });
});

describe("M-11: no_active_credential — выход из «ключ настроен, все ключи отозваны»", () => {
  it("ownerState различает три состояния", () => {
    expect(ownerState(env.st.port)).toBe("configured");
    revokeAll();
    expect(ownerState(env.st.port)).toBe("no_active_credential");
    const fresh = createEnv();
    expect(ownerState(fresh.st.port)).toBe("unconfigured");
  });
  it("probe zz-cell: setupOwner → already_configured", () => {
    revokeAll();
    expect(setup()).toEqual({ ok: false, code: "already_configured" });
    expect(count(env, "owner_credential")).toBe(1);
  });
  it("owner.recover.request → apply через 24 ч активирует ключ запросившего (запрос не снимается как key_changed)", () => {
    revokeAll();
    const requested = ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 });
    expect(request(requested).status).toBe("ok");
    expect(JSON.parse(env.st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='owner_recovery_pending'")!.value).base_credential_id).toBe("");
    env.clock.now = T0 + RECOVERY_DELAY_MS - 1;
    expect(apply()).toMatchObject({ status: "rejected", error: { code: "recovery_too_early" } });
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
    expect(env.st.port.all("SELECT id, revoked_at FROM owner_credential ORDER BY id")).toEqual([
      { id: "owner-1", revoked_at: T0 - 1 }, { id: "owner-2", revoked_at: null },
    ]);
    expect(ownerState(env.st.port)).toBe("configured");
    expect(env.st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='owner_recovery_hash'")?.value).toBe(RECOVERY_HASH_2);
    const ev = env.st.port.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE reason='owner.recovered'")!;
    expect(JSON.parse(ev.payload_json)).toMatchObject({ old_credential_id: "", new_credential_id: "owner-2" });
  });
  it("после выхода новый ключ подписывает доказательство, старый — нет", () => {
    revokeAll();
    const requested = ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 });
    request(requested);
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    apply();
    const e = envelope();
    expect(verifyOwnerProof(verifierDeps(env), buildProof(env, requested, e, { credentialId: "owner-2" }), e, "grant.expand", env.clock.now).ok).toBe(true);
  });
  it("неверный код восстановления в этом состоянии по-прежнему recovery_code_invalid, запроса нет", () => {
    revokeAll();
    expect(request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 }), "0".repeat(64))).toMatchObject({ status: "rejected", error: { code: "recovery_code_invalid" } });
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
  });
  it("инвариант: окно отмены нужно и здесь — флаг включён позже запроса → запрос снят, ключ не выдан", () => {
    revokeAll();
    request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 }));
    since = T0 + 1;
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
    expect(JSON.parse(env.st.port.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE reason='owner.recover_cancelled'")!.payload_json)).toMatchObject({ reason: "window_not_continuous" });
    expect(count(env, "owner_credential", "revoked_at IS NULL")).toBe(0);
  });
  it("инвариант: если за время ожидания в БД появился действующий ключ, запрос снимается (key_changed), а не затирает его", () => {
    revokeAll();
    request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 }));
    env.st.port.run(
      "INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-9', 'passphrase_scrypt', ?, ?, NULL, ?, ?, 't')",
      [key.public_key, JSON.stringify(KDF), T0, T0],
    );
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
    expect(JSON.parse(env.st.port.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE reason='owner.recover_cancelled'")!.payload_json)).toMatchObject({ reason: "key_changed" });
    expect(env.st.port.all("SELECT id FROM owner_credential WHERE revoked_at IS NULL")).toEqual([{ id: "owner-9" }]);
  });
  it("verifyOwnerProof: без записей — unconfigured, все отозваны — no_active_credential", () => {
    const e = envelope();
    revokeAll();
    expect(verifyOwnerProof(verifierDeps(env), buildProof(env, key, e), e, "grant.expand", T0)).toMatchObject({ ok: false, code: "no_active_credential" });
    const fresh = createEnv();
    expect(verifyOwnerProof(verifierDeps(fresh), buildProof(fresh, key, e), e, "grant.expand", T0)).toMatchObject({ ok: false, code: "unconfigured" });
  });
  it("unlockOwner в этом состоянии → no_active_credential, счётчик кодов не растёт", () => {
    revokeAll();
    const r = unlockOwner({ crypto: env.crypto, uow: env.uow, originNodeId: "node-1", newId: env.newId }, {
      recovery_code: "0".repeat(64), via: "ui", actor_kind: "user", actor_id: "owner", correlation_id: "c", now: T0,
    });
    expect(r).toEqual({ ok: false, code: "no_active_credential" });
    expect(count(env, "approval_lockout")).toBe(0);
  });
  it("owner.rotate без действующего ключа невозможна: A2 нет, владелец не подтверждён", () => {
    revokeAll();
    expect(app.execute(cmd("owner.rotate", keyPayload(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 }))), NOBODY)).toMatchObject({ status: "rejected", error: { code: "owner_not_verified" } });
  });
});

describe("K2: граница окна отмены (since и requested_at)", () => {
  it("since == requested_at → apply применяется", () => {
    request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 }));
    since = T0;
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
    expect(count(env, "event", "reason='owner.recovered'")).toBe(1);
    expect(count(env, "owner_credential", "id='owner-2' AND revoked_at IS NULL")).toBe(1);
  });
  it("since == requested_at + 1 → запрос снят (window_not_continuous), ключ не заменён", () => {
    request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 }));
    since = T0 + 1;
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
    expect(count(env, "event", "reason='owner.recovered'")).toBe(0);
    expect(JSON.parse(env.st.port.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE reason='owner.recover_cancelled'")!.payload_json)).toMatchObject({ reason: "window_not_continuous" });
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
    expect(env.st.port.all("SELECT id FROM owner_credential WHERE revoked_at IS NULL")).toEqual([{ id: "owner-1" }]);
  });
});

describe("M2-02: форма ожидающего восстановления", () => {
  const putPending = (value: string) =>
    env.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('owner_recovery_pending', ?, ?, ?, 't')", [value, T0, T0]);
  const MALFORMED: readonly (readonly [string, string])[] = [
    ["не JSON", "{не json"],
    ["не объект", "[1,2]"],
    ["нет effective_at", JSON.stringify({ base_credential_id: "owner-1", requested_at: T0, new_recovery_hash: RECOVERY_HASH_2, public_key: "a".repeat(64), kdf_params: { ...KDF } })],
    ["effective_at строкой", JSON.stringify({ base_credential_id: "owner-1", requested_at: T0, effective_at: "0", new_recovery_hash: RECOVERY_HASH_2, public_key: "a".repeat(64), kdf_params: { ...KDF } })],
    ["неверный хэш нового кода", JSON.stringify({ base_credential_id: "owner-1", requested_at: T0, effective_at: T0, new_recovery_hash: "zz", public_key: "a".repeat(64), kdf_params: { ...KDF } })],
    ["неверный публичный ключ", JSON.stringify({ base_credential_id: "owner-1", requested_at: T0, effective_at: T0, new_recovery_hash: RECOVERY_HASH_2, public_key: "x", kdf_params: { ...KDF } })],
  ];
  it.each(MALFORMED)("%s: apply → recovery_pending_malformed, а не internal_error; ключ не меняется", (_name, raw) => {
    putPending(raw);
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply()).toMatchObject({ status: "rejected", error: { code: "recovery_pending_malformed" } });
    expect(env.st.port.all("SELECT id FROM owner_credential WHERE revoked_at IS NULL")).toEqual([{ id: "owner-1" }]);
  });
  it.each(MALFORMED)("X2, обычное состояние, %s: request по коду ЗАМЕНЯЕТ испорченную запись; apply через 24 ч заменяет ключ", (_name, raw) => {
    putPending(raw);
    expect(request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 })).status).toBe("ok");
    expect(JSON.parse(env.st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='owner_recovery_pending'")!.value)).toMatchObject({ base_credential_id: "owner-1", requested_at: T0 });
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
    expect(env.st.port.all("SELECT id FROM owner_credential WHERE revoked_at IS NULL")).toEqual([{ id: "owner-2" }]);
  });
  it.each(MALFORMED)("X2, no_active_credential, %s: испорчена → request → ok, apply через 24 ч → ключ активирован", (_name, raw) => {
    revokeAll();
    putPending(raw);
    expect(request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 })).status).toBe("ok");
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
    expect(env.st.port.all("SELECT id FROM owner_credential WHERE revoked_at IS NULL")).toEqual([{ id: "owner-2" }]);
  });
  it("request с неверным кодом испорченную запись не заменяет", () => {
    putPending("{не json");
    expect(request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 }), "0".repeat(64))).toMatchObject({ status: "rejected", error: { code: "recovery_code_invalid" } });
    expect(env.st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='owner_recovery_pending'")?.value).toBe("{не json");
  });
  it.each(MALFORMED)("%s: владелец (A2) снимает испорченную запись отменой, затем запрос возможен", (_name, raw) => {
    putPending(raw);
    expect(app.execute(cmd("owner.recover.cancel", {}), OWNER).status).toBe("ok");
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
    expect(request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 })).status).toBe("ok");
  });
  it("ротация и перевыпуск кода владельцем снимают испорченную запись как ожидающее (хэш нового кода обязателен при ротации)", () => {
    putPending("{не json");
    const k2 = ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 });
    expect(app.execute(cmd("owner.rotate", keyPayload(k2)), OWNER)).toMatchObject({ status: "rejected", error: { code: "recovery_hash_invalid" } });
    expect(app.execute(cmd("owner.rotate", { ...keyPayload(k2), new_recovery_hash: RECOVERY_HASH_2 }), OWNER).status).toBe("ok");
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
    putPending("[]");
    expect(app.execute(cmd("owner.recovery_code.reissue", { new_recovery_hash: RECOVERY_HASH }), OWNER).status).toBe("ok");
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
  });
  it("корректная запись по-прежнему читается (регресс формы)", () => {
    expect(request(ownerKey(env, PHRASE_2, { ...KDF, salt: SALT2 })).status).toBe("ok");
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
  });
});
