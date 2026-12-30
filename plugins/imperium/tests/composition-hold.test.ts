// T1548-r2 (D1205): удержанные намерения кончились уже после старта — владелец не продолжил, а остановил попытки. Настоящий
// корень: удержание снимается само тем же путём, что при чистом старте, и новый пуск идёт без перезапуска плагина.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { launchPrepare } from "../src/composition/launch.ts";
import { nodeIdentity } from "../src/composition/node-local.ts";
import type { CommandEnvelope } from "../src/core/application/envelope.ts";
import { enqueue } from "../src/core/storage/outbox.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { booted, seed, unloadWorlds } from "./support/root-world.ts";

afterAll(() => disposeStorageHosts());
afterEach(() => unloadWorlds());

/**
 * Два пуска, чьи намерения так и не ушли, и перезагрузка плагина поверх них. `sending` — задача, чьё намерение плагин застал
 * уже в отправке: после перезагрузки его исход неясен.
 */
async function restartedWithTwoHeld(sending?: "t1") {
  const t = await booted();
  await vi.waitFor(() => expect(nodeIdentity.state().status).toBe("ready"));
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope>) => {
    const body = t.envelope(name, payload, over);
    return t.application().execute(body, t.signed(body));
  };
  const rev = (task: string) => t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
  const on = (task: string, name: string, payload: unknown) =>
    expect(owner(name, payload, { scope: { task, project: "p1", campaign: "c1" }, expected_rev: rev(task) })).toMatchObject({ status: "ok" });
  const ready = (title: string) => {
    const task = owner("task.create", { title }, { scope: { project: "p1", campaign: "c1" } }).entity_refs[0]!.id;
    on(task, "task.transition", { to: "analysis" });
    on(task, "task.transition", { to: "ready" });
    on(task, "task.assign", { profile_revision_id: "pr-live", assignee_node_id: t.nodeId, assignee_host_id: "h1" });
    return task;
  };
  const launch = async (task: string) => {
    const body = t.envelope("attempt.start", {}, { scope: { task }, expected_rev: rev(task) });
    expect(await launchPrepare.execute(body, t.signed(body))).toMatchObject({ status: "ok" });
  };
  // Остановка взятого пуска не доказывает, что его не было: такая попытка остаётся неясной и занимает место.
  expect(owner("team.limits.set", { executors: 3, reviewers: 1, expected: { executors: 5, reviewers: 3 } }, { scope: {} })).toMatchObject({ status: "ok" });
  const change = (run: Parameters<ReturnType<typeof t.storage>["uow"]["run"]>[0]) => expect(t.storage().uow.run(run)).toMatchObject({ ok: true });
  const tasks = ["t1", ready("Вторая")];
  // Выдача занята остановкой чужого треда, поэтому пуски встают за ней и не уходят.
  let free = (): void => undefined;
  t.h.faults.stopGate = new Promise<void>((resolve) => (free = resolve));
  change((tx) => enqueue(tx, { id: "q-busy", kind: "thread.stop", effectClass: "idempotent", payload: { threadId: "th-gone" }, dedupeKey: "watch.stop:busy", createdAt: 1, createdBy: "seed" }));
  void t.imperium.tick();
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM outbox WHERE id = 'q-busy' AND state = 'inflight'")).toHaveLength(1));
  for (const task of tasks) await launch(task);
  // Пуски помечены уже взятыми и возвращёнными в очередь: их повтор опасен, после перезагрузки они ждут владельца.
  change((tx) => void tx.run("UPDATE outbox SET attempts = 1 WHERE dedupe_key LIKE 'dispatch:spawn:%'"));
  change((tx) => void tx.run("UPDATE outbox SET state = 'cancelled' WHERE id = 'q-busy'"));
  if (sending !== undefined) {
    change((tx) => void tx.run(
      "UPDATE outbox SET state = 'inflight', attempts = 1 WHERE dedupe_key IN (SELECT 'dispatch:spawn:' || d.dispatch_id FROM remote_dispatch d JOIN execution_attempt a ON a.id = d.attempt_id WHERE a.task_id = ?)",
      [sending],
    ));
  }
  const reloading = t.reload();
  // Выгрузка ждёт идущий вызов: остановку отпускаем, когда прежний запуск уже выгружается.
  setTimeout(free, 50);
  await reloading;
  await vi.waitFor(() => expect(nodeIdentity.state().status).toBe("ready"));
  await t.imperium.tick();
  const attemptOf = (task: string) => t.port.get<{ id: string; execution_state: string }>("SELECT id, execution_state FROM execution_attempt WHERE task_id = ?", [task])!;
  const stop = async (task: string) => {
    expect(owner("request_stop", { attempt_id: attemptOf(task).id }, { scope: { task }, expected_rev: rev(task) })).toMatchObject({ status: "ok" });
    await t.imperium.tick();
  };
  const spawns = () => t.h.fake.calls.filter((call) => call.method === "threads.spawn").length;
  return { t, tasks, ready, launch, stop, change, attemptOf, spawns };
}

describe("удержание после остановки удержанных попыток (D1205)", () => {
  it("перезапуск с двумя удержанными: остановил оба — удержание снято само, новый пуск идёт", async () => {
    const w = await restartedWithTwoHeld();
    expect(w.t.imperium.status()).toMatchObject({ held: true, pending: 2 });
    expect(w.spawns()).toBe(0);
    await w.stop(w.tasks[0]!);
    // Один удержанный остался — он ждёт решения владельца.
    expect(w.t.imperium.status()).toMatchObject({ held: true });
    expect(w.t.imperium.status().pending_held).toHaveLength(1);
    await w.stop(w.tasks[1]!);
    expect(w.t.imperium.status()).toMatchObject({ held: false, pending_held: [] });
    // Остановленные никуда не ушли.
    expect(w.spawns()).toBe(0);
    const next = w.ready("Третья");
    await w.launch(next);
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(w.spawns()).toBe(1);
    });
    expect(w.attemptOf(next).execution_state).toBe("dispatching");
  });

  it("исход одного пуска неясен: остановил удержанный — удержание снято, неясный второй раз не уходит (D1211)", async () => {
    const w = await restartedWithTwoHeld("t1");
    expect(w.t.imperium.status()).toMatchObject({ held: true, unknown: 1 });
    expect(w.t.imperium.status().pending_held).toHaveLength(1);
    await w.stop(w.tasks[1]!);
    expect(w.t.imperium.status()).toMatchObject({ held: false, unknown: 1, pending_held: [] });
    const lost = () => w.t.port.all("SELECT kind, state, attempts FROM outbox WHERE state = 'unknown'");
    const ticks = async () => {
      for (let at = 0; at < 3; at += 1) await w.t.imperium.tick();
    };
    await ticks();
    expect([w.spawns(), lost()]).toEqual([0, [{ kind: "thread.spawn", state: "unknown", attempts: 1 }]]);
    // Неясный остаётся у своей задачи: попытка не закрыта.
    expect(["stopped", "failed", "completed"]).not.toContain(w.attemptOf("t1").execution_state);
    const next = w.ready("Третья");
    await w.launch(next);
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(w.spawns()).toBe(1);
    });
    await ticks();
    const prompts = w.t.h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => (call.args as { prompt: string }).prompt);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Третья");
    // И следующий запуск плагина его не отправляет.
    await w.t.reload();
    await vi.waitFor(() => expect(nodeIdentity.state().status).toBe("ready"));
    await ticks();
    expect([w.spawns(), lost()]).toEqual([0, [{ kind: "thread.spawn", state: "unknown", attempts: 1 }]]);
    expect(w.t.imperium.status()).toMatchObject({ held: false, unknown: 1 });
  });
});
