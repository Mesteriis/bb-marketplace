import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork, type Tx } from "../storage/unit-of-work.ts";
import { readComponent, registerComponent, type ComponentInput, type Write } from "./component.ts";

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
const rows = (table: string) => st.port.all(`SELECT * FROM ${table} ORDER BY rowid`);
const events = () => st.port.all<{ action: string }>("SELECT action FROM event ORDER BY origin_seq").map((e) => e.action);

const HASH = "a".repeat(64);
const BASE = "1".repeat(40);
const component: ComponentInput = {
  id: "donor-a", sourceUrl: "https://example.test/donor-a.git", subdir: "plugins/a", baselineCommit: BASE,
  license: { spdx: "MIT", fileHash: HASH }, importedPaths: ["lib/scheduler.ts"], variant: "mechanism", localPatchesRef: "patches/donor-a.md",
};
const write: Write = { at: 100, actor: { kind: "identity", id: "owner-1" }, journal: { id: "ev-1", originNodeId: "node-1", correlationId: "cmd-1" } };
const inCommand: Write = { ...write, journal: "command" };

describe("P8-05: регистрация компонента", () => {
  it("пишет все поля формата реестра и одно событие", () => {
    expect(run((tx) => registerComponent(tx, component, write))).toEqual({
      ok: true, value: { variant: "mechanism", ref: { type: "upstream_component", id: "donor-a", rev: 1 } },
    });
    expect(rows("upstream_component")).toEqual([{
      id: "donor-a", source_url: "https://example.test/donor-a.git", subdir: "plugins/a", baseline_commit: BASE,
      license_spdx: "MIT", license_file_hash: HASH, imported_paths_json: '["lib/scheduler.ts"]', variant: "mechanism",
      local_patches_ref: "patches/donor-a.md", rev: 1, created_at: 100, updated_at: 100, created_by: "owner-1",
    }]);
    expect(events()).toEqual(["upstream.component.register"]);
    expect(run((tx) => readComponent(tx, "donor-a"))).toEqual(component);
  });

  it("внутри команды событие пишет execute, а не функция", () => {
    expect(run((tx) => registerComponent(tx, component, inCommand)).ok).toBe(true);
    expect(rows("upstream_component")).toHaveLength(1);
    expect(events()).toEqual([]);
  });

  it("нет компонента — null", () => {
    expect(run((tx) => readComponent(tx, "donor-z"))).toBeNull();
  });

  // Проверка (4) карточки: донор без файла лицензии → variant=clean_room, перенос кода отклонён.
  it("донор без файла лицензии записывается как clean_room", () => {
    const bare = { ...component, license: null, importedPaths: [] };
    expect(run((tx) => registerComponent(tx, bare, write))).toMatchObject({ ok: true, value: { variant: "clean_room" } });
    expect(rows("upstream_component")).toMatchObject([{ variant: "clean_room", license_spdx: null, license_file_hash: null }]);
  });

  it.each([
    ["нет файла лицензии", null],
    ["UNLICENSED", { spdx: "UNLICENSED", fileHash: HASH }],
    ["PolyForm", { spdx: "PolyForm-Internal-Use-1.0.0", fileHash: HASH }],
  ])("перенос кода отклонён: %s", (_name, license) => {
    const result = run((tx) => registerComponent(tx, { ...component, license }, write));
    expect(result).toEqual({ ok: false, error: { code: "upstream_license_required", field: "importedPaths" } });
    expect(rows("upstream_component")).toEqual([]);
    expect(events()).toEqual([]);
  });

  it("clean_room не имеет перенесённых путей даже при лицензии", () => {
    expect(run((tx) => registerComponent(tx, { ...component, variant: "clean_room" }, write))).toEqual({
      ok: false, error: { code: "upstream_invalid", field: "importedPaths" },
    });
  });

  it.each(["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "0BSD"])("лицензия %s допускает перенос", (spdx) => {
    expect(run((tx) => registerComponent(tx, { ...component, license: { spdx, fileHash: HASH } }, write)).ok).toBe(true);
  });

  const USERINFO = "https://" + ["user", "pw"].join(":") + "@example.test/r.git";
  it.each([
    ["id", ""],
    ["sourceUrl", "ext::sh -c id"],
    ["sourceUrl", "http://example.test/r.git"],
    ["sourceUrl", "git@example.test:r.git"],
    ["sourceUrl", "--upload-pack=id"],
    ["sourceUrl", USERINFO],
    ["sourceUrl", "https://example.test/a\u0001.git"],
    ["sourceUrl", "/srv/a\u007f"],
    ["subdir", "../x"],
    ["subdir", "/abs"],
    ["subdir", ":(top)x"],
    ["baselineCommit", "abc123"],
    ["baselineCommit", "HEAD"],
    ["importedPaths", ["lib/../../x"]],
    ["importedPaths", [""]],
    ["variant", "copy"],
    ["license", { spdx: "MIT", fileHash: "zz" }],
    ["localPatchesRef", "../patches"],
  ])("недопустимое поле %s = %j — отказ без записи", (field, value) => {
    const bad = { ...component, [field]: value } as ComponentInput;
    expect(run((tx) => registerComponent(tx, bad, write))).toEqual({ ok: false, error: { code: "upstream_invalid", field } });
    expect(rows("upstream_component")).toEqual([]);
    expect(events()).toEqual([]);
  });

  it.each(["file:///srv/mirror/a.git", "/srv/mirror/a.git"])("локальная копия донора %s допустима", (sourceUrl) => {
    expect(run((tx) => registerComponent(tx, { ...component, sourceUrl }, write)).ok).toBe(true);
  });

  it("повторная регистрация — отказ, прежняя запись не меняется", () => {
    run((tx) => registerComponent(tx, component, write));
    const second = { ...write, journal: { id: "ev-2", originNodeId: "node-1", correlationId: "cmd-2" } };
    expect(run((tx) => registerComponent(tx, { ...component, baselineCommit: "2".repeat(40) }, second))).toEqual({
      ok: false, error: { code: "upstream_component_exists" },
    });
    expect(rows("upstream_component")).toMatchObject([{ baseline_commit: BASE }]);
    expect(events()).toEqual(["upstream.component.register"]);
  });
});
