// P3B-15: чтения пределов состава и настройки пуска (карточка; D820, D870). Негодное сохранённое значение умолчанием не
// подменяется: предел отказывает, режим отдаётся как есть, списки читаются пустыми; панель видит его как негодное.
import { afterEach, describe, expect, it } from "vitest";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import {
  executorLimit, launchAllowedProjects, launchAttestedProviders, launchPermissionMode, readTeamLimits, reviewerLimit,
} from "./team-limits.ts";

const kits: Kit[] = [];
afterEach(() => {
  for (const kit of kits.splice(0)) kit.close();
});

function base(values: Readonly<Record<string, string>> = {}, stored: "?" | "CAST(? AS BLOB)" = "?") {
  const kit = createOpsKit();
  kits.push(kit);
  for (const [key, value] of Object.entries(values)) {
    kit.st.port.run(`INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ${stored}, 1, 1, 'seed')`, [key, value]);
  }
  return kit;
}

const refusal = (limit: string) => expect.objectContaining({ body: expect.objectContaining({ code: "team_limits_invalid", params: { limit } }) });

describe("пределы состава", () => {
  it("ключей нет — пять исполнителей и три проверяющих", () => {
    const kit = base();
    expect([kit.uow.read(executorLimit), kit.uow.read(reviewerLimit)]).toEqual([5, 3]);
  });

  it("заданное владельцем умолчанием не подменяется", () => {
    const kit = base({ "team.max_executors": "1" });
    expect([kit.uow.read(executorLimit), kit.uow.read(reviewerLimit)]).toEqual([1, 3]);
  });

  it.each(["1", "2", "8"])("сохранённое %j читается числом", (value) => {
    const kit = base({ "team.max_executors": value, "team.max_reviewers": value });
    expect([kit.uow.read(executorLimit), kit.uow.read(reviewerLimit)]).toEqual([Number(value), Number(value)]);
  });

  it.each(["0", "9", "x", "1.5", "", " 2", "02", "-1"])("порченое %j — отказ, а не 1 (D870)", (value) => {
    const kit = base({ "team.max_executors": value, "team.max_reviewers": value });
    expect(() => kit.uow.read(executorLimit)).toThrow(refusal("executors"));
    expect(() => kit.uow.read(reviewerLimit)).toThrow(refusal("reviewers"));
  });
});

describe("настройка пуска", () => {
  it("ключей и привязок нет — наименьший режим, проектов нет, подтверждены оба канала (D1181)", () => {
    const kit = base();
    expect([kit.uow.read(launchPermissionMode), kit.uow.read(launchAllowedProjects), kit.uow.read(launchAttestedProviders)])
      .toEqual(["accept-edits", [], ["claude-code", "codex"]]);
  });

  it("пока список не сохраняли, разрешены все действующие привязки; сохранённый, в том числе пустой, не подменяется", () => {
    const kit = base();
    kit.st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'п', 1, 1, 'seed')");
    for (const [id, bb, state] of [["b1", "bbp2", "active"], ["b2", "bbp1", "active"], ["b3", "bbp3", "unbound"]]) {
      kit.st.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES (?, 'p1', 'n1', ?, ?, 1, 1, 'seed')", [id!, bb!, state!]);
    }
    expect(kit.uow.read(launchAllowedProjects)).toEqual(["bbp1", "bbp2"]);
    kit.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.allowed_projects', '[]', 1, 1, 'seed'), ('launch.attested_providers', '[]', 1, 1, 'seed')");
    expect([kit.uow.read(launchAllowedProjects), kit.uow.read(launchAttestedProviders)]).toEqual([[], []]);
  });

  it.each(["accept-edits", "auto", "full", "bypass", ""])("режим %j отдаётся как сохранён: негодный пуск отклоняет сам", (value) => {
    expect(base({ "launch.permission_mode": value }).uow.read(launchPermissionMode)).toBe(value);
  });

  it("служебные «Идеи» разрешены и при сохранённом списке; порченый список не разрешает ничего", () => {
    const seeded = (list: string) => {
      const kit = base({ "launch.allowed_projects": list, "ideas-project:n1:ideas": "1", "ideas-project:n1:old": "1" });
      kit.st.port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'п', 1, 1, 'seed')");
      for (const [id, bb, state] of [["b1", "ideas", "active"], ["b2", "plain", "active"], ["b3", "old", "unbound"]]) {
        kit.st.port.run("INSERT INTO project_binding (id, project_id, node_id, bb_project_id, state, created_at, updated_at, created_by) VALUES (?, 'p1', 'n1', ?, ?, 1, 1, 'seed')", [id!, bb!, state!]);
      }
      return kit.uow;
    };
    expect(seeded('["other"]').read(launchAllowedProjects)).toEqual(["ideas", "other"]);
    // Владельцу показывается ровно то, что он сохранил.
    expect(seeded('["other"]').read(readTeamLimits).launch.allowedProjects).toEqual(["other"]);
    expect(seeded("x").read(launchAllowedProjects)).toEqual([]);
  });

  it("годный список проектов читается по возрастанию", () => {
    expect(base({ "launch.allowed_projects": '["b","a"]' }).uow.read(launchAllowedProjects)).toEqual(["a", "b"]);
  });

  const many = JSON.stringify(Array.from({ length: 17 }, (_, i) => `p${i}`));
  it.each(["x", "{}", "[1]", '[""]', '"a"', "null", '["a","a"]', many, JSON.stringify(["p".repeat(201)])])(
    "порченый список проектов %j читается пустым", (value) => {
      expect(base({ "launch.allowed_projects": value }).uow.read(launchAllowedProjects)).toEqual([]);
    });

  it("предел в 16 записей по 200 знаков годен", () => {
    const list = Array.from({ length: 16 }, (_, i) => `${String(i).padStart(2, "0")}${"p".repeat(198)}`);
    expect(base({ "launch.allowed_projects": JSON.stringify(list) }).uow.read(launchAllowedProjects)).toEqual(list);
  });

  it("сохранённый перечень только с Claude Code не расширяется", () => {
    expect(base({ "launch.attested_providers": '["claude-code"]' }).uow.read(launchAttestedProviders)).toEqual(["claude-code"]);
  });

  it.each(['["acp-x"]', "x", "{}", '["claude-code","acp-x"]', '["claude-code","claude-code"]', '"claude-code"', "[1]"])(
    "порченый перечень провайдеров %j читается пустым", (value) => {
      expect(base({ "launch.attested_providers": value }).uow.read(launchAttestedProviders)).toEqual([]);
    });
});

// Значение не типа text эта версия не писала: BLOB с теми же байтами годным не читается (ревью T1469).
describe("значение типа BLOB — негодное", () => {
  const blobs = () => base({
    "team.max_executors": "2", "team.max_reviewers": "2", "launch.permission_mode": "full",
    "launch.allowed_projects": '["a"]', "launch.attested_providers": '["claude-code"]',
  }, "CAST(? AS BLOB)");

  it("пределы отказывают, списки пусты, перечень провайдеров уровня не даёт", () => {
    const kit = blobs();
    expect(() => kit.uow.read(executorLimit)).toThrow(refusal("executors"));
    expect(() => kit.uow.read(reviewerLimit)).toThrow(refusal("reviewers"));
    expect([kit.uow.read(launchPermissionMode), kit.uow.read(launchAllowedProjects), kit.uow.read(launchAttestedProviders)])
      .toEqual(["", [], []]);
  });

  it("панель видит все пять как негодные", () => {
    expect(blobs().uow.read(readTeamLimits)).toEqual({
      executors: { limit: null, live: null }, reviewers: { limit: null, live: null },
      launch: { permissionMode: "", allowedProjects: [], attestedProviders: [] },
      invalid: ["executors", "reviewers", "permissionMode", "allowedProjects", "attestedProviders"],
    });
  });
});

describe("чтение для панели", () => {
  it("без потребителей и ключей; чтение не пишет", () => {
    const kit = base();
    const before = kit.st.port.all("SELECT * FROM meta");
    expect(kit.uow.read(readTeamLimits)).toEqual({
      executors: { limit: 5, live: null }, reviewers: { limit: 3, live: null },
      launch: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: ["claude-code", "codex"] },
      invalid: [],
    });
    expect(kit.st.port.all("SELECT * FROM meta")).toEqual(before);
  });

  it("каждое негодное значение названо и не выдаётся за умолчание", () => {
    const kit = base({
      "team.max_executors": "9", "team.max_reviewers": "x", "launch.permission_mode": "bypass",
      "launch.allowed_projects": "x", "launch.attested_providers": '["acp-x"]',
    });
    expect(kit.uow.read(readTeamLimits)).toEqual({
      executors: { limit: null, live: null }, reviewers: { limit: null, live: null },
      launch: { permissionMode: "bypass", allowedProjects: [], attestedProviders: [] },
      invalid: ["executors", "reviewers", "permissionMode", "allowedProjects", "attestedProviders"],
    });
  });

  it("одно порченое значение не скрывает остальные", () => {
    const kit = base({ "team.max_executors": "3", "team.max_reviewers": "0", "launch.attested_providers": '["claude-code"]' });
    expect(kit.uow.read(readTeamLimits)).toMatchObject({
      executors: { limit: 3 }, reviewers: { limit: null }, launch: { attestedProviders: ["claude-code"] }, invalid: ["reviewers"],
    });
  });
});
