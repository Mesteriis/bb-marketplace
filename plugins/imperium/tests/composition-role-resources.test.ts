import { emptyUsage } from "../src/core/domain/thread-usage.ts";
import { readRoleVersion, writeAttemptRoleVersion } from "../src/core/storage/role-versions.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { seedLive } from "./support/live-store.ts";
import { roleDetails } from "../src/core/application/view/roster-roles.ts";
import { afterEach, expect, it } from "vitest";
import { host, settle, sql, start } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { HOST_OPTIONS, REAL } from "./support/installed-world.ts";

const started: { unload(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of started.splice(0)) await one.unload();
  disposeStorageHosts();
});

async function world(extraCatalog = false) {
  let available = true;
  let serverPresent = true;
  const calls: unknown[] = [];
  const addedSkills: { name: string; scope: string; pluginId: null }[] = [];
  const { h } = await start(host(undefined, { ...HOST_OPTIONS, areas: {
    ...HOST_OPTIONS.areas,
    ...(extraCatalog ? { projects: { list: async () => [{ id: "personal", kind: "personal" }] } } : {}),
    plugins: {
      ...(extraCatalog ? { list: async () => ({ plugins: [
        { id: "sql", name: "SQL", enabled: true, capabilities: [
          { kind: "agent-tool", id: "sql_query" }, { kind: "skill", id: "sql-skill" },
        ] },
        { id: "disabled", name: "Отключённый", enabled: false, capabilities: [{ kind: "agent-tool", id: "disabled_tool" }] },
        { id: "imperium", name: "Империум", enabled: true, capabilities: [
          { kind: "agent-tool", id: "imperium_result_report" }, { kind: "agent-tool", id: "imperium_code_graph" },
        ] },
      ] }) } : {}),
      callRpc: async ({ pluginId, method, input }: { pluginId: string; method: string; input: unknown }) => {
        calls.push({ pluginId, method, input });
        if (!available) throw new Error("T5_PRIVATE");
        return {
          plugins: [
            { id: "docs", status: "active", approval: "approved", description: "T5_PRIVATE" },
            { id: "search", status: "active", approval: "approved" },
          ],
          mcpServers: [
            { pluginId: "docs", serverId: "local", status: "ready", approved: 1, enabled: true, configJson: "T5_PRIVATE" },
            ...(serverPresent ? [{ pluginId: "search", serverId: "local", status: "idle", approved: 1, enabled: true }] : []),
            { pluginId: "search", serverId: "other", status: "needs-approval", approved: 0, enabled: true, lastError: "T5_PRIVATE" },
          ],
        };
      },
    },
    skills: {
      list: async ({ projectId, environmentId }: { projectId: string; environmentId: null }) => {
        calls.push({ projectId, environmentId });
        return { skills: [
          { name: "записки", scope: "bb-user", pluginId: null, filePath: "T5_PRIVATE" },
          { name: "записки", scope: "provider-project", pluginId: null, description: "T5_PRIVATE" },
          { name: "недопустимый\nнавык", scope: "bb-project", pluginId: null },
          { name: "граф", scope: "plugin", pluginId: "docs" },
          ...addedSkills,
        ] };
      },
    },
  } }), REAL);
  started.push(h);
  await settle();
  let commands = 0;
  const command = (name: string, payload: object) => h.callRpc(name, {
    command_id: `01930000-0000-7000-8000-${String(++commands).padStart(12, "0")}`, scope: {}, payload, correlation_id: "c",
  });
  const made = await command("role.create", { name: "Исследователь", department: "mechanicus", permissions: ["task.view"] });
  expect(made.status).toBe("ok");
  const roleId = made.entity_refs[0].id as string;
  return { h, calls, roleId, command, addedSkills, removeServer: () => { serverPresent = false; }, disable: () => { available = false; } };
}

it("читает ресурсы проекта и сохраняет по роли только выбранные имена и пары", async () => {
  const { h, calls, roleId, command, disable } = await world();
  const read = (projectId?: string) => h.callRpc("view.role_resources", { roleId, ...(projectId ? { projectId } : {}) });
  const pair = { plugin_id: "search", server_id: "local" };
  const expected = { skills: [], servers: [] };
  const save = (skills: string[], servers: object[], seen: object) => command("role.resources.set", { role_id: roleId, skills, servers, expected: seen });

  expect(await read("bbp1")).toEqual({ ok: true, value: {
    roleId, selected: { skills: [], servers: [] }, serversAvailable: true,
    skills: [{ name: "записки", scope: "provider-project", pluginId: null }, { name: "граф", scope: "plugin", pluginId: "docs" }],
    servers: [
      { pluginId: "docs", serverId: "local", state: "ready", selectable: true },
      { pluginId: "search", serverId: "local", state: "idle", selectable: true },
      { pluginId: "search", serverId: "other", state: "needs-approval", selectable: false },
    ],
  } });
  expect(calls).toHaveLength(2);
  expect(calls).toContainEqual({ pluginId: "agent-plugins", method: "snapshot", input: null });
  expect(calls).toContainEqual({ projectId: "bbp1", environmentId: null });

  expect(await save([], [{ plugin_id: "search", server_id: "other" }], expected)).toMatchObject({
    status: "rejected", error: { code: "server_not_approved", params: { plugin_id: "search", server_id: "other" } },
  });
  expect(await save(["записки"], [pair], expected)).toMatchObject({ status: "ok" });
  expect(await save([], [], expected)).toMatchObject({ status: "rejected", error: { code: "settings_changed" } });

  disable();
  calls.length = 0;
  expect(await read()).toEqual({ ok: true, value: {
    roleId, selected: { skills: ["записки"], servers: [{ pluginId: "search", serverId: "local" }] },
    skills: [], servers: [], serversAvailable: false,
  } });
  expect(calls).toEqual([{ pluginId: "agent-plugins", method: "snapshot", input: null }]);
  expect(await save(["граф"], [pair], { skills: ["записки"], servers: [pair] })).toMatchObject({ status: "ok" });
  const rows = sql(h).all<{ value: string }>("SELECT value FROM meta WHERE key=?", ["role-resources:" + roleId]);
  expect(rows.map((row) => JSON.parse(row.value))).toEqual([{ skills: ["граф"], servers: [{ pluginId: "search", serverId: "local" }] }]);
  expect(JSON.stringify(sql(h).all("SELECT * FROM event"))).not.toContain("T5_PRIVATE");
  expect(await save([], [], { skills: ["граф"], servers: [pair] })).toMatchObject({ status: "ok" });
  expect(await read()).toMatchObject({ ok: true, value: { selected: { skills: [], servers: [] } } });
});

it("сохраняет роль одной версией, проверяет второе окно и версионирует старую команду", async () => {
  const { h, roleId, command } = await world();
  const selected = { skills: ["sql"], servers: [] };
  sql(h).run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')",
    ["role-resources:" + roleId, JSON.stringify(selected)]);
  const read = () => h.callRpc("view.role_resources", { roleId, versions: true });
  const save = (expectedVersion: number, duties = "Проверь крайние сроки") =>
    command("role.save", { roleId, expectedVersion, duties, instructions: "Приведи два примера", selected });

  expect(await read()).toMatchObject({ ok: true, value: {
    currentVersion: { version: 1, name: "Исследователь", department: "mechanicus", permissions: ["task.view"], duties: "", instructions: "", selected },
  } });
  expect(await save(1)).toMatchObject({ status: "ok", new_rev: 2 });
  expect(await save(1, "Другой текст")).toMatchObject({ status: "rejected", error: { code: "settings_changed" } });
  expect(await save(2)).toMatchObject({ status: "ok", new_rev: 2 });
  expect(await command("role.resources.set", { role_id: roleId, skills: [], servers: [], expected: selected }))
    .toMatchObject({ status: "ok", new_rev: 3 });
  expect(await read()).toMatchObject({ ok: true, value: { selected: { skills: [], servers: [] }, versions: [
    { version: 3, duties: "Проверь крайние сроки", instructions: "Приведи два примера", selected: { skills: [], servers: [] } },
    { version: 2, duties: "Проверь крайние сроки", instructions: "Приведи два примера", selected: { skills: ["sql"], servers: [] } },
    { version: 1, duties: "", instructions: "", selected: { skills: ["sql"], servers: [] } },
  ] } });
  expect(JSON.stringify(sql(h).all("SELECT payload_json FROM event WHERE action IN ('role.save', 'role.resources.set')"))).not.toContain("Проверь крайние сроки");
});

it("пропускает недоступный сервер в копии и не меняет исходную роль", async () => {
  const { h, roleId, command, disable } = await world();
  const selected = { skills: ["sql"], servers: [{ plugin_id: "docs", server_id: "local" }] };
  expect(await command("role.save", { roleId, expectedVersion: 1, duties: "Проверь сроки", instructions: "", selected }))
    .toMatchObject({ status: "ok", new_rev: 2 });
  disable();
  const first = await command("role.copy", { roleId, expectedVersion: 2 });
  const second = await command("role.copy", { roleId, expectedVersion: 2 });
  expect(first).toMatchObject({ status: "ok", new_rev: 1 });
  expect(second).toMatchObject({ status: "ok", new_rev: 1 });
  const copyId = first.entity_refs[0].id as string;
  expect(copyId).not.toBe(roleId);
  expect(await h.callRpc("view.role_resources", { roleId: copyId, versions: true })).toMatchObject({ ok: true, value: {
    currentVersion: { version: 1, name: "Исследователь — копия", duties: "Проверь сроки", permissions: ["task.view"],
      selected: { skills: ["sql"], servers: [] }, copiedFrom: { roleId, version: 2, skippedServers: [{ pluginId: "docs", serverId: "local" }] } },
  } });
  expect(await h.callRpc("view.role_resources", { roleId: second.entity_refs[0].id, versions: true }))
    .toMatchObject({ ok: true, value: { currentVersion: { version: 1, name: "Исследователь — копия 2" } } });
  expect(await command("role.save", { roleId: copyId, expectedVersion: 1, duties: "Другая работа", instructions: "", selected: { skills: [], servers: [] } }))
    .toMatchObject({ status: "ok", new_rev: 2 });
  expect(await h.callRpc("view.role_resources", { roleId, versions: true })).toMatchObject({ ok: true, value: {
    currentVersion: { version: 2, duties: "Проверь сроки", permissions: ["task.view"], selected: { skills: ["sql"], servers: [{ pluginId: "docs", serverId: "local" }] } },
  } });
});

it("строгий режим и встроенные инструменты версионируются, копируются и проверяются по закрытому списку", async () => {
  const { h, roleId, command } = await world();
  const save = (expectedVersion: number, builtins: string[]) => command("role.save", {
    roleId, expectedVersion, duties: "", instructions: "", selected: { skills: ["не-установлен"], servers: [] }, strict: true, builtins,
  });
  expect(await save(1, ["Anything"])).toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
  expect(await save(1, ["Read", "Glob"])).toMatchObject({ status: "ok", new_rev: 2 });
  const copy = await command("role.copy", { roleId, expectedVersion: 2 });
  expect(copy).toMatchObject({ status: "ok", new_rev: 1 });
  const read = (id: string) => h.callRpc("view.role_resources", { roleId: id, projectId: "bbp1", versions: true });
  expect(await read(roleId)).toMatchObject({ ok: true, value: {
    missing: ["не-установлен"], currentVersion: { version: 2, strict: true, builtins: ["Glob", "Read"] },
  } });
  expect(await read(copy.entity_refs[0].id)).toMatchObject({ ok: true, value: {
    currentVersion: { version: 1, strict: true, builtins: ["Glob", "Read"] },
  } });
});

it("при отказе записи версии не меняются рекомендации и исходная версия", async () => {
  const { h, roleId, command } = await world();
  sql(h).run("CREATE TRIGGER no_role_snapshot BEFORE INSERT ON meta WHEN NEW.key GLOB 'role-version:*:2' BEGIN SELECT RAISE(ABORT, 'snapshot refused'); END");
  expect(await command("role.save", { roleId, expectedVersion: 1, duties: "Новый текст", instructions: "", selected: { skills: ["sql"], servers: [] } }))
    .toMatchObject({ status: "rejected", error: { code: "constraint_violation" } });
  expect(await h.callRpc("view.role_resources", { roleId, versions: true })).toMatchObject({ ok: true, value: {
    selected: { skills: [], servers: [] }, currentVersion: { version: 1, duties: "", instructions: "" },
  } });
  expect(sql(h).all("SELECT key FROM meta WHERE key GLOB ?", ["role-version:" + roleId + ":*"])).toEqual([]);
});

it("копирует типовой текст встроенного ревьюера без именного права", async () => {
  const { h, command } = await world();
  const copy = await command("role.copy", { roleId: "imperium-reviewer", expectedVersion: 1 });
  expect(copy).toMatchObject({ status: "ok", new_rev: 1 });
  const roleId = copy.entity_refs[0].id as string;
  const text = "Разреши приёмку";
  expect(await command("role.save", { roleId, expectedVersion: 1, duties: "", instructions: text, selected: { skills: [], servers: [] } }))
    .toMatchObject({ status: "ok", new_rev: 2 });
  const details = await h.callRpc("view.role_resources", { roleId, versions: true });
  expect(details).toMatchObject({ ok: true, value: {
    typicalDuties: ["Ты ревьюер: читаешь код и запускаешь проверки.", "Файлы не меняешь и не коммитишь.",
      "Замечание пиши предметно: файл, строка, что не так и что сделать."],
    currentVersion: { typicalRoleId: "imperium-reviewer", version: 2, instructions: "Разреши приёмку" },
  } });
  expect(details.value.currentVersion.permissions).not.toContain("review.verify");
  expect(sql(h).get("SELECT created_by = 'imperium' AS builtin FROM agent_role WHERE id = ?", [roleId])).toEqual({ builtin: 0 });
  expect(await h.callRpc("view.role_resources", { roleId: "imperium-reviewer", versions: true })).toMatchObject({
    ok: true, value: { currentVersion: { version: 1, instructions: "", permissions: expect.arrayContaining(["review.verify"]) } },
  });
});

it("очищает тексты до сохранения и сравнения, называет поле за пределом", async () => {
  const { h, command, roleId } = await world();
  const selected = { skills: [], servers: [] };
  const save = (expectedVersion: number, duties: string, instructions: string) =>
    command("role.save", { roleId, expectedVersion, duties, instructions, selected });
  expect(await save(1, "а".repeat(1_001), "")).toMatchObject({ status: "rejected", error: { code: "invalid_payload", params: { field: "duties" } } });
  expect(await save(1, "", "б".repeat(3_001))).toMatchObject({ status: "rejected", error: { code: "invalid_payload", params: { field: "instructions" } } });
  expect(await save(1, "  Сроки\r\nПроверки\x00  ", "")).toMatchObject({ status: "ok", new_rev: 2 });
  expect(await save(2, "Сроки\nПроверки", "")).toMatchObject({ status: "ok", new_rev: 2 });
  expect(await h.callRpc("view.role_resources", { roleId, versions: true })).toMatchObject({ ok: true, value: {
    versions: [{ version: 2, duties: "Сроки\nПроверки", instructions: "" }, { version: 1, duties: "", instructions: "" }],
  } });
});


it("очищает названия рекомендаций и список пропуска в исторических снимках", async () => {
  const { h, roleId, command, disable } = await world();
  const selected = { skills: ["test-secret"], servers: [{ plugin_id: "docs", server_id: "local" }] };
  expect(await command("role.save", { roleId, expectedVersion: 1, duties: "", instructions: "", selected }))
    .toMatchObject({ status: "ok", new_rev: 2 });
  const clean = (text: string) => text.replace(/test-secret|docs|local/g, "скрыто");
  expect(roleDetails(sql(h), roleId, clean)?.currentVersion?.selected).toEqual({
    skills: ["скрыто"], servers: [{ pluginId: "скрыто", serverId: "скрыто" }],
  });
  disable();
  const copy = await command("role.copy", { roleId, expectedVersion: 2 });
  expect(copy).toMatchObject({ status: "ok" });
  expect(roleDetails(sql(h), copy.entity_refs[0].id, clean)?.versions[0]?.copiedFrom?.skippedServers).toEqual([
    { pluginId: "скрыто", serverId: "скрыто" },
  ]);
});

it("показывает полный набор и размер первого хода последней карточки именно этой роли", async () => {
  const { h, roleId } = await world();
  const port = sql(h);
  for (const [run, role, time] of [["old", roleId, 10], ["last", roleId, 20], ["other", "imperium-analyst", 30]] as const) {
    const { at } = seedLive(port, run);
    const pin = readRoleVersion(port, role)!;
    expect(createUnitOfWork(port, () => null).run(tx => writeAttemptRoleVersion(tx, at.attemptId, {
      roleId: role, version: 1, roleHash: pin.hash, briefHash: "fixture", profileRevisionId: "rev-1",
    }, { at: time, by: "seed" })).ok).toBe(true);
    port.run("UPDATE execution_attempt SET created_at=? WHERE id=?", [time, at.attemptId]);
  }
  port.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,20,20,'seed')",
    ["attempt-toolset:last-attempt", '{"state":"full","missing":[],"reason":"toolset_workspace_unavailable"}']);
  const snapshot = { ...emptyUsage("thread-last"), turns: [
    { seq: 1, at: 21, turn: "first", counts: { input: 100, cacheWrite: 1000, cacheRead: 11_245, output: 9, total: 12_354 } },
    { seq: 2, at: 22, turn: "second", counts: { input: 200, cacheWrite: 0, cacheRead: 0, output: 15, total: 215 } },
  ] };
  port.run(`INSERT INTO context_measure (id,attempt_id,usage_json,at,created_at,updated_at,created_by)
    VALUES ('usage:v1:last-attempt','last-attempt',?,20,20,20,'seed')`,
  [JSON.stringify({ v: 1, snapshot, unavailable: false, promptBytes: null, round: 1 })]);
  const result = await h.callRpc("view.role_resources", { roleId, versions: true });
  expect(result).toMatchObject({ ok: true, value: {
    startupTokens: 12_345, latestToolset: { state: "full", missing: [], reason: "toolset_workspace_unavailable" },
  } });
  port.run("UPDATE meta SET key='attempt-toolset:old-attempt' WHERE key='attempt-toolset:last-attempt'");
  port.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('attempt-toolset:last-attempt',?,25,25,'seed')",
    ['{"state":"selected","missing":["fixture-skill"]}']);
  expect(await h.callRpc("view.role_resources", { roleId, versions: true })).toMatchObject({ ok: true, value: {
    startupTokens: 12_345, latestToolset: { state: "selected", missing: ["fixture-skill"] }, previousToolsetReason: "toolset_workspace_unavailable",
  } });
  port.run("DELETE FROM meta WHERE key='attempt-toolset:last-attempt'");
  expect(await h.callRpc("view.role_resources", { roleId, versions: true })).toMatchObject({ ok: true, value: {
    startupTokens: 12_345, previousToolsetReason: "toolset_workspace_unavailable",
  } });
});

it("переносит строгий набор закреплённой версии и сохраняет роль при удалении заявки", async () => {
  const { h, command } = await world();
  const port = sql(h);
  const { at } = seedLive(port, "role-transfer");
  const roleId = "imperium-architect";
  const pinned = readRoleVersion(port, roleId)!;
  expect(createUnitOfWork(port, () => null).run(tx => writeAttemptRoleVersion(tx, at.attemptId, {
    roleId, version: 1, roleHash: pinned.hash, briefHash: "fixture", profileRevisionId: "rev-1",
  }, { at: 1, by: "seed" })).ok).toBe(true);
  expect(await command("role.save", {
    roleId, expectedVersion: 1, duties: "", instructions: "", selected: { skills: [], servers: [] }, strict: false, builtins: ["Read"],
  })).toMatchObject({ status: "ok", new_rev: 2 });
  port.run("UPDATE execution_attempt SET execution_state='finished' WHERE id=?", [at.attemptId]);
  port.run("UPDATE pipeline_run SET state='done' WHERE campaign_id='role-transfer'");

  const file = await h.callRpc("export.make", { scope: "request", id: "role-transfer" });
  expect(file).toMatchObject({ ok: true });
  const expectedFields = [
    { path: ["bridge", 0], name: "bridgeTool", value: "imperium_code_graph" },
    { path: ["builtins", 0], name: "builtin", value: "Bash" },
    { path: ["builtins", 1], name: "builtin", value: "Edit" },
    { path: ["builtins", 2], name: "builtin", value: "Glob" },
    { path: ["builtins", 3], name: "builtin", value: "Grep" },
    { path: ["builtins", 4], name: "builtin", value: "Read" },
    { path: ["builtins", 5], name: "builtin", value: "Skill" },
    { path: ["builtins", 6], name: "builtin", value: "Write" },
    { path: [], name: "strict", value: true },
  ];
  const checkRoles = (roles: { id: string; version: number; body: { name: string }[] }[]) => {
    expect(roles.map(({ id, version }) => ({ id, version }))).toEqual([{ id: "imperium-architect", version: 1 }]);
    expect(roles[0]!.body.filter(({ name }) => name === "strict" || name === "builtin" || name === "bridgeTool")).toEqual(expectedFields);
  };
  const document = JSON.parse(file.value.content);
  expect(document.skipped).toEqual([]);
  checkRoles(document.requests[0].roles);

  const preview = await h.callRpc("request.delete.preview", { ids: ["role-transfer"] });
  expect(preview).toMatchObject({ ok: true });
  expect(await h.callRpc("request.delete.apply", { ids: ["role-transfer"], fingerprint: preview.value.fingerprint }))
    .toEqual({ ok: true, value: { deleted: 1 } });
  expect(port.get("SELECT value FROM meta WHERE key='attempt-role:role-transfer-attempt'")).toBeUndefined();
  expect(readRoleVersion(port, roleId, 1)).toMatchObject({ strict: true, builtins: ["Bash", "Edit", "Glob", "Grep", "Read", "Skill", "Write"] });
  expect(readRoleVersion(port, roleId, 2)).toMatchObject({ strict: false, builtins: ["Read"] });

  const bytes = Buffer.from(file.value.content);
  const begun = await h.callRpc("import.begin", { bytes: bytes.length });
  expect(begun).toMatchObject({ ok: true });
  const { token } = begun.value;
  expect(await h.callRpc("import.chunk", { token, index: 0, content: bytes.toString("base64") })).toMatchObject({ ok: true });
  const imported = await h.callRpc("import.preview", { token });
  expect(imported).toMatchObject({ ok: true, value: { totals: { new: 1, present: 0, conflict: 0 } } });
  expect(await h.callRpc("import.apply", { token, sha256: imported.value.sha256 })).toEqual({ ok: true, value: { imported: 1, skipped: 0 } });
  const history = await h.callRpc("import.read", { id: "role-transfer" });
  expect(history).toMatchObject({ ok: true });
  checkRoles(history.value.roles);
});

it("заново читает навыки и инструменты BB, сохраняет расширенный выбор и пропавшие позиции", async () => {
  const { h, calls, roleId, command, addedSkills, removeServer } = await world(true);
  const read = () => h.callRpc("view.role_resources", { roleId, versions: true });
  const first = await read();
  expect(first).toMatchObject({ ok: true, value: {
    bridgeTools: [
      { name: "imperium_code_graph", pluginId: "imperium", pluginName: "Империум" },
      { name: "sql_query", pluginId: "sql", pluginName: "SQL" },
    ],
  } });
  expect(first.value.skills.some((skill: { name: string }) => skill.name === "новый")).toBe(false);
  addedSkills.push({ name: "новый", scope: "bb-user", pluginId: null });
  expect(await read()).toMatchObject({ ok: true, value: {
    skills: expect.arrayContaining([{ name: "новый", scope: "bb-user", pluginId: null }]),
  } });
  expect(calls.filter(item => (item as { projectId?: string }).projectId === "personal")).toHaveLength(2);

  const selected = {
    skills: ["новый", "свой-1", "свой-2", "свой-3", "свой-4", "свой-5", "свой-6", "свой-7", "свой-8"],
    servers: [{ plugin_id: "search", server_id: "local" }],
  };
  const save = (bridge: string[]) => command("role.save", {
    roleId, expectedVersion: 1, duties: "", instructions: "", strict: true, selected, bridge,
  });
  expect(await save(["sql_*"])).toMatchObject({ status: "rejected", error: { code: "invalid_payload" } });
  expect(await save(["sql_query", "missing_"])).toMatchObject({ status: "ok", new_rev: 2 });
  addedSkills.length = 0;
  removeServer();
  const stopped = await read();
  expect(stopped).toMatchObject({ ok: true, value: {
    currentVersion: { version: 2, bridge: ["missing_", "sql_query"], selected: { skills: expect.arrayContaining(["новый"]) } },
    missing: expect.arrayContaining(["новый"]), missingServers: ['["search","local"]'],
  } });
  const copy = await command("role.copy", { roleId, expectedVersion: 2 });
  expect(copy).toMatchObject({ status: "ok" });
  expect(await h.callRpc("view.role_resources", { roleId: copy.entity_refs[0].id, versions: true })).toMatchObject({ ok: true,
    value: { currentVersion: { version: 1, bridge: ["missing_", "sql_query"] } },
  });
});
