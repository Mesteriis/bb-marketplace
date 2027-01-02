// P8-06b, проверка (1): состав и порядок выпущенных миграций равны перечню среза S1, невыпущенного хвоста нет.
// Первый живой старт замораживает порядок и текст миграций на машине владельца, поэтому перед установкой они сверяются.
// Тексты и отпечатки держит tests/migrations-lock.test.ts; здесь — только «тот ли это набор и в том ли порядке».
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fingerprintStatements, parseMigrationLock, schemaVersionStatement, verifyMigrationLock, type LockEntry, type MigrationDef } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";

/** Перечень среза S1: логический номер и версия схемы, в порядке выпуска. */
const SLICE: readonly (readonly [string, number])[] = [
  ["0001", 1],
  ["0101", 2],
  ["0010", 3],
  ["0301", 4],
  ["0097", 5],
  ["0402", 6],
  ["0321", 7],
  ["0011", 8],
  ["0012", 9],
  ["0341", 10],
  ["0406", 11],
  ["0325", 12],
  ["0407", 13],
  ["0342", 14],
  ["0408", 15],
  ["0409", 16],
  ["0343", 17],
  ["0344", 18],
  ["0345", 19],
  ["0410", 20],
  ["0411", 21],
  ["0412", 22],
  ["0413", 23],
  ["0414", 24],
  ["0415", 25],
  ["0416", 26],
  ["0417", 27],
  ["0418", 28],
  ["0419", 29],
];

/**
 * Ещё не слиты в интеграцию. Единственное место, которое правят после слияния: убрать номер.
 * Это всегда конец перечня. До установки список должен быть пуст (подготовка П2 в docs/guides/s1-live-run.md).
 */
const NOT_MERGED: readonly string[] = [];

const lock = parseMigrationLock(readFileSync(new URL("../migrations.lock", import.meta.url), "utf8"));

const numbered = (list: readonly { logical: string; version: number }[]): string[] => list.map((m) => `${m.logical} v${m.version}`);

/** Замок и определения совпадают с перечнем среза без уже помеченных номеров; за замком ничего нет. */
const matchesSlice = (defs: readonly MigrationDef[], released: readonly LockEntry[], notMerged: readonly string[] = NOT_MERGED): boolean => {
  const expected = SLICE.filter(([logical]) => !notMerged.includes(logical)).map(([logical, version]) => `${logical} v${version}`);
  return (
    numbered(released).join() === expected.join() &&
    numbered(defs).join() === expected.join() &&
    verifyMigrationLock(defs, released).ok
  );
};

const def = (logical: string, version: number): MigrationDef => ({
  logical,
  version,
  group: "additive",
  statements: [`CREATE TABLE t${logical} (x TEXT)`, schemaVersionStatement(version)],
});
const released = (d: MigrationDef): LockEntry => ({
  logical: d.logical,
  version: d.version,
  statements: d.statements.length,
  fingerprint: fingerprintStatements(d.statements),
});

describe("миграции среза S1", () => {
  it("выпущенные миграции — перечень среза по порядку, невыпущенного хвоста нет", () => {
    expect(matchesSlice(MIGRATION_DEFS, lock)).toBe(true);
  });

  it("не слитыми помечен только конец перечня", () => {
    expect(SLICE.slice(SLICE.length - NOT_MERGED.length).map(([logical]) => logical)).toEqual(NOT_MERGED);
  });

  it("лишняя, недостающая, переставленная или невыпущенная миграция краснит проверку", () => {
    const next = def("0999", (MIGRATION_DEFS.at(-1) as MigrationDef).version + 1);
    expect(matchesSlice([...MIGRATION_DEFS, next], [...lock, released(next)])).toBe(false);
    expect(matchesSlice([...MIGRATION_DEFS, next], lock)).toBe(false);
    expect(matchesSlice(MIGRATION_DEFS.slice(0, -1), lock.slice(0, -1))).toBe(false);
    expect(matchesSlice(MIGRATION_DEFS.filter((d) => d.logical !== "0010"), lock.filter((e) => e.logical !== "0010"))).toBe(false);
    const swap = <T extends { logical: string }>(list: readonly T[]): T[] =>
      list.map((m) => (m.logical === "0341" ? { ...m, logical: "0406" } : m.logical === "0406" ? { ...m, logical: "0341" } : m));
    expect(matchesSlice(swap(MIGRATION_DEFS), swap(lock))).toBe(false);
    const changed = MIGRATION_DEFS.map((d, i) => (i === 0 ? { ...d, statements: [...d.statements, "SELECT 1"] } : d));
    expect(matchesSlice(changed, lock)).toBe(false);
  });

  it("порядок слияния: после одиннадцатой идёт 0325; 0407 вперёд неё краснит проверку", () => {
    // Основа — только первые одиннадцать: случай не зависит от того, что уже слито.
    const base = MIGRATION_DEFS.filter((d) => d.version <= 11);
    const baseLock = lock.filter((e) => e.version <= 11);
    const early = def("0407", 12);
    expect(matchesSlice([...base, early], [...baseLock, released(early)], ["0325"])).toBe(false);
    const due = def("0325", 12);
    expect(matchesSlice([...base, due], [...baseLock, released(due)], ["0407", "0342", "0408", "0409", "0343", "0344", "0345", "0410", "0411", "0412", "0413", "0414", "0415", "0416", "0417", "0418", "0419"])).toBe(true);
  });

  if (NOT_MERGED.length > 0) it.todo(`перед установкой слить и выпустить: ${NOT_MERGED.join(", ")}`);
});
