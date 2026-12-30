// P4-14: чтение состава и настройки пуска для шапки (`view.team`). Ожидания — литералы; настоящая база в памяти.
import { afterEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import { readTeam } from "./team-read.ts";

const kits: Kit[] = [];
afterEach(() => {
  for (const kit of kits.splice(0)) kit.close();
});

function base(values: Readonly<Record<string, string>> = {}) {
  const kit = createOpsKit();
  kits.push(kit);
  for (const [key, value] of Object.entries(values)) {
    kit.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key, value]);
  }
  return kit.st.port;
}

const EMPTY_LAUNCH = { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: ["claude-code", "codex"] };

describe("view.team", () => {
  it("настроек нет: пределы 5 и 3, занято неизвестно (не ноль)", () => {
    expect(readTeam(base(), {})).toEqual({
      ok: true,
      value: {
        executors: { limit: 5, live: null }, reviewers: { limit: 3, live: null }, launch: EMPTY_LAUNCH, invalid: [],
        providers: [{ providerId: "claude-code", allowed: true }, { providerId: "codex", allowed: true }],
      },
    });
  });
  it("сохранённое читается как есть", () => {
    const reader = base({
      "team.max_executors": "3", "team.max_reviewers": "2", "launch.permission_mode": "full",
      "launch.allowed_projects": '["bbp1"]', "launch.attested_providers": '["claude-code"]',
    });
    expect(readTeam(reader, {})).toEqual({
      ok: true,
      value: {
        executors: { limit: 3, live: null }, reviewers: { limit: 2, live: null },
        launch: { permissionMode: "full", allowedProjects: ["bbp1"], attestedProviders: ["claude-code"] }, invalid: [],
        providers: [{ providerId: "claude-code", allowed: true }, { providerId: "codex", allowed: false }],
      },
    });
  });
  it("негодное названо негодным, а чужой режим отдан не длиннее 200 знаков", () => {
    const read = readTeam(base({ "team.max_executors": "99", "launch.permission_mode": "б".repeat(500) }), {});
    if (!read.ok) throw new Error(read.code);
    expect(read.value.executors).toEqual({ limit: null, live: null });
    expect(read.value.launch.permissionMode).toBe("б".repeat(200));
    expect(read.value.invalid).toEqual(["executors", "permissionMode"]);
  });
  it.each([[null], [undefined], [[]], [{ projectId: "p1" }], ["x"]])("вход %j — негодный", (input) => {
    expect(readTeam(base(), input)).toEqual({ ok: false, code: "invalid_input" });
  });
  it("занято берётся у источника; источник, отдавший не число занятых, — «неизвестно»", () => {
    const read = (value: unknown) => {
      const result = readTeam(base(), {}, { live: (role) => (role === "executors" ? (value as number) : 0) });
      if (!result.ok) throw new Error(result.code);
      return [result.value.executors.live, result.value.reviewers.live];
    };
    expect(read(2)).toEqual([2, 0]);
    for (const bad of [-1, 1.5, Number.NaN, null, "2", undefined]) expect(read(bad)).toEqual([null, 0]);
  });
});
