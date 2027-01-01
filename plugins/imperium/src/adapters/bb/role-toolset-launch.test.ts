import { expect, it, vi } from "vitest";
import type { SpawnMainRequest } from "../../core/ports/threads.ts";
import { createRoleToolsetLaunch, type ToolsetLaunchDeps } from "./role-toolset-launch.ts";

const request: SpawnMainRequest = {
  projectId: "p", providerId: "claude-code", model: "sonnet", title: "Заявка", prompt: "Текст",
  environment: { type: "host", hostId: "h", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "refs/heads/request" } } },
  metadata: { kind: "main", clusterId: "c", runId: "r" }, stopAtOnce: true,
};

function setup() {
  const copies = new Map<string, Parameters<ToolsetLaunchDeps["save"]>[0]>();
  const ready = { id: "copy", path: "/copy", status: "ready" as const };
  const host = {
    create: vi.fn(async () => ready), get: vi.fn<ToolsetLaunchDeps["get"]>(async () => ready),
    find: vi.fn<ToolsetLaunchDeps["find"]>(async () => undefined), occupied: vi.fn<ToolsetLaunchDeps["occupied"]>(async () => false),
    head: vi.fn(async () => "a".repeat(40)),
    skills: vi.fn(async () => [{ name: "bespoke", scope: "bb-user", pluginId: null, filePath: "/bb/bespoke/SKILL.md" }]),
    prepare: vi.fn(async () => ({ baseHead: "a".repeat(40), missing: [] })),
    clean: vi.fn(async () => true), remove: vi.fn(async () => {}),
  };
  const deps: ToolsetLaunchDeps = {
    ...host, load: name => copies.get(name), save: row => { copies.set(row.name, row); },
    list: () => [...copies.values()], forget: name => { copies.delete(name); },
    role: () => undefined, observe: vi.fn(), now: () => 1,
  };
  return { copies, host, deps, launch: createRoleToolsetLaunch(deps), signal: new AbortController().signal };
}

it("главный тред получает подготовленную копию и пустой набор", async () => {
  const { host, launch, signal } = setup();
  expect(await launch.prepare(request, signal)).toEqual({ type: "reuse", environmentId: "copy" });
  expect(host.create.mock.calls).toEqual([[expect.stringMatching(/^Imperium toolset /), "p", "h", { kind: "named", name: "refs/heads/request" }, signal]]);
  expect(host.skills.mock.calls).toEqual([["p", "copy", signal]]);
  expect(host.prepare.mock.calls).toEqual([["h", {
    cwd: "/copy", selected: { strict: true, bridge: [], builtins: [], skills: [], servers: [] },
    skills: [{ name: "bespoke", plugin: null, path: "/bb/bespoke" }], legacyBuiltins: false,
  }, signal]]);
});

it("после потери ответа о создании готовит ту же копию и не пускает второй тред в занятой", async () => {
  const { copies, host, launch, deps, signal } = setup();
  host.create.mockRejectedValueOnce(Error("lost"));
  expect(await launch.prepare(request, signal)).toBeUndefined();
  expect(copies.size).toBe(1);
  host.find.mockImplementationOnce(async () => ({ id: "copy", path: "/copy", status: "ready" }));
  const restarted = createRoleToolsetLaunch(deps);
  expect(await restarted.prepare(request, signal)).toEqual({ type: "reuse", environmentId: "copy" });
  expect(host.create).toHaveBeenCalledTimes(1);
  host.occupied.mockResolvedValueOnce(true);
  expect(await restarted.prepare(request, signal)).toBe("occupied");
  expect(host.prepare).toHaveBeenCalledTimes(1);
});

it("после архивирования снимает чистую копию, а копию с несданным оставляет", async () => {
  const { copies, host, launch, signal } = setup();
  await launch.prepare(request, signal);
  const after = createRoleToolsetLaunch({
    ...setup().deps, ...host, load: name => copies.get(name), list: () => [...copies.values()], forget: name => { copies.delete(name); }, now: () => 300001,
  });
  host.clean.mockResolvedValueOnce(false);
  await after.sweep(signal);
  expect(host.remove).not.toHaveBeenCalled();
  await after.sweep(signal);
  expect(host.remove.mock.calls).toEqual([["copy"]]);
  expect(copies.size).toBe(0);
});

it("подготовка после записи вершины может упасть, копия всё равно остаётся доступна для уборки", async () => {
  const { copies, host, launch, signal } = setup();
  host.prepare.mockRejectedValueOnce(Error("toolset_settings_invalid"));
  expect(await launch.prepare(request, signal)).toBeUndefined();
  expect([...copies.values()].map(({ environmentId, baseHead }) => ({ environmentId, baseHead }))).toEqual([
    { environmentId: "copy", baseHead: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" },
  ]);
});

it("уборка перечитывает timestamp под захватом и не использует старый снимок", async () => {
  const { host, deps, launch, copies, signal } = setup();
  await launch.prepare(request, signal);
  const old = [...copies.values()][0]!;
  copies.set(old.name, { ...old, touched: 300000 });
  await createRoleToolsetLaunch({ ...deps, list: () => [old], now: () => 300001 }).sweep(signal);
  expect(host.remove.mock.calls).toEqual([]);
  expect(host.clean.mock.calls).toEqual([]);
});

it("перед удалением снова сверяет занятость и несданную работу", async () => {
  const { host, deps, launch, signal } = setup();
  await launch.prepare(request, signal);
  const after = createRoleToolsetLaunch({ ...deps, now: () => 300001 });
  host.clean.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await after.sweep(signal);
  expect(host.occupied.mock.calls.map(call => call[0])).toEqual(["copy", "copy"]);
  expect(host.clean).toHaveBeenCalledTimes(2);
  expect(host.remove.mock.calls).toEqual([]);
});

it("подготовка держит копию до ответа spawn, занятое имя возвращает повтор до создания", async () => {
  const { host, deps, signal } = setup();
  let time = 1;
  let release: (() => void) | undefined;
  const launch = createRoleToolsetLaunch({ ...deps, now: () => time });
  expect(await launch.prepare(request, signal, done => { release = done; })).toEqual({ type: "reuse", environmentId: "copy" });
  time = 300001;
  await launch.sweep(signal);
  expect(host.remove.mock.calls).toEqual([]);
  expect(await launch.prepare(request, signal)).toBe("busy");
  release?.();
  await launch.sweep(signal);
  expect(host.remove.mock.calls).toEqual([["copy"]]);
});

it("срок одной копии отдельный и при новом проходе сверка продолжается со следующей", async () => {
  const { host, deps, signal } = setup();
  const stopped = new AbortController();
  const copied = (name: string) => ({ name, projectId: "p", hostId: "h", touched: 1, environmentId: name, baseHead: "a".repeat(40) });
  const a = copied("first"), b = copied("second");
  deps.save(a);
  deps.save(b);
  host.get.mockImplementationOnce(async () => { stopped.abort(); return { id: "first", path: "/copy", status: "ready" }; });
  host.get.mockResolvedValueOnce({ id: "second", path: "/copy", status: "ready" });
  const launch = createRoleToolsetLaunch({ ...deps, now: () => 300001 });
  await launch.sweep(stopped.signal);
  await launch.sweep(signal);
  expect(host.get.mock.calls.slice(0, 2).map(call => call[0])).toEqual(["first", "second"]);
  expect(host.get.mock.calls[0]?.[1]).not.toBe(stopped.signal);
});

it("исчерпанный срок прохода возвращает пуск в очередь с той же копией, полный набор — через минуту", async () => {
  const { host, deps, signal } = setup();
  let now = 1_000;
  const launch = createRoleToolsetLaunch({ ...deps, now: () => now, role: () => ({
    selected: { strict: true, builtins: [], bridge: [], skills: [], servers: [] }, legacyBuiltins: false,
  }) });
  const { stopAtOnce: _, ...work } = request;
  const assignment = { ...work, metadata: { clusterId: "c", dispatchId: "d", assignmentId: "a", attemptId: "attempt", epoch: 1, fence: 1, payloadHash: "h" } };
  expect(await launch.prepare(assignment, AbortSignal.abort())).toBe("busy");
  expect(host.create.mock.calls).toEqual([]);
  expect(deps.observe).not.toHaveBeenCalled();
  now += 59_000;
  expect(await launch.prepare(assignment, AbortSignal.abort())).toBe("busy");
  now += 2_000;
  expect(await launch.prepare(assignment, AbortSignal.abort())).toBeUndefined();
  expect(deps.observe).toHaveBeenCalledWith("attempt", { state: "full", missing: [], reason: "toolset_budget_exhausted" });
  expect(await launch.prepare(assignment, signal)).toEqual({ type: "reuse", environmentId: "copy" });
});

it("копия, которую BB ещё создаёт, при повторе дожидается готовности, а не создаётся второй раз", async () => {
  const { host, launch } = setup();
  const creating = { id: "copy", path: null, status: "creating" };
  host.create.mockResolvedValueOnce(creating as never);
  host.get.mockResolvedValueOnce(creating);
  const late = new AbortController();
  setTimeout(() => late.abort(), 50);
  expect(await launch.prepare(request, late.signal)).toBe("busy");
  host.get.mockResolvedValue({ id: "copy", path: "/copy", status: "ready" });
  expect(await launch.prepare(request, new AbortController().signal)).toEqual({ type: "reuse", environmentId: "copy" });
  expect(host.create).toHaveBeenCalledTimes(1);
});

it("появившийся перед удалением тред удерживает чистую копию", async () => {
  const { host, deps, launch, signal } = setup();
  await launch.prepare(request, signal);
  host.occupied.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await createRoleToolsetLaunch({ ...deps, now: () => 300001 }).sweep(signal);
  expect(host.clean).toHaveBeenCalledTimes(2);
  expect(host.remove.mock.calls).toEqual([]);
});

it.each(["budget", "failed"] as const)("при %s сверяет записанную копию до обычного пуска", async failure => {
  const { host, launch, signal } = setup();
  await launch.prepare(request, signal, (release, spawning) => { spawning(); release(); });
  if (failure === "budget") host.occupied.mockResolvedValueOnce(true);
  else {
    host.prepare.mockRejectedValueOnce(Error("toolset_settings_invalid"));
    host.occupied.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  }
  expect(await launch.prepare(request, failure === "budget" ? AbortSignal.abort() : signal)).toBe("occupied");
  expect(host.create).toHaveBeenCalledTimes(1);
});

it("если проверка записанной копии при истёкшем бюджете не ответила, обычный пуск запрещён", async () => {
  const { host, launch, signal } = setup();
  await launch.prepare(request, signal, (release, spawning) => { spawning(); release(); });
  host.occupied.mockRejectedValueOnce(Error("offline"));
  expect(await launch.prepare(request, AbortSignal.abort())).toBe("busy");
});

it("причина полного набора главного треда записывается только кодом", async () => {
  const { host, deps, signal } = setup();
  const observeMain = vi.fn();
  const launch = createRoleToolsetLaunch({ ...deps, observeMain });
  host.prepare.mockRejectedValueOnce(Error("toolset_not_ignored: /fixture/private"));
  expect(await launch.prepare(request, signal)).toBeUndefined();
  expect(observeMain.mock.calls).toEqual([["toolset_not_ignored"]]);
  expect(deps.observe).not.toHaveBeenCalled();
});

it("копия не создалась и не находится: пуск идёт прежним путём, а не возвращается в очередь без конца", async () => {
  const { host, launch, signal } = setup();
  host.create.mockRejectedValue(Error("offline"));
  host.find.mockRejectedValue(Error("offline"));
  expect(await launch.prepare(request, signal)).toBeUndefined();
  expect(await launch.prepare(request, signal)).toBeUndefined();
});

it("прежний путь без копии не ставит отметку пуска и не зацикливает следующий пуск", async () => {
  const { copies, host, launch, signal } = setup();
  host.create.mockRejectedValue(Error("offline"));
  host.find.mockRejectedValue(Error("offline"));
  const spawned = (release: () => void, spawning: () => void) => { spawning(); release(); };
  expect(await launch.prepare(request, signal, spawned)).toBeUndefined();
  expect([...copies.values()].map(copy => copy.spawning)).toEqual([undefined]);
  expect(await launch.prepare(request, signal, spawned)).toBeUndefined();
});

it("новое намерение главного треда получает свою копию, повтор того же — прежнюю", async () => {
  const { host, launch, signal } = setup();
  await launch.prepare(request, signal, undefined, undefined, "intent-1");
  await launch.prepare(request, signal, undefined, undefined, "intent-1");
  expect(host.create).toHaveBeenCalledTimes(1);
  await launch.prepare(request, signal, undefined, undefined, "intent-2");
  expect(host.create).toHaveBeenCalledTimes(2);
});

it("машина ещё не подключилась: пуск ждёт две минуты, потом идёт прежним путём", async () => {
  const { host, deps, signal } = setup();
  let now = 1_000;
  const launch = createRoleToolsetLaunch({ ...deps, now: () => now });
  host.head.mockRejectedValue(Error("HTTP 502: Host is not connected"));
  expect(await launch.prepare(request, signal)).toBe("busy");
  now += 119_000;
  expect(await launch.prepare(request, signal)).toBe("busy");
  now += 2_000;
  expect(await launch.prepare(request, signal)).toBeUndefined();
});

it("машина отключена уже при создании копии: повтор тоже ждёт, а не запускается прежним путём", async () => {
  const { host, launch, signal } = setup();
  host.create.mockRejectedValueOnce(Error("HTTP 502: Host is not connected"));
  expect(await launch.prepare(request, signal)).toBe("busy");
  expect(await launch.prepare(request, signal)).toBe("busy");
});

it("перезапуск сразу после отказа создания: пуск ждёт две минуты и создаёт копию снова", async () => {
  const { host, deps, signal } = setup();
  let now = 1_000;
  const start = () => createRoleToolsetLaunch({ ...deps, now: () => now });
  host.create.mockRejectedValueOnce(Error("HTTP 502: Host is not connected"));
  expect(await start().prepare(request, signal)).toBe("busy");
  now += 1_000;
  expect(await start().prepare(request, signal)).toBe("busy");
  now += 120_000;
  expect(await start().prepare(request, signal)).toEqual({ type: "reuse", environmentId: "copy" });
  expect(host.create).toHaveBeenCalledTimes(2);
});
