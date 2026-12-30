import { afterAll, afterEach, expect, it, vi } from "vitest";
import { launchPrepare } from "../src/composition/launch.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import { putMetaValue } from "../src/core/application/assurance/setup.ts";
import { createRoleVersion } from "../src/core/storage/role-versions.ts";
import { insertRole, writeSource } from "../src/core/storage/profiles.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { seedAssignedTask } from "./support/launch-world.ts";
import { publishedRevision, seedRevision } from "./support/profile-kit.ts";
import { booted, seed, unloadWorlds, type World } from "./support/root-world.ts";

afterAll(disposeStorageHosts);
afterEach(unloadWorlds);

const calls = (world: World) => world.h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => call.args as {
  model: string; prompt: string;
});

async function start(world: World, task: string, count: number) {
  const request = world.envelope("attempt.start", {}, { scope: { task }, expected_rev: 6 });
  expect(await launchPrepare.execute(request, world.signed(request))).toMatchObject({ status: "ok" });
  await vi.waitFor(async () => {
    await world.imperium.tick();
    expect(calls(world)).toHaveLength(count);
  });
}

it("выбор учитывает роль закреплённой ревизии для всех моделей и действует только со следующего пуска", async () => {
  const world = await booted(undefined, undefined, undefined, {
    providers: { list: async () => [{ id: "claude-code", available: true }], models: async () => ({
      models: [{ model: "claude-sonnet-5-5" }, { model: "claude-opus-5-5" }], modelLoadError: null,
    }) },
  });
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  seed(world);
  await vi.waitFor(() => expect(world.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  for (const [id, model] of [["pr-opus", "claude-opus-5-5"], ["pr-other", "claude-sonnet-5-5"]] as const) {
    seedRevision(world.port, publishedRevision(id, "prof-live", ["result.report", "task.update", "review.request"], {
      "model.provider_id": "claude-code", "model.model_id": model, "execution.hosts": ["h1"], "knowledge.limits.brief_chars": 20_000,
    }));
  }
  expect(world.storage().uow.run((tx) => {
    for (const [id, roleId, model] of [
      ["pr-live", "writer", "claude-sonnet-5-5"], ["pr-opus", "writer", "claude-opus-5-5"], ["pr-other", "other", "claude-sonnet-5-5"],
    ] as const) {
      writeSource(tx, {
        revisionId: id, roleId, model: { provider_id: "claude-code", model_id: model }, hostId: "h1", tools: ["result.report", "task.transition"],
      }, { at: 1, by: "seed" });
    }
    tx.run("UPDATE agent_profile SET current_published_rev = 'pr-other' WHERE id = 'prof-live'");
    seedAssignedTask(tx, { node: world.nodeId, task: "t2", assignment: "as2", revision: "pr-opus" });
    seedAssignedTask(tx, { node: world.nodeId, task: "t3", assignment: "as3", revision: "pr-other" });
    seedAssignedTask(tx, { node: world.nodeId, task: "t4", assignment: "as4", revision: "pr-live" });
    putMetaValue(tx, "role-resources:writer", '{"skills":["brief-check"],"servers":[{"pluginId":"docs","serverId":"local"}]}', 1, "seed");
  })).toMatchObject({ ok: true });

  await start(world, "t1", 1);
  await start(world, "t2", 2);
  await start(world, "t3", 3);
  const observed = calls(world);
  expect(observed.map(({ model }) => model)).toEqual(["claude-sonnet-5-5", "claude-opus-5-5", "claude-sonnet-5-5"]);
  expect(observed.map(({ prompt }) => [prompt.match(/docs\/local/g)?.length ?? 0, prompt.match(/brief-check/g)?.length ?? 0]))
    .toEqual([[1, 1], [1, 1], [0, 0]]);
  expect(observed[0]!.prompt).toContain("SKILL.md");
  expect(observed[0]!.prompt).toMatch(/agent_plugins_list_tools[\s\S]+agent_plugins_describe_tool[\s\S]+agent_plugins_call/);
  expect(observed[0]!.prompt).toContain("pluginId");
  expect(observed[0]!.prompt).toContain("opaqueId");
  expect(observed[2]!.prompt).not.toContain("Рекомендации роли");

  // В уже переданном запросе остаётся прежний выбор. В новой попытке берётся новый.
  expect(world.storage().uow.run((tx) => putMetaValue(tx, "role-resources:writer", '{"skills":["check-next"],"servers":[]}', 2, "seed")))
    .toMatchObject({ ok: true });
  await start(world, "t4", 4);
  expect(calls(world).at(-1)?.prompt).toContain("check-next");
  expect(calls(world).at(-1)?.prompt).not.toContain("docs/local");
  expect(calls(world).slice(0, 3).map(({ prompt }) => [prompt.includes("brief-check"), prompt.includes("check-next")]))
    .toEqual([[true, false], [true, false], [false, false]]);
  expect(world.h.fake.calls.filter((call) => call.method === "threads.send")).toHaveLength(0);
  expect(world.port.get("SELECT json_extract(body_json, '$.skills') AS skills, json_extract(body_json, '$.mcp.grants') AS grants FROM agent_profile_revision WHERE id = 'pr-live'"))
    .toEqual({ skills: "[]", grants: "[]" });
});

it("закрепляет версию при постановке в очередь и доставляет новый текст только следующей попытке", async () => {
  const lists: unknown[] = [];
  const serverCalls: string[] = [];
  let script = "echo 1\n";
  let stallSkills = false;
  const world = await booted(undefined, undefined, undefined, {
    providers: { list: async () => [{ id: "claude-code", available: true }], models: async () => ({
      models: [{ model: "claude-sonnet-5-5" }], modelLoadError: null,
    }) },
    skills: {
      list: async ({ projectId, environmentId }: { projectId: string; environmentId: string }) => {
        lists.push({ projectId, environmentId });
        if (stallSkills) return new Promise(() => undefined);
        return { skills: [{ id: "u1", name: "lint", scope: "bb-user", pluginId: null, filePath: "T5_PRIVATE" },
          { id: "p1", name: "lint", scope: "bb-project", pluginId: null }] };
      },
      listFiles: async () => ({ files: ["SKILL.md", "scripts/check.sh"], truncated: false }),
      getContent: async ({ path }: { path: string }) => ({ content: path === "SKILL.md" ? "# lint\n" : script }),
    },
    plugins: { callRpc: async ({ method }: { method: string }) => {
      serverCalls.push(method);
      return { plugins: [], mcpServers: [
        { pluginId: "a", serverId: "db", status: "disabled", enabled: false, approved: 1, settings: "T5_PRIVATE" },
        { pluginId: "b", serverId: "db", status: "ready", enabled: true, approved: 1 },
      ] };
    } },
  });
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  seed(world);
  await vi.waitFor(() => expect(world.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  expect(world.storage().uow.run((tx) => {
    insertRole(tx, { id: "writer", name: "Автор", nameKey: "автор", department: "mechanicus", permissions: ["task.view"] }, { at: 1, by: "seed" });
    createRoleVersion(tx, { roleId: "writer", version: 1, name: "Автор", department: "mechanicus", permissions: ["task.view"],
      duties: "", instructions: "", selected: { skills: ["lint"], servers: [{ pluginId: "a", serverId: "db" }] },
      typicalRoleId: "imperium-reviewer" }, { at: 1, by: "seed" });
    writeSource(tx, { revisionId: "pr-live", roleId: "writer", model: { provider_id: "claude-code", model_id: "claude-sonnet-5-5" },
      tools: ["result.report", "task.transition"], hostId: "h1" }, { at: 1, by: "seed" });
    seedAssignedTask(tx, { node: world.nodeId, task: "t2", assignment: "as2", revision: "pr-live" });
    seedAssignedTask(tx, { node: world.nodeId, task: "t3", assignment: "as3", revision: "pr-live" });
  })).toMatchObject({ ok: true });

  const queued = world.envelope("attempt.start", {}, { scope: { task: "t1" }, expected_rev: 6 });
  expect(await launchPrepare.execute(queued, world.signed(queued))).toMatchObject({ status: "ok" });
  const readTask = (taskId: string) => world.h.rpc["view.task"]!({ taskId }, { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal });
  expect(await readTask("t1")).toMatchObject({ ok: true, value: { attempts: [{
    roleObservation: { delivery: "prepared", recommendations: [{ index: 1, name: "lint" }, { index: 2, pluginId: "a", serverId: "db" }] },
  }] } });
  expect(lists).toEqual([]);
  const readPin = (task: string) => {
    const row = world.port.get<{ value: string }>("SELECT m.value FROM execution_attempt a JOIN meta m ON m.key = 'attempt-role:' || a.id WHERE a.task_id = ?", [task]);
    return row === undefined ? null : JSON.parse(row.value);
  };
  expect(readPin("t1")).toMatchObject({ roleId: "writer", version: 1, profileRevisionId: "pr-live" });
  const hash = world.port.get("SELECT content_hash FROM agent_profile_revision WHERE id = 'pr-live'");
  const save = world.envelope("role.save", { roleId: "writer", expectedVersion: 1,
    duties: "Проверь крайние сроки", instructions: "Приведи два примера",
    selected: { skills: ["lint", "new"], servers: [{ plugin_id: "a", server_id: "db" }] } }, { scope: {} });
  expect(world.application().execute(save, world.signed(save))).toMatchObject({ status: "ok", new_rev: 2 });
  await vi.waitFor(async () => {
    await world.imperium.tick();
    expect(await readTask("t1")).toMatchObject({ ok: true, value: { attempts: [{ roleObservation: {
      delivery: "sent", observed: { model: "claude-sonnet-5-5" }, catalog: { skills: [
        { id: "p1", name: "lint", treeHash: "823052e65c26532b5d697de9ad0bc7ee2e90f2c0290e1cebf0d8307d2e44a386" },
        { id: "u1", name: "lint", treeHash: "823052e65c26532b5d697de9ad0bc7ee2e90f2c0290e1cebf0d8307d2e44a386" },
      ], servers: [{ pluginId: "a", serverId: "db", state: "disabled" }] },
    } }] } });
  }, { timeout: 5_000 });
  const running = world.port.get<{ thread: string }>("SELECT thread_id AS thread FROM execution_attempt WHERE task_id = 't1'")!;
  await world.h.created(running.thread);
  const wrong = world.envelope("result.report", { result: "pass", resources: [{ index: 3, status: "used" }] }, { scope: { task: "t1" } });
  expect(world.application().execute(wrong, world.tool(running.thread))).toMatchObject({
    status: "rejected", error: { code: "invalid_payload", params: { field: "resources" } },
  });
  const report = world.envelope("result.report", { result: "pass", resources: [{ index: 2, status: "skipped" }] }, { scope: { task: "t1" } });
  expect(world.application().execute(report, world.tool(running.thread))).toMatchObject({ status: "ok" });
  const shown = await readTask("t1");
  expect(shown).toMatchObject({ ok: true, value: { attempts: [{ roleObservation: { reported: [{ index: 2, status: "skipped" }] } }] } });
  expect(JSON.stringify(shown)).not.toContain("T5_PRIVATE");
  const pinned = world.port.get<{ id: string }>("SELECT id FROM execution_attempt WHERE task_id = 't1'")!.id;
  const oneAttempt = (taskId: string) => world.h.rpc["view.attempt_observation"]!({ taskId, attemptId: pinned },
    { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal });
  expect(await oneAttempt("t1")).toMatchObject({ ok: true, value: { version: { version: 1 }, observation: {
    reported: [{ index: 2, status: "skipped" }],
  } } });
  expect(await oneAttempt("t2")).toMatchObject({ ok: false, code: "not_found" });
  script = "echo 2\n";
  await start(world, "t2", 2);
  await vi.waitFor(async () => expect(await readTask("t2")).toMatchObject({ ok: true, value: { attempts: [{ roleObservation: {
    recommendations: [{ index: 1, name: "lint" }, { index: 2, name: "new" }, { index: 3, pluginId: "a", serverId: "db" }],
    catalog: { skills: [{ id: "p1", treeHash: "c68d92799a1e98758e47bc736668b03c4bc0d3aec4e8c45fbf7ff618836ed8c1" },
      { id: "u1", treeHash: "c68d92799a1e98758e47bc736668b03c4bc0d3aec4e8c45fbf7ff618836ed8c1" }],
      servers: [{ pluginId: "a", serverId: "db", state: "disabled" }] },
  } }] } }), { timeout: 5_000 });
  expect(lists).toEqual([{ projectId: "bbp1", environmentId: "env1" }, { projectId: "bbp1", environmentId: "env1" }]);

  expect(calls(world).map(({ prompt }) => [prompt.match(/Проверь крайние сроки/g)?.length ?? 0, prompt.match(/Приведи два примера/g)?.length ?? 0]))
    .toEqual([[0, 0], [1, 1]]);
  expect(calls(world).map(({ prompt }) => prompt.match(/Ты ревьюер: читаешь код и запускаешь проверки\./g)?.length)).toEqual([1, 1]);
  expect(readPin("t1")).toMatchObject({ version: 1 });
  expect(readPin("t2")).toMatchObject({ version: 2, profileRevisionId: "pr-live" });
  expect(await world.h.rpc["view.task"]!({ taskId: "t1" }, { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal })).toMatchObject({
    ok: true, value: { attempts: [{ roleVersion: { roleId: "writer", version: 1, profileRevisionId: "pr-live" } }] },
  });
  expect(world.port.get("SELECT content_hash FROM agent_profile_revision WHERE id = 'pr-live'")).toEqual(hash);
  stallSkills = true;
  await start(world, "t3", 3);
  const third = world.port.get<{ thread: string }>("SELECT thread_id AS thread FROM execution_attempt WHERE task_id = 't3'")!;
  const plain = world.envelope("result.report", { result: "pass", summary: "Сделано" }, { scope: { task: "t3" } });
  expect(world.application().execute(plain, world.tool(third.thread))).toMatchObject({ status: "ok" });
  await vi.waitFor(async () => expect(await readTask("t3")).toMatchObject({ ok: true, value: { attempts: [{ roleObservation: {
    catalog: { skills: null, servers: [{ pluginId: "a", serverId: "db", state: "disabled" }] }, reported: [],
  } }] } }), { timeout: 5_000 });
  expect(serverCalls).toEqual(["snapshot", "snapshot", "snapshot"]);
});
