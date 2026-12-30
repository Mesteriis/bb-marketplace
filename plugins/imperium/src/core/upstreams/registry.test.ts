import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork, type Tx } from "../storage/unit-of-work.ts";
import type { ComponentInput, Write } from "./component.ts";
import { createUpstreamRegistry, parseRegistry, type SourceSnapshot, type UpstreamSource } from "./registry.ts";

let st: TestStorage;
beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
});
afterEach(() => st.close());

function run<T>(body: (tx: Tx) => T): T {
  const result = createUnitOfWork(st.port, () => null).run(body);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}
const events = () => st.port.all("SELECT id, action FROM event ORDER BY origin_seq");
const ids = () => st.port.all<{ id: string; variant: string }>("SELECT id, variant FROM upstream_component ORDER BY rowid").map((r) => `${r.id}:${r.variant}`);
const write: Write = { at: 400, actor: { kind: "automation", id: "boot" }, journal: { id: "boot-1", originNodeId: "node-1", correlationId: "boot" } };

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id, sourceUrl: "https://example.test/a.git", subdir: ".", baselineCommit: "1".repeat(40),
  license: { spdx: "MIT", fileHash: "a".repeat(64) }, importedPaths: [] as string[], variant: "mechanism" as const,
  localPatchesRef: null, internalDependencies: [] as string[], patchsets: [] as string[], ...extra,
});

function countingSource() {
  const calls: ComponentInput[] = [];
  const source: UpstreamSource = {
    snapshot: async (component): Promise<SourceSnapshot> => {
      calls.push(component);
      return { componentId: component.id, commits: [], licenseHash: null };
    },
  };
  return { calls, source };
}

describe("P8-05 (1): старт не обращается к сети доноров", () => {
  it("создание реестра и загрузка записей не зовут источник; зовёт только проверка", async () => {
    const { calls, source } = countingSource();
    const registry = createUpstreamRegistry(source);
    expect(calls).toHaveLength(0);
    expect(run((tx) => registry.load(tx, [entry("donor-a"), entry("donor-b")], write))).toEqual({
      ok: true,
      value: { registered: [{ type: "upstream_component", id: "donor-a", rev: 1 }, { type: "upstream_component", id: "donor-b", rev: 1 }] },
    });
    expect(calls).toHaveLength(0);
    expect(await registry.snapshot(st.port, "donor-b")).toEqual({ ok: true, value: { componentId: "donor-b", commits: [], licenseHash: null } });
    expect(calls).toMatchObject([{ id: "donor-b", sourceUrl: "https://example.test/a.git" }]);
  });

  it("неизвестный компонент — отказ, источник не зовут", async () => {
    const { calls, source } = countingSource();
    expect(await createUpstreamRegistry(source).snapshot(st.port, "donor-z")).toEqual({ ok: false, error: { code: "upstream_component_not_found" } });
    expect(calls).toHaveLength(0);
  });
});

describe("P8-05: загрузка реестра", () => {
  it("по событию на компонент; повторная загрузка ничего не пишет и прежнее не меняет", () => {
    const registry = createUpstreamRegistry(countingSource().source);
    run((tx) => registry.load(tx, [entry("donor-a"), entry("donor-b")], write));
    expect(events()).toEqual([{ id: "boot-1:donor-a", action: "upstream.component.register" }, { id: "boot-1:donor-b", action: "upstream.component.register" }]);
    expect(run((tx) => registry.load(tx, [entry("donor-a", { baselineCommit: "2".repeat(40) }), entry("donor-b")], write))).toEqual({
      ok: true, value: { registered: [] },
    });
    expect(events()).toHaveLength(2);
    expect(st.port.all("SELECT baseline_commit FROM upstream_component WHERE id='donor-a'")).toEqual([{ baseline_commit: "1".repeat(40) }]);
  });

  it("одна негодная запись — не пишется ничего", () => {
    const registry = createUpstreamRegistry(countingSource().source);
    const bad = entry("donor-b", { license: null, importedPaths: ["a.ts"] });
    expect(run((tx) => registry.load(tx, [entry("donor-a"), bad], write))).toEqual({
      ok: false, error: { code: "upstream_license_required", field: "importedPaths" },
    });
    expect(ids()).toEqual([]);
    expect(events()).toEqual([]);
  });
});

describe("P8-05: формат реестра", () => {
  const file = (components: unknown[]) => ({ schemaVersion: 1, components });

  it("разбирает все поля", () => {
    const full = entry("donor-a", { internalDependencies: ["donor-b"], patchsets: ["patches/a.md"], importedPaths: ["lib/a.ts"] });
    expect(parseRegistry(file([full]))).toEqual({ ok: true, value: [full] });
  });

  it.each([
    ["другая версия", { schemaVersion: 2, components: [] }],
    ["лишнее поле", file([entry("donor-a", { token: "x" })])],
    ["нет поля", file([{ ...entry("donor-a"), patchsets: undefined }])],
    ["повтор id", file([entry("donor-a"), entry("donor-a")])],
    ["не объект", null],
  ])("отклоняет: %s", (_name, data) => {
    expect(parseRegistry(data)).toEqual({ ok: false, error: { code: "upstream_invalid", field: "registry" } });
  });
});
