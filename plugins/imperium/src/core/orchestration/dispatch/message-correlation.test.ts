// P3D-02c • T655-03
import { expect, it, onTestFinished } from "vitest";
import { createHarness, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { checkObservedModel, readDispatch, restoreDuplicateQuestion } from "./registry.ts";
import { reconcile, reconcileOnStart } from "./reconcile.ts";
import { reconcileSend } from "./message-correlation.ts";
import { changeCurrentWork } from "./current-work.ts";

function pending(h: Harness, threadId: string, id: string) {
  h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES (?,'thread.send','mutating',?,?,'unknown',1,0,1,1,'test')", [id, JSON.stringify({ threadId }), id]);
}

async function setup(together = false, priorDecision = false) {
  const h = createHarness({ sideEffecting: true });
  onTestFinished(() => h.close());
  const threadId = await h.loseResponse();
  expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: true });
  if (priorDecision) h.st.port.run("UPDATE task SET availability='waiting_decision',block_reason='decision_pending'");
  pending(h, threadId, "A");
  await reconcileSend(h.deps, "A");
  h.fake.clock.advance(30_000);
  expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "reconciliation_required" } });
  const observation = { nodeId: "n1", threadId, model: "other" };
  if (!together) {
    expect(h.uow.run(tx => checkObservedModel(tx, h.deps, "d1", observation, "other"))).toMatchObject({ ok: true });
    expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "stopped" });
  }
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:A⟧" });
  return { h, observation };
}

function delivery(h: Harness) {
  return h.one(`SELECT state, EXISTS(SELECT 1 FROM meta WHERE key='send_block:A') mark,
    (SELECT status FROM question WHERE id='question:send.reconciliation_required:A') status FROM outbox WHERE id='A'`);
}
const closed = { state: "done", mark: 0, status: "superseded" };
const task = (h: Harness) => h.one("SELECT availability,block_reason FROM task");

it.each([false, true])("T655-03 подтверждение A, одновременные факты %s", async together => {
  const { h, observation } = await setup(together);
  expect(await reconcileSend(h.deps, "A", together ? observation : undefined)).toMatchObject({ value: { result: "done" } });
  for (const restart of [false, true]) {
    if (restart) expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: true });
    expect(delivery(h)).toEqual(closed);
    expect(task(h)).toEqual({ availability: "blocked", block_reason: "model_unavailable" });
    expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "stopped" });
  }
  expect(h.uow.run(tx => changeCurrentWork(tx, { attempt_id: "at1", assignment_id: "as1", epoch: 3, fence_epoch: 3, fence_attempt: 1 }, { kind: "result", attemptTo: "finished" }, 1))).toMatchObject({ value: { allow: false, reason: "attempt_terminal" } });
});

it("B удерживает unknown до последнего маркера", async () => {
  const { h, observation } = await setup();
  pending(h, observation.threadId, "B");
  await reconcileSend(h.deps, "A");
  expect(delivery(h)).toEqual(closed);
  expect(task(h)).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
  await h.threads.sendToThread({ threadId: observation.threadId, text: "⟦imperium:msg:B⟧" });
  await reconcileSend(h.deps, "B");
  expect(task(h)).toEqual({ availability: "blocked", block_reason: "model_unavailable" });
});

it.each([
  "UPDATE task SET current_attempt_id='at2'",
  "UPDATE task SET phase='accepted'",
  "UPDATE task SET availability='paused',block_reason='paused_by_owner'",
  "UPDATE execution_attempt SET fence_attempt=2",
  "UPDATE execution_attempt SET thread_id='Y'",
  "UPDATE execution_attempt SET thread_node_id='n2'",
  "UPDATE assignment SET epoch=4",
  "UPDATE assignment SET task_id='t2'",
  "UPDATE task SET current_assignment_id='as2'",
  "UPDATE remote_dispatch SET last_error_code=NULL",
  "UPDATE remote_dispatch SET thread_id='other'",
  "UPDATE remote_dispatch SET fence_epoch=4",
])("подтверждение меняет только историю при %s", async sql => {
  const { h } = await setup();
  h.st.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by)
    VALUES ('at2', 't1', 'as1', 2, 'n1', 3, 2, 'running', 1, 1, 'x')`);
  h.st.port.run(sql);
  const before = h.one("SELECT * FROM task");
  const attempts = h.sql("SELECT * FROM execution_attempt");
  await reconcileSend(h.deps, "A");
  expect(delivery(h)).toEqual(closed);
  expect(h.one("SELECT * FROM task")).toEqual(before);
  expect(h.sql("SELECT * FROM execution_attempt")).toEqual(attempts);
});

it("сбой закрытия вопроса откатывает пересчёт, метку и outbox", async () => {
  const { h } = await setup();
  h.st.port.run("CREATE TRIGGER fail BEFORE UPDATE ON question BEGIN SELECT RAISE(ABORT,'fail'); END");
  expect(await reconcileSend(h.deps, "A")).toMatchObject({ ok: false });
  expect(delivery(h)).toEqual({ state: "unknown", mark: 1, status: "open" });
  expect(task(h)).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
});

it("одновременные факты — остановка видит закрытую доставку, сбой остановки откатывает всё", async () => {
  const { h, observation } = await setup(true);
  h.st.port.run(`CREATE TRIGGER stop_failure BEFORE UPDATE OF execution_state ON execution_attempt
    WHEN NEW.execution_state='stopped' AND (SELECT state FROM outbox WHERE id='A')='done'
      AND NOT EXISTS (SELECT 1 FROM meta WHERE key='send_block:A')
      AND (SELECT status FROM question WHERE id='question:send.reconciliation_required:A')='superseded'
    BEGIN SELECT RAISE(ABORT,'stop failed'); END`);
  expect(await reconcileSend(h.deps, "A", observation)).toMatchObject({ ok: false });
  expect(delivery(h)).toEqual({ state: "unknown", mark: 1, status: "open" });
  expect(task(h)).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
  expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "unknown" });
  expect(h.sql("SELECT id FROM outbox WHERE kind='thread.stop'")).toEqual([]);
});

const decision = { availability: "waiting_decision", block_reason: "decision_pending" };
const paused = { availability: "paused", block_reason: "paused_by_owner" };
const unknown = { availability: "unknown", block_reason: "unknown_attempt_state" };
const model = { availability: "blocked", block_reason: "model_unavailable" };
const runnable = { availability: "runnable", block_reason: null };

function duplicate(h: Harness) {
  expect(h.uow.run(tx => restoreDuplicateQuestion(tx, h.deps, readDispatch(tx, "d1")!, ["n1:Y"]))).toMatchObject({ ok: true });
}

function expectResolved(h: Harness, expected: typeof decision) {
  expect(delivery(h)).toEqual(closed);
  expect(h.one("SELECT status FROM question WHERE id='question:duplicate_thread_needs_owner:d1'")).toEqual({ status: "open" });
  expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "stopped" });
  expect(task(h)).toEqual(expected);
}

it.each([false, true])("T731-01 открытый дубликат, совместное наблюдение %s", async together => {
  const { h, observation } = await setup(true);
  duplicate(h);
  if (!together) expect(h.uow.run(tx => checkObservedModel(tx, h.deps, "d1", observation, "other"))).toMatchObject({ ok: true });
  expect(task(h)).toEqual(unknown);
  expect(await reconcileSend(h.deps, "A", together ? observation : undefined)).toMatchObject({ value: { result: "done" } });
  expectResolved(h, decision);
  expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: true });
  expectResolved(h, decision);
});

// M — ModelMismatch, A — подтверждение, Q — вопрос о дубликате, P — пауза.
// В каждой строке задано состояние после каждого факта. После остановки новый Q
// сам по себе не вправе менять задачу, пересчёт разрешён только при закрытии A.
it.each([
  ["MAQP", unknown, model, model, paused], ["MAPQ", unknown, model, paused, paused],
  ["MQAP", unknown, unknown, decision, paused], ["MQPA", unknown, unknown, paused, paused],
  ["MPAQ", unknown, paused, paused, paused], ["MPQA", unknown, paused, paused, paused],
  ["AMQP", runnable, model, model, paused], ["AMPQ", runnable, model, paused, paused],
  ["AQMP", runnable, decision, decision, paused], ["AQPM", runnable, decision, paused, paused],
  ["APMQ", runnable, paused, paused, paused], ["APQM", runnable, paused, paused, paused],
  ["QMAP", unknown, unknown, decision, paused], ["QMPA", unknown, unknown, paused, paused],
  ["QAMP", unknown, decision, decision, paused], ["QAPM", unknown, decision, paused, paused],
  ["QPMA", unknown, paused, paused, paused], ["QPAM", unknown, paused, paused, paused],
  ["PMAQ", paused, paused, paused, paused], ["PMQA", paused, paused, paused, paused],
  ["PAMQ", paused, paused, paused, paused], ["PAQM", paused, paused, paused, paused],
  ["PQMA", paused, paused, paused, paused], ["PQAM", paused, paused, paused, paused],
] as const)("T731-01 порядок %s", async (order, ...states) => {
  const { h, observation } = await setup(true);
  for (const [i, fact] of [...order].entries()) {
    switch (fact) {
      case "Q": duplicate(h); break;
      case "P": h.st.port.run("UPDATE task SET availability='paused',block_reason='paused_by_owner',rev=rev+1"); break;
      case "M": expect(h.uow.run(tx => checkObservedModel(tx, h.deps, "d1", observation, "other"))).toMatchObject({ ok: true }); break;
      case "A": expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "done" } }); break;
    }
    expect(task(h), order.slice(0, i + 1)).toEqual(states[i]);
  }
  expectResolved(h, paused);
  expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: true });
  expectResolved(h, paused);
});

it.each(["stoppedTask", "epoch", "fence_attempt"])("T730-01 без поля %s события остановки пересчёт запрещён", async field => {
  const { h, observation } = await setup(true);
  const run = h.st.port.run.bind(h.st.port);
  h.st.port.run = (sql, args) => run(sql, args?.map(value => {
    if (typeof value !== "string" || !value.includes('"stoppedTask"')) return value;
    const payload = JSON.parse(value);
    delete payload[field];
    return JSON.stringify(payload);
  }));
  expect(h.uow.run(tx => checkObservedModel(tx, h.deps, "d1", observation, "other"))).toMatchObject({ ok: true });
  h.st.port.run = run;
  expect(h.one("SELECT execution_state FROM execution_attempt")).toEqual({ execution_state: "stopped" });
  const before = h.one("SELECT * FROM task");
  expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "done" } });
  expect(delivery(h)).toEqual(closed);
  expect(h.one("SELECT * FROM task")).toEqual(before);
});

it("T730-01 m16: сохранённый decision_pending старше model_unavailable", async () => {
  const { h } = await setup(false, true);
  expect(task(h)).toEqual(unknown);
  expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "done" } });
  expect(delivery(h)).toEqual(closed);
  expect(task(h)).toEqual(decision);
});

// P3D-03e: открытие раунда для отправки без исхода (R-08 и с известной попыткой).
const openedBodies = (h: Harness) =>
  h.sql<{ correlation_id: string; entity_refs_json: string; payload_json: string }>("SELECT correlation_id, entity_refs_json, payload_json FROM event WHERE action = 'reconcile.opened' ORDER BY seq")
    .map((e) => ({ correlation: e.correlation_id, refs: JSON.parse(e.entity_refs_json) as unknown, body: JSON.parse(e.payload_json) as unknown }));
const count = (h: Harness, action: string) => h.sql("SELECT 1 AS x FROM event WHERE action = ?", [action]).length;

/** Тред, не принадлежащий ни одной записи dispatch: попытка отправки неизвестна. */
const stranger = (h: Harness) => h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });

async function lostSend(h: Harness, threadId: string, payload: Record<string, unknown>) {
  h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('A','thread.send','mutating',?,'A','unknown',1,0,1,1,'test')", [JSON.stringify({ threadId, ...payload })]);
  await reconcileSend(h.deps, "A");
  h.fake.clock.advance(30_000);
  return reconcileSend(h.deps, "A");
}

it.each([
  ["с projectId в намерении", { projectId: "p1" }, { project_id: "p1" }],
  ["без projectId", {}, {}],
])("(5) R-08 %s: событие открытия без вопроса, строк question +0, повтор — без новых событий", async (_name, payload, scope) => {
  const h = createHarness();
  onTestFinished(() => h.close());
  expect(await lostSend(h, stranger(h), payload)).toMatchObject({ value: { result: "reconciliation_required" } });
  expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "reconciliation_required" } });
  expect([count(h, "send.reconciliation_required"), count(h, "reconcile.opened")]).toEqual([1, 1]);
  expect(openedBodies(h)).toEqual([{
    correlation: "send:A", refs: [{ type: "outbox", id: "A", rev: 0 }],
    body: { intent_id: "A", kind: "send", attempt_id: null, dispatch_id: null, dispatch_rev: null, question_id: null, scope, candidates: [] },
  }]);
  expect(h.sql("SELECT id FROM question")).toEqual([]);
});

it("отправка пишущей попытки: одно событие с вопросом, попыткой и записью dispatch", async () => {
  const h = createHarness({ sideEffecting: true });
  onTestFinished(() => h.close());
  const threadId = await h.loseResponse();
  await reconcile(h.deps, "d1");
  expect(await lostSend(h, threadId, {})).toMatchObject({ value: { result: "reconciliation_required" } });
  const rev = h.one<{ rev: number }>("SELECT rev FROM remote_dispatch")!.rev;
  expect(openedBodies(h).map((e) => e.body)).toEqual([{
    intent_id: "A", kind: "send", attempt_id: "at1", dispatch_id: "d1", dispatch_rev: rev, question_id: "question:send.reconciliation_required:A", scope: { project_id: "p1" }, candidates: [],
  }]);
});

it("(6) отправка без попытки: сбой события открытия откатывает и send.reconciliation_required", async () => {
  const h = createHarness();
  onTestFinished(() => h.close());
  h.st.port.run("CREATE TRIGGER refuse_open BEFORE INSERT ON event WHEN NEW.action = 'reconcile.opened' BEGIN SELECT RAISE(ABORT, 'no open event'); END");
  expect(await lostSend(h, stranger(h), {})).toMatchObject({ ok: false });
  expect(count(h, "send.reconciliation_required")).toBe(0);
});

it("известная попытка закрытой задачи: вопроса нет, раунд есть и называет запись dispatch", async () => {
  const h = createHarness({ sideEffecting: true });
  onTestFinished(() => h.close());
  const threadId = await h.loseResponse();
  await reconcile(h.deps, "d1");
  h.st.port.run("UPDATE task SET phase = 'cancelled'");
  expect(await lostSend(h, threadId, {})).toMatchObject({ value: { result: "reconciliation_required" } });
  const rev = h.one<{ rev: number }>("SELECT rev FROM remote_dispatch")!.rev;
  expect(h.sql("SELECT id FROM question")).toEqual([]);
  expect(openedBodies(h).map((e) => e.body)).toEqual([{
    intent_id: "A", kind: "send", attempt_id: "at1", dispatch_id: "d1", dispatch_rev: rev, question_id: null, scope: { project_id: "p1" }, candidates: [],
  }]);
});

it("связь попытки с задачей пуста — проект берётся из намерения", async () => {
  const h = createHarness({ sideEffecting: true });
  onTestFinished(() => h.close());
  const threadId = await h.loseResponse();
  await reconcile(h.deps, "d1");
  h.st.port.run("UPDATE execution_attempt SET task_id = 'gone'");
  expect(await lostSend(h, threadId, { projectId: "p2" })).toMatchObject({ value: { result: "reconciliation_required" } });
  expect(openedBodies(h).map((e) => (e.body as { attempt_id: string; scope: unknown }).scope)).toEqual([{ project_id: "p2" }]);
});

// Ревью hot2, находка 4: напоминание надзора — не работа. Точно не дошедшее повторяется один раз, вопроса о нём нет.
it("напоминание надзора: не найдено дважды — ставится снова, не найдено и тогда — снимается без вопроса", async () => {
  const h = createHarness({ sideEffecting: true });
  onTestFinished(() => h.close());
  const threadId = await h.loseResponse();
  await reconcile(h.deps, "d1");
  h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('A','thread.send','mutating',?,'watch.remind:at1:A','unknown',1,0,1,1,'test')", [JSON.stringify({ threadId })]);
  const sent = () => h.one("SELECT state FROM outbox WHERE id = 'A'");
  const missed = async () => {
    await reconcileSend(h.deps, "A");
    h.fake.clock.advance(30_000);
    return reconcileSend(h.deps, "A");
  };
  expect(await missed()).toMatchObject({ value: { result: "retry_scheduled" } });
  expect(sent()).toEqual({ state: "pending" });
  h.st.port.run("UPDATE outbox SET state = 'unknown', attempts = 2 WHERE id = 'A'");
  expect(await missed()).toMatchObject({ value: { result: "send_refused" } });
  expect(sent()).toEqual({ state: "cancelled" });
  expect([count(h, "send.reconciliation_required"), h.sql("SELECT id FROM question WHERE id LIKE 'question:send%'").length]).toEqual([0, 0]);
});

it.each([
  { key: "A", checks: [], result: "retry_scheduled", row: { state: "pending", last_error: "absent_confirmed" } },
  { key: "watch.remind:at1:A", checks: [["A", "watch.remind:", "watch.remind:"]], result: "send_refused", row: { state: "cancelled", last_error: "reminder_paused (сверка: absent_confirmed)" } },
])("сверка проверяет паузу только у напоминания: $key", async ({ key, checks, result, row }) => {
  const h = createHarness();
  onTestFinished(() => h.close());
  const threadId = await h.loseResponse();
  expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: true });
  h.st.port.run("INSERT INTO campaign (id, project_id, title, state, created_at, updated_at, created_by) VALUES ('cm1','p1','Кампания','active',1,1,'test')");
  pending(h, threadId, "A");
  h.st.port.run("UPDATE outbox SET dedupe_key = ? WHERE id = 'A'", [key]);
  expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "waiting" } });
  h.st.port.run("UPDATE campaign SET state = 'paused' WHERE id = 'cm1'");
  h.fake.clock.advance(30_000);
  const pauseReads: unknown[] = [];
  const get = h.st.port.get.bind(h.st.port);
  h.st.port.get = (sql, params) => {
    if (sql.startsWith("SELECT 1 FROM outbox o JOIN task t")) pauseReads.push(params);
    return get(sql, params);
  };
  expect(await reconcileSend(h.deps, "A")).toEqual({ ok: true, value: { result } });
  expect(h.one("SELECT state, last_error FROM outbox WHERE id = 'A'")).toEqual(row);
  expect(pauseReads).toEqual(checks);
});
