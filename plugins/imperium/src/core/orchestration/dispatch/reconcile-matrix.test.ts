// P3D-03 (T342, возврат по ревью T322): матрица «состояние намерения spawn × что нашла сверка × решение владельца → исход и событие».
// Ожидания — литералы из ADR-0003 §2 (R-10), §3, §4; ADR-0005 §2, §2а; data-schema.md §0 (переход 2); C-DSP-1; T301 Р3-1. Строка таблицы — один тест.
//
// | #  | намерение до            | находка сверки                    | решение владельца           | исход                                                              | событие                       |
// | M1 | unknown                 | один тред, ключи верны            | —                           | запись bound, намерение done (present), повтор сверки ничего не меняет | dispatch.bound (reconciled) |
// | M2 | cancelled (owner_decided)| один тред                        | отмена из unknown           | запись bound, намерение остаётся cancelled (терминально)            | dispatch.bound              |
// | M3 | unknown                 | нет, пишущее                      | —                           | запись unknown, вопрос, повтора нет                                 | dispatch.absent_confirmed   |
// | M4 | unknown                 | нет, не пишущее                   | —                           | absent_confirmed → spawning (rev +2), намерение pending             | absent_confirmed, spawn_retried |
// | M5 | cancelled (owner_decided)| нет, не пишущее                  | отмена из unknown           | повтора нет (намерение не unknown), запись unknown, вопрос          | dispatch.absent_confirmed   |
// | M6 | done                    | один тред                         | —                           | запись bound, намерение остаётся done                               | dispatch.bound              |
// | M7 | done                    | нет                               | —                           | повтора нет, запись unknown, вопрос                                 | dispatch.absent_confirmed   |
// | M8 | pending после повтора   | —                                 | отмена из pending           | старт: rejected/spawn_intent_cancelled                              | dispatch.rejected           |
// | M9 | unknown после повтора   | —                                 | owner_decided               | старт: запись unknown (не rejected); сверка ведёт дальше            | dispatch.unknown            |
// | M10| unknown после повтора   | нет, не пишущее                   | —                           | второго повтора нет, запись unknown, вопрос                          | dispatch.absent_confirmed   |
// | M11| send unknown            | не найден, side_effecting=0, retry_on_absence=0 | —            | reconciliation_required, outbox unknown, повтора нет (ADR-0003 §4, D-2)| send.reconciliation_required |
// | M12| send unknown            | не найден, side_effecting=0, retry_on_absence=1 | —            | retry_scheduled один раз (outbox pending); второй промах — reconciliation_required | —               |
// | M13| send unknown            | не найден, side_effecting=1, retry_on_absence=0 | —            | reconciliation_required, повтора нет                                 | send.reconciliation_required |
// | M14| send unknown            | не найден, side_effecting=1, retry_on_absence=1 | —            | reconciliation_required, повтора нет                                 | send.reconciliation_required |
// | M15| unknown                 | наш тред в списке, getThread не подтвердил (PA) | —          | блок повтора, запись unknown, один вопрос, spawn 0                  | dispatch.metadata_anomaly   |
// | M16| unknown                 | два своих, ранний не прошёл getThread (PB)      | —          | bound ко второму, повтора нет                                       | dispatch.bound              |
// | M17| unknown                 | подделка с нашим originPluginId после окна (Q-R04)| —        | unknown_attempt_state, absent_confirmed не пишется, повтора нет      | dispatch.metadata_anomaly   |
// | M18| unknown_attempt_state   | позже валиден тред, привязан сверкой (PH)       | —          | задача runnable, вопрос superseded                                  | question.superseded |
// | M19| pending после повтора   | поздний тред по событию (PC)                    | —                           | bound событием; намерение pending → cancelled/present; spawn после привязки 0 (reconcile.test «PC») | dispatch.bound |
import { afterEach, onTestFinished, describe, expect, it, vi } from "vitest";
import { guardDuplicates } from "./duplicate-guard.ts";
import { bindInTx, bindObservedThread, checkObservedModel, readDispatch, recordDispatchEvent, registerDispatch, rememberBlock, restoreDuplicateQuestion } from "./registry.ts";
import { createSpawnOutcomeHandler, runSpawn } from "./spawn-flow.ts";
import { reconcileSend } from "./message-correlation.ts";
import { createHarness, FULL, HASH, META, REQUEST, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { reconcile, reconcileOnStart } from "./reconcile.ts";
import { recoverSpawningDispatches } from "./spawn-flow.ts";

let h: Harness;
afterEach(() => h.close());

const row = () => h.one<{ state: string; thread_id: string | null; rev: number; last_error_code: string | null }>("SELECT state, thread_id, rev, last_error_code FROM remote_dispatch WHERE dispatch_id = 'd1'");
const intent = () => h.one<{ id: string; state: string; attempts: number }>("SELECT id, state, attempts FROM outbox WHERE dedupe_key = 'dispatch:spawn:d1'");
const events = () => h.sql<{ action: string; result: string }>("SELECT action, result FROM event ORDER BY seq").map((e) => `${e.action}:${e.result}`);
const questions = () => h.sql("SELECT id FROM question");
const run = async () => {
  const r = await reconcile(h.deps, "d1");
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};
const cancelOwner = () => expect(createOutboxRepository(h.uow).cancel(intent()?.id ?? "", { now: 1, error: "владелец", reconciliation: "owner_decided" }).ok).toBe(true);
const settle = () => h.fake.clock.advance(30_000);
const spawnCalls = () => h.fake.calls.filter((c) => c.method === "threads.spawn").length;
/** Повтор выполнен: запись spawning, намерение pending после release; `lost` — второй вызов хоста потерян (намерение unknown, запись вернулась в spawning). */
const retried = async (lost: boolean) => {
  await h.hang();
  await run();
  settle();
  expect(await run()).toEqual({ result: "retry_scheduled" });
  if (lost) {
    h.fake.faults.nextSpawn("hang");
    await h.dispatcher.tick();
    h.st.port.run("UPDATE remote_dispatch SET state = 'spawning' WHERE dispatch_id = 'd1'");
  }
};

describe("матрица сверки (T342)", () => {
  it("M1 unknown + найден один → bound, намерение done (ADR-0003 §2 R-10: действие выполнено); повторная сверка ничего не меняет (R-01)", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    expect(intent()?.state).toBe("unknown");
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: id } });
    expect(intent()?.state).toBe("done");
    const before = { r: row(), ev: events().length };
    expect(await run()).toMatchObject({ result: "already_bound" });
    expect({ r: row(), ev: events().length }).toEqual(before);
    expect(events()).toContain("dispatch.bound:ok");
    expect(h.one("SELECT 1 AS x FROM meta WHERE key = 'dispatch_first_miss:d1'")).toBeUndefined();
    // отмена выполненного действия запрещена (ADR-0003 §2 R-10): illegal_transition
    expect(createOutboxRepository(h.uow).cancel(intent()?.id ?? "", { now: 1, error: "владелец", reconciliation: "owner_decided" })).toMatchObject({ ok: false });
  });

  it("M2 cancelled(owner_decided) + найден один → bound; намерение остаётся cancelled", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    cancelOwner();
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: id } });
    expect(intent()?.state).toBe("cancelled");
  });

  it("M3 unknown + нет + пишущее → запись остаётся unknown, один вопрос, повтора нет", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    await run();
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    expect(row()).toMatchObject({ state: "unknown" });
    expect(intent()?.state).toBe("unknown");
    expect(questions()).toHaveLength(1);
    expect(spawnCalls()).toBe(1);
    expect(events()).toContain("dispatch.absent_confirmed:absent_confirmed");
  });

  it("M4 unknown + нет + не пишущее → unknown→absent_confirmed→spawning двумя шагами автомата (rev +2), намерение pending (R-03)", async () => {
    h = createHarness();
    await h.hang();
    await run();
    settle();
    const rev0 = row()?.rev ?? 0;
    expect(await run()).toEqual({ result: "retry_scheduled" });
    expect(row()).toMatchObject({ state: "spawning", rev: rev0 + 2 });
    expect(intent()?.state).toBe("pending");
    const ev = events();
    expect(ev.indexOf("dispatch.absent_confirmed:absent_confirmed")).toBeGreaterThan(-1);
    expect(ev.indexOf("dispatch.spawn_retried:retry_scheduled")).toBeGreaterThan(ev.indexOf("dispatch.absent_confirmed:absent_confirmed"));
    // ступени видны в журнале: absent_confirmed — ревизия rev0+1, повтор — rev0+2
    const revOf = (action: string): number => (JSON.parse(h.one<{ entity_refs_json: string }>("SELECT entity_refs_json FROM event WHERE action = ?", [action])?.entity_refs_json ?? "[]") as { type: string; rev: number }[]).find((r) => r.type === "remote_dispatch")?.rev ?? -1;
    expect([revOf("dispatch.absent_confirmed"), revOf("dispatch.spawn_retried")]).toEqual([rev0 + 1, rev0 + 2]);
  });

  it("M5 cancelled(owner_decided) + нет + не пишущее → повтора нет (намерение не unknown), запись unknown, вопрос", async () => {
    h = createHarness();
    await h.hang();
    cancelOwner();
    await run();
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    expect(row()).toMatchObject({ state: "unknown" });
    expect(intent()?.state).toBe("cancelled");
    expect(spawnCalls()).toBe(1);
    expect(questions()).toHaveLength(1);
  });

  it("M6 done (исход не записан) + найден один → bound, намерение остаётся done", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    h.st.port.run("UPDATE outbox SET state = 'done' WHERE dedupe_key = 'dispatch:spawn:d1'");
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: id } });
    expect(intent()?.state).toBe("done");
  });

  it("M7 done + нет треда → повтора нет (создание нечем повторить), запись unknown, вопрос", async () => {
    h = createHarness();
    await h.hang();
    h.st.port.run("UPDATE outbox SET state = 'done' WHERE dedupe_key = 'dispatch:spawn:d1'");
    await run();
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    expect(row()).toMatchObject({ state: "unknown" });
    expect(spawnCalls()).toBe(1);
    expect(questions()).toHaveLength(1);
  });

  it("M8 pending после повтора + отмена из pending → старт: rejected/spawn_intent_cancelled", async () => {
    h = createHarness();
    await retried(false);
    expect(intent()?.state).toBe("pending");
    expect(createOutboxRepository(h.uow).cancel(intent()?.id ?? "", { now: 1, error: "владелец" }).ok).toBe(true);
    expect(recoverSpawningDispatches(h.deps)).toEqual({ ok: true, value: { toUnknown: 0, toRejected: 1 } });
    expect(row()).toMatchObject({ state: "rejected", last_error_code: "spawn_intent_cancelled" });
    expect(events()).toContain("dispatch.rejected:rejected");
  });

  it("M9 второй вызов после повтора потерян + owner_decided → запись unknown, toRejected 0 (Р3-1, R-02)", async () => {
    h = createHarness();
    await retried(true);
    expect(intent()).toMatchObject({ state: "unknown", attempts: 2 });
    cancelOwner();
    expect(recoverSpawningDispatches(h.deps)).toEqual({ ok: true, value: { toUnknown: 1, toRejected: 0 } });
    expect(row()).toMatchObject({ state: "unknown" });
    expect(events()).toContain("dispatch.unknown:unknown");
    expect(await run()).toMatchObject({ result: "waiting" });
  });

  it("M10 после повтора вызов потерян, тред не найден → второго повтора нет, запись unknown, вопрос", async () => {
    h = createHarness();
    await h.hang();
    await run();
    settle();
    await run();
    h.fake.faults.nextSpawn("hang");
    await h.dispatcher.tick();
    expect(row()).toMatchObject({ state: "unknown" });
    await run();
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    expect(spawnCalls()).toBe(2);
    expect(questions()).toHaveLength(1);
  });
});

describe("матрица T388 (S-01, S-03, Q-R04)", () => {
  const forgedMirror = (): void => {
    const id = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "imperium-mirror" });
    h.fake.controls.setPluginMetadata(id, { imperium: { kind: "mirror", clusterId: "c1", dispatchId: "d1", assignmentId: "as1", attemptId: "at1", epoch: 3, fence: 1, payloadHash: "x" } });
  };

  it("M15 (PA) и M16 (PB) — тесты reconcile.test.ts «T388 S-01»; здесь проверяется, что спавн-повтор не создан при подделке на getThread", async () => {
    h = createHarness();
    await h.hang();
    await run();
    forgedMirror();
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    expect(spawnCalls()).toBe(1);
    expect(row()).toMatchObject({ state: "unknown" });
  });

  it("M17 подделка с нашим originPluginId после окна → unknown_attempt_state, absent_confirmed не пишется", async () => {
    h = createHarness();
    await h.hang();
    forgedMirror();
    await run();
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    expect(events()).not.toContain("dispatch.absent_confirmed:absent_confirmed");
    expect(questions()).toHaveLength(1);
  });

  it("M18 после unknown_attempt_state валидный тред привязан → блок снят, вопрос superseded, событие question.superseded", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    await run();
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    expect(h.one("SELECT availability, block_reason FROM task WHERE id = 't1'")).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
    await h.threads.spawnThread(FULL);
    expect(await run()).toMatchObject({ result: "bound" });
    expect(h.one("SELECT availability, block_reason FROM task WHERE id = 't1'")).toEqual({ availability: "runnable", block_reason: null });
    expect(h.sql("SELECT status FROM question")).toEqual([{ status: "superseded" }]);
    expect(events().filter(event => event === "question.superseded:superseded")).toHaveLength(1);
  });
});

describe("матрица send (D-2, ADR-0003 §4): повтор только при side_effecting=0 И retry_on_absence=1, один раз, проверка до release", () => {
  const cases: readonly [string, boolean, boolean, "retry" | "required"][] = [
    ["M11", false, false, "required"],
    ["M12", false, true, "retry"],
    ["M13", true, false, "required"],
    ["M14", true, true, "required"],
  ];
  it.each(cases)("%s side_effecting=%s retry_on_absence=%s → %s", async (_id, sideEffecting, retryOnAbsence, want) => {
    h = createHarness({ sideEffecting, retryOnAbsence });
    const threadId = await h.loseResponse();
    await run();
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('ob-s', 'thread.send', 'mutating', ?, 'send:m', 'unknown', 1, 0, 1, 1, 'x')", [JSON.stringify({ threadId, text: "x" })]);
    const state = () => h.one<{ state: string }>("SELECT state FROM outbox WHERE id = 'ob-s'")?.state;
    await reconcileSend(h.deps, "ob-s");
    settle();
    if (want === "required") {
      expect(await reconcileSend(h.deps, "ob-s")).toEqual({ ok: true, value: { result: "reconciliation_required" } });
      expect(state()).toBe("unknown");
      return;
    }
    expect(await reconcileSend(h.deps, "ob-s")).toEqual({ ok: true, value: { result: "retry_scheduled" } });
    expect(state()).toBe("pending");
    h.st.port.run("UPDATE outbox SET state = 'unknown' WHERE id = 'ob-s'");
    await reconcileSend(h.deps, "ob-s");
    settle();
    expect(await reconcileSend(h.deps, "ob-s")).toEqual({ ok: true, value: { result: "reconciliation_required" } });
    expect(state()).toBe("unknown");
  });
});

it("clear_escalation сохраняет отметку при отказе шлюза и ссылается на фактическую ревизию", async () => {
  h = createHarness({ sideEffecting: true });
  await h.hang();
  await run();
  settle();
  await run();
  h.st.port.run("UPDATE remote_dispatch SET rev = 2 WHERE dispatch_id = 'd1'");
  h.st.port.run("UPDATE task SET current_attempt_id = NULL WHERE id = 't1'");
  await h.threads.spawnThread(FULL);
  await run();
  expect(row()?.rev).toBe(3);
  const refs = h.one<{ entity_refs_json: string }>("SELECT entity_refs_json FROM event WHERE action = 'dispatch.late_response'")!;
  expect(JSON.parse(refs.entity_refs_json)).toContainEqual({ type: "remote_dispatch", id: "d1", rev: 3 });
  expect(h.one("SELECT key FROM meta WHERE key = 'dispatch_block:at1'")).toEqual({ key: "dispatch_block:at1" });
});

it("два неизвестных send удерживают задачу независимо при повторной доставке события", async () => {
  h = createHarness({ sideEffecting: true });
  const threadId = await h.loseResponse();
  await run();
  for (const id of ["ob-1", "ob-2"]) {
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES (?, 'thread.send', 'mutating', ?, ?, 'unknown', 1, 0, 1, 1, 'x')", [id, JSON.stringify({ threadId }), id]);
    await reconcileSend(h.deps, id);
  }
  settle();
  for (const id of ["ob-1", "ob-2"]) await reconcileSend(h.deps, id);
  const marks = () => h.sql("SELECT key FROM meta WHERE key LIKE 'send_block:%' ORDER BY key");
  const statuses = () => h.sql("SELECT id, status FROM question ORDER BY id");
  expect(marks()).toEqual([{ key: "send_block:ob-1" }, { key: "send_block:ob-2" }]);
  expect(events().filter(e => e.startsWith("send.reconciliation_required"))).toHaveLength(2);
  expect(bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId, threadProjectId: "p1", threadMetadata: { state: "dispatch", value: META }, source: "event" })).toMatchObject({ value: { outcome: "already_bound" } });
  expect(statuses()).toEqual([{ id: "question:send.reconciliation_required:ob-1", status: "open" }, { id: "question:send.reconciliation_required:ob-2", status: "open" }]);
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:ob-1⟧" });
  await reconcileSend(h.deps, "ob-1");
  expect(marks()).toEqual([{ key: "send_block:ob-2" }]);
  expect(statuses()).toEqual([{ id: "question:send.reconciliation_required:ob-1", status: "superseded" }, { id: "question:send.reconciliation_required:ob-2", status: "open" }]);
  expect(h.one("SELECT availability FROM task")).toEqual({ availability: "unknown" });
  expect(events().filter(e => e.startsWith("question.superseded"))).toHaveLength(1);
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:ob-2⟧" });
  await reconcileSend(h.deps, "ob-2");
  expect(marks()).toEqual([]);
  expect(h.one("SELECT availability, block_reason FROM task")).toEqual({ availability: "runnable", block_reason: null });
});

it("старт закрывает unknown для bound идемпотентно", async () => {
  h = createHarness();
  await h.loseResponse();
  await run();
  h.st.port.run("UPDATE outbox SET state='unknown',last_error='recovered_on_start'");
  for (let i = 0; i < 2; i++) {
    await reconcileOnStart(h.deps);
    expect(h.one("SELECT state,last_error FROM outbox")).toEqual({ state: "done", last_error: "present" });
  }
});

it("пауза до эскалации сохраняется до и после привязки", async () => {
  h = createHarness({ sideEffecting: true });
  await h.hang();
  h.st.port.run("UPDATE task SET availability='paused',block_reason='paused_by_owner'");
  await run();
  settle();
  await run();
  const task = () => h.one("SELECT availability,block_reason FROM task");
  expect(task()).toEqual({ availability: "paused", block_reason: "paused_by_owner" });
  expect(questions()).toHaveLength(1);
  await h.threads.spawnThread(FULL);
  await run();
  expect(task()).toEqual({ availability: "paused", block_reason: "paused_by_owner" });
});

it("привязка C во время getThread(A) не делает A подделкой", async () => {
  h = createHarness({ sideEffecting: true });
  await h.hang();
  await run();
  settle();
  const a = await h.threads.spawnThread(FULL);
  if (!a.ok) throw new Error("нет кандидата");
  const threads = {
    ...h.threads, getThread: async (req: { threadId: string }) => {
      bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "C", threadProjectId: "p1", threadMetadata: { state: "dispatch", value: META }, source: "event" });
      return h.threads.getThread(req);
    }
  };
  const result = await reconcile({ ...h.deps, threads }, "d1");
  expect(result).toMatchObject({ ok: true, value: { result: "already_bound", thread: { threadId: "C" } } });
  expect(events()).not.toContain("dispatch.metadata_anomaly:forged_or_invalid");
  expect(questions()).toHaveLength(0);
});

it("M19 позднее событие отменяет pending с thread_present до следующего тика", async () => {
  h = createHarness();
  await retried(false);
  const created = await h.threads.spawnThread(FULL);
  if (!created.ok) throw new Error("нет треда");
  expect(bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: created.value.id, threadProjectId: "p1", threadMetadata: { state: "dispatch", value: META }, source: "event" })).toMatchObject({ value: { outcome: "bound" } });
  expect(h.one("SELECT state,last_error FROM outbox")).toEqual({ state: "cancelled", last_error: "thread_present" });
  const before = spawnCalls();
  await h.dispatcher.tick();
  expect(spawnCalls()).toBe(before);
});

it("ошибка чтения первого кандидата прерывает проход, при следующем второй подтверждается", async () => {
  h = createHarness();
  await h.hang();
  const first = await h.threads.spawnThread(FULL);
  h.fake.clock.advance(1);
  const second = await h.threads.spawnThread(FULL);
  if (!first.ok || !second.ok) throw new Error("нет кандидатов");
  const calls: string[] = [];
  let failed = false;
  const threads = {
    ...h.threads, getThread: async (req: { threadId: string }) => {
      calls.push(req.threadId);
      if (req.threadId === first.value.id) {
        if (!failed) { failed = true; return h.threads.getThread({ threadId: "missing" }); }
        const result = await h.threads.getThread(req);
        if (result.ok) return { ...result, value: { ...result.value, projectId: "other" } };
        return result;
      }
      return h.threads.getThread(req);
    }
  };
  const before = spawnCalls();
  expect(await reconcile({ ...h.deps, threads }, "d1")).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
  expect(calls).toEqual([first.value.id]);
  expect(intent()?.state).toBe("unknown");
  expect(row()?.state).toBe("unknown");
  expect(await reconcile({ ...h.deps, threads }, "d1")).toMatchObject({ value: { result: "bound", thread: { threadId: second.value.id } } });
  expect(spawnCalls()).toBe(before);
});

it.each(["noThread", "hostMismatch"])("%s перечитывает привязку перед записью результата", async mode => {
  h = createHarness({ sideEffecting: true, hostId: "recorded" });
  await h.hang();
  await run();
  settle();
  if (mode === "hostMismatch") await h.threads.spawnThread(FULL);
  const threads = {
    ...h.threads, listThreads: async (filter: Parameters<typeof h.threads.listThreads>[0]) => {
      const listed = await h.threads.listThreads(filter);
      if (mode === "noThread" || filter.hostId === "recorded") {
        bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "C", threadProjectId: "p1", threadMetadata: { state: "dispatch", value: META }, source: "event" });
      }
      return listed;
    }
  };
  expect(await reconcile({ ...h.deps, threads }, "d1")).toMatchObject({ value: { result: "already_bound", thread: { threadId: "C" } } });
  expect(events()).not.toContain("attempt.host_mismatch:host_mismatch");
  expect(events()).not.toContain("dispatch.absent_confirmed:absent_confirmed");
  expect(questions()).toEqual([]);
});

it("старт перепроверяет неподтверждённую модель bound", async () => {
  h = createHarness();
  await h.hang();
  const thread = await h.threads.spawnThread({ ...FULL, model: "другая-модель" });
  if (!thread.ok) throw new Error("нет треда");
  bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: thread.value.id, threadProjectId: "p1", threadMetadata: { state: "dispatch", value: META }, source: "event", observedModel: null });
  await reconcileOnStart(h.deps);
  expect(row()).toMatchObject({ last_error_code: "ModelMismatch" });
  expect(events().filter(e => e === "dispatch.model_mismatch:ModelMismatch")).toHaveLength(1);
});

it("маркер найден параллельной сверкой: устаревший промах не ставит вопрос", async () => {
  h = createHarness({ sideEffecting: true });
  const threadId = await h.loseResponse();
  await run();
  h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('ob-1','thread.send','mutating',?,'msg','unknown',1,0,1,1,'x')", [JSON.stringify({ threadId })]);
  await reconcileSend(h.deps, "ob-1");
  settle();
  const threads = {
    ...h.threads, listQueuedMessages: async (req: { threadId: string }) => {
      const page = await h.threads.listQueuedMessages(req);
      await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:ob-1⟧" });
      await reconcileSend(h.deps, "ob-1");
      return page;
    }
  };
  expect(await reconcileSend({ ...h.deps, threads }, "ob-1")).toMatchObject({ value: { result: "not_applicable" } });
  expect(questions()).toEqual([]);
  expect(h.one("SELECT state FROM outbox WHERE id='ob-1'")).toEqual({ state: "done" });
});

it.each([false, true])("повторный spawn сохраняет ответ Y и отдаёт X владельцу (пауза=%s)", async paused => {
  h = createHarness();
  await retried(false);
  if (paused) h.st.port.run("UPDATE task SET availability='paused',block_reason='paused_by_owner'");
  const spawn = h.threads.spawnThread.bind(h.threads);
  const x = await spawn(FULL);
  if (!x.ok) throw new Error("нет X");
  let y: string | undefined;
  vi.spyOn(h.threads, "spawnThread").mockImplementationOnce(async (request, options) => {
    expect(intent()).toMatchObject({ state: "inflight", attempts: 2 });
    const bound = bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: x.value.id, threadProjectId: "p1", threadMetadata: { state: "dispatch", value: META }, source: "event" });
    expect(bound).toMatchObject({ value: { outcome: "bound" } });
    await run(); // закрытие окна не стирает факт выпущенного повтора
    const reply = await spawn(request, options);
    if (reply.ok) y = reply.value.id;
    await guardDuplicates(h.deps, "d1");
    expect(h.sql("SELECT kind FROM outbox WHERE kind IN ('thread.stop','thread.archive')")).toEqual([]);
    expect(questions()).toEqual([{ id: "question:duplicate_thread_needs_owner:d1" }]);
    return reply;
  });
  const result = await h.dispatcher.tick();
  expect(result.errors).toEqual([]);
  expect(y).toBeDefined();
  expect(events()).toContain("dispatch.retry_response:received");
  expect(row()?.thread_id).toBe(y);
  expect(h.one("SELECT thread_id FROM execution_attempt")).toEqual({ thread_id: y });
  const question = h.one<{ text: string; options_json: string }>("SELECT text,options_json FROM question WHERE status='open'");
  expect(question?.text).toMatch(/возможный дубликат/i);
  expect(question?.options_json).toContain(x.value.id);
  expect(question?.options_json).toContain(y);
  expect(h.one("SELECT block_reason FROM task")).toEqual({ block_reason: paused ? "paused_by_owner" : "decision_pending" });
  await guardDuplicates(h.deps, "d1");
  expect(h.sql("SELECT kind FROM outbox WHERE kind IN ('thread.stop','thread.archive')")).toEqual([]);
});

it.each(["guard", "start"])("PC-3b %s восстанавливает ровно один вопрос по историческому конфликту", async mode => {
  h = createHarness();
  await h.loseResponse();
  await run();
  h.uow.run(tx => {
    const row = readDispatch(tx, "d1")!;
    recordDispatchEvent(tx, h.deps, row, row.rev, { action: "dispatch.binding_conflict", result: "other_thread_bound", confidence: "observed", threads: [{ nodeId: "n1", threadId: "X" }, { nodeId: "n1", threadId: "Y" }] });
  });
  for (let i = 0; i < 2; i++) {
    if (mode === "guard") await guardDuplicates(h.deps, "d1"); else await reconcileOnStart(h.deps);
    expect(h.sql("SELECT status FROM question")).toEqual([{ status: "open" }]);
    const q = h.one<{ options_json: string }>("SELECT options_json FROM question")!;
    expect(q.options_json).toContain("duplicate_thread_needs_owner");
    expect(q.options_json).toContain("n1:X");
    expect(q.options_json).toContain("n1:Y");
  }
});

it("сверка применяет решение общей blockPrecedence из current-work", async () => {
  const gateway = await import("./current-work.ts");
  const precedence = vi.spyOn(gateway, "blockPrecedence").mockReturnValue("keep");
  try {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    await run();
    settle();
    await run();
    expect(precedence).toHaveBeenCalledWith(
      expect.objectContaining({availability:"runnable"}),
      {availability:"unknown",block_reason:"unknown_attempt_state"},
    );
    expect(h.one("SELECT availability FROM task")).toEqual({availability:"runnable"});
    expect(questions()).toHaveLength(1);
  } finally { precedence.mockRestore(); }
});

it("привязка восстанавливает сохранённую паузу из прежней отметки dispatch_block", async () => {
  h = createHarness({ sideEffecting: true });
  await h.hang();
  h.st.port.run("UPDATE task SET availability='unknown',block_reason='unknown_attempt_state'");
  h.st.port.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('dispatch_block:at1',?,1,1,'x')", [JSON.stringify({availability:"paused",block_reason:"paused_by_owner"})]);
  await h.threads.spawnThread(FULL);
  await run();
  expect(h.one("SELECT availability, block_reason FROM task")).toEqual({availability:"paused",block_reason:"paused_by_owner"});
  expect(h.one("SELECT key FROM meta WHERE key='dispatch_block:at1'")).toBeUndefined();
});

it.each(["retry_on_absence=0", "side_effecting=1", "host"])("перед повтором перечитывается %s", async change => {
  h = createHarness();
  await h.hang();
  await run();
  settle();
  const list = h.threads.listThreads.bind(h.threads);
  vi.spyOn(h.threads, "listThreads").mockImplementationOnce(async filter => {
    const found = await list(filter);
    if (change === "host") h.st.port.run("UPDATE execution_attempt SET host_id='other'");
    else h.st.port.run("UPDATE assignment SET " + change);
    return found;
  });
  await run();
  expect(intent()?.state).toBe("unknown");
  expect(events()).not.toContain("dispatch.spawn_retried:retry_scheduled");
});

it("нерешённое расхождение host переживает пустой список и старт", async () => {
  h = createHarness({ hostId: "recorded" });
  await h.hang();
  await run();
  settle();
  await h.threads.spawnThread(FULL);
  expect(await run()).toEqual({ result: "host_mismatch" });
  vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
  await reconcileOnStart(h.deps);
  expect(intent()?.state).toBe("unknown");
  expect(events()).not.toContain("dispatch.spawn_retried:retry_scheduled");
});

it("отказ release откатывает разрешение на повтор", async () => {
  h = createHarness();
  await h.hang();
  await run();
  settle();
  h.st.port.run("CREATE TRIGGER deny_release BEFORE UPDATE ON outbox WHEN NEW.state='pending' BEGIN SELECT RAISE(ABORT,'release failed'); END");
  expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: false });
  expect(row()?.state).toBe("unknown");
  expect(events()).not.toContain("dispatch.spawn_retried:retry_scheduled");
});

it.each(["A", "B"])("разрешение %s до эскалации второй отправки сохраняет блок", async first => {
  h = createHarness({ sideEffecting: true });
  const threadId = await h.loseResponse();
  await run();
  for (const id of ["A", "B"]) {
    h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES (?,'thread.send','mutating',?,?,'unknown',1,0,1,1,'test')", [id, JSON.stringify({ threadId }), id]);
    await reconcileSend(h.deps, id);
  }
  settle();
  await reconcileSend(h.deps, first);
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:" + first + "⟧" });
  await reconcileSend(h.deps, first);
  expect(h.one("SELECT availability FROM task")).toEqual({ availability: "unknown" });
  const last = first === "A" ? "B" : "A";
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:" + last + "⟧" });
  await reconcileSend(h.deps, last);
  expect(h.one("SELECT availability FROM task")).toEqual({ availability: "runnable" });
});

it("смена привязки и новый кандидат сохраняют все ссылки и вопрос после закрытия send", async () => {
  h = createHarness({ sideEffecting: true });
  const threadId = await h.loseResponse();
  await run();
  h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('A','thread.send','mutating',?,'A','unknown',1,0,1,1,'test')", [JSON.stringify({ threadId })]);
  await reconcileSend(h.deps, "A");
  settle();
  await reconcileSend(h.deps, "A");
  for (const id of ["Y", "Z"]) expect(h.uow.run(tx => bindInTx(tx, h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: id, threadMetadata: { state: "absent" }, source: "spawn_response", isRepeat: true }))).toMatchObject({ value: { outcome: "bound" } });
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:A⟧" });
  await reconcileSend(h.deps, "A");
  expect(h.one("SELECT block_reason FROM task")).toEqual({ block_reason: "decision_pending" });
  const question = h.one<{ options_json: string }>("SELECT options_json FROM question WHERE status='open'");
  expect(JSON.parse(question!.options_json).detail.threads).toEqual(["n1:Y", "n1:Z", "n1:thr_fake_1"]);
});

it("старт после потери ответа на повтор оставляет обоих кандидатов владельцу", async () => {
  h = createHarness();
  await retried(false);
  h.fake.faults.nextSpawn("lose-response");
  await h.dispatcher.tick();
  h.fake.clock.advance(1);
  await h.threads.spawnThread(FULL);
  await reconcileOnStart(h.deps);
  await reconcileOnStart(h.deps);
  expect(h.sql("SELECT kind FROM outbox WHERE kind IN ('thread.stop','thread.archive')")).toEqual([]);
  expect(questions()).toEqual([{ id: "question:duplicate_thread_needs_owner:d1" }]);
});

it("повтор принадлежит конкретной выдаче и dispatch, даже при общей корреляции", async () => {
  h = createHarness();
  const registry = await import("./registry.ts");
  h.uow.run(tx => {
    const row = readDispatch(tx, "d1")!;
    recordDispatchEvent(tx, h.deps, { ...row, dispatch_id: "other" }, 1, { action: "dispatch.spawn_retried", result: "retry_scheduled", confidence: "reconciled" });
  });
  expect(h.uow.run(tx => registry.issuedRetry(tx, "d1", 2))).toMatchObject({ value: false });
  await retried(false);
  expect(h.uow.run(tx => registry.issuedRetry(tx, "d1", 1))).toMatchObject({ value: false });
  expect(h.uow.run(tx => registry.issuedRetry(tx, "d1", 2))).toMatchObject({ value: true });
});

it("кандидат с совпавшими ключами из другого проекта считается подделкой", async () => {
  h = createHarness();
  await h.hang();
  const thread = await h.threads.spawnThread({ ...FULL, projectId: "other" });
  if (!thread.ok) throw new Error("нет кандидата");
  const record = h.uow.read(tx => readDispatch(tx, "d1"))!;
  const { collectCandidates } = await import("./duplicate-guard.ts");
  expect(await collectCandidates(h.deps, record, "p1", [thread.value.id])).toMatchObject({ value: { owned: [], forged: [{ id: "thr_fake_1" }] } });
});

it("исчезновение заявившего dispatchId кандидата до конца окна не разрешает второй spawn", async () => {
  h = createHarness();
  await h.hang();
  await h.threads.spawnThread({ ...FULL, metadata: { ...META, epoch: 9 } });
  expect(await run()).toMatchObject({ result: "waiting" });
  settle();
  vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
  await run();
  expect(intent()?.state).toBe("unknown");
  expect(questions()).toEqual([{ id: "question:dispatch.forged_thread_blocks_retry:at1" }]);
  await reconcileOnStart(h.deps);
  expect(intent()?.state).toBe("unknown");
});

it("ответ на повтор не теряет неизвестные send старой привязки", async () => {
  h = createHarness({ sideEffecting: true });
  const threadId = await h.loseResponse();
  await run();
  for (const id of ["A", "B"]) {
    h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES (?,'thread.send','mutating',?,?,'unknown',1,0,1,1,'test')", [id, JSON.stringify({ threadId }), id]);
  }
  await reconcileSend(h.deps, "A");
  settle();
  await reconcileSend(h.deps, "A");
  expect(h.uow.run(tx => bindInTx(tx, h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "Y", threadMetadata: { state: "absent" }, source: "spawn_response", isRepeat: true }))).toMatchObject({ value: { outcome: "bound" } });
  expect(h.one("SELECT key FROM meta WHERE key='send_block:B'")).toEqual({ key: "send_block:B" });
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:A⟧" });
  await reconcileSend(h.deps, "A");
  expect(h.one("SELECT block_reason FROM task")).toEqual({ block_reason: "unknown_attempt_state" });
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:B⟧" });
  await reconcileSend(h.deps, "B");
  expect(h.one("SELECT block_reason FROM task")).toEqual({ block_reason: "decision_pending" });
});

it("сбой записи ответа повтора оставляет кандидата живым после старта и следующего тика", async () => {
  h = createHarness();
  await retried(false);
  const spawn = h.threads.spawnThread.bind(h.threads);
  const x = await spawn(FULL);
  if (!x.ok) throw new Error("нет X");
  vi.spyOn(h.threads, "spawnThread").mockImplementationOnce(async (request, options) => {
    bindObservedThread(h.deps, {dispatchId:"d1",threadNodeId:"n1",threadId:x.value.id,threadProjectId:"p1",threadMetadata:{state:"dispatch",value:META},source:"event"});
    h.st.port.run("CREATE TRIGGER reject_binding BEFORE UPDATE OF thread_id ON remote_dispatch BEGIN SELECT RAISE(ABORT,'fail'); END");
    return spawn(request,options);
  });
  const result = await h.dispatcher.tick();
  expect(result.errors).toHaveLength(1);
  expect(events()).toContain("dispatch.thread_candidate:outcome_not_recorded");
  await reconcileOnStart(h.deps);
  await guardDuplicates(h.deps,"d1");
  await h.dispatcher.tick();
  expect(h.sql("SELECT kind FROM outbox WHERE kind IN ('thread.stop','thread.archive')")).toEqual([]);
  expect(questions()).toEqual([{id:"question:duplicate_thread_needs_owner:d1"}]);
  expect(h.fake.calls.filter(c=>["threads.stop","threads.archive"].includes(c.method))).toEqual([]);
});

async function hiddenOriginal() {
  h = createHarness();
  const original = await h.loseResponse();
  const list = vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
  await run();
  settle();
  expect(await run()).toEqual({ result: "retry_scheduled" });
  list.mockRestore();
  return original;
}

function observeOriginal(threadId: string, observedModel: string | null = null) {
  return bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId, threadMetadata: { state: "dispatch", value: META }, threadProjectId: "p1", source: "event", observedModel });
}

it("T655-01: на старте видимый оригинал отменяет невыданный повтор", async () => {
  await hiddenOriginal();
  vi.spyOn(h.threads, "listThreads").mockRejectedValueOnce(new Error("offline"));
  await expect(reconcileOnStart(h.deps)).rejects.toThrow("offline");
  // Список не читается вовсе (D815): отказывает и запрос записи, и проверка хоста.
  const offline = { ok: false as const, error: { code: "AdapterTimeout" as const, message: "timeout" } };
  vi.spyOn(h.threads, "listThreads").mockResolvedValueOnce(offline).mockResolvedValueOnce(offline);
  expect(await reconcileOnStart(h.deps)).toEqual({ ok: false, error: { code: "host_read_failed", reason: "AdapterTimeout" } });
  expect(intent()).toMatchObject({ attempts: 1, state: "pending" });
  await reconcileOnStart(h.deps);
  await reconcileOnStart(h.deps);
  await h.dispatcher.tick();
  expect(spawnCalls()).toBe(1);
  expect(row()?.thread_id).toBe("thr_fake_1");
  expect(h.one("SELECT state,last_error FROM outbox")).toEqual({ state: "cancelled", last_error: "thread_present" });
});

it.each(["SYGXR", "SGXYR", "SXGYR"])("T654: обе ссылки живы в порядке %s", async order => {
  const x = await hiddenOriginal();
  const spawn = h.threads.spawnThread.bind(h.threads);
  const guard = () => guardDuplicates(h.deps, "d1");
  vi.spyOn(h.threads, "spawnThread").mockImplementationOnce(async request => {
    const reply = await spawn(request);
    if (order === "SXGYR") observeOriginal(x);
    if (order !== "SYGXR") {
      await guard();
      expect(questions()).toEqual([{ id: "question:duplicate_thread_needs_owner:d1" }]);
    }
    if (order === "SGXYR") observeOriginal(x);
    return reply;
  });
  expect((await h.dispatcher.tick()).errors).toEqual([]);
  if (order === "SYGXR") await guard();
  if (order === "SYGXR") observeOriginal(x, "wrong");
  await reconcileOnStart(h.deps);
  await h.dispatcher.tick();
  expect(row()?.thread_id).toBe("thr_fake_2");
  expect(h.sql("SELECT kind FROM outbox WHERE kind!='thread.spawn'")).toEqual([]);
  expect(questions()).toEqual([{ id: "question:duplicate_thread_needs_owner:d1" }]);
});

it("T655-02: поздний ответ проверки модели X после привязки Y", async () => {
  const x = await hiddenOriginal();
  const spawn = h.threads.spawnThread.bind(h.threads);
  const get = h.threads.getThread.bind(h.threads);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(h.threads, "getThread").mockImplementationOnce(async request => {
    const result = await get(request);
    await gate;
    if (!result.ok) throw new Error("нет X");
    return { ...result, value: { ...result.value, model: "other" } };
  });
  let checking: ReturnType<typeof run> | undefined;
  vi.spyOn(h.threads, "spawnThread").mockImplementationOnce(request => {
    observeOriginal(x);
    checking = run();
    return spawn(request);
  });
  await h.dispatcher.tick();
  release();
  await checking;
  expect(row()).toMatchObject({ thread_id: "thr_fake_2", last_error_code: null });
  expect(h.sql("SELECT kind FROM outbox WHERE kind!='thread.spawn'")).toEqual([]);
  expect(h.one("SELECT execution_state FROM execution_attempt")).not.toEqual({ execution_state: "stopped" });
});

it("T655-05: чужой конфликт с той же корреляцией не блокирует задачу", async () => {
  h = createHarness();
  await h.loseResponse();
  await run();
  expect(h.uow.run(tx => recordDispatchEvent(tx, h.deps, { ...readDispatch(tx, "d1")!, dispatch_id: "other" }, 1, { action: "dispatch.binding_conflict", result: "other_thread_bound", confidence: "observed", threads: [{ nodeId: "n1", threadId: "X" }, { nodeId: "n1", threadId: "Y" }] })).ok).toBe(true);
  await reconcileOnStart(h.deps);
  expect(questions()).toEqual([]);
  expect(h.one("SELECT availability FROM task")).toEqual({ availability: "runnable" });
});

it("T655-04: подтверждение send после возобновления не возвращает паузу", async () => {
  h = createHarness({ sideEffecting: true });
  const threadId = await h.loseResponse();
  await run();
  h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('A','thread.send','mutating',?,'A','unknown',1,0,1,1,'test')", [JSON.stringify({ threadId })]);
  h.st.port.run("UPDATE task SET availability='paused',block_reason='paused_by_owner'");
  await reconcileSend(h.deps, "A");
  settle();
  await reconcileSend(h.deps, "A");
  h.st.port.run("UPDATE task SET availability='unknown',block_reason='unknown_attempt_state'");
  await reconcileSend(h.deps, "A");
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:A⟧" });
  await reconcileSend(h.deps, "A");
  expect(h.one("SELECT availability,block_reason FROM task")).toEqual({ availability: "runnable", block_reason: null });
});

it("подтверждение после остановки закрывает только историю отправки", async () => {
  h = createHarness({ sideEffecting: true });
  const threadId = await h.loseResponse();
  await run();
  h.st.port.run("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('A','thread.send','mutating',?,'A','unknown',1,0,1,1,'test')", [JSON.stringify({ threadId })]);
  await reconcileSend(h.deps, "A");
  settle();
  await reconcileSend(h.deps, "A");
  h.st.port.run("UPDATE execution_attempt SET execution_state='stopped'");
  h.st.port.run("UPDATE task SET availability='paused',block_reason='paused_by_owner'");
  await h.threads.sendToThread({ threadId, text: "⟦imperium:msg:A⟧" });
  await reconcileSend(h.deps, "A");
  expect(h.sql("SELECT key FROM meta WHERE key='send_block:A'")).toEqual([]);
  expect(h.one("SELECT status FROM question")).toEqual({ status: "superseded" });
  expect(h.one("SELECT block_reason FROM task")).toEqual({ block_reason: "paused_by_owner" });
});

const lostOrders = ["SGXRY", "SGRXY", "SGRYX", "SXGRY", "SXRGY", "SXRYG", "SRGXY", "SRGYX", "SRXGY", "SRXYG", "SRYGX", "SRYXG", "GSXRY", "GSRXY", "GSRYX"];
it.each(lostOrders)("T672 R-08: %s", async order => {
  const x = await hiddenOriginal();
  const { createDispatcher } = await import("../dispatcher/dispatcher.ts");
  const { createSpawnOutcomeHandler } = await import("./spawn-flow.ts");
  const onOutcome = vi.fn(createSpawnOutcomeHandler(h.deps));
  const outbox = createOutboxRepository(h.uow);
  const dispatcher = createDispatcher({ recoverStops: () => undefined,
    uow: h.uow, outbox, clock: h.fake.clock, threads: h.threads, onOutcome,
    federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) }, isReady: () => true, safeMode: () => null,
  });
  h.dispatcher.stop();
  dispatcher.start();
  onTestFinished(() => dispatcher.stop());
  let release!: () => void;
  let ready!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const started = new Promise<void>(resolve => { ready = resolve; });
  const spawn = h.threads.spawnThread.bind(h.threads);
  vi.spyOn(h.threads, "spawnThread").mockImplementationOnce(async request => {
    const reply = await spawn(request);
    ready();
    await gate;
    return reply;
  });
  let tick: ReturnType<typeof dispatcher.tick> | undefined;
  for (const step of order) {
    if (step === "S") { tick = dispatcher.tick(); await started; }
    if (step === "X") observeOriginal(x);
    if (step === "G") {
      await guardDuplicates(h.deps, "d1");
      if (tick) expect(questions()).toHaveLength(1);
    }
    if (step === "R") {
      outbox.recoverOnStart(130001);
      await reconcileOnStart(h.deps);
    }
    if (step === "Y") {
      release();
      expect((await tick)?.errors).toEqual([expect.stringContaining("markDone")]);
    }
  }
  expect(onOutcome).toHaveBeenCalledTimes(0);
  expect(row()?.thread_id).toBe("thr_fake_1");
  expect(h.one("SELECT thread_id FROM execution_attempt")).toEqual({ thread_id: "thr_fake_1" });
  expect(spawnCalls()).toBe(2);
  expect(h.sql("SELECT kind FROM outbox WHERE kind!='thread.spawn'")).toEqual([]);
  const open = h.sql<{ options_json: string }>("SELECT options_json FROM question WHERE status='open'");
  expect(open).toHaveLength(1);
  expect(JSON.parse(open[0].options_json).detail.threads).toEqual(["n1:thr_fake_1", "n1:thr_fake_2"]);
});

it("T655-02: пока повтор не завершён, модель X не останавливает возможный оригинал", async () => {
  const x = await hiddenOriginal();
  const spawn = h.threads.spawnThread.bind(h.threads);
  vi.spyOn(h.threads, "spawnThread").mockImplementationOnce(async request => {
    observeOriginal(x, "wrong");
    const result = await spawn(request);
    if (!result.ok) throw new Error("нет Y");
    return { ...result, value: { ...result.value, model: null } };
  });
  await h.dispatcher.tick();
  await reconcileOnStart(h.deps);
  expect(row()).toMatchObject({ thread_id: "thr_fake_2", last_error_code: null });
  expect(events()).toContain("dispatch.model_verified:ok");
  expect(h.sql("SELECT kind FROM outbox WHERE kind!='thread.spawn'")).toEqual([]);
});

// ── P3D-03d: конечные исходы аномалий и вопрос владельцу (пробы T685) ──

const restart = async () => {
  expect(createOutboxRepository(h.uow).recoverOnStart(130_001).ok).toBe(true);
  const r = await reconcileOnStart(h.deps);
  if (!r.ok) throw new Error(`start refused: ${JSON.stringify(r.error)}`);
  return r.value;
};
const open = () => h.sql<{ id: string; text: string; options_json: string }>("SELECT id, text, options_json FROM question WHERE status = 'open' ORDER BY id");
const threadsOf = (q: { options_json: string }) => (JSON.parse(q.options_json) as { detail: { threads: string[] } }).detail.threads;
const commands = () => h.sql("SELECT kind, payload_json FROM outbox WHERE kind <> 'thread.spawn' ORDER BY id");
const refsOf = (action: string) =>
  h.sql<{ result: string; entity_refs_json: string }>("SELECT result, entity_refs_json FROM event WHERE action = ? ORDER BY seq", [action])
    .map((e) => ({ result: e.result, threads: (JSON.parse(e.entity_refs_json) as { type: string; id: string }[]).filter((r) => r.type === "thread").map((r) => r.id) }));
const rounds = () => h.sql<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'reconcile.opened' ORDER BY seq").map((e) => JSON.parse(e.payload_json) as { intent_id: string; question_id: string | null; candidates: unknown[] });
const attemptState = () => h.one<{ execution_state: string }>("SELECT execution_state FROM execution_attempt WHERE id = 'at1'")!.execution_state;
const taskBlock = () => h.one("SELECT availability, block_reason FROM task WHERE id = 't1'");
const listAll = async () => {
  const r = await h.threads.listThreads({ originPluginId: "imperium", projectId: "p1", includeHidden: true });
  if (!r.ok) throw new Error("list failed");
  return r.value;
};
const extraThread = async (): Promise<string> => {
  h.fake.clock.advance(10);
  const r = await h.threads.spawnThread(FULL);
  if (!r.ok) throw new Error("spawn failed");
  return r.value.id;
};
/** Повтор разрешён и стоит в очереди; тред X первого вызова существует, но в двух списках его не было. */
const pendingRetry = async (x: string) => {
  const list = vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
  await run();
  settle();
  expect(await run()).toEqual({ result: "retry_scheduled" });
  list.mockRestore();
  return x;
};
const modelIs = (model: () => string | null) => {
  const get = h.threads.getThread.bind(h.threads);
  return vi.spyOn(h.threads, "getThread").mockImplementation(async (request) => {
    const r = await get(request);
    return r.ok ? { ok: true as const, value: { ...r.value, model: model() } } : r;
  });
};
/** Первый вызов не создал тред, у единственного созданного повтором потерян ответ. */
const soleLostRetry = async () => {
  h = createHarness();
  await h.hang();
  await run();
  settle();
  expect(await run()).toEqual({ result: "retry_scheduled" });
  h.fake.faults.nextSpawn("lose-response");
  await h.dispatcher.tick();
  return (await listAll())[0]!.id;
};

describe("P3D-03d (1): у своего треда сменились ключи до выдачи повтора", () => {
  const SECOND = { ...META, dispatchId: "d2", assignmentId: "as2", attemptId: "at2" };
  const secondDispatch = async () => {
    h.st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t2', 'cm1', 'p1', 'т', 'work', 'runnable', 'as2', 'at2', 1, 1, 'x')");
    h.st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, retry_on_absence, side_effecting, epoch, created_at, updated_at, created_by) VALUES ('as2', 't2', 'pr1', 'n1', '{}', 'active', 1, 0, 3, 1, 1, 'x')");
    h.st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at2', 't2', 'as2', 1, 'n1', NULL, 3, 1, 'dispatching', 1, 1, 'x')");
    expect(registerDispatch(h.deps, { dispatchId: "d2", clusterId: "c1", assignmentId: "as2", attemptId: "at2", epoch: 3, fenceEpoch: 3, fenceAttempt: 1, correlationId: "cr2", payloadHash: HASH, side: "executor" }).ok).toBe(true);
    expect(runSpawn(h.deps, "d2", { ...FULL, metadata: SECOND }).ok).toBe(true);
    h.fake.faults.nextSpawn("hang");
    await h.dispatcher.tick();
  };

  it("три старта через 30 с: без retry_not_confirmed, следующий dispatch обработан, unknown, один вопрос bind/forged/cancel, spawn +0", async () => {
    h = createHarness();
    await secondDispatch();
    const x = await pendingRetry(await h.loseResponse());
    h.fake.controls.setPluginMetadata(x, { imperium: { ...META, epoch: 2 } });
    const launches = async (dispatchId: string) => (await listAll()).filter((t) => t.imperium.state === "dispatch" && t.imperium.value.dispatchId === dispatchId).length;
    const attempts = intent()!.attempts;
    const processed: string[] = [];
    for (let start = 0; start < 3; start++) {
      const value = await restart();
      processed.push(...value.results.map((r) => `${r.dispatchId}:${r.result ?? r.error}`));
      await h.dispatcher.tick();
      settle();
    }
    expect(processed.filter((r) => r.startsWith("d2:"))).toEqual(["d2:waiting", "d2:retry_scheduled"]);
    expect(h.one("SELECT state FROM remote_dispatch WHERE dispatch_id = 'd2'")).toEqual({ state: "bound" });
    expect(await launches("d2")).toBe(1);
    expect(h.one("SELECT state, thread_id FROM remote_dispatch WHERE dispatch_id = 'd1'")).toEqual({ state: "unknown", thread_id: null });
    expect(taskBlock()).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
    expect(refsOf("dispatch.metadata_anomaly").filter((e) => e.threads.includes(`n1:${x}`))).toEqual([{ result: "forged_or_invalid", threads: [`n1:${x}`] }]);
    const mine = open().filter((q) => q.id.endsWith(":at1"));
    expect(mine.map((q) => q.id)).toEqual(["question:dispatch.forged_thread_blocks_retry:at1"]);
    expect(mine[0]!.text).toContain("привязать, считать подделкой или отменить");
    // Дополнительных spawn у d1 нет: намерение снято и больше не выдавалось, тредов запуска по-прежнему нет сверх X.
    expect(intent()).toMatchObject({ state: "cancelled", attempts });
    expect(await launches("d1")).toBe(1);
    const opened = rounds().filter((r) => r.question_id === "question:dispatch.forged_thread_blocks_retry:at1");
    expect(opened.map((r) => r.candidates)).toEqual([[{ node_id: "n1", thread_id: x, verdict: "forged", deleted: false }]]);
  });

  it("то же при паузе владельца: пауза остаётся, вопрос открыт", async () => {
    h = createHarness();
    const x = await pendingRetry(await h.loseResponse());
    h.st.port.run("UPDATE task SET availability='paused', block_reason='paused_by_owner'");
    h.fake.controls.setPluginMetadata(x, { imperium: { ...META, epoch: 2 } });
    await restart();
    expect(taskBlock()).toEqual({ availability: "paused", block_reason: "paused_by_owner" });
    expect(open().map((q) => q.id)).toEqual(["question:dispatch.forged_thread_blocks_retry:at1"]);
  });
});

describe("P3D-03d (2): свидетельства фиксируются до следующего чтения хоста", () => {
  it("списки [X,Y], [X], [X]: привязан X, ссылка Y в журнале после первой пары, один вопрос о дубликате, spawn 2, stop/archive 0", async () => {
    h = createHarness();
    const x = await pendingRetry(await h.loseResponse());
    expect(createOutboxRepository(h.uow).claim(130_000, 1).ok).toBe(true);
    const y = await extraThread();
    const all = await listAll();
    vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: all.filter((t) => t.id === x) }).mockResolvedValueOnce({ ok: true, value: all });
    await restart();
    expect(refsOf("dispatch.thread_candidate").flatMap((e) => e.threads)).toContain(`n1:${y}`);
    await restart();
    expect(row()?.thread_id).toBe(x);
    expect(open().map((q) => q.id)).toEqual(["question:duplicate_thread_needs_owner:d1"]);
    expect(threadsOf(open()[0]!)).toEqual([`n1:${x}`, `n1:${y}`]);
    expect(spawnCalls()).toBe(2);
    expect(commands()).toEqual([]);
  });

  it("сбой чтения событий кандидата после списка не теряет ссылки: обе в журнале", async () => {
    h = createHarness();
    await h.hang();
    const x = await extraThread();
    const y = await extraThread();
    vi.spyOn(h.threads, "listThreadEvents").mockResolvedValue({ ok: false, error: { code: "AdapterTimeout", message: "t" } });
    expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
    expect(refsOf("dispatch.thread_candidate").flatMap((e) => e.threads).sort()).toEqual([`n1:${x}`, `n1:${y}`].sort());
  });

  const perm = (s: string): string[] => (s ? [...s].flatMap((c) => perm(s.replace(c, "")).map((p) => c + p)) : [""]);
  const ORDERS = perm("SGXYR").filter((p) => p.indexOf("S") < p.indexOf("Y"));
  const LOST = ["SGXRY", "SGRXY", "SGRYX", "SXGRY", "SXRGY", "SXRYG", "SRGXY", "SRGYX", "SRXGY", "SRXYG", "SRYGX", "SRYXG", "GSXRY", "GSRXY", "GSRYX"];
  it("порядков 60, из них 15 с потерянным ответом повтора", () => {
    expect(ORDERS).toHaveLength(60);
    expect(ORDERS.filter((o) => LOST.includes(o))).toHaveLength(15);
  });
  it.each(ORDERS)("порядок %s: оба треда у владельца, stop/archive 0", async (order) => {
    const x = await hiddenOriginal();
    const { createDispatcher } = await import("../dispatcher/dispatcher.ts");
    const onOutcome = vi.fn(createSpawnOutcomeHandler(h.deps));
    const outbox = createOutboxRepository(h.uow);
    const dispatcher = createDispatcher({ recoverStops: () => undefined,
      uow: h.uow, outbox, clock: h.fake.clock, threads: h.threads, onOutcome,
      federation: { sendToNode: async () => ({ ok: true, value: { delivered: true } }) }, isReady: () => true, safeMode: () => null,
    });
    h.dispatcher.stop();
    dispatcher.start();
    onTestFinished(() => dispatcher.stop());
    let release!: () => void;
    let ready!: () => void;
    let y = "";
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started = new Promise<void>((resolve) => { ready = resolve; });
    const spawn = h.threads.spawnThread.bind(h.threads);
    vi.spyOn(h.threads, "spawnThread").mockImplementationOnce(async (request) => {
      const reply = await spawn(request);
      y = reply.ok ? reply.value.id : "";
      ready();
      await gate;
      return reply;
    });
    let tick: ReturnType<typeof dispatcher.tick> | undefined;
    const lost = LOST.includes(order);
    for (const step of order) {
      // X раньше S снимает повтор: второго вызова нет, ждать его нельзя.
      if (step === "S") { tick = dispatcher.tick(); await Promise.race([started, tick]); }
      if (step === "X") observeOriginal(x);
      if (step === "G") await guardDuplicates(h.deps, "d1");
      if (step === "G" && y !== "" && order.indexOf("G") < order.indexOf("Y")) expect(open()).toHaveLength(1);
      if (step === "R") {
        outbox.recoverOnStart(130_001);
        await reconcileOnStart(h.deps);
      }
      if (step === "Y") { release(); await tick; }
    }
    await guardDuplicates(h.deps, "d1");
    await guardDuplicates(h.deps, "d1");
    await dispatcher.tick();
    if (lost) expect(onOutcome).toHaveBeenCalledTimes(0);
    const bound = lost || y === "" ? x : y;
    expect(row()?.thread_id).toBe(bound);
    expect(h.one("SELECT thread_id FROM execution_attempt")).toEqual({ thread_id: bound });
    expect(spawnCalls()).toBe(y === "" ? 1 : 2);
    expect(commands()).toEqual([]);
    const dup = open().filter((q) => q.id === "question:duplicate_thread_needs_owner:d1");
    expect(dup.map(threadsOf)).toEqual(y === "" ? [] : [[`n1:${x}`, `n1:${y}`].sort()]);
  });
});

describe("P3D-03d (3): проверка модели без ответа повтора", () => {
  it("единственный тред с чужой моделью: ModelMismatch, stopped, model_unavailable, один stop; повторные проходы эффект не множат", async () => {
    const y = await soleLostRetry();
    modelIs(() => "other");
    await restart();
    await restart();
    await run();
    expect(row()?.last_error_code).toBe("ModelMismatch");
    expect(attemptState()).toBe("stopped");
    expect(taskBlock()).toMatchObject({ block_reason: "model_unavailable" });
    expect(events().filter((e) => e === "dispatch.model_mismatch:ModelMismatch")).toHaveLength(1);
    expect(commands()).toEqual([{ kind: "thread.stop", payload_json: JSON.stringify({ threadId: y }) }]);
  });

  it("есть конкурирующий тред X/Y: не останавливаем, открыт вопрос с обеими ссылками", async () => {
    const y = await soleLostRetry();
    const z = await extraThread();
    modelIs(() => "other");
    await restart();
    await restart();
    await run();
    expect(row()?.last_error_code).not.toBe("ModelMismatch");
    expect(commands()).toEqual([]);
    expect(open().map((q) => q.id)).toEqual(["question:duplicate_thread_needs_owner:d1"]);
    expect(threadsOf(open()[0]!)).toEqual([`n1:${y}`, `n1:${z}`].sort());
    expect(events().filter((e) => e === "dispatch.model_unverified:model_mismatch_pending")).toHaveLength(1);
  });

  it("конкурент известен только по журналу и из списка пропал — всё равно конкуренция, вопрос", async () => {
    const y = await soleLostRetry();
    expect(h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1")!, 1, { action: "dispatch.thread_candidate", result: "observed", confidence: "observed", threads: [{ nodeId: "n1", threadId: "gone" }] })).ok).toBe(true);
    modelIs(() => "other");
    await restart();
    await run();
    expect(commands()).toEqual([]);
    expect(threadsOf(open()[0]!)).toEqual(["n1:gone", `n1:${y}`].sort());
  });

  // Без стража: сверка одной привязанной записи сама обязана увидеть конкурента из журнала и поставить вопрос.
  it("сверка привязанной записи без стража: конкурент из журнала — тред не остановлен, вопрос открыт ею самой", async () => {
    const y = await soleLostRetry();
    let model: string | null = null;
    modelIs(() => model);
    await restart();
    expect(open()).toEqual([]);
    expect(h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1")!, 1, { action: "dispatch.thread_candidate", result: "observed", confidence: "observed", threads: [{ nodeId: "n1", threadId: "gone" }] })).ok).toBe(true);
    model = "other";
    await run();
    expect(commands()).toEqual([]);
    expect(open().map((q) => q.id)).toEqual(["question:duplicate_thread_needs_owner:d1"]);
    expect(threadsOf(open()[0]!)).toEqual(["n1:gone", `n1:${y}`].sort());
  });

  it("ответ повтора ещё может прийти (намерение inflight) — тред не останавливаем и вопроса нет", async () => {
    h = createHarness();
    const x = await pendingRetry(await h.loseResponse());
    expect(createOutboxRepository(h.uow).claim(130_000, 1).ok).toBe(true);
    modelIs(() => "other");
    observeOriginal(x);
    await run();
    await run();
    expect(row()?.last_error_code).not.toBe("ModelMismatch");
    expect(commands()).toEqual([]);
    expect(open()).toEqual([]);
  });

  it("сбой чтения списка при поиске конкурентов — отказ, тред не остановлен", async () => {
    await soleLostRetry();
    let model: string | null = null;
    modelIs(() => model);
    await restart();
    model = "other";
    vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: false, error: { code: "AdapterTimeout", message: "t" } });
    expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
    expect(commands()).toEqual([]);
  });

  it("совпадение после model_unverified — одно dispatch.model_verified, после него чужая модель не перепроверяется", async () => {
    await soleLostRetry();
    let model: string | null = null;
    modelIs(() => model);
    await restart();
    model = REQUEST.model;
    await run();
    await run();
    model = "other";
    await restart();
    expect(events().filter((e) => e.startsWith("dispatch.model_verified"))).toEqual(["dispatch.model_verified:ok"]);
    expect(row()?.last_error_code).not.toBe("ModelMismatch");
    expect(commands()).toEqual([]);
  });
});

describe("P3D-03d (4): старт и страж ищут по тем же идентификаторам, что сверка", () => {
  const journalCandidate = (threadId: string) =>
    expect(h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1")!, 1, { action: "dispatch.thread_candidate", result: "outcome_not_recorded", confidence: "observed", threads: [{ nodeId: "n1", threadId }] })).ok).toBe(true);
  const onlyById = () => {
    const list = h.threads.listThreads.bind(h.threads);
    return vi.spyOn(h.threads, "listThreads").mockImplementation((filter) => (filter.threadIds ? list(filter) : Promise.resolve({ ok: true, value: [] })));
  };

  it("thread_candidate X, список пуст, по ID виден: старт привязывает X, spawn всего 1", async () => {
    h = createHarness();
    const x = await pendingRetry(await h.loseResponse());
    journalCandidate(x);
    onlyById();
    await restart();
    await h.dispatcher.tick();
    expect(row()?.thread_id).toBe(x);
    expect(spawnCalls()).toBe(1);
  });

  it("страж находит по ID дубликат, которого нет в списке", async () => {
    h = createHarness();
    const x = await h.loseResponse();
    await run();
    const z = await extraThread();
    journalCandidate(z);
    onlyById();
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [{ nodeId: "n1", threadId: z }], kept: { nodeId: "n1", threadId: x } } });
  });

  it.each([[1, 1], [200, 1], [201, 2], [450, 3]])("рост: %i идентификаторов из журнала — все проверены, запросов по ID %i, не более 200 в каждом", async (count, calls) => {
    h = createHarness();
    await h.hang();
    for (let i = 0; i < count; i++) journalCandidate(`gone-${i}`);
    const list = vi.spyOn(h.threads, "listThreads");
    await run();
    const asked = list.mock.calls.flatMap(([filter]) => (filter.threadIds ? [filter.threadIds] : []));
    expect(asked).toHaveLength(calls);
    expect(asked.every((ids) => ids.length <= 200)).toBe(true);
    expect(new Set(asked.flat()).size).toBe(count);
  });

  it("настоящий дубликат за двумя сотнями идентификаторов журнала: страж его находит, а не теряет", async () => {
    h = createHarness();
    const x = await h.loseResponse();
    await run();
    const z = await extraThread();
    for (let i = 0; i < 200; i++) journalCandidate(`gone-${i}`);
    journalCandidate(z);
    onlyById();
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [{ nodeId: "n1", threadId: z }], kept: { nodeId: "n1", threadId: x } } });
  });
});

describe("P3D-03d: ошибка хранения и отказы хоста не выдаются за разрешённую аномалию", () => {
  const refuse = (action: string) => h.st.port.run(`CREATE TRIGGER refuse_it BEFORE INSERT ON event WHEN NEW.action = '${action}' BEGIN SELECT RAISE(ABORT, 'no'); END`);

  it("не записалось dispatch.reconcile_failed — ответ об ошибке хранения, а не host_read_failed", async () => {
    h = createHarness();
    await h.hang();
    refuse("dispatch.reconcile_failed");
    vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: false, error: { code: "AdapterTimeout", message: "t" } });
    const r = await reconcile(h.deps, "d1");
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.code).not.toBe("host_read_failed");
  });

  it("сбой стража на старте виден в results", async () => {
    h = createHarness();
    await h.loseResponse();
    await run();
    await extraThread();
    refuse("dispatch.duplicate_fenced");
    const value = await restart();
    expect(value.results.filter((r) => r.dispatchId === "d1" && r.error !== undefined)).toHaveLength(1);
    expect(value.guarded).toEqual([]);
  });

  it("не записан и кандидат после сбоя записи исхода — это названо в ошибке тика", async () => {
    h = createHarness();
    expect(runSpawn(h.deps, "d1", FULL).ok).toBe(true);
    h.st.port.run("CREATE TRIGGER refuse_all BEFORE INSERT ON event BEGIN SELECT RAISE(ABORT, 'no'); END");
    const out = await h.dispatcher.tick();
    expect(out.errors.join("\n")).toContain("candidate_not_recorded");
  });

  it("на старте сбой чтения у найденного своего треда придерживает повтор этой записи, старт идёт дальше (D815)", async () => {
    h = createHarness();
    await pendingRetry(await h.loseResponse());
    vi.spyOn(h.threads, "getThread").mockResolvedValue({ ok: false, error: { code: "AdapterTimeout", message: "t" } });
    expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: true });
    expect([intent()?.state, row()?.state]).toEqual(["unknown", "unknown"]);
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
  });

  /** D821: свой тред виден, но не подтверждён — старт не отказывает, запись без повтора с открытым вопросом. */
  const expectBlocked = async (question: string) => {
    const spawned = spawnCalls();
    expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: true });
    expect([intent()?.state, row()?.state]).toEqual(["cancelled", "unknown"]);
    expect(events()).toContain("dispatch.unknown:own_thread_unconfirmed");
    expect(open().map((q) => q.id)).toEqual([question]);
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(spawned);
    expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: true });
    expect(open().map((q) => q.id)).toEqual([question]);
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(spawned);
  };

  it("S16: getThread расходится со списком — вопрос о непрошедшем проверку треде, старт не отказывает", async () => {
    h = createHarness();
    await pendingRetry(await h.loseResponse());
    const get = h.threads.getThread.bind(h.threads);
    vi.spyOn(h.threads, "getThread").mockImplementation(async (request) => {
      const r = await get(request);
      return r.ok ? { ok: true as const, value: { ...r.value, imperium: { state: "invalid" as const, raw: {} } } } : r;
    });
    await expectBlocked("question:dispatch.forged_thread_blocks_retry:at1");
  });

  it("S6: свой тред виден не на записанном узле — вопрос о несовпадении узла, старт не отказывает", async () => {
    h = createHarness({ hostId: "h1" });
    await pendingRetry(await h.loseResponse());
    const list = h.threads.listThreads.bind(h.threads);
    vi.spyOn(h.threads, "listThreads").mockImplementation((filter) => (filter.hostId === undefined ? list(filter) : Promise.resolve({ ok: true as const, value: [] })));
    await expectBlocked("question:attempt.host_mismatch:at1");
  });

  it("порядок создания не определить — вопрос о конфликте привязки один, старт не отказывает", async () => {
    h = createHarness();
    await pendingRetry(await h.loseResponse());
    await extraThread();
    vi.spyOn(h.threads, "listThreadEvents").mockResolvedValue({ ok: true, value: { events: [] } as never });
    await expectBlocked("question:binding_conflict:d1");
  });
});

describe("P3D-03d (6): выжившие мутации T685", () => {
  it("moreg4: привязанный тред входит в вопрос о дубликате, даже когда его нет в списке", async () => {
    h = createHarness();
    await retried(false);
    await h.dispatcher.tick();
    const y = row()!.thread_id!;
    const z = await extraThread();
    const all = await listAll();
    vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: all.filter((t) => t.id === z) });
    await guardDuplicates(h.deps, "d1");
    expect(open().map(threadsOf)).toEqual([[`n1:${y}`, `n1:${z}`].sort()]);
  });

  it("moreg6: тред из открытого вопроса о дубликате страж не останавливает", async () => {
    h = createHarness();
    const x = await h.loseResponse();
    await run();
    const y = await extraThread();
    expect(h.uow.run((tx) => restoreDuplicateQuestion(tx, h.deps, readDispatch(tx, "d1")!, [`n1:${x}`, `n1:${y}`])).ok).toBe(true);
    expect(await guardDuplicates(h.deps, "d1")).toMatchObject({ ok: true, value: { fenced: [] } });
    expect(commands()).toEqual([]);
  });

  it("moreb3: после полученного ответа повтора чужая модель останавливает тред, а не остаётся непроверенной", async () => {
    h = createHarness();
    await retried(false);
    const spawn = h.threads.spawnThread.bind(h.threads);
    vi.spyOn(h.threads, "spawnThread").mockImplementationOnce(async (request) => {
      const r = await spawn(request);
      return r.ok ? { ok: true as const, value: { ...r.value, model: "other" } } : r;
    });
    await h.dispatcher.tick();
    expect(row()?.last_error_code).toBe("ModelMismatch");
  });

  it("moreb15: повторная проверка совпавшей модели пишет model_verified один раз", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    await run();
    // Сверка уже записала положительный факт (P3D-11): убираем его в обход запрета удаления.
    h.st.port.run("DROP TRIGGER event_no_delete");
    h.st.port.run("DELETE FROM event WHERE action LIKE 'dispatch.model_%'");
    const thread = { nodeId: "n1", threadId: id };
    for (const model of [null, REQUEST.model, REQUEST.model]) expect(h.uow.run((tx) => checkObservedModel(tx, h.deps, "d1", thread, model)).ok).toBe(true);
    expect(events().filter((e) => e.startsWith("dispatch.model_verified"))).toHaveLength(1);
  });

  it("moreb12: модель треда другого узла с тем же id — запоздалый ответ, не остановка", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    await run();
    expect(h.uow.run((tx) => checkObservedModel(tx, h.deps, "d1", { nodeId: "n2", threadId: id }, "other")).ok).toBe(true);
    expect(row()?.last_error_code).not.toBe("ModelMismatch");
    expect(events()).toContain("dispatch.late_response:binding_changed");
  });

  it("moreb11: блок запуска помнит паузу как паузу; только блок send — как runnable", async () => {
    h = createHarness();
    const paused = { availability: "paused", block_reason: "paused_by_owner" };
    expect(h.uow.run((tx) => {
      rememberBlock(tx, h.deps, readDispatch(tx, "d1")!, "dispatch_block:at1", paused);
      h.st.port.run("SELECT 1");
    }).ok).toBe(true);
    expect(JSON.parse(h.one<{ value: string }>("SELECT value FROM meta WHERE key = 'dispatch_block:at1'")!.value)).toMatchObject(paused);
  });
});

describe("T1380-r1 (1): увиденный свой тред запрещает повтор, пока его судьба не доказана", () => {
  const ASK = "question:dispatch.unknown_attempt_state:at1";
  /** Один отказ `getThread`: сверка успевает записать тред в журнал и срывается. */
  const failGetOnce = () => vi.spyOn(h.threads, "getThread").mockResolvedValueOnce({ ok: false, error: { code: "AdapterTimeout", message: "t" } });
  const hide = () => vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
  // `confirmed` — записи `absent_confirmed`, бывшие до запрета (разрешённый повтор пишет одну).
  const expectHeld = async (x: string, confirmed = 0) => {
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
    expect(row()?.state).toBe("unknown");
    expect(open().map((q) => q.id)).toEqual([ASK]);
    expect(open()[0]!.text).toContain("Тред запуска был виден");
    expect(JSON.parse(open()[0]!.options_json).detail.threadIds).toEqual([x]);
    expect(rounds().at(-1)!.candidates).toEqual([{ node_id: "n1", thread_id: x, verdict: "recorded", deleted: false }]);
    expect(events().filter((e) => e.startsWith("dispatch.absent_confirmed"))).toHaveLength(confirmed);
    expect(events().filter((e) => e === "dispatch.metadata_anomaly:origin_not_ours")).toEqual([]);
    expect(refsOf("dispatch.metadata_anomaly")).toEqual([{ result: "own_thread_gone", threads: [`n1:${x}`] }]);
  };
  const seenOnceByReconcile = async () => {
    h = createHarness();
    const x = await h.loseResponse();
    failGetOnce();
    expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
    return x;
  };

  it("сверка: X виден, getThread отказал, затем X пропал из чтений — повтора нет, вопрос с этим тредом", async () => {
    const x = await seenOnceByReconcile();
    hide();
    expect(await run()).toMatchObject({ result: "waiting" });
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    await expectHeld(x);
  });

  it("то же с перезагрузкой между проходами", async () => {
    const x = await seenOnceByReconcile();
    hide();
    await restart();
    settle();
    await restart();
    await expectHeld(x);
  });

  it("X вернулся в чтения — привязка, вопрос снят системой, spawn всего 1", async () => {
    const x = await seenOnceByReconcile();
    const hidden = hide();
    await run();
    settle();
    await run();
    hidden.mockRestore();
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: x } });
    expect(open()).toEqual([]);
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
  });

  it("X читается, но метки запуска с него сняты — это тоже не отсутствие", async () => {
    const x = await seenOnceByReconcile();
    h.fake.controls.setPluginMetadata(x, {});
    await run();
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
    expect(open().map((q) => q.id)).toEqual([ASK]);
  });

  it("тред, названный только ответом spawn и не видимый чтениям, тоже запрещает повтор", async () => {
    h = createHarness();
    await h.hang();
    expect(h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1")!, 1, { action: "dispatch.thread_candidate", result: "outcome_not_recorded", confidence: "observed", threads: [{ nodeId: "n1", threadId: "resp" }] })).ok).toBe(true);
    await run();
    settle();
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
    expect(rounds().at(-1)!.candidates).toEqual([{ node_id: "n1", thread_id: "resp", verdict: "recorded", deleted: false }]);
  });

  it("старт: повтор в очереди, X виден и не прочитан, следующий старт X не видит — намерение снято, spawn 1", async () => {
    h = createHarness();
    const x = await pendingRetry(await h.loseResponse());
    failGetOnce();
    expect(createOutboxRepository(h.uow).recoverOnStart(130_001).ok).toBe(true);
    expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: true });
    expect(intent()?.state).toBe("unknown");
    hide();
    await restart();
    settle();
    await restart();
    await expectHeld(x, 1);
    settle();
    await restart();
    await expectHeld(x, 1);
  });
});

describe("T1380-r1 (1): увиденный тред пропал до старта с повтором в очереди", () => {
  it("намерение снято, вопрос с этим тредом, spawn 1", async () => {
    h = createHarness();
    const x = await pendingRetry(await h.loseResponse());
    expect(h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1")!, 1, { action: "dispatch.thread_candidate", result: "observed", confidence: "observed", threads: [{ nodeId: "n1", threadId: x }] })).ok).toBe(true);
    vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
    await restart();
    expect(intent()?.state).toBe("cancelled");
    expect(events()).toContain("dispatch.unknown:seen_thread_unaccounted");
    expect(open().map((q) => q.id)).toEqual(["question:dispatch.unknown_attempt_state:at1"]);
    expect(JSON.parse(open()[0]!.options_json).detail.threadIds).toEqual([x]);
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
  });
});

describe("T1380-r1 (2): журнал отбирается по записи запуска, не только по correlation_id", () => {
  /** Событие другой записи с тем же `correlation_id`: в схеме его единственность не держится. */
  const foreignCandidate = () => expect(h.uow.run((tx) => recordDispatchEvent(tx, h.deps, { ...readDispatch(tx, "d1")!, dispatch_id: "d9" }, 1, { action: "dispatch.thread_candidate", result: "observed", confidence: "observed", threads: [{ nodeId: "n1", threadId: "theirs" }] })).ok).toBe(true);

  it("чужой тред не конкурент: чужая модель остановлена, вопроса о дубликате нет", async () => {
    const y = await soleLostRetry();
    let model: string | null = null;
    modelIs(() => model);
    await restart();
    foreignCandidate();
    model = "other";
    await run();
    expect(commands()).toEqual([{ kind: "thread.stop", payload_json: JSON.stringify({ threadId: y }) }]);
    expect(open()).toEqual([]);
  });

  it("чужой тред не читается по id, не пишется в журнал записи и не мешает повтору", async () => {
    h = createHarness();
    await h.hang();
    foreignCandidate();
    const list = vi.spyOn(h.threads, "listThreads");
    await run();
    settle();
    expect(await run()).toEqual({ result: "retry_scheduled" });
    expect(list.mock.calls.filter(([filter]) => filter.threadIds)).toEqual([]);
    expect(refsOf("dispatch.metadata_anomaly")).toEqual([]);
  });
});

describe("T1380-r1 (3): прежний вопрос закрыт, исход снова неизвестен — открытый вопрос есть", () => {
  const FORGED = "question:dispatch.forged_thread_blocks_retry:at1";
  const answered = () => h.st.port.run("INSERT INTO question (id, campaign_id, addressee, text, status, created_at, updated_at, created_by) VALUES (?, 'cm1', 'owner', 'прежний', 'answered', 1, 1, 'x')", [FORGED]);
  const reopened = () => h.one<{ status: string; rev: number; text: string }>("SELECT status, rev, text FROM question WHERE id = ?", [FORGED])!;

  it("старт снимает повтор из-за подделки — отвеченный вопрос открыт заново, задача не заблокирована молча", async () => {
    h = createHarness();
    const x = await pendingRetry(await h.loseResponse());
    h.fake.controls.setPluginMetadata(x, { imperium: { ...META, epoch: 2 } });
    answered();
    await restart();
    expect(taskBlock()).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
    expect(reopened()).toMatchObject({ status: "open", rev: 2 });
    expect(reopened().text).toContain("привязать, считать подделкой или отменить");
  });

  it("открытый вопрос повторным проходом не переписывается", async () => {
    h = createHarness();
    await h.hang();
    await run();
    settle();
    h.fake.controls.setPluginMetadata(await extraThread(), { imperium: { ...META, epoch: 2 } });
    await run();
    const first = reopened();
    await run();
    expect(reopened()).toEqual(first);
  });
});

describe("T1380-r1 (4): незакреплённые пути", () => {
  it("отказ второй порции по ID — сверка отказывает целиком: ни окна, ни вопроса, ни повтора", async () => {
    h = createHarness();
    await h.hang();
    for (let i = 0; i < 201; i++) expect(h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1")!, 1, { action: "dispatch.binding_conflict", result: "other_thread_bound", confidence: "observed", threads: [{ nodeId: "n1", threadId: `gone-${i}` }] })).ok).toBe(true);
    const list = h.threads.listThreads.bind(h.threads);
    let pages = 0;
    vi.spyOn(h.threads, "listThreads").mockImplementation((filter) => (filter.threadIds && ++pages === 2 ? Promise.resolve({ ok: false as const, error: { code: "AdapterTimeout" as const, message: "t" } }) : list(filter)));
    expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
    expect(h.one("SELECT 1 AS x FROM meta WHERE key = 'dispatch_first_miss:d1'")).toBeUndefined();
    expect(open()).toEqual([]);
  });

  it("повтор выдан, пока старт читал хост: выданное намерение не снимается", async () => {
    h = createHarness();
    const x = await pendingRetry(await h.loseResponse());
    h.fake.controls.setPluginMetadata(x, { imperium: { ...META, epoch: 2 } });
    const list = h.threads.listThreads.bind(h.threads);
    let claimed = false;
    vi.spyOn(h.threads, "listThreads").mockImplementation((filter) => {
      if (!claimed) claimed = createOutboxRepository(h.uow).claim(130_000, 1).ok;
      return list(filter);
    });
    expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: true });
    expect(intent()?.state).toBe("inflight");
    expect(row()?.state).toBe("spawning");
    expect(open()).toEqual([]);
  });
});

describe("T1380-r2: увиденное записывается до следующего чтения и перечитывается в решении о повторе", () => {
  const DOWN = { ok: false as const, error: { code: "AdapterTimeout" as const, message: "t" } };
  const note = (action: string, result: string, threadId: string) =>
    expect(h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1")!, 1, { action, result, confidence: "observed", threads: [{ nodeId: "n1", threadId }] })).ok).toBe(true);
  const seenRefs = () => refsOf("dispatch.thread_candidate").flatMap((e) => e.threads);
  const afterWindow = async () => {
    await run();
    settle();
    return run();
  };

  it("S11: список отдал X, чтение по ID отказало — X уже в журнале и после пропажи повтора нет", async () => {
    h = createHarness();
    const x = await h.loseResponse();
    note("dispatch.metadata_anomaly", "forged_or_invalid", "z");
    h.st.port.run("INSERT INTO question (id, campaign_id, addressee, text, status, created_at, updated_at, created_by) VALUES ('question:dispatch.forged_thread_blocks_retry:at1', 'cm1', 'owner', 'x', 'answered', 1, 1, 'x')");
    const list = h.threads.listThreads.bind(h.threads);
    const broken = vi.spyOn(h.threads, "listThreads").mockImplementation((filter) => (filter.threadIds ? Promise.resolve(DOWN) : list(filter)));
    expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
    expect(seenRefs()).toEqual([`n1:${x}`]);
    broken.mockRestore();
    vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
    expect(await afterWindow()).toEqual({ result: "unknown_attempt_state" });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
  });

  it("порция, прочитанная до отказа, тоже записана", async () => {
    h = createHarness();
    await h.hang();
    const y = await extraThread();
    note("dispatch.binding_conflict", "other_thread_bound", y);
    for (let i = 0; i < 200; i++) note("dispatch.binding_conflict", "other_thread_bound", `gone-${i}`);
    const list = h.threads.listThreads.bind(h.threads);
    let pages = 0;
    vi.spyOn(h.threads, "listThreads").mockImplementation((filter) => {
      if (!filter.threadIds) return Promise.resolve({ ok: true as const, value: [] });
      return ++pages === 2 ? Promise.resolve(DOWN) : list(filter);
    });
    expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
    expect(seenRefs()).toEqual([`n1:${y}`]);
  });

  it("S10: пока проход читал пустой список, другой увидел X и сорвался — повтора нет", async () => {
    h = createHarness();
    const x = await h.loseResponse();
    const other = { ...h.deps, threads: { ...h.threads, listThreads: h.threads.listThreads.bind(h.threads), getThread: async () => DOWN } };
    const list = vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: true, value: [] });
    await run();
    settle();
    list.mockImplementationOnce(async () => {
      expect(await reconcile(other, "d1")).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
      return { ok: true as const, value: [] };
    });
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
    expect(open().map((q) => q.id)).toEqual(["question:dispatch.unknown_attempt_state:at1"]);
    expect(JSON.parse(open()[0]!.options_json).detail.threadIds).toEqual([x]);
    expect(rounds().at(-1)!.candidates).toEqual([{ node_id: "n1", thread_id: x, verdict: "recorded", deleted: false }]);
  });
});
