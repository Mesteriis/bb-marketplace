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
// | M18| unknown_attempt_state   | позже валиден тред, привязан сверкой (PH)       | —          | задача runnable, вопрос superseded                                  | dispatch.escalation_cleared |
// | M19| pending после повтора   | поздний тред по событию (PC)                    | ждёт Q-T388-1 | `it.fails` в reconcile.test.ts: spawn после привязки — 0 (не решено)  | —                           |
import { afterEach, describe, expect, it } from "vitest";
import { reconcileSend } from "./message-correlation.ts";
import { createHarness, FULL, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { reconcile } from "./reconcile.ts";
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

  it("M18 после unknown_attempt_state валидный тред привязан → блок снят, вопрос superseded, событие escalation_cleared", async () => {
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
    expect(events()).toContain("dispatch.escalation_cleared:bound");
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
