// P3B-03 (8): owner.rotate и owner.recover (ADR-0011 §2.4).
import { beforeEach, describe, expect, it } from "vitest";
import { buildProof, count, createEnv, dump, KDF, makeDelegation, MIN, ownerKey, PHRASE, PHRASE_2, T0, verifierDeps, envelope, type Env } from "../../../../tests/support/assurance-kit.ts";
import { RECOVERY_CODE, RECOVERY_CODE_2, RECOVERY_HASH, RECOVERY_HASH_2 } from "../../../../tests/support/assurance-kit.ts";
import { sha256Hex } from "../../storage/hash-chain.ts";
import { createApplication, type Application } from "../execute.ts";
import { createOperationRegistry } from "../registry.ts";
import type { ResolvedActor } from "../envelope.ts";
import { RECOVERY_DELAY_MS, createOwnerOperations, registerOwnerOperations, unlockOwner } from "./key-lifecycle.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { setupOwner } from "./setup.ts";
import { verifyOwnerProof, type OwnerKey } from "./owner-proof.ts";

let env: Env;
let app: Application;
let key: OwnerKey;
let recoveryCode: string;
let ceremony: boolean;
let since: number | undefined;
let n: number;

const OWNER: ResolvedActor = { kind: "user", id: "owner", via: "ui", assurance: "A2", env_mode: "P" };
const NOBODY: ResolvedActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };
const cmd = (name: string, payload: unknown) => ({
  command_id: `01930000-0000-7000-8000-${String((n += 1)).padStart(12, "0")}`, name, scope: {}, payload, issued_at: env.clock.now, correlation_id: "c",
});

beforeEach(() => {
  env = createEnv();
  n = 0;
  ceremony = false;
  since = T0 - 1;
  key = ownerKey(env);
  const r = setupOwner({ uow: env.uow, crypto: env.crypto, originNodeId: "node-1", newId: env.newId }, {
    public_key: key.public_key, kdf_params: KDF, via: "ui", actor_id: "owner", actor_kind: "user", recovery_hash: RECOVERY_HASH, correlation_id: "c0", now: T0,
  });
  if (!r.ok) throw new Error("setup");
  recoveryCode = RECOVERY_CODE;
  const ops = createOwnerOperations({ crypto: env.crypto, ownerProofEnabledSince: () => since, originNodeId: "node-1", delegations: env.store, envMode: () => env.envMode, fileCeremonyConfirmed: () => ceremony });
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerOwnerOperations(registry, ops);
  app = createApplication({
    uow: env.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => env.clock.now, newId: env.newId,
    reportPersistFailure: () => undefined,
  });
});

const newKey = (phrase: string) => ownerKey(env, phrase, { ...KDF, salt: "ffeeddccbbaa99887766554433221100" });
const keyPayload = (k: OwnerKey, kdf: object = { ...KDF, salt: "ffeeddccbbaa99887766554433221100" }) => ({ public_key: k.public_key, kdf_params: kdf });

describe("owner.rotate", () => {
  it("подписан старым ключом: старый получает revoked_at, новый действует; делегирования отозваны", () => {
    const session = ownerKey(env, PHRASE_2);
    env.store.add(makeDelegation(env, key, session, 10 * MIN), env.clock.now);
    const k2 = newKey("гольф хотел индия джульетта килограмм лима");
    const res = app.execute(cmd("owner.rotate", keyPayload(k2)), OWNER);
    expect(res.status).toBe("ok");
    expect(env.st.port.all("SELECT id, revoked_at FROM owner_credential ORDER BY id")).toEqual([{ id: "owner-1", revoked_at: T0 }, { id: "owner-2", revoked_at: null }]);
    expect(env.store.size()).toBe(0);
    const e = envelope();
    expect(verifyOwnerProof(verifierDeps(env), buildProof(env, key, e), e, "grant.expand", T0)).toMatchObject({ ok: false, code: "credential_revoked" });
    expect(verifyOwnerProof(verifierDeps(env), buildProof(env, k2, e, { credentialId: "owner-2" }), e, "grant.expand", T0).ok).toBe(true);
  });
  it("событие журнала: reason owner.rotated, без ключей-секретов, с отпечатком", () => {
    const k2 = newKey("гольф хотел индия джульетта килограмм лима");
    app.execute(cmd("owner.rotate", keyPayload(k2)), OWNER);
    const ev = env.st.port.get<{ action: string; reason: string; payload_json: string }>("SELECT action, reason, payload_json FROM event WHERE action='owner.rotate'")!;
    expect(ev.reason).toBe("owner.rotated");
    expect(JSON.parse(ev.payload_json)).toEqual({ old_credential_id: "owner-1", new_credential_id: "owner-2", fingerprint: sha256Hex(k2.public_key).slice(0, 16) });
  });
  it("без A2 → rejected owner_not_verified, ничего не изменено", () => {
    const res = app.execute(cmd("owner.rotate", keyPayload(newKey(PHRASE_2))), NOBODY);
    expect(res).toMatchObject({ status: "rejected", error: { code: "owner_not_verified", i18n_key: "error.owner_not_verified" } });
    expect(count(env, "owner_credential")).toBe(1);
  });
  it("неверные параметры KDF или ключ → отказ", () => {
    expect(app.execute(cmd("owner.rotate", keyPayload(newKey(PHRASE_2), { ...KDF, N: 1024 })), OWNER)).toMatchObject({ error: { code: "kdf_params_invalid" } });
    expect(app.execute(cmd("owner.rotate", { public_key: "", kdf_params: KDF }), OWNER)).toMatchObject({ error: { code: "public_key_invalid" } });
    expect(count(env, "owner_credential")).toBe(1);
  });
  it("в БД и журнале нет новой фразы", () => {
    app.execute(cmd("owner.rotate", keyPayload(newKey(PHRASE_2))), OWNER);
    expect(dump(env)).not.toContain("голубь");
  });
});

describe("owner.recover", () => {
  const request = (code = recoveryCode, k = newKey(PHRASE_2)) => app.execute(cmd("owner.recover.request", { stage: "request", recovery_code: code, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload(k) }), NOBODY);
  const apply = () => app.execute(cmd("owner.recover.apply", { stage: "apply" }), NOBODY);

  it("запрос с верным кодом: ждёт 24 часа, ключ ещё не заменён, событие в журнале для очереди внимания", () => {
    expect(request().status).toBe("ok");
    expect(RECOVERY_DELAY_MS).toBe(24 * 60 * MIN);
    expect(env.st.port.all("SELECT id, revoked_at FROM owner_credential")).toEqual([{ id: "owner-1", revoked_at: null }]);
    const ev = env.st.port.get<{ reason: string; payload_json: string }>("SELECT reason, payload_json FROM event WHERE action LIKE 'owner.recover.%'")!;
    expect(ev.reason).toBe("owner.recover_requested");
    expect(JSON.parse(ev.payload_json)).toEqual({ stage: "request", effective_at: T0 + 24 * 60 * MIN, notify: "attention" });
  });
  it("неверный код → recovery_code_invalid, ожидающего запроса нет", () => {
    expect(request("0".repeat(64))).toMatchObject({ status: "rejected", error: { code: "recovery_code_invalid" } });
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
  });
  it("раньше срока применить нельзя; ровно через 24 часа — можно: старые ключи отозваны, сессии сброшены, owner.recovered", () => {
    request();
    env.store.add(makeDelegation(env, key, ownerKey(env, PHRASE_2), 10 * MIN), env.clock.now);
    env.clock.now = T0 + 24 * 60 * MIN - 1;
    expect(apply()).toMatchObject({ status: "rejected", error: { code: "recovery_too_early" } });
    env.clock.now = T0 + 24 * 60 * MIN;
    expect(apply().status).toBe("ok");
    expect(env.st.port.all("SELECT id, revoked_at FROM owner_credential ORDER BY id")).toEqual([{ id: "owner-1", revoked_at: T0 + 24 * 60 * MIN }, { id: "owner-2", revoked_at: null }]);
    expect(env.store.size()).toBe(0);
    expect(count(env, "event", "reason='owner.recovered'")).toBe(1);
    // код восстановления израсходован
    // B-01: после применения лежит хэш НОВОГО кода из запроса, ожидание снято
    expect(env.st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='owner_recovery_hash'")?.value).toBe(RECOVERY_HASH_2);
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
  });
  it("данные сохраняются: события журнала до восстановления на месте", () => {
    const before = count(env, "event");
    request();
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    apply();
    expect(count(env, "event")).toBe(before + 2);
  });
  it("отмена подписью текущего ключа (A2): ожидание снято, применить нечего", () => {
    request();
    expect(app.execute(cmd("owner.recover.cancel", { stage: "cancel" }), NOBODY)).toMatchObject({ status: "rejected", error: { code: "owner_not_verified" } });
    expect(app.execute(cmd("owner.recover.cancel", { stage: "cancel" }), OWNER).status).toBe("ok");
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply()).toMatchObject({ status: "rejected", error: { code: "recovery_not_pending" } });
    expect(count(env, "event", "reason='owner.recover_cancelled'")).toBe(1);
  });
  it("повторный запрос при ожидающем — recovery_pending", () => {
    request();
    expect(request()).toMatchObject({ status: "rejected", error: { code: "recovery_pending" } });
  });
  it("режим Г: без файл-церемонии запрос отклонён; режим П — церемония не нужна", () => {
    env.envMode = "G";
    expect(request()).toMatchObject({ status: "rejected", error: { code: "ceremony_required" } });
    ceremony = true;
    expect(request().status).toBe("ok");
  });
  it("в БД только хэш кода восстановления", () => {
    request();
    expect(dump(env)).not.toContain(recoveryCode);
  });
  it("пока ожидание не истекло, прежний ключ действует (владелец может отменить)", () => {
    request();
    const e = envelope();
    expect(verifyOwnerProof(verifierDeps(env), buildProof(env, key, e), e, "grant.expand", env.clock.now).ok).toBe(true);
  });
});

describe("B-02: ротация отменяет ожидающее восстановление", () => {
  const request = () => app.execute(cmd("owner.recover.request", { stage: "request", recovery_code: recoveryCode, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload(newKey(PHRASE_2)) }), NOBODY);
  it("проба P2: запрос по утёкшему коду → владелец ротирует ключ → через 24 часа apply не отзывает новый ключ", () => {
    expect(request().status).toBe("ok");
    const k2 = newKey("гольф хотел индия джульетта килограмм лима");
    expect(app.execute(cmd("owner.rotate", { ...keyPayload(k2), new_recovery_hash: RECOVERY_HASH_2 }), OWNER).status).toBe("ok");
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
    expect(count(env, "event", "action='owner.recover_cancelled'")).toBe(1);
    expect(JSON.parse(env.st.port.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE action='owner.recover_cancelled'")!.payload_json)).toEqual({ reason: "rotated" });
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(app.execute(cmd("owner.recover.apply", { stage: "apply" }), NOBODY)).toMatchObject({ status: "rejected", error: { code: "recovery_not_pending" } });
    expect(env.st.port.all("SELECT id, revoked_at FROM owner_credential ORDER BY id")).toEqual([{ id: "owner-1", revoked_at: T0 }, { id: "owner-2", revoked_at: null }]);
  });
  it("страховка: ожидание, оставшееся от другого ключа (запись в обход rotate), apply не применяет и снимает", () => {
    request();
    env.st.port.run("UPDATE owner_credential SET revoked_at = ? WHERE id = 'owner-1'", [T0]);
    env.st.port.run("INSERT INTO owner_credential (id, kind, public_key, kdf_params, revoked_at, created_at, updated_at, created_by) VALUES ('owner-2','passphrase_scrypt',?,'{}',NULL,?,?,'t')", [newKey("гольф хотел индия джульетта килограмм лима").public_key, T0, T0]);
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(app.execute(cmd("owner.recover.apply", { stage: "apply" }), NOBODY).status).toBe("ok");
    expect(env.st.port.get<{ reason: string }>("SELECT reason FROM event WHERE action LIKE 'owner.recover.%' ORDER BY seq DESC")?.reason).toBe("owner.recover_cancelled");
    expect(env.st.port.get("SELECT id FROM owner_credential WHERE revoked_at IS NULL")).toEqual({ id: "owner-2" });
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
  });
  it("ротация без ожидающего восстановления событие отмены не пишет", () => {
    app.execute(cmd("owner.rotate", keyPayload(newKey(PHRASE_2))), OWNER);
    expect(count(env, "event", "action='owner.recover_cancelled'")).toBe(0);
  });
});

describe("B-01: код восстановления переживает восстановление", () => {
  const req = (code: string, hash: string) => app.execute(cmd("owner.recover.request", { stage: "request", recovery_code: code, new_recovery_hash: hash, ...keyPayload(newKey(PHRASE_2)) }), NOBODY);
  const apply = () => app.execute(cmd("owner.recover.apply", { stage: "apply" }), NOBODY);
  it("recover → recover снова успешен; старый код после применения отклонён", () => {
    expect(req(RECOVERY_CODE, RECOVERY_HASH_2).status).toBe("ok");
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
    expect(req(RECOVERY_CODE, RECOVERY_HASH)).toMatchObject({ status: "rejected", error: { code: "recovery_code_invalid" } });
    expect(req(RECOVERY_CODE_2, RECOVERY_HASH).status).toBe("ok");
    env.clock.now = T0 + 2 * RECOVERY_DELAY_MS;
    expect(apply().status).toBe("ok");
    expect(count(env, "owner_credential", "revoked_at IS NULL")).toBe(1);
    expect(env.st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='owner_recovery_hash'")?.value).toBe(RECOVERY_HASH);
  });
  it.each(["", "ab", "Z".repeat(64), undefined])("запрос с хэшем нового кода %j → recovery_hash_invalid", (hash) => {
    const r = app.execute(cmd("owner.recover.request", { stage: "request", recovery_code: RECOVERY_CODE, ...(hash === undefined ? {} : { new_recovery_hash: hash }), ...keyPayload(newKey(PHRASE_2)) }), NOBODY);
    expect(r).toMatchObject({ status: "rejected", error: { code: "recovery_hash_invalid" } });
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
  });
  it("открытый код нигде не хранится (дамп)", () => {
    req(RECOVERY_CODE, RECOVERY_HASH_2);
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    apply();
    for (const c of [RECOVERY_CODE, RECOVERY_CODE_2]) expect(dump(env)).not.toContain(c);
  });
  it("owner.recovery_code.reissue (A2): хэш заменён, старый код отклонён, новый принят", () => {
    expect(app.execute(cmd("owner.recovery_code.reissue", { new_recovery_hash: RECOVERY_HASH_2 }), NOBODY)).toMatchObject({ status: "rejected", error: { code: "owner_not_verified" } });
    expect(app.execute(cmd("owner.recovery_code.reissue", { new_recovery_hash: "xx" }), OWNER)).toMatchObject({ status: "rejected", error: { code: "recovery_hash_invalid" } });
    expect(app.execute(cmd("owner.recovery_code.reissue", { new_recovery_hash: RECOVERY_HASH_2 }), OWNER).status).toBe("ok");
    expect(req(RECOVERY_CODE, RECOVERY_HASH)).toMatchObject({ error: { code: "recovery_code_invalid" } });
    expect(req(RECOVERY_CODE_2, RECOVERY_HASH).status).toBe("ok");
    expect(count(env, "event", "reason='owner.recovery_code_reissued'")).toBe(1);
  });
});

describe("B-02: ротация при ожидающем восстановлении обязана нести хэш нового кода", () => {
  it("без хэша → recovery_hash_invalid, ожидание не снято; с хэшем — снято и хэш заменён", () => {
    app.execute(cmd("owner.recover.request", { stage: "request", recovery_code: RECOVERY_CODE, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload(newKey(PHRASE_2)) }), NOBODY);
    const k2 = newKey("гольф хотел индия джульетта килограмм лима");
    expect(app.execute(cmd("owner.rotate", keyPayload(k2)), OWNER)).toMatchObject({ status: "rejected", error: { code: "recovery_hash_invalid" } });
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(1);
    expect(app.execute(cmd("owner.rotate", { ...keyPayload(k2), new_recovery_hash: RECOVERY_HASH }), OWNER).status).toBe("ok");
    expect(env.st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='owner_recovery_hash'")?.value).toBe(RECOVERY_HASH);
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
  });
  it("без ожидающего восстановления хэш необязателен и не меняется", () => {
    expect(app.execute(cmd("owner.rotate", keyPayload(newKey(PHRASE_2))), OWNER).status).toBe("ok");
    expect(env.st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='owner_recovery_hash'")?.value).toBe(RECOVERY_HASH);
  });
});

describe("S-01: owner.unlock по коду восстановления", () => {
  const unlockDeps = () => ({ crypto: env.crypto, uow: env.uow, originNodeId: "node-1", newId: env.newId });
  const lockOwner = () => {
    const wrong = ownerKey(env, PHRASE_2);
    for (let i = 0; i < 5; i++) {
      const e = envelope({ command_id: `01930000-0000-7000-8000-0000000004${String(i).padStart(2, "0")}` });
      verifyOwnerProof(verifierDeps(env), buildProof(env, wrong, e), e, "grant.expand", T0);
    }
  };
  const input = (over: object = {}) => ({ recovery_code: RECOVERY_CODE, via: "ui" as const, actor_kind: "user" as const, actor_id: "owner", correlation_id: "c", now: T0, ...over });
  it("верный код снимает блокировку: подпись владельца снова проходит; событие owner.unlocked", () => {
    lockOwner();
    const e = envelope({ command_id: "01930000-0000-7000-8000-000000000499" });
    expect(verifyOwnerProof(verifierDeps(env), buildProof(env, key, e), e, "grant.expand", T0)).toMatchObject({ ok: false, code: "owner_locked" });
    expect(unlockOwner(unlockDeps(), input())).toEqual({ ok: true });
    expect(verifyOwnerProof(verifierDeps(env), buildProof(env, key, e, { nonce: "n-after" }), e, "grant.expand", T0).ok).toBe(true);
    expect(count(env, "event", "action='owner.unlocked'")).toBe(1);
  });
  it("не-ui, не-пользователь → transport_not_allowed; код не проверяется и не считается", () => {
    expect(unlockOwner(unlockDeps(), input({ via: "cli" }))).toEqual({ ok: false, code: "transport_not_allowed" });
    expect(unlockOwner(unlockDeps(), input({ actor_kind: "agent" }))).toEqual({ ok: false, code: "transport_not_allowed" });
    expect(count(env, "approval_lockout")).toBe(0);
  });
  it("неверный код ×5 блокирует канал кодов на 15 минут, даже верный код тогда отклонён; через 15 минут + 1 мс — принят", () => {
    for (let i = 0; i < 4; i++) expect(unlockOwner(unlockDeps(), input({ recovery_code: "0".repeat(64) }))).toEqual({ ok: false, code: "unlock_code_invalid" });
    expect(unlockOwner(unlockDeps(), input({ recovery_code: "0".repeat(64) }))).toEqual({ ok: false, code: "unlock_code_invalid" });
    expect(unlockOwner(unlockDeps(), input())).toEqual({ ok: false, code: "unlock_locked", locked_until: T0 + 15 * MIN });
    expect(unlockOwner(unlockDeps(), input({ now: T0 + 15 * MIN + 1 }))).toEqual({ ok: true });
  });
  it("ошибки кода не дают привилегий: подпись владельца и счётчик подписей не затронуты", () => {
    unlockOwner(unlockDeps(), input({ recovery_code: "0".repeat(64) }));
    expect(env.st.port.all("SELECT id FROM approval_lockout")).toEqual([{ id: "unlock|owner-1" }]);
  });
  it("не настроен ключ → unconfigured", () => {
    const fresh = createEnv();
    expect(unlockOwner({ crypto: fresh.crypto, uow: fresh.uow, originNodeId: "n", newId: fresh.newId }, input())).toEqual({ ok: false, code: "unconfigured" });
  });
});

describe("B-04: перевыпуск кода снимает ожидающее восстановление (проба R2)", () => {
  const request = () => app.execute(cmd("owner.recover.request", { stage: "request", recovery_code: RECOVERY_CODE, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload(newKey(PHRASE_2)) }), NOBODY);
  it("запрос по утёкшему коду → перевыпуск → через 24 часа apply ключ владельца не заменяет", () => {
    expect(request().status).toBe("ok");
    expect(app.execute(cmd("owner.recovery_code.reissue", { new_recovery_hash: RECOVERY_HASH }), OWNER).status).toBe("ok");
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
    expect(JSON.parse(env.st.port.get<{ payload_json: string }>("SELECT payload_json FROM event WHERE action='owner.recover_cancelled'")!.payload_json)).toEqual({ reason: "reissued" });
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(app.execute(cmd("owner.recover.apply", { stage: "apply" }), NOBODY)).toMatchObject({ status: "rejected", error: { code: "recovery_not_pending" } });
    expect(env.st.port.all("SELECT id, revoked_at FROM owner_credential")).toEqual([{ id: "owner-1", revoked_at: null }]);
  });
  it("без ожидающего восстановления событие отмены не пишется", () => {
    app.execute(cmd("owner.recovery_code.reissue", { new_recovery_hash: RECOVERY_HASH_2 }), OWNER);
    expect(count(env, "event", "action='owner.recover_cancelled'")).toBe(0);
  });
});

describe("B-03: окно отмены — apply только при непрерывно открытых операциях владельца", () => {
  const request = () => app.execute(cmd("owner.recover.request", { stage: "request", recovery_code: RECOVERY_CODE, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload(newKey(PHRASE_2)) }), NOBODY);
  it("флаг включали после запроса (since > requested_at) → запрос снят, ключ не заменён", () => {
    request();
    since = T0 + 1;
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(app.execute(cmd("owner.recover.apply", { stage: "apply" }), NOBODY).status).toBe("ok");
    expect(env.st.port.get<{ reason: string }>("SELECT reason FROM event WHERE action LIKE 'owner.recover.%' ORDER BY seq DESC")?.reason).toBe("owner.recover_cancelled");
    expect(env.st.port.all("SELECT id, revoked_at FROM owner_credential")).toEqual([{ id: "owner-1", revoked_at: null }]);
    expect(count(env, "meta", "key='owner_recovery_pending'")).toBe(0);
  });
  it("флаг закрыт (since undefined) → запрос снят", () => {
    request();
    since = undefined;
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(app.execute(cmd("owner.recover.apply", { stage: "apply" }), NOBODY).status).toBe("ok");
    expect(count(env, "owner_credential", "revoked_at IS NOT NULL")).toBe(0);
  });
  it("флаг включён с момента запроса (since == requested_at) → apply применяет", () => {
    since = T0;
    request();
    env.clock.now = T0 + RECOVERY_DELAY_MS;
    expect(app.execute(cmd("owner.recover.apply", { stage: "apply" }), NOBODY).status).toBe("ok");
    expect(count(env, "owner_credential", "revoked_at IS NULL")).toBe(1);
    expect(env.st.port.get("SELECT id FROM owner_credential WHERE revoked_at IS NULL")).toEqual({ id: "owner-2" });
  });
});

describe("M-02: сравнение кода — через порт, постоянного времени", () => {
  it("recover.request и unlock сравнивают хэш кода через CryptoPort.equal", () => {
    const before = env.crypto.equalCalls;
    app.execute(cmd("owner.recover.request", { stage: "request", recovery_code: RECOVERY_CODE, new_recovery_hash: RECOVERY_HASH_2, ...keyPayload(newKey(PHRASE_2)) }), NOBODY);
    const afterRecover = env.crypto.equalCalls;
    expect(afterRecover).toBeGreaterThan(before);
    unlockOwner({ crypto: env.crypto, uow: env.uow, originNodeId: "node-1", newId: env.newId }, { recovery_code: RECOVERY_CODE, via: "ui", actor_kind: "user", actor_id: "owner", correlation_id: "c", now: T0 });
    expect(env.crypto.equalCalls).toBeGreaterThan(afterRecover);
  });
});

describe("сквозной: фраза PHRASE не появляется нигде", () => {
  it("дамп БД после настройки, ротации и восстановления не содержит фраз и кода", () => {
    app.execute(cmd("owner.rotate", keyPayload(newKey("гольф хотел индия джульетта килограмм лима"))), OWNER);
    const d = dump(env);
    for (const s of [PHRASE, PHRASE_2, "гольф", recoveryCode]) expect(d).not.toContain(s);
  });
});
