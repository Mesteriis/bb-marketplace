// P31-01: настоящий Ed25519 (node:crypto) и файл ключа 0600 через адаптер секретов, на временном каталоге.
// Только тестовые ключи, созданные здесь; Keychain и сеть не используются.
import { chmodSync, readdirSync, readFileSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFakeArtifactDir, type FakeArtifactDir } from "../../../tests/support/fake-artifact-dir.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { assertRoleAllowed, ensureNodeIdentity, outboundGate } from "../../core/federation/identity.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { initIdentity } from "../../core/storage/instance-identity.ts";
import { readMeta } from "../../core/storage/meta.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { createSafeModeState, type SafeModeState } from "../../core/storage/safe-mode.ts";
import { createUnitOfWork, type UnitOfWork } from "../../core/storage/unit-of-work.ts";
import { createNodeCrypto } from "./federation-key-store.ts";
import { createSecrets, NODE_KEY_FILE, secretSettingDescriptors } from "./credential-store.ts";

// RFC 8032, тест 1: зерно → публичный ключ (литералы из RFC). PKCS#8 = префикс DER + зерно (собрано вручную, base64).
const RFC_SEED_PKCS8_B64 = "MC4CAQAwBQYDK2VwBCIEIJ1hsZ3v/VpguoRK9JLsLMREScVpezJpGXA7rAMcrn9g";
const RFC_PUBLIC_HEX = "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a";

describe("createNodeCrypto (Ed25519)", () => {
  const crypto = createNodeCrypto();

  it("публичный ключ по материалу совпадает с вектором RFC 8032", () => {
    expect(crypto.publicKeyOf(RFC_SEED_PKCS8_B64)).toBe(RFC_PUBLIC_HEX);
  });

  it("sha256Hex: вектор FIPS «abc»", () => {
    expect(crypto.sha256Hex(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("новая пара: публичный ключ — 64 hex, материал даёт тот же публичный ключ, две пары различаются", () => {
    const a = crypto.generateKeyPair();
    const b = crypto.generateKeyPair();
    expect(a.publicKeyHex).toMatch(/^[0-9a-f]{64}$/);
    expect(crypto.publicKeyOf(a.privateMaterial)).toBe(a.publicKeyHex);
    expect(a.publicKeyHex).not.toBe(b.publicKeyHex);
    expect(a.privateMaterial).not.toBe(b.privateMaterial);
  });

  it("негатив: мусор, пустая строка, ключ не Ed25519 → null, без исключения", () => {
    expect(crypto.publicKeyOf("не-ключ")).toBeNull();
    expect(crypto.publicKeyOf("")).toBeNull();
    expect(crypto.publicKeyOf("AAAA")).toBeNull();
  });
});

describe("файл ключа и состояние key_missing на настоящем каталоге", () => {
  let dir: FakeArtifactDir;
  let st: TestStorage;
  let uow: UnitOfWork;
  let state: SafeModeState;
  let evSeq = 0;
  let secrets: ReturnType<typeof createSecrets>;
  const crypto = createNodeCrypto();

  beforeEach(() => {
    dir = createFakeArtifactDir();
    st = createTestStorage();
    runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
    state = createSafeModeState();
    uow = createUnitOfWork(st.port, state.current);
    let n = 0;
    initIdentity(uow, { newId: () => `id-${++n}`, now: () => 1000, createdBy: "system" });
    secrets = createSecrets({
      settings: { get: async () => ({}), experimental_set: async () => undefined },
      descriptors: secretSettingDescriptors({ probe: "Проба" }),
      dir,
      keyState: () => {
        const m = uow.read((rd) => readMeta(rd));
        return m.ok && m.value !== null && m.value.keyState === "key_missing" ? "key_missing" : "ok";
      },
    });
  });
  afterEach(() => {
    st.close();
    dir.dispose();
  });
  const ensure = () => ensureNodeIdentity({ uow, state, newId: () => `ev-${++evSeq}`, keys: secrets.port, crypto, now: () => 2000, createdBy: "system" });
  const keyPath = () => {
    const d = dir.directory();
    if (!d.ok) throw new Error("каталог недоступен");
    return join(d.value, NODE_KEY_FILE);
  };
  const dump = () => {
    const tables = uow.read((rd) => rd.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map((t) => t.name);
    return JSON.stringify(Object.fromEntries(tables.map((t) => [t, uow.read((rd) => rd.all(`SELECT * FROM "${t}"`))])));
  };

  it("(3) файл ключа создан с режимом 0600 и лежит только в каталоге плагина; временных файлов не осталось", async () => {
    const r = await ensure();
    expect(r.ok && r.value.status).toBe("ready");
    expect(statSync(keyPath()).mode & 0o777).toBe(0o600);
    const d = dir.directory();
    if (!d.ok) throw new Error("каталог недоступен");
    expect(readdirSync(d.value)).toEqual([NODE_KEY_FILE]);
  });

  it("(2) приватный материал в дампе data.db — 0 вхождений; отпечаток в БД = SHA-256 публичного ключа", async () => {
    const r = await ensure();
    if (!r.ok || r.value.status !== "ready") throw new Error("ожидался ready");
    const material = readFileSync(keyPath(), "utf8");
    expect(material.length).toBeGreaterThan(40);
    expect(dump().split(material).length - 1).toBe(0);
    const pub = crypto.publicKeyOf(material) as string;
    expect(dump().includes(pub)).toBe(true);
    expect(r.value.identity.fingerprint).toBe(crypto.sha256Hex(Uint8Array.from(pub.match(/../g)!.map((h) => parseInt(h, 16)))));
  });

  it("(4) файл удалён → key_missing, собственный узел quarantined, исходящие и роль participant отвергаются", async () => {
    await ensure();
    uow.run((tx) =>
      tx.run(
        "INSERT INTO cluster_node (node_id, cluster_id, role, key_fingerprint, admission, created_at, updated_at, created_by) VALUES ('id-2', 'c1', 'participant', ?, 'admitted', 1, 1, 't')",
        ["e".repeat(64)],
      ),
    );
    unlinkSync(keyPath());
    const r = await ensure();
    if (!r.ok) throw new Error("ожидался ok");
    expect(r.value.status).toBe("key_missing");
    expect(uow.read((rd) => rd.get<{ admission: string }>("SELECT admission FROM cluster_node WHERE node_id = 'id-2'"))?.admission).toBe("quarantined");
    expect(outboundGate(r.value, state)).toEqual({ ok: false, error: { code: "key_missing" } });
    expect(assertRoleAllowed(r.value, "participant", state).ok).toBe(false);
    // Новый файл не создан: возврат узла — повторный допуск, а не тихая перегенерация.
    expect(() => statSync(keyPath())).toThrow();
  });

  it.each([0o640, 0o604, 0o660, 0o644, 0o666])("режим %o шире 0600 → ключ отвергнут (key_file_rejected), key_state не меняется", async (mode) => {
    await ensure();
    chmodSync(keyPath(), mode);
    const r = await ensure();
    expect(r).toMatchObject({ ok: false, error: { code: "key_file_rejected" } });
    expect(uow.read((rd) => readMeta(rd))).toMatchObject({ ok: true, value: { keyState: "ok" } });
  });

  it("ссылка на месте файла ключа отвергается (не читается чужой файл)", async () => {
    await ensure();
    const p = keyPath();
    unlinkSync(p);
    symlinkSync("/etc/hosts", p);
    expect(await ensure()).toMatchObject({ ok: false, error: { code: "key_file_rejected" } });
  });

  it("каталог плагина недоступен → key_store_unavailable, ключ не создаётся", async () => {
    dir.dispose();
    dir = createFakeArtifactDir({ available: false });
    secrets = createSecrets({
      settings: { get: async () => ({}), experimental_set: async () => undefined },
      descriptors: secretSettingDescriptors({ probe: "Проба" }),
      dir,
      keyState: () => "ok",
    });
    expect(await ensure()).toMatchObject({ ok: false, error: { code: "key_store_unavailable" } });
  });
});

describe("негатив: идентификатор сервера BB не используется в src/core/federation", () => {
  it("поиск по исходникам (без тестов): 0 вхождений serverId", () => {
    const root = new URL("../../core/federation/", import.meta.url);
    const walk = (url: URL): string[] =>
      readdirSync(url, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, url)) : [new URL(e.name, url).pathname]));
    const sources = walk(root).filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
    expect(sources.length).toBeGreaterThan(0);
    const hits = sources.filter((f) => /serverId/i.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
});
