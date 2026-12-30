import { chmodSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { createStorageHost, disposeStorageHosts } from "../../../tests/support/fake-storage-host.ts";
import { createFakeSecrets } from "../../../tests/support/fake-secrets.ts";
import { secretsContract } from "../../../tests/support/secrets-contract.ts";
import { createArtifactDir } from "./artifact-dir.ts";
import { createNodeKeyStore, createSecrets, secretSettingDescriptors } from "./credential-store.ts";

afterAll(() => disposeStorageHosts());

const NAMES = ["gw_key", "mcp_token"] as const;
const DESCRIPTORS = secretSettingDescriptors({ gw_key: "Ключ шлюза", mcp_token: "Токен MCP" });
const build = (options: Parameters<typeof createStorageHost>[0] = {}, keyState: () => "ok" | "key_missing" = () => "ok") => {
  const h = createStorageHost(options);
  const secrets = createSecrets({ settings: h.settings, descriptors: DESCRIPTORS, dir: createArtifactDir(h.storage), keyState });
  return { h, secrets };
};

secretsContract("tests/support/fake-secrets.ts", () => ({ port: createFakeSecrets(NAMES), names: NAMES }));
secretsContract("src/adapters/bb/credential-store.ts", () => ({ port: build().secrets.port, names: NAMES }));

describe("хранилище ключа узла отдельно от секретов (P31-05b, D860)", () => {
  it("даёт только чтение и запись файла ключа; настроек не касается", async () => {
    const h = createStorageHost({ settings: { gw_key: "значение" } });
    let reads = 0;
    Object.assign(h.settings, { get: async () => ((reads += 1), {}) });
    const store = createNodeKeyStore({ dir: createArtifactDir(h.storage), keyState: () => "ok" });
    expect(Object.keys(store)).toEqual(["readNodeKey", "writeNodeKey"]);
    expect(await store.writeNodeKey("материал")).toEqual({ ok: true, value: undefined });
    expect(await store.readNodeKey()).toEqual({ ok: true, value: "материал" });
    expect(reads).toBe(0);
  });
});

describe("адаптер секретов", () => {
  it("настройка нестрокового типа или пустая строка — null", async () => {
    const { secrets } = build({ settings: { gw_key: "", mcp_token: 5 } });
    expect(await secrets.port.readSecret("gw_key")).toEqual({ ok: true, value: null });
    expect(await secrets.port.readSecret("mcp_token")).toEqual({ ok: true, value: null });
  });

  it("S-02: дескрипторы адаптера объявляют каждое имя с secret: true; имя без secret: true — отказ при сборке", () => {
    expect(DESCRIPTORS).toEqual({
      gw_key: { type: "string", label: "Ключ шлюза", secret: true },
      mcp_token: { type: "string", label: "Токен MCP", secret: true },
    });
    const h = createStorageHost();
    const plain = { gw_key: { type: "string", label: "обычная настройка" } } as const;
    expect(() => createSecrets({ settings: h.settings, descriptors: plain, dir: createArtifactDir(h.storage), keyState: () => "ok" })).toThrow(
      /secret: true/,
    );
    expect(() => createSecrets({ settings: h.settings, descriptors: {}, dir: createArtifactDir(h.storage), keyState: () => "ok" })).toThrow(/пуст/);
  });

  it("(3)/S-03: значение секрета не попадает в status() и в результаты при сбое хоста чтения, записи и status (0 вхождений литерала)", async () => {
    const LITERAL = "S3CR3T-LITERAL-7f3a";
    const { secrets } = build({ settings: { gw_key: LITERAL } });
    expect(await secrets.status()).toEqual({ ok: true, value: { gw_key: "set", mcp_token: "unset" } });
    // Значение живёт в самом хосте: читающий его путь отдаёт значение только через readSecret.
    expect(await secrets.port.readSecret("gw_key")).toEqual({ ok: true, value: LITERAL });
    // Сбой хоста с текстом, содержащим значение: чтение, запись и status — результат, не исключение, и без литерала.
    const h = createStorageHost();
    const leaky = {
      get: async () => {
        throw new Error(`get failed for ${LITERAL}`);
      },
      experimental_set: async () => {
        throw new Error(`set failed for ${LITERAL}`);
      },
    };
    const broken = createSecrets({ settings: leaky, descriptors: DESCRIPTORS, dir: createArtifactDir(h.storage), keyState: () => "ok" });
    const results = [await broken.port.readSecret("gw_key"), await broken.port.writeSecret("gw_key", LITERAL), await broken.status()];
    for (const r of results) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error.code).toBe("AdapterUnavailable");
    }
    expect(JSON.stringify(results).split(LITERAL).length - 1).toBe(0);
  });

  it("сбой хоста при записи настройки — AdapterUnavailable без значения в сообщении", async () => {
    const h = createStorageHost();
    const LITERAL = "S3CR3T-LITERAL-9c1d";
    const failing = {
      get: h.settings.get,
      experimental_set: async () => {
        throw new Error(`rejected ${LITERAL}`);
      },
    };
    const s = createSecrets({ settings: failing, descriptors: DESCRIPTORS, dir: createArtifactDir(h.storage), keyState: () => "ok" });
    const r = await s.port.writeSecret("gw_key", LITERAL);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("AdapterUnavailable");
      expect(JSON.stringify(r)).not.toContain(LITERAL);
    }
  });
});

describe("файл ключа узла (Q-04, ADR-0002 §5)", () => {
  it("(4) создаётся с режимом 0600 в каталоге files/, каталог 0700, временных файлов не остаётся", async () => {
    const { h, secrets } = build();
    expect(await secrets.port.writeNodeKey("MATERIAL-1")).toEqual({ ok: true, value: undefined });
    expect(readdirSync(h.filesDir as string)).toEqual(["node.key"]);
    const file = join(h.filesDir as string, "node.key");
    expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
    expect((statSync(h.filesDir as string).mode & 0o777).toString(8)).toBe("700");
    expect(readFileSync(file, "utf8")).toBe("MATERIAL-1");
  });

  it("перезапись остаётся 0600 и заменяет содержимое", async () => {
    const { h, secrets } = build();
    await secrets.port.writeNodeKey("A");
    await secrets.port.writeNodeKey("B");
    const file = join(h.filesDir as string, "node.key");
    expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
    expect(await secrets.port.readNodeKey()).toEqual({ ok: true, value: "B" });
  });

  it("негативный: key_state='key_missing' — чтение ключа отказ AdapterRejected key_missing, даже если файл есть", async () => {
    let state: "ok" | "key_missing" = "ok";
    const { secrets } = build({}, () => state);
    await secrets.port.writeNodeKey("MATERIAL-2");
    state = "key_missing";
    const r = await secrets.port.readNodeKey();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("AdapterRejected");
      expect(r.error.reason).toBe("key_missing");
      expect(r.error.originalDetail).toBeUndefined();
      expect(JSON.stringify(r)).not.toContain("MATERIAL-2");
    }
  });

  it("негативный: файл с лишними правами (0644) не читается", async () => {
    const { h, secrets } = build();
    await secrets.port.writeNodeKey("MATERIAL-3");
    chmodSync(join(h.filesDir as string, "node.key"), 0o644);
    const r = await secrets.port.readNodeKey();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("AdapterRejected");
      expect(r.error.reason).toBe("key_file_mode");
      expect(JSON.stringify(r)).not.toContain("MATERIAL-3");
    }
  });

  it("F-1: любой бит group/other отклоняет чтение (0640, 0604, 0660, 0644), а 0600 и 0400 читаются", async () => {
    const { h, secrets } = build();
    await secrets.port.writeNodeKey("MATERIAL-MODE");
    const file = join(h.filesDir as string, "node.key");
    for (const mode of [0o640, 0o604, 0o660, 0o644, 0o601]) {
      chmodSync(file, mode);
      const r = await secrets.port.readNodeKey();
      expect(r.ok, mode.toString(8)).toBe(false);
      if (!r.ok) expect(r.error.reason).toBe("key_file_mode");
    }
    for (const mode of [0o600, 0o400]) {
      chmodSync(file, mode);
      expect(await secrets.port.readNodeKey(), mode.toString(8)).toEqual({ ok: true, value: "MATERIAL-MODE" });
    }
  });

  it("M-07: символическая ссылка вместо файла ключа не читается, даже если цель имеет режим 0600", async () => {
    const { h, secrets } = build();
    expect(createArtifactDir(h.storage).directory().ok).toBe(true);
    const target = join(h.filesDir as string, "other");
    writeFileSync(target, "LINKED", { mode: 0o600 });
    symlinkSync(target, join(h.filesDir as string, "node.key"));
    const r = await secrets.port.readNodeKey();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.reason).toBe("key_file_mode");
      expect(JSON.stringify(r)).not.toContain("LINKED");
    }
  });

  it("негативный: каталога файлов нет (artifact_store_unavailable) — запись и чтение ключа отказывают, секреты-настройки работают", async () => {
    const { secrets } = build({ directory: false, settings: { gw_key: "v" } });
    for (const r of [await secrets.port.writeNodeKey("M"), await secrets.port.readNodeKey()]) {
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toMatchObject({ code: "AdapterUnavailable", reason: "artifact_store_unavailable" });
    }
    expect(await secrets.port.readSecret("gw_key")).toEqual({ ok: true, value: "v" });
  });

  it("запись при key_missing разрешена (путь восстановления: новый допуск владельцем), чтение — только после смены состояния", async () => {
    let state: "ok" | "key_missing" = "key_missing";
    const { secrets } = build({}, () => state);
    expect(await secrets.port.writeNodeKey("NEW")).toEqual({ ok: true, value: undefined });
    expect((await secrets.port.readNodeKey()).ok).toBe(false);
    state = "ok";
    expect(await secrets.port.readNodeKey()).toEqual({ ok: true, value: "NEW" });
  });
});
