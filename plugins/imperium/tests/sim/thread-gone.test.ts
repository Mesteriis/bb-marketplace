// P3D-03f: тред привязанной попытки пропал либо остановлен вне Империума. Двойник хоста, настоящие диспетчер и хранилище.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness, type Harness } from "../support/dispatch-harness.ts";
import { reconcile, reconcileOnStart } from "../../src/core/orchestration/dispatch/reconcile.ts";
import { readOnThreadEvent } from "../../src/core/orchestration/dispatch/thread-presence.ts";
import { reconcileSend } from "../../src/core/orchestration/dispatch/message-correlation.ts";

let h: Harness;
afterEach(() => h.close());

const QUESTION = "question:attempt.thread_gone:at1";
const attempt = () => h.one<{ execution_state: string; thread_id: string | null }>("SELECT execution_state, thread_id FROM execution_attempt WHERE id = 'at1'")!;
const task = () => h.one("SELECT availability, block_reason, current_assignment_id FROM task WHERE id = 't1'");
const questions = () => h.sql<{ id: string; status: string; text: string; options_json: string }>("SELECT id, status, text, options_json FROM question ORDER BY id");
const goneEvents = () => h.sql<{ confidence: string; payload_json: string }>("SELECT confidence, payload_json FROM event WHERE action = 'attempt.thread_gone' ORDER BY seq");
const spawnCalls = () => h.fake.calls.filter((c) => c.method === "threads.spawn").length;
const everything = () => ({
  attempt: attempt(), task: task(), questions: questions(),
  events: h.sql("SELECT seq FROM event"), outbox: h.sql("SELECT id, kind, state FROM outbox ORDER BY id"),
});
const pass = async () => {
  const r = await reconcile(h.deps, "d1");
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};
/** `t1`/`as1`/`at1` в `dispatching`, попытка привязана к треду узла `n1`. */
const bound = async (options?: Parameters<typeof createHarness>[0]) => {
  h = createHarness(options);
  const th = await h.loseResponse();
  await pass();
  // Литерал карточки: попытка в `dispatching` (после потерянного ответа стенд оставляет её в `unknown`).
  state("dispatching");
  expect(attempt()).toEqual({ execution_state: "dispatching", thread_id: th });
  return th;
};
const state = (to: string) => h.st.port.run("UPDATE execution_attempt SET execution_state = ? WHERE id = 'at1'", [to]);
const stopThread = async (threadId: string) => expect((await h.threads.stopThread({ threadId })).ok).toBe(true);
const answerGet = (change: { deletedAt?: number }) => {
  const get = h.threads.getThread.bind(h.threads);
  vi.spyOn(h.threads, "getThread").mockImplementation(async (request) => {
    const r = await get(request);
    return r.ok ? { ok: true as const, value: { ...r.value, ...change } } : r;
  });
};
const expectGone = (th: string, reason: string, to: string) => {
  expect(attempt().execution_state).toBe(to);
  expect(task()).toEqual({ availability: "waiting_decision", block_reason: "decision_pending", current_assignment_id: "as1" });
  expect(questions()).toHaveLength(1);
  expect(questions()[0]).toMatchObject({ id: QUESTION, status: "open", text: `orchestration.thread_gone.${reason}` });
  expect(JSON.parse(questions()[0]!.options_json)).toEqual({ code: "attempt.thread_gone", detail: { attemptId: "at1", dispatchId: "d1", reason, thread: { nodeId: "n1", threadId: th } } });
  expect(goneEvents().map((e) => [e.confidence, JSON.parse(e.payload_json)])).toEqual([
    ["observed", { attempt_id: "at1", reason, thread: { nodeId: "n1", threadId: th }, observed_at: h.fake.clock.now() }],
  ]);
};

describe("P3D-03f: сквозной литерал", () => {
  it("архив без события: lost, waiting_decision, один вопрос и событие; второй проход и возврат из архива +0; spawn 1", async () => {
    const th = await bound();
    h.fake.controls.archiveThread(th);
    expect(await pass()).toEqual({ result: "thread_gone", thread: { nodeId: "n1", threadId: th } });
    expectGone(th, "archived", "lost");

    const after = everything();
    await pass();
    expect(everything()).toEqual(after);
    await h.dispatcher.tick();
    expect(everything()).toEqual(after);
    expect(spawnCalls()).toBe(1);

    const unarchived = await h.threads.getThread({ threadId: th });
    if (!unarchived.ok) throw new Error("read failed");
    vi.spyOn(h.threads, "getThread").mockResolvedValue({ ok: true, value: { ...unarchived.value, archivedAt: null } });
    await pass();
    expect(everything()).toEqual(after);
  });

  it("то же на старте сверки", async () => {
    const th = await bound();
    h.fake.controls.archiveThread(th);
    expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: true });
    expectGone(th, "archived", "lost");
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
  });
});

describe("P3D-03f: строки таблицы исходов", () => {
  it("удалённый тред (снимок с deletedAt) → lost, deleted", async () => {
    const th = await bound();
    answerGet({ deletedAt: 7 });
    await pass();
    expectGone(th, "deleted", "lost");
  });

  it("getThread отвечает 404 → lost, not_found", async () => {
    const th = await bound();
    h.fake.controls.deleteThread(th);
    await pass();
    expectGone(th, "not_found", "lost");
  });

  it("ответ «тред не найден» — удавшееся чтение: счётчик отказов записи сброшен", async () => {
    const th = await bound();
    h.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('dispatch_read_fail:d1', ?, 1, 1, 'x')", [JSON.stringify({ code: "invalid_response", count: 2 })]);
    h.fake.controls.deleteThread(th);
    await pass();
    expect(h.one("SELECT value FROM meta WHERE key = 'dispatch_read_fail:d1'")).toBeUndefined();
  });

  it("stopping без требования остановки → stopped, stopped_outside", async () => {
    const th = await bound();
    await stopThread(th);
    await pass();
    expectGone(th, "stopped_outside", "stopped");
  });

  it("stopping по намерению остановки Империума → записей 0", async () => {
    const th = await bound();
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, created_at, updated_at, created_by) VALUES ('s1', 'thread.stop', 'idempotent', ?, 'stop:at1', 'pending', 0, 1, 1, 'x')", [JSON.stringify({ threadId: th })]);
    await stopThread(th);
    const before = everything();
    await pass();
    expect(everything()).toEqual(before);
  });

  it.each(["pending", "inflight", "unknown", "done"])("намерение остановки в состоянии %s — требование: stopping наш, записей 0", async (outboxState) => {
    const th = await bound();
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, created_at, updated_at, created_by) VALUES ('s1', 'thread.stop', 'idempotent', ?, 'stop:at1', ?, 1, 1, 1, 'x')", [JSON.stringify({ threadId: th }), outboxState]);
    await stopThread(th);
    const before = everything();
    await pass();
    expect(everything()).toEqual(before);
  });

  it("отменённое намерение остановки требованием не считается → stopped_outside", async () => {
    const th = await bound();
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, created_at, updated_at, created_by) VALUES ('s1', 'thread.stop', 'idempotent', ?, 'stop:at1', 'cancelled', 0, 1, 1, 'x')", [JSON.stringify({ threadId: th })]);
    await stopThread(th);
    await pass();
    expectGone(th, "stopped_outside", "stopped");
  });

  it("stop_requested при удалённом треде → stopped, вопросов 0", async () => {
    const th = await bound();
    state("stop_requested");
    h.fake.controls.deleteThread(th);
    await pass();
    expect(attempt().execution_state).toBe("stopped");
    expect(questions()).toEqual([]);
    expect(goneEvents()).toEqual([]);
  });

  it.each([["таймаут", { code: "AdapterTimeout" as const, message: "t" }], ["отказ хоста", { code: "AdapterRejected" as const, message: "t", reason: "invalid_response" as const }]])(
    "%s чтения — попытка, задача, вопросы и события без изменений", async (_name, error) => {
      const th = await bound();
      h.fake.controls.archiveThread(th);
      vi.spyOn(h.threads, "getThread").mockResolvedValue({ ok: false, error });
      const before = everything();
      await pass();
      await pass();
      expect(everything()).toEqual(before);
    });

  it("idle без требования остановки → записей 0 (названный предел)", async () => {
    const th = await bound();
    await stopThread(th);
    h.fake.controls.confirmStop(th);
    const before = everything();
    await pass();
    expect(everything()).toEqual(before);
  });

  it("тред в архиве, но попытка уже закрыта (finished) → тред не читается, записей 0", async () => {
    const th = await bound();
    state("finished");
    h.fake.controls.archiveThread(th);
    const read = vi.spyOn(h.threads, "getThread");
    const before = everything();
    await pass();
    expect(everything()).toEqual(before);
    expect(read).not.toHaveBeenCalled();
  });
});

describe("P3D-03f: свежая транзакция после чтения хоста", () => {
  const during = (change: () => void) => {
    const get = h.threads.getThread.bind(h.threads);
    vi.spyOn(h.threads, "getThread").mockImplementationOnce(async (request) => {
      const r = await get(request);
      change();
      return r;
    });
  };

  it.each([
    ["попытка заменена новой", "UPDATE task SET current_attempt_id = 'at9'"],
    ["сменилась эпоха назначения", "UPDATE assignment SET epoch = 4"],
    ["сменился fence", "UPDATE execution_attempt SET fence_attempt = 2 WHERE id = 'at1'"],
    ["сменилась привязка", "UPDATE remote_dispatch SET thread_id = 'other' WHERE dispatch_id = 'd1'"],
  ])("%s за время чтения → записей 0", async (_name, sql) => {
    const th = await bound();
    h.fake.controls.archiveThread(th);
    let before: ReturnType<typeof everything>;
    during(() => {
      h.st.port.run(sql);
      before = everything();
    });
    await pass();
    expect(everything()).toEqual(before!);
  });

  it("сбой записи события → попытка и задача прежние, вопроса нет", async () => {
    const th = await bound();
    h.fake.controls.archiveThread(th);
    h.st.port.run("CREATE TRIGGER refuse_gone BEFORE INSERT ON event WHEN NEW.action = 'attempt.thread_gone' BEGIN SELECT RAISE(ABORT, 'no'); END");
    const before = everything();
    expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: false });
    expect(everything()).toEqual(before);
  });
});

describe("P3D-03f: событие хоста — только повод прочитать раньше", () => {
  it("thread.archived доставлено → чтение сразу, исход тот же", async () => {
    const th = await bound();
    h.fake.controls.archiveThread(th);
    expect(await readOnThreadEvent(h.deps, { name: "thread.archived", threadId: th })).toMatchObject({ ok: true });
    expectGone(th, "archived", "lost");
  });

  it.each(["thread.archived", "thread.deleted", "experimental_thread.settled"])("%s без подтверждения чтением (тред на месте) → записей 0", async (name) => {
    const th = await bound();
    const before = everything();
    const read = vi.spyOn(h.threads, "getThread");
    expect(await readOnThreadEvent(h.deps, { name, threadId: th })).toMatchObject({ ok: true });
    expect(read).toHaveBeenCalledTimes(1);
    expect(everything()).toEqual(before);
  });

  it("чужой тред и прочее событие — ни чтения, ни записей", async () => {
    const th = await bound();
    h.fake.controls.archiveThread(th);
    const read = vi.spyOn(h.threads, "getThread");
    await readOnThreadEvent(h.deps, { name: "thread.archived", threadId: "other" });
    await readOnThreadEvent(h.deps, { name: "thread.idle", threadId: th });
    expect(read).not.toHaveBeenCalled();
    expect(questions()).toEqual([]);
  });
});

describe("P3D-03f: открытый вопрос о треде запрещает автоповтор", () => {
  it.each([["attempt.thread_gone", QUESTION], ["dispatch.reconcile_stuck", "question:dispatch.reconcile_stuck:d1"]])("запись unknown при открытом %s — повтора нет", async (_code, id) => {
    h = createHarness();
    await h.hang();
    await pass();
    h.fake.clock.advance(30_000);
    h.st.port.run("INSERT INTO question (id, campaign_id, addressee, text, status, created_at, updated_at, created_by) VALUES (?, 'cm1', 'owner', 'x', 'open', 1, 1, 'x')", [id]);
    expect(await pass()).toEqual({ result: "unknown_attempt_state" });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
  });
});

describe("P3D-03f r1: открытый вопрос о треде держит задачу после снятия неизвестной отправки", () => {
  const sendState = () => h.one("SELECT state FROM outbox WHERE id = 'A'");
  const marks = () => h.sql("SELECT key FROM meta WHERE key LIKE 'send_block:%'");
  const unknownSend = async (threadId: string) => {
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('A', 'thread.send', 'mutating', ?, 'A', 'unknown', 1, 0, 1, 1, 'x')", [JSON.stringify({ threadId })]);
    await reconcileSend(h.deps, "A");
    h.fake.clock.advance(30_000);
    expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "reconciliation_required" } });
  };
  const causes = [
    ["тред в архиве", "lost", (th: string) => { h.fake.controls.archiveThread(th); return Promise.resolve(); }],
    ["тред остановлен вне Империума", "stopped", stopThread],
  ] as const;

  it.each(causes)("%s, пока отправка неизвестна: после её разрешения задача waiting_decision, не runnable и не unknown", async (_name, to, lose) => {
    const th = await bound({ sideEffecting: true });
    state("running");
    await unknownSend(th);
    expect(task()).toMatchObject({ availability: "unknown", block_reason: "unknown_attempt_state" });
    await h.threads.sendToThread({ threadId: th, text: "⟦imperium:msg:A⟧" });
    await lose(th);
    expect(await pass()).toMatchObject({ result: "thread_gone" });
    expect(attempt().execution_state).toBe(to);

    expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "done" } });
    expect(sendState()).toEqual({ state: "done" });
    expect(marks()).toEqual([]);
    expect(task()).toEqual({ availability: "waiting_decision", block_reason: "decision_pending", current_assignment_id: "as1" });
    expect(h.sql("SELECT id, status FROM question WHERE id = ?", [QUESTION])).toEqual([{ id: QUESTION, status: "open" }]);
    await pass();
    expect(task()).toMatchObject({ availability: "waiting_decision", block_reason: "decision_pending" });
    expect(spawnCalls()).toBe(1);
  });

  it.each(causes)("%s раньше неизвестной отправки: задача остаётся waiting_decision", async (_name, to, lose) => {
    const th = await bound({ sideEffecting: true });
    state("running");
    await h.threads.sendToThread({ threadId: th, text: "привет" });
    await lose(th);
    await pass();
    expect(attempt().execution_state).toBe(to);
    await unknownSend(th);
    vi.spyOn(h.threads, "listQueuedMessages").mockResolvedValue({ ok: true, value: [{ id: "q1", text: "⟦imperium:msg:A⟧" }] } as never);
    expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "done" } });
    expect(task()).toEqual({ availability: "waiting_decision", block_reason: "decision_pending", current_assignment_id: "as1" });
  });

  it("две неизвестные отправки: задача меняется только после разрешения последней", async () => {
    const th = await bound({ sideEffecting: true });
    state("running");
    await unknownSend(th);
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('B', 'thread.send', 'mutating', ?, 'B', 'unknown', 1, 0, 1, 1, 'x')", [JSON.stringify({ threadId: th })]);
    await reconcileSend(h.deps, "B");
    h.fake.clock.advance(30_000);
    await reconcileSend(h.deps, "B");
    await h.threads.sendToThread({ threadId: th, text: "⟦imperium:msg:A⟧" });
    await h.threads.sendToThread({ threadId: th, text: "⟦imperium:msg:B⟧" });
    await stopThread(th);
    await pass();
    await reconcileSend(h.deps, "A");
    expect(task()).toMatchObject({ availability: "unknown", block_reason: "unknown_attempt_state" });
    await reconcileSend(h.deps, "B");
    expect(task()).toMatchObject({ availability: "waiting_decision", block_reason: "decision_pending" });
  });

  it("прежний блок старше решения по треду (approval_required) возвращается как был", async () => {
    const th = await bound({ sideEffecting: true });
    state("running");
    h.st.port.run("UPDATE task SET availability = 'waiting_decision', block_reason = 'approval_required' WHERE id = 't1'");
    await unknownSend(th);
    await h.threads.sendToThread({ threadId: th, text: "⟦imperium:msg:A⟧" });
    await stopThread(th);
    await pass();
    await reconcileSend(h.deps, "A");
    expect(task()).toMatchObject({ availability: "waiting_decision", block_reason: "approval_required" });
  });

  // Закрытый вопрос задачу не держит: у обеих причин снятие отправки возвращает прежнее состояние, вечной unknown нет.
  it.each(causes)("%s, вопрос уже закрыт: снятие отправки возвращает прежнее состояние задачи", async (_name, _to, lose) => {
    const th = await bound({ sideEffecting: true });
    state("running");
    await unknownSend(th);
    await h.threads.sendToThread({ threadId: th, text: "⟦imperium:msg:A⟧" });
    await lose(th);
    await pass();
    h.st.port.run("UPDATE question SET status = 'answered' WHERE id = ?", [QUESTION]);
    await reconcileSend(h.deps, "A");
    expect(task()).toMatchObject({ availability: "runnable", block_reason: null });
  });

  it("попытка завершена (finished) при открытом вопросе — «неизвестно» не снимается", async () => {
    const th = await bound({ sideEffecting: true });
    state("running");
    await unknownSend(th);
    await h.threads.sendToThread({ threadId: th, text: "⟦imperium:msg:A⟧" });
    await stopThread(th);
    await pass();
    state("finished");
    await reconcileSend(h.deps, "A");
    expect(task()).toMatchObject({ availability: "unknown", block_reason: "unknown_attempt_state" });
  });

  it("остановленная попытка без вопроса о треде: блок отправки закрытой попытки не снимается", async () => {
    const th = await bound({ sideEffecting: true });
    state("running");
    await unknownSend(th);
    await h.threads.sendToThread({ threadId: th, text: "⟦imperium:msg:A⟧" });
    state("stopped");
    await reconcileSend(h.deps, "A");
    expect(task()).toMatchObject({ availability: "unknown", block_reason: "unknown_attempt_state" });
  });

  it("задача на паузе владельца: остановленный тред паузу не снимает", async () => {
    const th = await bound({ sideEffecting: true });
    state("running");
    await unknownSend(th);
    await h.threads.sendToThread({ threadId: th, text: "⟦imperium:msg:A⟧" });
    await stopThread(th);
    await pass();
    h.st.port.run("UPDATE task SET availability = 'paused', block_reason = 'paused_by_owner' WHERE id = 't1'");
    await reconcileSend(h.deps, "A");
    expect(task()).toMatchObject({ availability: "paused", block_reason: "paused_by_owner" });
  });
});

// Пробелы тестов, найденные QA по P3D-03f: по случаю на каждую выжившую мутацию.
describe("P3D-03f: границы, найденные приёмкой", () => {
  it("отвеченный вопрос о треде (строка 3): следующий проход записей не даёт и задачу заново не блокирует", async () => {
    const th = await bound();
    h.fake.controls.archiveThread(th);
    await pass();
    h.st.port.run("UPDATE question SET status = 'answered' WHERE id = ?", [QUESTION]);
    h.st.port.run("UPDATE task SET availability = 'runnable', block_reason = NULL WHERE id = 't1'");
    const before = everything();
    await pass();
    expect(everything()).toEqual(before);
  });

  it.each([
    ["остановка другого треда требованием для этого не считается", "thread-other", "done"],
    ["неудавшаяся остановка требованием не считается", undefined, "failed"],
  ])("%s → stopped_outside", async (_name, other, outboxState) => {
    const th = await bound();
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, created_at, updated_at, created_by) VALUES ('s9', 'thread.stop', 'idempotent', ?, 'stop:other', ?, 1, 1, 1, 'x')", [JSON.stringify({ threadId: other ?? th }), outboxState]);
    await stopThread(th);
    await pass();
    expectGone(th, "stopped_outside", "stopped");
  });

  it("попытка в awaiting_input наблюдается: тред в архиве → lost (выход (1))", async () => {
    const th = await bound();
    state("awaiting_input");
    h.fake.controls.archiveThread(th);
    await pass();
    expectGone(th, "archived", "lost");
  });

  it("событие хоста о треде с тем же идентификатором на чужом узле записи не находит: ни чтения, ни записей", async () => {
    const th = await bound();
    h.st.port.run("UPDATE remote_dispatch SET thread_node_id = 'n2' WHERE dispatch_id = 'd1'");
    h.fake.controls.archiveThread(th);
    const read = vi.spyOn(h.threads, "getThread");
    const before = everything();
    expect(await readOnThreadEvent(h.deps, { name: "thread.archived", threadId: th })).toMatchObject({ ok: true });
    expect([read.mock.calls.length, everything()]).toEqual([0, before]);
  });
});
