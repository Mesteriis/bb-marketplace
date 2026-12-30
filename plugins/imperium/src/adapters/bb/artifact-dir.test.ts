import { statSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { createStorageHost, disposeStorageHosts } from "../../../tests/support/fake-storage-host.ts";
import { createFakeArtifactDir } from "../../../tests/support/fake-artifact-dir.ts";
import { createArtifactDir } from "./artifact-dir.ts";
import { createHostSql } from "./storage.ts";

afterAll(() => disposeStorageHosts());

describe("адаптер каталога артефактов (ADR-0004 B9)", () => {
  it("API есть: возвращает абсолютный путь каталога, режим 0700", () => {
    const h = createStorageHost();
    const r = createArtifactDir(h.storage).directory();
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value).toBe(h.filesDir);
      expect(r.value.startsWith("/")).toBe(true);
      expect((statSync(r.value).mode & 0o777).toString(8)).toBe("700");
    }
  });

  it("(2) experimental_directory не функция — ArtifactStoreUnavailable, остальное хранилище работает", async () => {
    const h = createStorageHost({ directory: false });
    expect(typeof h.storage.experimental_directory).toBe("undefined");
    const r = createArtifactDir(h.storage).directory();
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe("AdapterUnavailable");
      expect(r.error.reason).toBe("artifact_store_unavailable");
      expect(r.error.originalDetail).toBeUndefined();
    }
    await h.storage.kv.set("k", 1);
    expect(await h.storage.kv.get("k")).toBe(1);
    expect(createHostSql(h.storage).port.get("SELECT 1 AS x")).toEqual({ x: 1 });
  });

  it("S-04: хост бросает исключение — reason artifact_store_unavailable, originalDetail — текст хоста без изменений; не абсолютный путь — reason без originalDetail", () => {
    const throwing = createArtifactDir({
      experimental_directory: () => {
        throw new Error("EACCES /secret/place");
      },
    }).directory();
    expect(throwing).toMatchObject({
      ok: false,
      error: { code: "AdapterUnavailable", reason: "artifact_store_unavailable", originalDetail: "EACCES /secret/place" },
    });
    if (!throwing.ok) expect(throwing.error.message).not.toContain("/secret/place");
    const relative = createArtifactDir({ experimental_directory: () => "files" }).directory();
    expect(relative).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", reason: "artifact_store_unavailable" } });
    if (!relative.ok) expect(relative.error.originalDetail).toBeUndefined();
  });

  it("M23 (R2-M4): experimental_directory вернул не строку — reason artifact_store_unavailable, originalDetail нет", () => {
    for (const bad of [42, null, undefined, {}]) {
      const r = createArtifactDir({ experimental_directory: (() => bad) as unknown as () => string }).directory();
      expect(r).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", reason: "artifact_store_unavailable" } });
      if (!r.ok) {
        expect(r.error.originalDetail).toBeUndefined();
        expect("originalDetail" in r.error).toBe(false);
      }
    }
  });
});

describe("контракт ArtifactDirPort: фейк и адаптер (S-05)", () => {
  const fakes: { dispose(): void }[] = [];
  const variants = [
    ["tests/support/fake-artifact-dir.ts", (available: boolean) => {
        const f = createFakeArtifactDir({ available });
        fakes.push(f);
        return f;
      },
    ],
    [
      "src/adapters/bb/artifact-dir.ts",
      (available: boolean) => createArtifactDir(createStorageHost({ directory: available }).storage),
    ],
  ] as const;
  afterAll(() => fakes.splice(0).forEach((f) => f.dispose()));
  for (const [name, make] of variants) {
    it(`${name}: доступный — абсолютный путь с режимом 0700; недоступный — AdapterUnavailable/ArtifactStoreUnavailable`, () => {
      const ok = make(true).directory();
      expect(ok.ok).toBe(true);
      if (ok.ok) {
        expect(ok.value.startsWith("/")).toBe(true);
        expect((statSync(ok.value).mode & 0o777).toString(8)).toBe("700");
      }
      const bad = make(false).directory();
      expect(bad.ok).toBe(false);
      if (!bad.ok) expect(bad.error).toMatchObject({ code: "AdapterUnavailable", reason: "artifact_store_unavailable" });
    });
  }
});
