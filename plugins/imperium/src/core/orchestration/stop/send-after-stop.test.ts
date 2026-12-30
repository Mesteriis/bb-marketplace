// P3D-05e (D881): сообщение в тред остановленной либо останавливаемой попытки не уходит — оно оживило бы исполнителя.
// Настоящие сверка отправки, диспетчер и разбор перед выдачей; fake-bb.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { createOutboxRepository, enqueue } from "../../storage/outbox.ts";
import { reconcileSend } from "../dispatch/message-correlation.ts";
import { reconcile } from "../dispatch/reconcile.ts";
import { recoverStops } from "./cancel.ts";
import { guardStop } from "./issue.ts";
import { requestStop, settleStop } from "./request-stop.ts";

let h: Harness;
let thread: string;
beforeEach(async () => {
  h = createHarness();
  thread = await h.loseResponse();
  expect((await reconcile(h.deps, "d1")).ok).toBe(true);
});
afterEach(() => h.close());

const sends = () => h.fake.calls.filter((c) => c.method === "threads.send").length;
const row = (id: string) => h.one("SELECT state, last_error FROM outbox WHERE id = ?", [id]);
const recover = () => expect(h.uow.run((tx) => recoverStops(tx, h.deps)).ok).toBe(true);
const askStop = () => expect(h.uow.run((tx) => void requestStop(tx, h.deps, "at1", { kind: "command", subjectKind: "user", subjectId: "owner", commandId: "c1" })).ok).toBe(true);
const write = (sql: string) => h.st.port.run(sql);

/** Остановка запрошена, выдана и подтверждена ответом `idle`. */
function stopProven() {
  askStop();
  const claimed = createOutboxRepository(h.uow).claim(h.fake.clock.now(), 10);
  const stop = claimed.ok ? claimed.value.find((r) => r.kind === "thread.stop") : undefined;
  expect(stop && guardStop(h.uow, stop, h.fake.clock)).toBeUndefined();
  expect(h.uow.run((tx) => settleStop(tx, h.deps, stop!, { status: "done", value: { status: "idle" } }).outcome)).toEqual({ ok: true, value: "confirmed" });
}

/** Намерение, поставленное кем угодно: сторож смотрит на строку, а не на того, кто её поставил. */
const put = (id: string, kind: "thread.send" | "node.send", payload: unknown) =>
  expect(h.uow.run((tx) => void enqueue(tx, { id, kind, effectClass: "mutating", payload, dedupeKey: id, targetNodeId: "n2", createdAt: 1, createdBy: "test" })).ok).toBe(true);

/** Отправка с неизвестным исходом: маркер в треде не найден один раз, повтор сверка разрешила бы следующим проходом. */
async function unclear() {
  h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('A','thread.send','mutating',?,'A','unknown',1,0,1,1,'test')", [JSON.stringify({ threadId: thread, text: "продолжай" })]);
  expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "waiting" } });
}
const settle = async () => {
  h.fake.clock.advance(30_000);
  return reconcileSend(h.deps, "A");
};
async function ticksAndRestart() {
  recover();
  await h.dispatcher.tick();
  expect(createOutboxRepository(h.uow).recoverOnStart(h.fake.clock.now()).ok).toBe(true);
  recover();
  await h.dispatcher.tick();
}

describe("D881: сверка не разрешает повтор отправки останавливаемой попытке", () => {
  it.each([
    ["остановка подтверждена", stopProven, "attempt_closed"],
    ["остановка запрошена, не подтверждена", askStop, "attempt_stop_requested"],
  ] as const)("%s → намерение снято с причиной, вызовов отправки 0 и после рестарта", async (_name, stop, reason) => {
    await unclear();
    stop();
    expect(await settle()).toMatchObject({ value: { result: "send_refused" } });
    await ticksAndRestart();
    expect([sends(), row("A")]).toEqual([0, { state: "cancelled", last_error: `${reason} (сверка: absent_confirmed)` }]);
  });

  it("живая попытка: повтор разрешён и уходит, как прежде", async () => {
    await unclear();
    expect(await settle()).toMatchObject({ value: { result: "retry_scheduled" } });
    await ticksAndRestart();
    expect(sends()).toBe(1);
  });
});

describe("D881: ждущая отправка снимается перед выдачей, кто бы её ни поставил", () => {
  it.each([
    ["остановка запрошена", () => askStop(), "attempt_stop_requested"],
    ["остановка запрошена, попытка ушла в unknown", () => (askStop(), write("UPDATE execution_attempt SET execution_state = 'unknown'")), "attempt_stop_requested"],
    ["состояние stop_requested без записанного требования", () => write("UPDATE execution_attempt SET execution_state = 'stop_requested'"), "attempt_stop_requested"],
    ["попытка уже не текущая", () => write("UPDATE task SET current_attempt_id = NULL"), "attempt_closed"],
    ["попытка завершена", () => write("UPDATE execution_attempt SET execution_state = 'finished'"), "attempt_closed"],
    ["задача отменена", () => write("UPDATE task SET phase = 'cancelled'"), "attempt_closed"],
  ] as const)("%s: сообщение в тред снято, вызовов 0", async (_name, close, reason) => {
    put("m1", "thread.send", { threadId: thread, text: "ещё" });
    close();
    recover();
    await h.dispatcher.tick();
    expect([sends(), row("m1")]).toEqual([0, { state: "cancelled", last_error: reason }]);
  });

  it("сообщение узлу о той же попытке снято; требование остановки и чужие сообщения остаются", () => {
    put("to-node", "node.send", { envelope: { kind: "attempt.message", payload: JSON.stringify({ attempt_id: "at1", text: "ещё" }) } });
    put("other-attempt", "node.send", { envelope: { kind: "attempt.message", payload: JSON.stringify({ attempt_id: "ghost" }) } });
    put("not-a-message", "node.send", { envelope: { kind: "attempt.view.request", payload: JSON.stringify({ attempt_id: "at1" }) } });
    put("foreign-thread", "thread.send", { threadId: "owners-own-thread", text: "привет" });
    askStop();
    recover();
    expect([row("to-node"), row("other-attempt"), row("not-a-message"), row("foreign-thread")]).toEqual([
      { state: "cancelled", last_error: "attempt_stop_requested" }, { state: "pending", last_error: null }, { state: "pending", last_error: null }, { state: "pending", last_error: null },
    ]);
  });

  /** Тот же тред занят ещё одной, живой попыткой `at2`. */
  const shareThread = () => {
    write("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_attempt_id, created_at, updated_at, created_by) VALUES ('t2', 'cm1', 'p1', 'т', 'work', 'runnable', 'at2', 1, 1, 'x')");
    write(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_node_id, thread_id, created_at, updated_at, created_by) VALUES ('at2', 't2', 'as2', 1, 'n1', 1, 1, 'running', 'n1', '${thread}', 1, 1, 'x')`);
  };

  it("отправка, приписанная сверкой остановленной попытке, снимается, хотя тред занят и живой", () => {
    put("m1", "thread.send", { threadId: thread, text: "ещё" });
    write("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('send_block:m1', '{\"attemptId\":\"at1\"}', 1, 1, 'x')");
    write("UPDATE execution_attempt SET execution_state = 'finished'");
    shareThread();
    recover();
    expect(row("m1")).toEqual({ state: "cancelled", last_error: "attempt_closed" });
  });

  it("тред занят и живой попыткой: сообщение ей не снимается", () => {
    put("m1", "thread.send", { threadId: thread, text: "ещё" });
    write("UPDATE execution_attempt SET execution_state = 'finished'");
    shareThread();
    recover();
    expect(row("m1")).toEqual({ state: "pending", last_error: null });
  });
});
