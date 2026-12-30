// T1420-r1, находка 1: заморозка отложенного повтора не объявляет «треда не будет», если хост уже вызывался.
// Тред создан, ответ потерян, повтор в очереди; настоящая сверка, настоящий диспетчер, fake-bb.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHarness, FULL, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { reconcile, reconcileOnStart } from "../dispatch/reconcile.ts";
import { recoverSpawningDispatches, runSpawn } from "../dispatch/spawn-flow.ts";
import { adapterError } from "../../ports/index.ts";
import { recoverStops } from "./cancel.ts";
import { freezeNew } from "./freeze.ts";
import { requestStop } from "./request-stop.ts";

let h: Harness;
beforeEach(() => void (h = createHarness()));
afterEach(() => {
  vi.restoreAllMocks();
  h.close();
});

const spawns = () => h.fake.calls.filter((c) => c.method === "threads.spawn").length;
const spawnRow = () => h.sql("SELECT state, last_error, attempts FROM outbox WHERE kind = 'thread.spawn'");
const record = () => h.one("SELECT state, thread_id, last_error_code FROM remote_dispatch");
const attempt = () => h.one("SELECT execution_state FROM execution_attempt");
const questions = () => h.sql("SELECT id FROM question WHERE status = 'open'").length;
const recover = () => expect(h.uow.run((tx) => recoverStops(tx, h.deps)).ok).toBe(true);
const freeze = () => expect(h.uow.run((tx) => void freezeNew(tx, { kind: "project", id: "p1" }, 1)).ok).toBe(true);

/** Тред создан, ответ потерян, сверка его не увидела и поставила повтор. Возвращает тред и снятие «слепоты» хоста. */
async function retryQueued() {
  const thread = await h.loseResponse();
  const hidden = vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
  await reconcile(h.deps, "d1");
  h.fake.clock.advance(30_000);
  const second = await reconcile(h.deps, "d1");
  expect(second.ok && second.value.result).toBe("retry_scheduled");
  expect(spawnRow()).toEqual([{ state: "pending", last_error: "absent_confirmed", attempts: 1 }]);
  return { thread, show: () => hidden.mockRestore() };
}

/** Порядок старта: разбор остановок раньше сверки. */
async function restart() {
  expect(createOutboxRepository(h.uow).recoverOnStart(h.fake.clock.now()).ok).toBe(true);
  recover();
  expect((await reconcileOnStart(h.deps)).ok).toBe(true);
  await h.dispatcher.tick();
}

describe("заморозка повтора после вызова хоста", () => {
  it("намерение снято, запись и попытка в unknown, а не rejected", async () => {
    await retryQueued();
    freeze();
    recover();
    expect([spawnRow(), record(), attempt()]).toEqual([
      [{ state: "cancelled", last_error: "frozen", attempts: 1 }],
      { state: "unknown", thread_id: null, last_error_code: "frozen" },
      { execution_state: "unknown" },
    ]);
  });

  it("после рестарта тред виден → привязан, создание ровно одно", async () => {
    const { thread, show } = await retryQueued();
    freeze();
    show();
    await restart();
    // Код причины остаётся историей записи: привязка его не стирает.
    expect([record(), spawns()]).toEqual([{ state: "bound", thread_id: thread, last_error_code: "frozen" }, 1]);
  });

  it("после рестарта тред не виден → второй проход сверки спрашивает владельца, создание ровно одно", async () => {
    await retryQueued();
    freeze();
    await restart();
    expect(questions()).toBe(0);
    h.fake.clock.advance(30_000);
    expect((await reconcile(h.deps, "d1")).ok).toBe(true);
    await h.dispatcher.tick();
    expect([record(), spawns(), questions() > 0]).toEqual([{ state: "unknown", thread_id: null, last_error_code: "frozen" }, 1, true]);
  });
});

const OWNER_STOP = { kind: "command", subjectKind: "user", subjectId: "owner", commandId: "c1" } as const;
const askStop = () => expect(h.uow.run((tx) => void requestStop(tx, h.deps, "at1", OWNER_STOP)).ok).toBe(true);
const stopCalls = () => h.fake.calls.filter((c) => c.method === "threads.stop").length;

describe("D852: повтор в очереди после request_stop не уходит — то же правило, что у заморозки", () => {
  it("намерение снято, запись в unknown, создания после команды нет", async () => {
    await retryQueued();
    askStop();
    await h.dispatcher.tick();
    expect([spawnRow(), record(), spawns()]).toEqual([
      [{ state: "cancelled", last_error: "stop_requested", attempts: 1 }], { state: "unknown", thread_id: null, last_error_code: "stop_requested" }, 1,
    ]);
  });

  it("после рестарта тред виден → привязан и остановлен, создание одно", async () => {
    const { thread, show } = await retryQueued();
    askStop();
    show();
    await restart();
    recover();
    await h.dispatcher.tick();
    expect([record(), spawns(), stopCalls()]).toEqual([{ state: "bound", thread_id: thread, last_error_code: "stop_requested" }, 1, 1]);
  });

  it("тред не виден → владелец спрошен, создание одно", async () => {
    await retryQueued();
    askStop();
    await restart();
    h.fake.clock.advance(30_000);
    expect((await reconcile(h.deps, "d1")).ok).toBe(true);
    await h.dispatcher.tick();
    expect([spawns(), questions() > 0]).toEqual([1, true]);
  });

  it("команда до повтора: поставленный сверкой повтор разбор снимает перед выдачей", async () => {
    await h.loseResponse();
    askStop();
    vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
    await reconcile(h.deps, "d1");
    h.fake.clock.advance(30_000);
    await reconcile(h.deps, "d1");
    recover();
    await h.dispatcher.tick();
    expect(spawns()).toBe(1);
  });
});

describe("T1458-rev п.1: первый вызов потерян, повтор хост отклонил — отказ не доказывает, что треда нет", () => {
  const refuseRetry = async () => {
    h.fake.faults.nextSpawn("hang-create-later");
    expect(runSpawn(h.deps, "d1", FULL).ok).toBe(true);
    await h.dispatcher.tick();
    await reconcile(h.deps, "d1");
    h.fake.clock.advance(30_000);
    const second = await reconcile(h.deps, "d1");
    expect(second.ok && second.value.result).toBe("retry_scheduled");
    vi.spyOn(h.threads, "spawnThread").mockResolvedValue({ ok: false, error: adapterError("AdapterRejected", "host rejected the request: 409 conflict") });
    await h.dispatcher.tick();
  };
  const outcome = () => h.uow.run((tx) => requestStop(tx, h.deps, "at1", OWNER_STOP).outcome);

  it.each(["тред появился до остановки", "тред появился после остановки"])("%s → unconfirmed, после рестарта тред найден и остановлен", async (when) => {
    await refuseRetry();
    expect(record()).toMatchObject({ state: "unknown" });
    if (when.includes("до")) h.fake.controls.completeLateCreations();
    expect(outcome()).toEqual({ ok: true, value: "unconfirmed" });
    if (when.includes("после")) h.fake.controls.completeLateCreations();
    await restart();
    recover();
    await h.dispatcher.tick();
    expect([record(), stopCalls()]).toMatchObject([{ state: "bound" }, 1]);
  });

  it("тот же повтор, исход которого восстанавливает старт: unknown, а не rejected", async () => {
    await retryQueued();
    const claimed = createOutboxRepository(h.uow).claim(h.fake.clock.now(), 1);
    expect(claimed.ok && claimed.value[0]?.attempts).toBe(2);
    expect(createOutboxRepository(h.uow).markFailed(claimed.ok ? claimed.value[0]!.id : "", { now: h.fake.clock.now(), error: "x" }).ok).toBe(true);
    // Команда приходит раньше, чем старт разобрал отказ повтора: подтверждать остановку нечем.
    expect(h.uow.run((tx) => requestStop(tx, h.deps, "at1", OWNER_STOP).outcome)).toEqual({ ok: true, value: "unconfirmed" });
    expect(recoverSpawningDispatches(h.deps).ok).toBe(true);
    expect(record()).toMatchObject({ state: "unknown" });
  });
});
