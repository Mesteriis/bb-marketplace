// Кто победитель выдачи (ADR-0005 §1 п.6, п.6а; ответ архитектора T1177). Литералы — из таблицы ответа:
// 1) есть строка executor — она обязана быть bound и совпасть по узлу, треду, назначению, epoch и обоим fence;
// 2) строка controller не в bound в проверке не участвует; 3) bound любой стороны с другим тредом запрещает;
// 4) строки executor нет — действуют остальные условия адреса. Команда не уходит в тред, не подтверждённый победителем.
import { afterEach, beforeEach, expect, it } from "vitest";
import { createHarness } from "../../../../tests/support/dispatch-harness.ts";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { createDispatcher } from "../dispatcher/dispatcher.ts";
import { requestStop } from "./request-stop.ts";

let k: Kit;
beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("t", { phase: "work" });
  k.seedAttempt("t", "a", "running");
  k.st.port.run("UPDATE execution_attempt SET thread_node_id='node-2', thread_id='A'");
});
afterEach(() => k.close());

const COLUMNS = { thread_node_id: "node-2", assignment_id: "as-t", epoch: 0, fence_epoch: 4, fence_attempt: 1 };
function record(side: "controller" | "executor", state: string, thread: string | null, over: Partial<typeof COLUMNS> = {}) {
  const v = { ...COLUMNS, ...over };
  k.st.port.run(`INSERT INTO remote_dispatch(dispatch_id,cluster_id,assignment_id,attempt_id,epoch,fence_epoch,fence_attempt,
    correlation_id,payload_hash,side,state,thread_node_id,thread_id,created_at,updated_at,created_by)
    VALUES(?,'cl',?,'a',?,?,?,'origin','hash',?,?,?,?,1,1,'test')`,
    ["d-" + side, v.assignment_id, v.epoch, v.fence_epoch, v.fence_attempt, side, state,
      thread === null ? null : v.thread_node_id, thread]);
}

/** Запрос остановки и настоящий tick: ответ запроса и что дошло до портов. L — node-2 (узел попытки), Rm — node-1. */
async function stop(route: "L" | "Rm") {
  const deps = { nodeId: route === "L" ? "node-2" : "node-1", clock: { now: () => 10000 }, newId: () => "stop-1" };
  const asked = k.uow.run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  if (!asked.ok) throw new Error(asked.error.code);
  const calls: string[] = [];
  const h = createHarness();
  h.dispatcher.stop();
  const dispatcher = createDispatcher({ recoverStops: () => undefined, ...deps, uow: k.uow, outbox: createOutboxRepository(k.uow), isReady: () => true,
    safeMode: () => null,
    threads: { ...h.threads, async stopThread({ threadId }) { calls.push("thread.stop:" + threadId); return { ok: true, value: { status: "idle" } }; } },
    federation: { async sendToNode(node, envelope) {
      calls.push(envelope.kind + ":" + node + ":" + JSON.parse(envelope.payload).thread_id);
      return { ok: true, value: { delivered: true } };
    } } });
  dispatcher.start();
  try {
    expect((await dispatcher.tick()).errors).toEqual([]);
  } finally { dispatcher.stop(); h.close(); }
  return { outcome: asked.value.outcome, calls };
}

const SENT_L = { outcome: "unconfirmed", calls: ["thread.stop:A"] };
const SENT_RM = { outcome: "unconfirmed", calls: ["attempt.stop:node-2:A"] };
const REFUSED = { outcome: "unconfirmed", calls: [] };
const rows = () => k.rows("SELECT id FROM outbox");

it("T1177-1: executor bound на A и controller delivered, L — вызов только A", async () => {
  record("executor", "bound", "A");
  record("controller", "delivered", null);
  expect(await stop("L")).toEqual(SENT_L);
});

it.each(["intent", "delivered", "registered", "spawning", "unknown"])
("T1177-2: только controller в %s, тред на другом узле, Rm — одна отправка attempt.stop", async state => {
  record("controller", state, null);
  expect(await stop("Rm")).toEqual(SENT_RM);
});

it("T1177-3: executor bound на B при треде попытки A, L — отправки нет", async () => {
  record("executor", "bound", "B");
  expect(await stop("L")).toEqual(REFUSED);
  expect(rows()).toEqual([]);
});

// Тред в строке тот же: отказ обязан давать именно не-bound, а не расхождение адреса.
it.each(["registered", "spawning", "unknown", "duplicate_fenced", "terminal"])
("T1177-4: executor в %s — отправки нет на обоих маршрутах", async state => {
  record("executor", state, "A");
  record("controller", "delivered", null);
  expect(await stop("L")).toEqual(REFUSED);
  expect(await stop("Rm")).toEqual(REFUSED);
  expect(rows()).toEqual([]);
});

it("T1177-5: controller bound на B при executor bound на A, L — отправки нет", async () => {
  record("controller", "bound", "B");
  record("executor", "bound", "A");
  expect(await stop("L")).toEqual(REFUSED);
  expect(rows()).toEqual([]);
});

it("T1177-3: единственная строка controller привязана к другому треду — отправки нет", async () => {
  record("controller", "bound", "B");
  expect(await stop("Rm")).toEqual(REFUSED);
});

it.each([{ thread_node_id: "node-9" }, { assignment_id: "other" }, { epoch: 1 }, { fence_epoch: 5 }, { fence_attempt: 2 }])
("T1177-1: executor bound расходится по %j — отправки нет", async over => {
  record("executor", "bound", "A", over);
  expect(await stop("L")).toEqual(REFUSED);
  expect(rows()).toEqual([]);
});

it("T1177-4: строк реестра нет — действуют условия адреса, L", async () => {
  expect(await stop("L")).toEqual(SENT_L);
});
