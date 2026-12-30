// P3C-04 (12): src/composition/storage.ts — файл без хост-кода и без операторов управления; проводка работает на двойнике хоста.
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { RELEASED_MIGRATIONS, RELEASED_VERSION } from "./support/released-migrations.ts";
import { registerStorage } from "../src/composition/storage.ts";
import { importSpecifiers } from "./support/arch-fixtures.ts";
import { createStorageHost, disposeStorageHosts } from "./support/fake-storage-host.ts";

afterAll(() => disposeStorageHosts());

describe("src/composition/storage.ts", () => {
  it("(12) без хост-кода: нет импортов @get-bb (кроме типов), node:*, better-sqlite3; нет операторов управления", () => {
    const text = readFileSync(new URL("../src/composition/storage.ts", import.meta.url), "utf8");
    const specifiers = importSpecifiers("src/composition/storage.ts", text);
    expect(specifiers.map((s) => s.specifier).sort()).toEqual([
      "../adapters/bb/backup-start.ts", "../adapters/bb/storage-start.ts", "../adapters/bb/storage.ts", "../core/storage/migrations/index.ts", "../core/storage/sql-port.ts",
    ]);
    for (const s of specifiers) {
      expect(s.specifier.startsWith("node:")).toBe(false);
      expect(s.specifier).not.toContain("better-sqlite3");
      expect(s.specifier.startsWith("@get-bb/")).toBe(false);
    }
    expect(/\b(if|for|while|switch|try)\b\s*[({]/.test(text.replace(/\/\/.*$/gm, ""))).toBe(false);
  });

  it("проводка: настоящий список миграций на двойнике хоста, обработчик регистрируется после миграций с готовой единицей работы", () => {
    const h = createStorageHost();
    const seen: string[] = [];
    const r = registerStorage({ storage: h.storage }, (s) => seen.push(`${s.outcome.status}:${s.outcome.schemaVersion}`));
    expect(r.ok).toBe(true);
    // Версия — закреплённый список плюс новые записи хвоста (по одной версии на запись, проверено tests/migrations-lock.test.ts).
    expect(seen).toEqual([`ready:${RELEASED_VERSION + MIGRATION_DEFS.length - RELEASED_MIGRATIONS.length}`]);
  });

  it("T213-M1: cause сбоя хоста доходит до потребителя типизированно (r.error.cause)", () => {
    const h = createStorageHost();
    const corrupt = Object.assign(new Error("malformed S3CR3T"), { name: "SqliteError", code: "SQLITE_CORRUPT" });
    const r = registerStorage({ storage: { ...h.storage, migrate: () => { throw corrupt; } } }, () => undefined);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.cause).toEqual({ name: "SqliteError", code: "SQLITE_CORRUPT" });
  });
});
