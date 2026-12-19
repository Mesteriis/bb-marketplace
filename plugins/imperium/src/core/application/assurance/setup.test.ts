// P3B-03 (4), (7): первичная настройка, режим unconfigured, пассфраза не попадает в БД, параметры KDF.
import { describe, expect, it } from "vitest";
import { count, createEnv, dump, KDF, ownerKey, PHRASE, T0 } from "../../../../tests/support/assurance-kit.ts";
import { RECOVERY_CODE, RECOVERY_CODE_2, RECOVERY_HASH, RECOVERY_HASH_2 } from "../../../../tests/support/assurance-kit.ts";
import { sha256Hex } from "../../storage/hash-chain.ts";
import { ownerState, setupOwner } from "./setup.ts";
import { deriveOwnerKey } from "./owner-proof.ts";

const deps = (env: ReturnType<typeof createEnv>) => ({ uow: env.uow, crypto: env.crypto, originNodeId: "node-1", newId: env.newId });
const input = (env: ReturnType<typeof createEnv>, over: object = {}) => ({
  public_key: ownerKey(env).public_key, kdf_params: KDF, via: "ui" as const, actor_id: "owner", actor_kind: "user" as const, recovery_hash: RECOVERY_HASH, correlation_id: "c1", now: T0, ...over,
});

describe("passphrase policy (клиентская сторона)", () => {
  it("5 слов — отказ, 6 слов — принимается", () => {
    const env = createEnv();
    expect(deriveOwnerKey(env.crypto, "один два три четыре пять", KDF)).toEqual({ ok: false, code: "passphrase_too_weak" });
    expect(deriveOwnerKey(env.crypto, PHRASE, KDF).ok).toBe(true);
  });
  it("неверные параметры KDF — отказ до вывода ключа", () => {
    const env = createEnv();
    expect(deriveOwnerKey(env.crypto, PHRASE, { ...KDF, N: 2 ** 14 })).toEqual({ ok: false, code: "kdf_params_invalid" });
    expect(env.crypto.deriveCalls).toBe(0);
  });
});

describe("D-04: нормализация фразы", () => {
  const pub = (phrase: string) => {
    const env = createEnv();
    const r = deriveOwnerKey(env.crypto, phrase, KDF);
    return r.ok ? r.key.public_key : r.code;
  };
  const base = "альфа браво чарли дельта эхо фокстрот";
  it("пробелы по краям и между словами, регистр и юникод-форма (NFC/NFD) не меняют ключ", () => {
    expect(pub(`  ${base}  `)).toBe(pub(base));
    expect(pub(base.replaceAll(" ", "   "))).toBe(pub(base));
    expect(pub("Альфа БРАВО чарли дельта эхо фокстрот")).toBe(pub(base));
    expect(pub("альфа браво чарли дельта эхо фокстрот".normalize("NFD"))).toBe(pub(base));
    expect(pub("альфа\tбраво\nчарли дельта эхо фокстрот")).toBe(pub(base));
  });
  it("N12b: NFKC — полноширинные и составные символы дают тот же ключ", () => {
    expect(pub("ａｌｐｈａ ｂｒａｖｏ ｃｈａｒｌｉｅ ｄｅｌｔａ ｅｃｈｏ ｆｏｘ")).toBe(pub("alpha bravo charlie delta echo fox"));
    expect(pub("ﬁrst second third fourth fifth sixth")).toBe(pub("first second third fourth fifth sixth"));
  });
  it("разные слова дают разные ключи", () => {
    expect(pub("альфа браво чарли дельта эхо голубь")).not.toBe(pub(base));
  });
  it("шесть одинаковых слов — слабая фраза (нужно не менее 6 различных)", () => {
    expect(pub("а а а а а а")).toBe("passphrase_too_weak");
    expect(pub("один два три четыре пять пять")).toBe("passphrase_too_weak");
    expect(pub("один два три четыре пять шесть")).not.toBe("passphrase_too_weak");
  });
});

describe("setupOwner", () => {
  it("до настройки состояние unconfigured; после — configured", () => {
    const env = createEnv();
    expect(env.uow.read(ownerState)).toBe("unconfigured");
    expect(setupOwner(deps(env), input(env)).ok).toBe(true);
    expect(env.uow.read(ownerState)).toBe("configured");
  });
  it("создаёт ровно одну запись owner_credential; параметры KDF — литералом; приватных значений нет", () => {
    const env = createEnv();
    const r = setupOwner(deps(env), input(env));
    expect(r).toMatchObject({ ok: true, value: { credential_id: "owner-1" } });
    const row = env.st.port.get<{ id: string; kind: string; public_key: string; kdf_params: string; revoked_at: number | null }>("SELECT * FROM owner_credential");
    expect(row).toMatchObject({ id: "owner-1", kind: "passphrase_scrypt", revoked_at: null });
    expect(JSON.parse(row!.kdf_params)).toEqual({ salt: "00112233445566778899aabbccddeeff", N: 131072, r: 8, p: 1 });
  });
  it("ADR11:ASR-T5 две первичные настройки подряд: ровно один owner_credential, вторая — already_configured (ASR-T5)", () => {
    const env = createEnv();
    const a = setupOwner(deps(env), input(env));
    const b = setupOwner(deps(env), input(env, { public_key: ownerKey(env, "один два три четыре пять шесть").public_key }));
    expect(a.ok).toBe(true);
    expect(b).toEqual({ ok: false, code: "already_configured" });
    expect(count(env, "owner_credential")).toBe(1);
  });
  it("CLI и tool настройку не выполняют (ASR-T6)", () => {
    for (const via of ["cli", "tool", "scheduler", "federation"] as const) {
      const env = createEnv();
      expect(setupOwner(deps(env), input(env, { via }))).toEqual({ ok: false, code: "transport_not_allowed" });
      expect(count(env, "owner_credential")).toBe(0);
    }
  });
  it("параметры KDF вне ADR-0011 отклоняются", () => {
    const env = createEnv();
    expect(setupOwner(deps(env), input(env, { kdf_params: { ...KDF, N: 1024 } }))).toEqual({ ok: false, code: "kdf_params_invalid" });
    expect(setupOwner(deps(env), input(env, { kdf_params: { ...KDF, salt: "ab" } }))).toEqual({ ok: false, code: "kdf_params_invalid" });
    expect(setupOwner(deps(env), input(env, { public_key: "" }))).toEqual({ ok: false, code: "public_key_invalid" });
  });
  it("B-01: в БД только sha256 кода восстановления, пришедший от интерфейса (литерал); сервер кода не создаёт и не возвращает", () => {
    const env = createEnv();
    const r = setupOwner(deps(env), input(env));
    expect(r.ok && Object.keys(r.value).sort()).toEqual(["credential_id", "fingerprint"]);
    expect(env.st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='owner_recovery_hash'")?.value).toBe("271a413bd339c5709fdceaec41f14f11e9fbfb5042d72d331c65f32b284cd09a");
    expect(dump(env)).not.toContain(RECOVERY_CODE);
  });
  it.each([["", "пусто"], ["ab", "коротко"], ["Z".repeat(64), "не hex"], ["A".repeat(64), "верхний регистр"]])("хэш кода %j (%s) → recovery_hash_invalid", (hash) => {
    const env = createEnv();
    expect(setupOwner(deps(env), input(env, { recovery_hash: hash }))).toEqual({ ok: false, code: "recovery_hash_invalid" });
    expect(count(env, "owner_credential")).toBe(0);
  });
  it("пассфраза и производные значения в БД отсутствуют (дамп — 0 вхождений), событие настройки без секретов (7)", () => {
    const env = createEnv();
    const key = ownerKey(env);
    const seed = env.crypto.deriveSeed(PHRASE, KDF);
    const r = setupOwner(deps(env), input(env));
    if (!r.ok) throw new Error("setup");
    const d = dump(env);
    for (const secret of [PHRASE, "альфа", seed, RECOVERY_CODE]) expect(d.split(secret).length - 1, secret).toBe(0);
    expect(d).toContain(key.public_key);
    const ev = env.st.port.get<{ action: string; payload_json: string }>("SELECT action, payload_json FROM event");
    expect(ev?.action).toBe("owner.configured");
    expect(JSON.parse(ev!.payload_json)).toEqual({ credential_id: "owner-1", fingerprint: r.value.fingerprint, kdf: { N: 131072, r: 8, p: 1 } });
  });
  it("M-06: литеральный эталон ключа и отпечатка для фиксированной фразы и соли", () => {
    const env = createEnv();
    const key = ownerKey(env);
    expect(key.public_key).toBe("a2b7b490957ea9ac8e4c559201331f81b3aae14f8421a873597e45e175871aaf");
    expect(setupOwner(deps(env), input(env))).toEqual({ ok: true, value: { credential_id: "owner-1", fingerprint: "a8471591ad9e47fe" } });
  });
  it.each([["", "пусто"], ["a".repeat(63), "63"], ["a".repeat(65), "65"], ["a".repeat(31) + "g" + "a".repeat(32), "не hex"], ["A".repeat(64), "верхний регистр"]])("M-03: публичный ключ %s (%s) → public_key_invalid; ровно 64 hex принимается", (pk) => {
    const env = createEnv();
    expect(setupOwner(deps(env), input(env, { public_key: pk }))).toEqual({ ok: false, code: "public_key_invalid" });
    expect(setupOwner(deps(env), input(env, { public_key: "a".repeat(64) })).ok).toBe(true);
  });
});

describe("S-03: кто может задать фразу", () => {
  it.each(["agent", "automation", "peer_node"] as const)("субъект %s через ui настройку не выполняет", (kind) => {
    const env = createEnv();
    expect(setupOwner(deps(env), input(env, { actor_kind: kind }))).toEqual({ ok: false, code: "transport_not_allowed" });
    expect(count(env, "owner_credential")).toBe(0);
  });
});
