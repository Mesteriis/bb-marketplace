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

async function world() {
  let available = true;
  const calls: unknown[] = [];
  const { h } = await start(host(undefined, { ...HOST_OPTIONS, areas: {
    ...HOST_OPTIONS.areas,
    plugins: {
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
            { pluginId: "search", serverId: "local", status: "idle", approved: 1, enabled: true },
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
  return { h, calls, roleId, command, disable: () => { available = false; } };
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
  const rows = sql(h).all<{ value: string }>("SELECT value FROM meta WHERE key LIKE 'role-resources:%'");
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

it("при отказе записи версии не меняются рекомендации и исходная версия", async () => {
  const { h, roleId, command } = await world();
  sql(h).run("CREATE TRIGGER no_role_snapshot BEFORE INSERT ON meta WHEN NEW.key GLOB 'role-version:*:2' BEGIN SELECT RAISE(ABORT, 'snapshot refused'); END");
  expect(await command("role.save", { roleId, expectedVersion: 1, duties: "Новый текст", instructions: "", selected: { skills: ["sql"], servers: [] } }))
    .toMatchObject({ status: "rejected", error: { code: "constraint_violation" } });
  expect(await h.callRpc("view.role_resources", { roleId, versions: true })).toMatchObject({ ok: true, value: {
    selected: { skills: [], servers: [] }, currentVersion: { version: 1, duties: "", instructions: "" },
  } });
  expect(sql(h).all("SELECT key FROM meta WHERE key LIKE 'role-version:%'")).toEqual([]);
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
