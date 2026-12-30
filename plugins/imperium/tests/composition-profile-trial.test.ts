import { afterEach, expect, it, vi } from "vitest";
import { meta, host, settle, sql, start } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { HOST_OPTIONS, REAL } from "./support/installed-world.ts";
import { occupiedPlaces } from "../src/core/orchestration/dispatch/launch.ts";
import type { TransportsHost, TransportsHostOptions } from "./support/transports-host.ts";
import { OWN_HOST } from "./support/p3c-repo-facts.ts";

const started: { unload(): Promise<void> }[] = [];
afterEach(async () => {
  for (const one of started.splice(0)) await one.unload();
  disposeStorageHosts();
  vi.restoreAllMocks();
});

type Listing = "unavailable" | "empty" | "visible";
type Extras = { response?: string; wrongTurn?: boolean; fallback?: boolean; tool?: boolean; lost?: boolean; neverCreated?: boolean;
  listing?: () => Listing };
async function world(personal = true, extra: Extras = {}) {
  let settled = false;
  let spawnRequests = 0;
  let listReads = 0;
  const eventsOf = async (args: Parameters<TransportsHost["fake"]["sdk"]["threads"]["events"]["list"]>[0]) => {
    const rows = await initial.fake.sdk.threads.events.list(args);
    if (!settled) return rows;
    const turn = { kind: "turn", turnId: "first" };
    const here = { threadId: args.threadId, scope: turn, createdAt: Date.now() };
    const event = (type: string, data: object, seq: number) => ({ ...here, seq, type, data });
    const extraRows = [
      event("turn/started", {}, 3),
      ...(extra.tool ? [event("item/started", { item: { type: "commandExecution" } }, 4)] : []),
      ...(extra.fallback ? [event("provider/modelFallback", {}, 5)] : []),
      { ...event("item/completed", { item: { type: "agentMessage", text: extra.response ?? "" } }, 6),
        ...(extra.wrongTurn ? { scope: { kind: "turn", turnId: "foreign" } } : {}) },
      event("thread/tokenUsage/updated", { tokenUsage: { total: { inputTokens: 42, outputTokens: 18 } } }, 7),
      event("turn/completed", { status: "completed" }, 8),
    ];
    return [...rows, ...extraRows.filter((row) => (args.types as readonly string[] | undefined)?.includes(row.type))];
  };
  const options: TransportsHostOptions = { ...HOST_OPTIONS, areas: {
    ...HOST_OPTIONS.areas, hosts: { ...HOST_OPTIONS.areas?.hosts,
      list: async () => [{ id: "host-own", name: "Локальный Мак", status: "connected", os: { family: "macos" } }],
    }, projects: { list: async () => personal
      ? [{ id: "personal-probe", kind: "personal", name: "Личное" }, { id: "work", kind: "standard", name: "Работа" }]
      : [{ id: "work", kind: "standard", name: "Работа" }] },
    threads: {
      events: { list: eventsOf },
      interactions: { list: async () => [] },
      experimental_listCascade: async ({ threadIds }: { threadIds: string[] }) => ({
        threads: threadIds.map((threadId) => ({ threadId, cascadeThreadIds: [] })),
      }),
      list: async (args: Parameters<TransportsHost["fake"]["sdk"]["threads"]["list"]>[0]) => {
        if (args.projectId === "personal-probe") {
          listReads++;
          const listing = extra.listing?.();
          if (listing === "unavailable") throw Error("Список тредов недоступен");
          if (listing === "empty") return [];
        }
        return initial.fake.sdk.threads.list(args.hostId === OWN_HOST ? { ...args, hostId: "host_fake" } : args);
      },
    },
  }, spawn: async (_args, run) => {
    spawnRequests++;
    if (extra.neverCreated) throw Error("Запрос потерян до создания");
    const result = await run();
    if (extra.lost) throw Error("Ответ потерян");
    return result;
  } };
  const initial = host(undefined, options);
  const { h } = await start(initial, REAL);
  started.push(h);
  await settle();
  await vi.waitFor(() => expect(sql(h).all("SELECT 1 FROM host_environment")).not.toEqual([]));
  let n = 0;
  const command = (name: string, payload: object) => h.callRpc(name, {
    command_id: `01930000-0000-7000-8000-${String(++n).padStart(12, "0")}`, scope: {}, payload, correlation_id: "c",
  });
  const role = await command("role.create", { name: "Исполнитель", department: "mechanicus", permissions: ["task.view"] });
  expect(role.status).toBe("ok");
  const input = {
    roleId: role.entity_refs[0].id as string, hostId: OWN_HOST, nodeId: meta(h, "node_id"),
    model: { providerId: "claude-code", modelId: "claude-sonnet-5-6" },
    roleText: { duties: "Проверь крайние сроки", instructions: "Приведи два примера" },
    selected: { skills: ["sql"], servers: [] }, tools: [],
  };
  return {
    h, command, input, listReads: () => listReads, spawnRequests: () => spawnRequests,
    spawns: () => h.fake.calls.filter((call) => call.method === "threads.spawn"),
    async finish() {
      settled = true;
      h.fake.controls.confirmStop("thr_fake_1");
      await h.threadSettled("thr_fake_1");
    },
    async restart() {
      await h.unload();
      const storage = h.storageHost;
      const next = host(storage, { ...options, areas: { ...options.areas, threads: {
        ...h.fake.sdk.threads, ...options.areas?.threads,
      } } });
      await start(next, REAL);
      started.push(next);
      return next;
    },
  };
}

it("проверяет текущую форму без запуска, повтор по ключу даёт один ход в личной среде", async () => {
  const { h, command, input, spawns } = await world();
  const checked = await command("profile.validate", input);
  expect(checked).toMatchObject({ status: "ok", entity_refs: [{ type: "profile_trial_key" }, { type: "profile_trial_settings" }] });
  expect(await h.callRpc("view.profile_trial", { roleId: input.roleId })).toMatchObject({ ok: true, value: {
    hosts: ["host-own"], hostNames: { "host-own": "Локальный Мак" },
  } });
  expect(spawns()).toHaveLength(0);
  const payload = { ...input, expectedHash: checked.entity_refs[0].id };
  const [first, second] = await Promise.all([command("profile.trial", payload), command("profile.trial", payload)]);
  expect(first).toMatchObject({ status: "ok", entity_refs: [{ type: "profile_trial" }] });
  expect(second).toMatchObject({ status: "ok", entity_refs: first.entity_refs });
  await vi.waitFor(() => expect(spawns()).toHaveLength(1));
  expect(spawns()[0]!.args).toMatchObject({
    projectId: "personal-probe", providerId: "claude-code", model: "claude-sonnet-5-6", permissionMode: "accept-edits",
    environment: { type: "host", hostId: "host-own", workspace: { type: "personal" } },
    pluginMetadata: { imperium: { kind: "trial", trialId: first.entity_refs[0].id } },
    prompt: expect.stringContaining("В примере ожидается 4, получено 5."),
  });
  expect(await h.callRpc("view.profile_trial", { active: true })).toMatchObject({
    ok: true, value: { id: first.entity_refs[0].id, roleId: input.roleId },
  });
  expect(sql(h).get("SELECT (SELECT count(*) FROM pipeline_run) runs, (SELECT count(*) FROM task) tasks, (SELECT count(*) FROM execution_attempt) attempts, (SELECT count(*) FROM agent_profile_revision WHERE state = 'published') published"))
    .toEqual({ runs: 0, tasks: 0, attempts: 0, published: 0 });
});

it("не подставляет активный проект, если личная среда недоступна", async () => {
  const { command, input, spawns } = await world(false);
  expect(await command("profile.validate", input)).toMatchObject({ status: "rejected", error: { code: "trial_unavailable" } });
  expect(spawns()).toHaveLength(0);
});

it("отклоняет запуск после изменения одного символа", async () => {
  const { command, input, spawns } = await world();
  const checked = await command("profile.validate", input);
  expect(checked.status, JSON.stringify(checked.error)).toBe("ok");
  const changed = { ...input, roleText: { ...input.roleText, instructions: "Приведи два примера!" }, expectedHash: checked.entity_refs[0].id };
  expect(await command("profile.trial", changed)).toMatchObject({ status: "rejected", error: { code: "settings_changed" } });
  expect(spawns()).toHaveLength(0);
});

async function runTrial(w: Awaited<ReturnType<typeof world>>): Promise<string> {
  const validated = await w.command("profile.validate", w.input);
  expect(validated).toMatchObject({ status: "ok" });
  const result = await w.command("profile.trial", { ...w.input, expectedHash: validated.entity_refs[0].id });
  expect(result).toMatchObject({ status: "ok" });
  const id = result.entity_refs[0].id as string;
  await vi.waitFor(() => expect(w.spawns()).toHaveLength(1));
  return id;
}

const GOOD_ANSWER = "ПРОБА. Ожидали 4, получили 5. Проверю границу диапазона.";

it.each([
  { response: GOOD_ANSWER, expected: "answered" },
  { response: "Готово", expected: "failed" },
  { response: GOOD_ANSWER, wrongTurn: true, expected: "failed" },
  { response: GOOD_ANSWER, fallback: true, expected: "failed" },
])("сверяет факты первого хода: $expected ($response)", async ({ expected, ...extra }) => {
  const w = await world(true, extra);
  const trialId = await runTrial(w);
  expect(await w.h.callRpc("view.profile_trial", { trialId })).not.toMatchObject({ ok: true, value: { state: "answered" } });
  await w.finish();
  await vi.waitFor(async () => {
    expect(await w.h.callRpc("view.profile_trial", { trialId })).toMatchObject({ ok: true, value: {
      state: expected, threadId: "thr_fake_1", usage: { input: 42, output: 18 },
    } });
  }, { timeout: 3_000 });
  await vi.waitFor(() => expect(w.h.fake.calls.filter((call) => call.method === "threads.archive")).toHaveLength(1));
  expect(w.spawns()).toHaveLength(1);
});

it("останавливает запрос инструмента и ждёт подтверждения без второй попытки", async () => {
  const w = await world(true, { response: GOOD_ANSWER, tool: true });
  const trialId = await runTrial(w);
  await w.finish();
  await vi.waitFor(() => expect(w.h.fake.calls.filter((call) => call.method === "threads.stop")).toHaveLength(1), { timeout: 3_000 });
  expect(await w.h.callRpc("view.profile_trial", { trialId })).toMatchObject({ ok: true, value: { state: "stopping" } });
  w.h.fake.controls.confirmStop("thr_fake_1");
  await w.h.emit("thread.idle", {});
  await vi.waitFor(async () => expect(await w.h.callRpc("view.profile_trial", { trialId })).toMatchObject({
    ok: true, value: { state: "failed", usage: { input: 42, output: 18 } },
  }), { timeout: 3_000 });
  expect(w.spawns()).toHaveLength(1);
});

it("останавливает свою пробу на пятой минуте, пока остановка не подтверждена держит место", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const w = await world();
  const trialId = await runTrial(w);
  expect(sql(w.h).get("SELECT json_extract(value, '$.deadline') - json_extract(value, '$.startedAt') AS duration FROM meta WHERE key = ?", ["profile-trial:" + trialId]))
    .toEqual({ duration: 300_000 });
  now += 299_999;
  await w.h.emit("thread.idle", {});
  await settle();
  expect(w.h.fake.calls.filter((call) => call.method === "threads.stop")).toHaveLength(0);
  now++;
  await w.h.emit("thread.idle", {});
  await vi.waitFor(() => expect(w.h.fake.calls.filter((call) => call.method === "threads.stop")).toHaveLength(1), { timeout: 3_000 });
  expect(await w.h.callRpc("view.profile_trial", { trialId })).toMatchObject({ ok: true, value: { state: "stopping" } });
  expect(sql(w.h).get("SELECT value FROM meta WHERE key = 'profile-trial-active'")).toEqual({ value: trialId });
  w.h.fake.controls.confirmStop("thr_fake_1");
  await w.h.emit("thread.idle", {});
  await vi.waitFor(async () => expect(await w.h.callRpc("view.profile_trial", { trialId })).toMatchObject({ ok: true, value: { state: "timeout" } }), { timeout: 3_000 });
  expect(w.spawns()).toHaveLength(1);
  expect(sql(w.h).get("SELECT value FROM meta WHERE key = 'profile-trial-active'")).toBeUndefined();
});

it("восстанавливает пробу после потери ответа и перезапуска, нового хода нет", async () => {
  const w = await world(true, { lost: true });
  const trialId = await runTrial(w);
  const restarted = await w.restart();
  await vi.waitFor(async () => expect(await restarted.callRpc("view.profile_trial", { trialId })).toMatchObject({
    ok: true, value: { state: "running", threadId: "thr_fake_1" },
  }), { timeout: 4_000 });
  expect(w.spawns()).toHaveLength(1);
  expect(restarted.fake.calls.filter((call) => call.method === "threads.spawn")).toHaveLength(0);
});

it("проба занимает общее место, а новый запуск при заморозке отклоняется", async () => {
  const w = await world();
  sql(w.h).run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('team.max_executors','1',1,1,'seed')");
  const trialId = await runTrial(w);
  expect(occupiedPlaces(sql(w.h))).toBe(1);
  const changed = { ...w.input, roleText: { duties: "Проверь данные", instructions: "" } };
  expect(await w.command("profile.validate", changed)).toMatchObject({ status: "rejected", error: { code: "trial_busy" } });
  sql(w.h).run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES (?, '1',1,1,'seed')", ["freeze_new:node:" + w.input.nodeId]);
  expect(await w.command("profile.validate", changed)).toMatchObject({ status: "rejected", error: { code: "frozen" } });
  expect(await w.command("profile.trial", { cancelTrialId: trialId })).toMatchObject({ status: "ok" });
  await vi.waitFor(() => expect(w.h.fake.calls.filter((call) => call.method === "threads.stop")).toHaveLength(1), { timeout: 3_000 });
  w.h.fake.controls.confirmStop("thr_fake_1");
  await w.h.emit("thread.idle", {});
  await vi.waitFor(async () => expect(await w.h.callRpc("view.profile_trial", { trialId })).toMatchObject({
    ok: true, value: { state: "cancelled" },
  }), { timeout: 3_000 });
  expect(w.spawns()).toHaveLength(1);
});

it("тред пробы не получает инструментов Империума, включая добавление идеи", async () => {
  const w = await world();
  const id = await runTrial(w);
  expect(w.h.configure("thr_fake_1", "claude-code", {
    pluginId: "imperium", projectId: "personal-probe", pluginMetadata: { imperium: { kind: "trial", trialId: id } },
  })).toEqual({ tools: [], skills: [] });
});

async function observeTrialList(w: Awaited<ReturnType<typeof world>>, h: TransportsHost) {
  const reads = w.listReads();
  await h.emit("thread.idle", {});
  await vi.waitFor(() => expect(w.listReads()).toBeGreaterThan(reads), { timeout: 2_500 });
  await settle();
}

it("отсчитывает десять минут от успешного пустого списка и ждёт при отказе чтения", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  let listing: Listing = "unavailable";
  const w = await world(true, { neverCreated: true, listing: () => listing });
  const checked = await w.command("profile.validate", w.input);
  const reply = await w.command("profile.trial", { ...w.input, expectedHash: checked.entity_refs[0].id });
  const trialId = reply.entity_refs[0].id;
  await vi.waitFor(() => expect(w.spawnRequests()).toBe(1));
  now += 700_000;
  await observeTrialList(w, w.h);
  expect(occupiedPlaces(sql(w.h))).toBe(1);
  expect(await w.command("profile.trial", { ...w.input, expectedHash: checked.entity_refs[0].id }))
    .toMatchObject({ status: "ok", entity_refs: [{ id: trialId }] });
  listing = "empty";
  await observeTrialList(w, w.h);
  const restarted = await w.restart();
  now += 599_999;
  await observeTrialList(w, restarted);
  expect(occupiedPlaces(sql(restarted))).toBe(1);
  listing = "unavailable";
  now++;
  await observeTrialList(w, restarted);
  expect(occupiedPlaces(sql(restarted))).toBe(1);
  listing = "empty";
  await restarted.emit("thread.idle", {});
  await vi.waitFor(() => expect(occupiedPlaces(sql(restarted))).toBe(0), { timeout: 2_500 });
  expect(await restarted.callRpc("view.profile_trial", { trialId })).toMatchObject({ ok: true, value: { state: "timeout" } });
  expect(w.spawnRequests()).toBe(1);
  expect(w.spawns()).toHaveLength(0);
});

it("после снятия намерения и перезапуска останавливает поздно найденный тред своей пробы", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  let listing: Listing = "empty";
  const w = await world(true, { lost: true, listing: () => listing });
  const trialId = await runTrial(w);
  await observeTrialList(w, w.h);
  now += 600_000;
  await w.h.emit("thread.idle", {});
  await vi.waitFor(() => expect(occupiedPlaces(sql(w.h))).toBe(0), { timeout: 2_500 });
  const restarted = await w.restart();
  listing = "visible";
  now += 30_000;
  await restarted.emit("thread.idle", {});
  await vi.waitFor(() => expect(w.h.fake.calls.filter((call) => call.method === "threads.stop"))
    .toMatchObject([{ args: { threadId: "thr_fake_1" } }]), { timeout: 2_500 });
  expect(await restarted.callRpc("view.profile_trial", { trialId })).toMatchObject({ ok: true, value: { state: "timeout" } });
  expect(w.spawnRequests()).toBe(1);
});

it.each(["failed", "cancelled"] as const)("состояние %s допускает новый запуск с той же формой", async (state) => {
  const w = await world(true, { response: "Готово" });
  const id = await runTrial(w);
  if (state === "cancelled") {
    expect(await w.command("profile.trial", { cancelTrialId: id })).toMatchObject({ status: "ok" });
    await vi.waitFor(() => expect(w.h.fake.calls.filter((call) => call.method === "threads.stop")).toHaveLength(1), { timeout: 2_500 });
  }
  await w.finish();
  await vi.waitFor(async () => expect(await w.h.callRpc("view.profile_trial", { trialId: id }))
    .toMatchObject({ ok: true, value: { state } }), { timeout: 2_500 });
  const checked = await w.command("profile.validate", w.input);
  const result = await w.command("profile.trial", { ...w.input, expectedHash: checked.entity_refs[0].id });
  expect(result).toMatchObject({ status: "ok" });
  expect(result.entity_refs[0].id).not.toBe(id);
  await vi.waitFor(() => expect(w.spawnRequests()).toBe(2));
});

it("сохранение того же текста оставляет отметку, сохранение другого делает её устаревшей", async () => {
  const w = await world(true, { response: GOOD_ANSWER });
  const id = await runTrial(w);
  await w.finish();
  await vi.waitFor(() => expect(occupiedPlaces(sql(w.h))).toBe(0), { timeout: 2_500 });
  const save = (expectedVersion: number, instructions: string) => w.command("role.save", {
    roleId: w.input.roleId, expectedVersion, duties: "Проверь крайние сроки", instructions, selected: { skills: ["sql"], servers: [] },
  });
  const { roleText: _text, ...savedForm } = w.input;
  expect(await save(1, "Приведи два примера")).toMatchObject({ status: "ok" });
  const same = await w.command("profile.validate", savedForm);
  expect(same.entity_refs).toContainEqual({ type: "profile_trial", id, rev: 1 });
  expect(await save(2, "Приведи три примера")).toMatchObject({ status: "ok" });
  const changed = await w.command("profile.validate", savedForm);
  expect(changed.entity_refs).toContainEqual({ type: "profile_trial_stale", id, rev: 1 });
});

it("одного ответа по формату достаточно для отметки «Ответ получен»", async () => {
  const w = await world(true, { response: "ПРОБА. Ожидали 4, получили 5." });
  const trialId = await runTrial(w);
  await w.finish();
  await vi.waitFor(async () => expect(await w.h.callRpc("view.profile_trial", { trialId })).toMatchObject({
    ok: true, value: { state: "answered", response: "ПРОБА. Ожидали 4, получили 5." },
  }), { timeout: 2_500 });
});
