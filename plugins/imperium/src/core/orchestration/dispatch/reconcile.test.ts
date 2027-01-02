import { checkThreadPresence } from "./thread-presence.ts";
// P3D-03: сверка неопределённого исхода (ADR-0005 §2, §2а, §4; ADR-0003 §4) на двойнике fake-bb за настоящим адаптером потоков.
// Часы внедрены (fake.clock). Ожидания — литералы из карточки и ADR, не вычисленные проверяемым кодом.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness, FULL, META, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import type { ThreadSnapshot } from "../../ports/index.ts";
import { createOutboxRepository, enqueue } from "../../storage/outbox.ts";
import { buildMessageMarker } from "../dispatcher/message-marker.ts";
import { bindObservedThread, recordDispatchEvent, readDispatch, type DispatchRow } from "./registry.ts";
import { reconcile, reconcileCreatedThread, reconcileOnStart, T_SETTLE_DEFAULT_MS, type ReconcileResult } from "./reconcile.ts";
import { reconcileSend } from "./message-correlation.ts";
import { recoverSpawningDispatches } from "./spawn-flow.ts";
import { countReadFailure, noteReadSuccess, reportUnreadSpawn } from "./read-failures.ts";
import { readDue } from "./start-reads.ts";
import { cardRetryGate } from "./card-retry-gate.ts";
import { rememberRetrySource } from "../../storage/uncertain-card-launch.ts";

let h: Harness;
afterEach(() => h.close());

const row = () => h.one<{ state: string; thread_id: string | null; last_error_code: string | null }>("SELECT state, thread_id, last_error_code FROM remote_dispatch WHERE dispatch_id = 'd1'");
const attempt = () => h.one<{ execution_state: string; thread_id: string | null }>("SELECT execution_state, thread_id FROM execution_attempt WHERE id = 'at1'");
const task = () => h.one<{ availability: string; block_reason: string | null }>("SELECT availability, block_reason FROM task WHERE id = 't1'");
const events = () => h.sql<{ action: string; result: string; confidence: string }>("SELECT action, result, confidence FROM event ORDER BY seq").map((e) => `${e.action}:${e.result}`);
const withForged = async () => { const id = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "imperium-mirror" }); h.fake.controls.setPluginMetadata(id, { imperium: { kind: "mirror", ...META } }); return id; };
const questions = () => h.sql<{ id: string; status: string }>("SELECT id, status FROM question");
const outboxKinds = () => h.sql<{ kind: string; state: string; dedupe_key: string }>("SELECT kind, state, dedupe_key FROM outbox ORDER BY created_at, id");
const spawnCalls = () => h.fake.calls.filter((c) => c.method === "threads.spawn").length;
const run = async (): Promise<ReconcileResult> => {
  const r = await reconcile(h.deps, "d1");
  if (!r.ok) throw new Error(`reconcile refused: ${JSON.stringify(r.error)}`);
  return r.value;
};

function pipelineCard(): void {
  h.st.port.run(`INSERT INTO pipeline_card(task_id, campaign_id, stage_key, kind, round, created_at, updated_at, created_by)
    VALUES ('t1', 'cm1', 'build', 'work', 1, 1, 1, 'fixture')`);
}

it("после успешного чтения новый срок недоступности начинается с первого сбоя", async () => {
  h = createHarness();
  await h.hang();
  pipelineCard();
  h.fake.clock.advance(690_000);
  expect(countReadFailure(h.deps, "d1", { code: "AdapterTimeout" }).ok).toBe(true);
  expect(questions()).toEqual([]);
  h.fake.clock.advance(599_999);
  expect(reportUnreadSpawn(h.deps, "d1").ok).toBe(true);
  expect(questions()).toEqual([]);
  h.fake.clock.advance(1);
  expect(reportUnreadSpawn({ ...h.deps }, "d1").ok).toBe(true);
  expect(questions()).toEqual([{ id: "question:dispatch.reconcile_stuck:d1", status: "open" }]);
  h.st.port.run("UPDATE pipeline_card SET asked_round = 1, wait_reason = 'thread_failed', wait_params_json = '{\"launch_issue\":\"unreadable\"}', wait_since = 1 WHERE task_id = 't1'");
  expect(noteReadSuccess(h.deps, "d1").ok).toBe(true);
  expect(questions()).toEqual([{ id: "question:dispatch.reconcile_stuck:d1", status: "superseded" }]);
  expect(h.one("SELECT asked_round, wait_reason FROM pipeline_card WHERE task_id = 't1'")).toEqual({ asked_round: null, wait_reason: null });
  expect(countReadFailure(h.deps, "d1", { code: "AdapterUnavailable" }).ok).toBe(true);
  expect(questions()).toEqual([{ id: "question:dispatch.reconcile_stuck:d1", status: "superseded" }]);
});

it("заменённая попытка без треда закрывается через сутки после подтверждения отсутствия", async () => {
  h = createHarness({ sideEffecting: true });
  await h.hang();
  pipelineCard();
  const deps = { ...h.deps, requiresNewAttempt: () => true };
  await reconcile(deps, "d1");
  h.fake.clock.advance(30_000);
  await reconcile(deps, "d1");
  h.st.port.run("UPDATE task SET current_attempt_id = 'other' WHERE id = 't1'");
  h.st.port.run("UPDATE execution_attempt SET execution_state = 'failed_infra', updated_at = 130000 WHERE id = 'at1'");
  expect(readDue(h.st.port, 30_000, 729_999).unknown).toEqual([
    { dispatchId: "d1", projectId: "p1", cadenceMs: 15_000, expiresAt: 86_530_000 },
  ]);
  expect(readDue(h.st.port, 30_000, 730_000).unknown).toEqual([
    { dispatchId: "d1", projectId: "p1", cadenceMs: 25_000, expiresAt: 86_530_000 },
  ]);
  h.fake.clock.advance(86_399_999);
  await reconcile(deps, "d1");
  expect(row()?.state).toBe("unknown");
  h.fake.clock.advance(1);
  await reconcile(deps, "d1");
  expect(row()).toEqual({ state: "terminal", thread_id: null, last_error_code: "late_thread_not_seen" });
  expect(outboxKinds()).toEqual([{ kind: "thread.spawn", state: "cancelled", dedupe_key: "dispatch:spawn:d1" }]);
});

it("поздний тред заменённой попытки останавливается самой привязкой без такта заявки", async () => {
  h = createHarness();
  const late = await h.loseResponse();
  pipelineCard();
  h.st.port.run("UPDATE task SET current_attempt_id = 'other' WHERE id = 't1'");
  h.st.port.run("UPDATE execution_attempt SET execution_state = 'failed_infra' WHERE id = 'at1'");
  expect(await reconcile({ ...h.deps, requiresNewAttempt: () => true }, "d1")).toMatchObject({ ok: true, value: { result: "bound" } });
  expect(h.one("SELECT payload_json FROM outbox WHERE kind = 'thread.stop'"))
    .toEqual({ payload_json: JSON.stringify({ threadId: late }) });
  expect(attempt()).toEqual({ execution_state: "failed_infra", thread_id: late });
});

it("событие о позднем треде будит адресную сверку и после десяти минут наблюдения", async () => {
  h = createHarness();
  const late = await h.loseResponse();
  pipelineCard();
  h.st.port.run("UPDATE task SET current_attempt_id = 'other' WHERE id = 't1'");
  h.st.port.run("UPDATE execution_attempt SET execution_state = 'failed_infra' WHERE id = 'at1'");
  h.fake.clock.advance(660_000);
  const list = vi.spyOn(h.threads, "listThreads");
  expect(await reconcileCreatedThread({ ...h.deps, requiresNewAttempt: () => true }, late)).toBe(true);
  expect(list.mock.calls).toEqual([[{ originPluginId: "imperium", threadIds: [late], includeHidden: true }]]);
  expect(h.one("SELECT payload_json FROM outbox WHERE kind = 'thread.stop'"))
    .toEqual({ payload_json: JSON.stringify({ threadId: late }) });
});

it("без контрольного треда меняющийся список даёт вопрос на границе 180 секунд", async () => {
  h = createHarness();
  await h.hang();
  pipelineCard();
  let fingerprint = "first";
  const deps = { ...h.deps, requiresNewAttempt: () => true, projectAbsence: async () => ({ ok: true as const, value: { canRetry: false, fingerprint } }) };
  await reconcile(deps, "d1");
  h.fake.clock.advance(179_999);
  fingerprint = "second";
  expect(await reconcile(deps, "d1")).toMatchObject({ ok: true, value: { result: "waiting", settleAt: 280_000 } });
  expect(questions()).toEqual([]);
  h.fake.clock.advance(1);
  fingerprint = "third";
  expect(await reconcile(deps, "d1")).toMatchObject({ ok: true, value: { result: "unknown_attempt_state" } });
  expect(questions()).toEqual([{ id: "question:dispatch.unknown_attempt_state:at1", status: "open" }]);
  expect(events()).not.toContain("dispatch.absent_confirmed:absent_confirmed");
  expect(spawnCalls()).toBe(1);
});

describe("reconcile: поиск и привязка", () => {
  it("(1) тред с метаданными d1 и совпадающим payloadHash → bound; привязка reconciled; модель проверена", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: id } });
    expect(row()).toMatchObject({ state: "bound", thread_id: id });
    // P3D-03g: тред найден — попытка снова в работе.
    expect(attempt()).toEqual({ execution_state: "dispatching", thread_id: id });
    expect(h.sql<{ confidence: string }>("SELECT confidence FROM event WHERE action = 'dispatch.bound'")).toEqual([{ confidence: "reconciled" }]);
    expect(events()).not.toContain("dispatch.model_mismatch:ModelMismatch");
  });

  it("(2) метаданные claim'ят d1, но payloadHash другой → не привязывается, metadata_anomaly; запись остаётся unknown", async () => {
    h = createHarness();
    await h.hang();
    const forged = await h.threads.spawnThread({ ...FULL, metadata: { ...META, payloadHash: "evil" } });
    expect(forged.ok).toBe(true);
    const out = await run();
    expect(out).toMatchObject({ result: "waiting" });
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(events()).toContain("dispatch.metadata_anomaly:forged_or_invalid");
  });

  it("повторная сверка не дублирует событие аномалии", async () => {
    h = createHarness();
    await h.hang();
    await h.threads.spawnThread({ ...FULL, metadata: { ...META, payloadHash: "evil" } });
    await run();
    await run();
    expect(events().filter((e) => e === "dispatch.metadata_anomaly:forged_or_invalid")).toHaveLength(1);
  });

  it("(6) фантомный тред (created+deleted, без метаданных) игнорируется и не считается созданным", async () => {
    h = createHarness();
    await h.hang();
    h.fake.faults.nextSpawn("hook-failed");
    const phantom = await h.threads.spawnThread(FULL);
    expect(phantom.ok).toBe(false); // 502 dispatch_hook_failed: тред создан и удалён в одну миллисекунду
    expect(await run()).toMatchObject({ result: "waiting" });
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(events().filter((e) => e.startsWith("dispatch.bound"))).toEqual([]);
  });

  it("сбой чтения списка тредов — не отсутствие: состояние не меняется, окно T_settle не стартует", async () => {
    h = createHarness();
    await h.hang();
    const failing = { ...h.deps, threads: { ...h.threads, listThreads: async () => ({ ok: false as const, error: { code: "AdapterTimeout", message: "t", retryable: true } as never }) } };
    const r = await reconcile(failing, "d1");
    expect(r.ok).toBe(false);
    expect(h.one("SELECT 1 AS x FROM meta WHERE key LIKE 'dispatch_first_miss:%'")).toBeUndefined();
    expect(row()).toMatchObject({ state: "unknown" });
  });
});

describe("reconcile: окно T_settle и повтор", () => {
  it("(3) не найден при первой проверке: waiting; на 29 999 мс — ещё unknown; на 30 000 — absent_confirmed", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    const t0 = h.fake.clock.now();
    expect(T_SETTLE_DEFAULT_MS).toBe(30_000);
    expect(await run()).toEqual({ result: "waiting", settleAt: t0 + 30_000 });
    h.fake.clock.advance(29_999);
    expect(await run()).toEqual({ result: "waiting", settleAt: t0 + 30_000 });
    expect(row()).toMatchObject({ state: "unknown" });
    expect(events()).not.toContain("dispatch.absent_confirmed:absent_confirmed");
    h.fake.clock.advance(1);
    expect(await run()).toMatchObject({ result: "unknown_attempt_state" });
    expect(events()).toContain("dispatch.absent_confirmed:absent_confirmed");
  });

  it("T_settle настраивается", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    const short = { ...h.deps, settleMs: 5_000 };
    const t0 = h.fake.clock.now();
    expect(await reconcile(short, "d1")).toEqual({ ok: true, value: { result: "waiting", settleAt: t0 + 5_000 } });
  });

  it("на втором поиске тред нашёлся (поздно материализовался) → bound, не absent_confirmed", async () => {
    h = createHarness();
    h.fake.faults.nextSpawn("hang-create-later");
    await h.hang().catch(() => undefined);
    expect(await run()).toMatchObject({ result: "waiting" });
    h.fake.controls.completeLateCreations();
    h.fake.clock.advance(30_000);
    expect(await run()).toMatchObject({ result: "bound" });
    expect(spawnCalls()).toBe(1);
  });

  it("(4) не пишущее поручение: ровно один повторный spawn (вызовов 2), тот же dispatch_id; второй повтор — отказ", async () => {
    h = createHarness();
    await h.hang();
    expect(spawnCalls()).toBe(1);
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toEqual({ result: "retry_scheduled" });
    expect(row()).toMatchObject({ state: "spawning" });
    expect(attempt()).toMatchObject({ execution_state: "dispatching" });
    h.fake.faults.nextSpawn("hang");
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(2);
    expect(row()).toMatchObject({ state: "unknown" });
    // второй повтор запрещён (§0a.7 T047): перехода нет, вызовов остаётся 2
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toMatchObject({ result: "unknown_attempt_state" });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(2);
    expect(row()).toMatchObject({ state: "unknown" });
    expect(attempt()).toMatchObject({ execution_state: "unknown" });
  });

  it("(4) пишущее поручение: вызовов остаётся 1; execution_state=unknown, availability=unknown, unknown_attempt_state, один вопрос; повтор сверки не плодит вопросы", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toMatchObject({ result: "unknown_attempt_state" });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(1);
    expect(row()).toMatchObject({ state: "unknown" });
    expect(attempt()).toMatchObject({ execution_state: "unknown" });
    expect(task()).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
    expect(questions()).toHaveLength(1);
    expect(await run()).toMatchObject({ result: "unknown_attempt_state" });
    expect(questions()).toHaveLength(1);
  });

  it("retry_on_absence=0 у не пишущего: повтора нет", async () => {
    h = createHarness({ retryOnAbsence: false });
    await h.hang();
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toMatchObject({ result: "unknown_attempt_state" });
    expect(spawnCalls()).toBe(1);
  });
});

describe("reconcile: host, кандидаты событий, конфликты", () => {
  it("расхождение host: тред есть, но не под записанным host → unknown, attempt.host_mismatch, пишущие запуски заблокированы", async () => {
    h = createHarness({ hostId: "host_other" });
    const id = await h.loseResponse();
    const out = await run();
    expect(out).toMatchObject({ result: "host_mismatch" });
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(attempt()).toMatchObject({ execution_state: "unknown" });
    expect(task()).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
    expect(events()).toContain("attempt.host_mismatch:host_mismatch");
    expect(questions()).toHaveLength(1);
    expect(id).not.toBe("");
  });

  it("тред под записанным host → привязка без события расхождения", async () => {
    h = createHarness({ hostId: "host_fake" });
    await h.loseResponse();
    expect(await run()).toMatchObject({ result: "bound" });
    expect(events().filter((e) => e.startsWith("attempt.host_mismatch"))).toEqual([]);
  });

  it("тред с копией метаданных без нашего originPluginId (кандидат из события) → metadata_anomaly, не bound", async () => {
    h = createHarness();
    await h.hang();
    const foreign = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    h.fake.controls.setPluginMetadata(foreign, { imperium: { ...META } });
    h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1") as DispatchRow, 2, { action: "dispatch.thread_candidate", result: "outcome_not_recorded", confidence: "observed", threads: [{ nodeId: "n1", threadId: foreign }] }));
    expect(await run()).toMatchObject({ result: "waiting" });
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(events()).toContain("dispatch.metadata_anomaly:origin_not_ours");
  });

  it("кандидат из события проверяется по id: наш тред с полным набором ключей привязывается", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1") as DispatchRow, 2, { action: "dispatch.thread_candidate", result: "outcome_not_recorded", confidence: "observed", threads: [{ nodeId: "n1", threadId: id }] }));
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: id } });
  });

  it("два треда-кандидата: остаётся ранний, второй fenced (stop+archive), binding_conflict и один вопрос", async () => {
    h = createHarness();
    const first = await h.loseResponse();
    h.fake.clock.advance(5);
    const second = await h.threads.spawnThread(FULL);
    expect(second.ok).toBe(true);
    const secondId = second.ok ? second.value.id : "";
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: first } });
    expect(events()).toContain("dispatch.binding_conflict:multiple_candidates");
    expect(events()).toContain("dispatch.duplicate_fenced:duplicate_fenced");
    expect(questions()).toHaveLength(1);
    const keys = outboxKinds().filter((o) => o.kind !== "thread.spawn").map((o) => `${o.kind}:${o.dedupe_key}`).sort();
    expect(keys).toEqual([`thread.archive:dispatch:archive:d1:${secondId}`, `thread.stop:dispatch:stop:d1:${secondId}`]);
  });
});

describe("reconcile: проверка модели (ADR-0005 §1 п.5, п.6)", () => {
  it("при привязке сверкой модель не равна запрошенной → stopped, ModelMismatch, model_unavailable, stop в outbox", async () => {
    h = createHarness();
    await h.hang();
    const wrong = await h.threads.spawnThread({ ...FULL, model: "claude-opus-5-5" });
    expect(wrong.ok).toBe(true);
    expect(await run()).toMatchObject({ result: "bound" });
    expect(row()).toMatchObject({ state: "bound", last_error_code: "ModelMismatch" });
    expect(attempt()).toMatchObject({ execution_state: "stopped" });
    expect(task()).toEqual({ availability: "blocked", block_reason: "model_unavailable" });
    expect(outboxKinds().filter((o) => o.kind === "thread.stop")).toHaveLength(1);
  });

  it("dispatch.model_unverified: владелец повторной проверки — сверка; модель совпала → model_verified, повтор молчит", async () => {
    h = createHarness();
    await h.loseResponse();
    await run();
    h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1") as DispatchRow, 3, { action: "dispatch.model_unverified", result: "model_not_observed", confidence: "observed", payload: { requested: "claude-sonnet-5-5" } }));
    expect(await run()).toMatchObject({ result: "already_bound" });
    expect(events()).toContain("dispatch.model_verified:ok");
    await run();
    expect(events().filter((e) => e === "dispatch.model_verified:ok")).toHaveLength(1);
  });

  it("dispatch.model_unverified и модель теперь другая → ModelMismatch", async () => {
    h = createHarness();
    await h.hang();
    const wrong = await h.threads.spawnThread({ ...FULL, model: "claude-opus-5-5" });
    const id = wrong.ok ? wrong.value.id : "";
    h.uow.run((tx) => {
      const cur = readDispatch(tx, "d1") as DispatchRow;
      tx.run("UPDATE remote_dispatch SET state = 'bound', thread_node_id = 'n1', thread_id = ?, rev = rev + 1 WHERE dispatch_id = 'd1'", [id]);
      recordDispatchEvent(tx, h.deps, cur, cur.rev, { action: "dispatch.model_unverified", result: "model_not_observed", confidence: "observed", payload: { requested: "claude-sonnet-5-5" } });
    });
    await run();
    expect(row()).toMatchObject({ last_error_code: "ModelMismatch" });
    expect(attempt()).toMatchObject({ execution_state: "stopped" });
  });
});

describe("старт: recoverSpawningDispatches и сверка (Р2-4, Р3-1)", () => {
  it("сверка старта сначала восстанавливает spawning, затем ищет треды: spawning с unknown-намерением → unknown → bound", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    // сбой записи исхода: запись вернулась в spawning, намерение осталось unknown
    h.st.port.run("UPDATE remote_dispatch SET state = 'spawning', last_error_code = NULL WHERE dispatch_id = 'd1'");
    const summary = await reconcileOnStart(h.deps);
    expect(summary).toMatchObject({ ok: true, value: { recovered: { toUnknown: 1, toRejected: 0 }, results: [{ dispatchId: "d1", result: "bound" }] } });
    expect(row()).toMatchObject({ state: "bound", thread_id: id });
  });

  it("Р3-1: отмена намерения из pending → rejected/spawn_intent_cancelled", async () => {
    h = createHarness();
    expect((await import("./spawn-flow.ts")).runSpawn(h.deps, "d1", FULL).ok).toBe(true);
    const intent = h.one<{ id: string }>("SELECT id FROM outbox WHERE kind = 'thread.spawn'")?.id ?? "";
    expect(createOutboxRepository(h.uow).cancel(intent, { now: 1, error: "владелец" }).ok).toBe(true);
    expect(recoverSpawningDispatches(h.deps)).toEqual({ ok: true, value: { toUnknown: 0, toRejected: 1 } });
    expect(row()).toMatchObject({ state: "rejected", last_error_code: "spawn_intent_cancelled" });
  });

  it("Р3-1: отмена из unknown с owner_decided → запись остаётся unknown (решает сверка), не rejected", async () => {
    h = createHarness();
    await h.hang();
    const intent = h.one<{ id: string; state: string }>("SELECT id, state FROM outbox WHERE kind = 'thread.spawn'");
    expect(intent?.state).toBe("unknown");
    expect(createOutboxRepository(h.uow).cancel(intent?.id ?? "", { now: 1, error: "владелец", reconciliation: "owner_decided" }).ok).toBe(true);
    h.st.port.run("UPDATE remote_dispatch SET state = 'spawning' WHERE dispatch_id = 'd1'");
    expect(recoverSpawningDispatches(h.deps)).toEqual({ ok: true, value: { toUnknown: 1, toRejected: 0 } });
    expect(row()).toMatchObject({ state: "unknown" });
    // и остаётся предметом сверки (Р2-4д)
    expect(await run()).toMatchObject({ result: "waiting" });
  });

  it("Р3-1 (R-12): отмена из pending после повтора (вызовов после освобождения не было) → rejected", async () => {
    h = createHarness();
    await h.hang();
    await run();
    h.fake.clock.advance(30_000);
    await run(); // retry_scheduled: unknown-намерение освобождено в pending
    const intent = h.one<{ id: string }>("SELECT id FROM outbox WHERE kind = 'thread.spawn'")?.id ?? "";
    expect(createOutboxRepository(h.uow).cancel(intent, { now: 1, error: "владелец" }).ok).toBe(true);
    expect(recoverSpawningDispatches(h.deps)).toEqual({ ok: true, value: { toUnknown: 0, toRejected: 1 } });
    expect(row()).toMatchObject({ state: "rejected" });
  });

  it("неизвестный dispatch_id и запись не в unknown", async () => {
    h = createHarness();
    expect(await reconcile(h.deps, "zz")).toEqual({ ok: false, error: { code: "dispatch_not_found" } });
    expect(await reconcile(h.deps, "d1")).toEqual({ ok: true, value: { result: "not_applicable", state: "registered" } });
  });
});

describe("message-correlation: send с маркером (ADR-0003 §4)", () => {
  const sendIntent = async (): Promise<{ outboxId: string; threadId: string }> => {
    h = createHarness();
    const threadId = await h.loseResponse();
    await run();
    h.fake.controls.confirmStop(threadId);
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('ob-send', 'thread.send', 'mutating', ?, 'send:1', 'unknown', 1, 0, 1, 1, 'x')", [JSON.stringify({ threadId, text: "привет" })]);
    return { outboxId: "ob-send", threadId };
  };

  it("(8) маркер найден в events → done", async () => {
    const { outboxId, threadId } = await sendIntent();
    const sent = await h.threads.sendToThread({ threadId, text: `привет\n${buildMessageMarker(outboxId)}` });
    expect(sent.ok).toBe(true);
    expect(await reconcileSend(h.deps, outboxId)).toEqual({ ok: true, value: { result: "done" } });
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE id = 'ob-send'")?.state).toBe("done");
  });

  it("маркер найден в очереди треда → done", async () => {
    const { outboxId, threadId } = await sendIntent();
    h.fake.controls.activateThread(threadId);
    h.fake.faults.queueSends(true);
    await h.threads.sendToThread({ threadId, text: `привет\n${buildMessageMarker(outboxId)}` });
    expect(await reconcileSend(h.deps, outboxId)).toEqual({ ok: true, value: { result: "done" } });
  });

  it("(8) не найден дважды, пишущая → reconciliation_required без повтора; не пишущая — один повтор", async () => {
    const { outboxId } = await sendIntent();
    h.st.port.run("UPDATE assignment SET side_effecting = 1 WHERE id = 'as1'");
    const t0 = h.fake.clock.now();
    expect(await reconcileSend(h.deps, outboxId)).toEqual({ ok: true, value: { result: "waiting", settleAt: t0 + 30_000 } });
    h.fake.clock.advance(30_000);
    expect(await reconcileSend(h.deps, outboxId)).toEqual({ ok: true, value: { result: "reconciliation_required" } });
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE id = 'ob-send'")?.state).toBe("unknown");

    h.st.port.run("UPDATE assignment SET side_effecting = 0 WHERE id = 'as1'");
    expect(await reconcileSend(h.deps, outboxId)).toEqual({ ok: true, value: { result: "retry_scheduled" } });
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE id = 'ob-send'")?.state).toBe("pending");
    // повтор один раз: после нового unknown повторного освобождения нет
    h.st.port.run("UPDATE outbox SET state = 'unknown' WHERE id = 'ob-send'");
    h.fake.clock.advance(30_000);
    expect(await reconcileSend(h.deps, outboxId)).toEqual({ ok: true, value: { result: "waiting", settleAt: expect.any(Number) as number } });
    h.fake.clock.advance(30_000);
    expect(await reconcileSend(h.deps, outboxId)).toEqual({ ok: true, value: { result: "reconciliation_required" } });
  });

  it("намерение не в unknown или не send — не применимо", async () => {
    const { outboxId } = await sendIntent();
    h.st.port.run("UPDATE outbox SET state = 'done' WHERE id = ?", [outboxId]);
    expect(await reconcileSend(h.deps, outboxId)).toEqual({ ok: true, value: { result: "not_applicable" } });
    expect(await reconcileSend(h.deps, "nope")).toEqual({ ok: false, error: { code: "intent_not_found" } });
  });
});


describe("R-04: invalid-метаданные с нашим dispatchId (ADR-0005 §1а)", () => {
  const withMeta = async (meta: Record<string, string | number>, providerId = "imperium-mirror"): Promise<string> => {
    const id = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId });
    h.fake.controls.setPluginMetadata(id, { imperium: meta });
    return id;
  };

  it("kind=mirror вместе с семью ключами d1 → invalid, кандидат-подделка: metadata_anomaly, не привязывается; повтор события нет", async () => {
    h = createHarness();
    await h.hang();
    await withMeta({ kind: "mirror", ...META });
    expect(await run()).toMatchObject({ result: "waiting" });
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(events().filter((e) => e === "dispatch.metadata_anomaly:forged_or_invalid")).toHaveLength(1);
    await run();
    expect(events().filter((e) => e === "dispatch.metadata_anomaly:forged_or_invalid")).toHaveLength(1);
  });

  it("kind=mirror с dispatchId d1 и иным providerId → тоже подделка, не привязывается", async () => {
    h = createHarness();
    await h.hang();
    await withMeta({ kind: "mirror", dispatchId: "d1" }, "codex");
    await run();
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(events()).toContain("dispatch.metadata_anomaly:forged_or_invalid");
  });

  it("Q-R04: после окна forged-тред с нашим originPluginId блокирует автоповтор: unknown, absent_confirmed не пишется, один вопрос, spawn не вызван", async () => {
    h = createHarness();
    await h.hang();
    await withMeta({ kind: "mirror", ...META });
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(events()).not.toContain("dispatch.absent_confirmed:absent_confirmed");
    expect(events()).not.toContain("dispatch.spawn_retried:retry_scheduled");
    expect(h.sql("SELECT id FROM question")).toHaveLength(1);
    expect(task()).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
    await run();
    expect(h.sql("SELECT id FROM question")).toHaveLength(1);
    expect(spawnCalls()).toBe(1);
  });

  it("Q-R04: подделка с неверным payloadHash (dispatch-метаданные) тоже блокирует повтор", async () => {
    h = createHarness();
    await h.hang();
    await h.threads.spawnThread({ ...FULL, metadata: { ...META, payloadHash: "evil" } });
    const before = spawnCalls(); // уже учтён спаун подделки
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(before);
  });

  it("Q-R04: тред с ЧУЖИМ originPluginId, копирующий наши ключи, повтор не блокирует", async () => {
    h = createHarness();
    await h.hang();
    const foreign = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "other-plugin" });
    h.fake.controls.setPluginMetadata(foreign, { imperium: { ...META, payloadHash: "evil" } });
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toEqual({ result: "retry_scheduled" });
  });

  it("R-10: сбой чтения списка — событие reconcile_failed, запись остаётся unknown", async () => {
    h = createHarness();
    await h.hang();
    const failing = { ...h.deps, threads: { ...h.threads, listThreads: async () => ({ ok: false as const, error: { code: "AdapterTimeout", message: "t", retryable: true } as never }) } };
    expect((await reconcile(failing, "d1")).ok).toBe(false);
    expect(events()).toContain("dispatch.reconcile_failed:host_read_failed");
    expect(row()).toMatchObject({ state: "unknown" });
  });

  it("настоящее зеркало (kind=mirror без ключей, провайдер imperium-mirror) и invalid без нашего dispatchId — не кандидаты, события нет", async () => {
    h = createHarness();
    await h.hang();
    await withMeta({ kind: "mirror" });
    await withMeta({ dispatchId: 7 }, "codex");
    await withMeta({ kind: "mirror" }, "codex");
    await withMeta({ dispatchId: "d2", kind: "mirror" }, "codex");
    await run();
    expect(events().filter((e) => e.startsWith("dispatch.metadata_anomaly"))).toEqual([]);
  });
});

describe("R-07: все страницы списка на уровне сверки", () => {
  it("(7) 150 наших тредов проекта, нужный на третьей странице → bound", async () => {
    h = createHarness();
    await h.hang();
    for (let i = 0; i < 149; i++) {
      const r = await h.threads.spawnThread({ ...FULL, metadata: { ...META, dispatchId: `other-${i}` } });
      expect(r.ok).toBe(true);
    }
    const good = await h.threads.spawnThread(FULL);
    const goodId = good.ok ? good.value.id : "";
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: goodId } });
    expect(h.fake.calls.filter((c) => c.method === "threads.list").length).toBeGreaterThanOrEqual(3);
  });
});

describe("R-08: send без попытки и retry_on_absence", () => {
  it("тред без попытки: reconciliation_required с событием и без повтора; намерение остаётся unknown", async () => {
    h = createHarness();
    const foreign = h.fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('ob-s', 'thread.send', 'mutating', ?, 'send:2', 'unknown', 1, 0, 1, 1, 'x')", [JSON.stringify({ threadId: foreign, text: "x" })]);
    await reconcileSend(h.deps, "ob-s");
    h.fake.clock.advance(30_000);
    expect(await reconcileSend(h.deps, "ob-s")).toEqual({ ok: true, value: { result: "reconciliation_required" } });
    expect(events()).toContain("send.reconciliation_required:reconciliation_required");
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE id = 'ob-s'")?.state).toBe("unknown");
  });

  it("не пишущее, но retry_on_absence=0 → повтора send нет", async () => {
    h = createHarness({ retryOnAbsence: false });
    const threadId = await h.loseResponse();
    await run();
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('ob-s', 'thread.send', 'mutating', ?, 'send:3', 'unknown', 1, 0, 1, 1, 'x')", [JSON.stringify({ threadId, text: "x" })]);
    await reconcileSend(h.deps, "ob-s");
    h.fake.clock.advance(30_000);
    expect(await reconcileSend(h.deps, "ob-s")).toEqual({ ok: true, value: { result: "reconciliation_required" } });
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE id = 'ob-s'")?.state).toBe("unknown");
  });

  it("найденный маркер очищает отметку окна send_first_miss (R-09)", async () => {
    h = createHarness();
    const threadId = await h.loseResponse();
    await run();
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('ob-s', 'thread.send', 'mutating', ?, 'send:4', 'unknown', 1, 0, 1, 1, 'x')", [JSON.stringify({ threadId, text: "x" })]);
    await reconcileSend(h.deps, "ob-s");
    expect(h.one("SELECT 1 AS x FROM meta WHERE key = 'send_first_miss:ob-s'")).toBeDefined();
    await h.threads.sendToThread({ threadId, text: `x\n${buildMessageMarker("ob-s")}` });
    await reconcileSend(h.deps, "ob-s");
    expect(h.one("SELECT 1 AS x FROM meta WHERE key = 'send_first_miss:ob-s'")).toBeUndefined();
  });
});

describe("R-10: несколько своих тредов без событий", () => {
  it("creation_order_unknown → binding_conflict и вопрос; привязки нет", async () => {
    h = createHarness();
    await h.hang();
    const a = await h.threads.spawnThread(FULL);
    const b = await h.threads.spawnThread(FULL);
    expect(a.ok && b.ok).toBe(true);
    const noEvents = { ...h.deps, threads: { ...h.threads, listThreadEvents: async () => ({ ok: true as const, value: { events: [], nextAfterSeq: null } }) } };
    expect(await reconcile(noEvents, "d1")).toEqual({ ok: false, error: { code: "creation_order_unknown" } });
    expect(events()).toContain("dispatch.binding_conflict:creation_order_unknown");
    expect(questions()).toHaveLength(1);
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
  });
});

describe("T382/QA T321: send — правило повтора (ADR-0003 §4) и пагинация", () => {
  const seedSend = async (opts: { sideEffecting: boolean; retryOnAbsence: boolean }): Promise<string> => {
    h = createHarness(opts);
    const threadId = await h.loseResponse();
    await run();
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, next_at, created_at, updated_at, created_by) VALUES ('ob-s', 'thread.send', 'mutating', ?, 'send:9', 'unknown', 1, 0, 1, 1, 'x')", [JSON.stringify({ threadId, text: "x" })]);
    return threadId;
  };
  const afterWindow = async () => {
    await reconcileSend(h.deps, "ob-s");
    h.fake.clock.advance(30_000);
    return reconcileSend(h.deps, "ob-s");
  };
  const state = () => h.one<{ state: string }>("SELECT state FROM outbox WHERE id = 'ob-s'")?.state;

  it("(а) retry_on_absence=false, не пишущее: reconciliation_required, outbox unknown, retry_scheduled нет", async () => {
    await seedSend({ sideEffecting: false, retryOnAbsence: false });
    expect(await afterWindow()).toEqual({ ok: true, value: { result: "reconciliation_required" } });
    expect(state()).toBe("unknown");
    expect(questions()).toHaveLength(1); // + вопрос владельцу (T360 а)
    await reconcileSend(h.deps, "ob-s");
    expect(questions()).toHaveLength(1);
  });

  it("(б) retry_on_absence=true, не пишущее: retry_scheduled один раз (outbox pending), второй промах — reconciliation_required", async () => {
    await seedSend({ sideEffecting: false, retryOnAbsence: true });
    expect(await afterWindow()).toEqual({ ok: true, value: { result: "retry_scheduled" } });
    expect(state()).toBe("pending");
    h.st.port.run("UPDATE outbox SET state = 'unknown' WHERE id = 'ob-s'");
    expect(await afterWindow()).toEqual({ ok: true, value: { result: "reconciliation_required" } });
    expect(state()).toBe("unknown");
  });

  it.each([true, false])("(в) side_effecting=1 при retry_on_absence=%s: reconciliation_required, повтора нет", async (retryOnAbsence) => {
    await seedSend({ sideEffecting: true, retryOnAbsence });
    expect(await afterWindow()).toEqual({ ok: true, value: { result: "reconciliation_required" } });
    expect(state()).toBe("unknown");
    expect(questions()).toHaveLength(1);
  });

  it("m15: маркер на второй странице событий (>100 событий) находится → done", async () => {
    const threadId = await seedSend({ sideEffecting: false, retryOnAbsence: true });
    for (let i = 0; i < 100; i++) {
      const r = await h.threads.sendToThread({ threadId, text: `мусор ${i}\n${buildMessageMarker(`other-${i}`)}` });
      expect(r.ok).toBe(true);
    }
    expect((await h.threads.sendToThread({ threadId, text: `x\n${buildMessageMarker("ob-s")}` })).ok).toBe(true);
    expect(await reconcileSend(h.deps, "ob-s")).toEqual({ ok: true, value: { result: "done" } });
    expect(h.fake.calls.filter((c) => c.method === "threads.events.list").length).toBeGreaterThanOrEqual(2);
  });
});

describe("m18: скрытые треды", () => {
  it("скрытый (hidden) наш тред входит в кандидаты → bound; список запрошен с includeHidden=true", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    h.fake.controls.hideThread(id);
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: id } });
    const lists = h.fake.calls.filter((c) => c.method === "threads.list").map((c) => (c.args as { includeHidden?: boolean }).includeHidden);
    expect(lists.length).toBeGreaterThan(0);
    expect(lists.every((v) => v === true)).toBe(true);
  });
});

describe("T388 S-01: подделка, выявленная на getThread (PA, PB)", () => {
  /** getThread отдаёт «переписанные агентом» метаданные для заданных тредов (в списке они были верными). */
  const tamperedOnGet = (ids: readonly string[]) => ({
    ...h.deps,
    threads: {
      ...h.threads,
      getThread: async (r: { threadId: string }) => {
        const got = await h.threads.getThread(r);
        if (!got.ok || !ids.includes(r.threadId) || got.value.imperium.state !== "dispatch") return got;
        return { ok: true as const, value: { ...got.value, imperium: { state: "dispatch" as const, value: { ...got.value.imperium.value, payloadHash: "evil" } } } };
      },
    },
  });

  it("PA: наш тред подделан к getThread, окно истекло → повтор НЕ выставлен: spawn 0 раз, запись unknown, один вопрос", async () => {
    h = createHarness();
    await h.hang();
    await run(); // окно начато: треда ещё нет
    const t = await h.threads.spawnThread(FULL);
    const id = t.ok ? t.value.id : "";
    const before = spawnCalls();
    h.fake.clock.advance(30_000);
    const deps = tamperedOnGet([id]);
    expect(await reconcile(deps, "d1")).toEqual({ ok: true, value: { result: "unknown_attempt_state" } });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(before);
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(h.sql("SELECT id FROM question")).toHaveLength(1);
    expect(events()).not.toContain("dispatch.spawn_retried:retry_scheduled");
    expect(events()).toContain("dispatch.metadata_anomaly:forged_or_invalid");
  });

  it("PB: два своих треда, ранний не прошёл getThread → привязан второй, повтора и новых spawn нет", async () => {
    h = createHarness();
    await h.hang();
    await run();
    const a = await h.threads.spawnThread(FULL);
    h.fake.clock.advance(5);
    const b = await h.threads.spawnThread(FULL);
    const aId = a.ok ? a.value.id : "";
    const bId = b.ok ? b.value.id : "";
    const before = spawnCalls();
    h.fake.clock.advance(30_000);
    expect(await reconcile(tamperedOnGet([aId]), "d1")).toEqual({ ok: true, value: { result: "bound", thread: { nodeId: "n1", threadId: bId } } });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(before);
    expect(row()).toMatchObject({ state: "bound", thread_id: bId });
  });
});

describe("T388 S-03 (PH): эскалация снимается привязкой", () => {
  it("подделка заблокировала, затем валидный тред привязан сверкой → задача runnable, вопрос superseded, событие", async () => {
    h = createHarness();
    await h.hang();
    await withForged();
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toEqual({ result: "unknown_attempt_state" });
    expect(task()).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
    const good = await h.threads.spawnThread(FULL);
    const goodId = good.ok ? good.value.id : "";
    expect(await run()).toMatchObject({ result: "bound", thread: { threadId: goodId } });
    expect(task()).toEqual({ availability: "runnable", block_reason: null });
    expect(h.sql<{ status: string }>("SELECT status FROM question")).toEqual([{ status: "superseded" }]);
    expect(events()).toContain("question.superseded:superseded");
  });

  it("пишущее поручение: unknown_attempt_state, позже тред материализовался → блок снят, вопрос закрыт", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    await run();
    h.fake.clock.advance(30_000);
    await run();
    expect(task()).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
    await h.threads.spawnThread(FULL);
    expect(await run()).toMatchObject({ result: "bound" });
    expect(task()).toEqual({ availability: "runnable", block_reason: null });
    expect(h.sql<{ status: string }>("SELECT status FROM question")).toEqual([{ status: "superseded" }]);
  });

  it("S-08: после bound отметки dispatch_retried и dispatch_first_miss удалены", async () => {
    h = createHarness();
    await h.hang();
    await run();
    h.fake.clock.advance(30_000);
    await run(); // retry_scheduled
    expect(h.one("SELECT 1 AS x FROM meta WHERE key = 'dispatch_retried:d1'")).toBeDefined();
    h.st.port.run("UPDATE remote_dispatch SET state = 'unknown' WHERE dispatch_id = 'd1'");
    h.st.port.run("UPDATE outbox SET state = 'unknown' WHERE dedupe_key = 'dispatch:spawn:d1'");
    await h.threads.spawnThread(FULL);
    expect(await run()).toMatchObject({ result: "bound" });
    expect(h.one("SELECT 1 AS x FROM meta WHERE key LIKE 'dispatch_%'")).toBeUndefined();
  });
});

describe("T388 S-02 (PC, Q-T388-1 вариант а): поздний тред по событию после retry_scheduled", () => {
  it("PC: после retry_scheduled тред привязан событием; тик диспетчера не делает второго spawn", async () => {
    h = createHarness();
    await h.hang();
    await run();
    h.fake.clock.advance(30_000);
    expect(await run()).toEqual({ result: "retry_scheduled" });
    const late = await h.threads.spawnThread(FULL);
    const lateId = late.ok ? late.value.id : "";
    const before = spawnCalls();
    expect(bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: lateId, source: "event", observedRev: 1, threadMetadata: { state: "dispatch", value: META }, threadProjectId: "p1" })).toMatchObject({ ok: true, value: { outcome: "bound" } });
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(before);
    // на хосте один тред, ложного конфликта нет, намерение закрыто в той же единице
    const listed = await h.threads.listThreads({ originPluginId: "imperium", includeHidden: true });
    expect(listed.ok && listed.value.length).toBe(1);
    expect(events().filter((e) => e.startsWith("dispatch.binding_conflict"))).toEqual([]);
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE dedupe_key = 'dispatch:spawn:d1'")?.state).toBe("cancelled");
  });

  it("позднее событие из unknown (намерение unknown) → bound и намерение done/present", async () => {
    h = createHarness();
    await h.hang();
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE dedupe_key = 'dispatch:spawn:d1'")?.state).toBe("unknown");
    const t = await h.threads.spawnThread(FULL);
    const id = t.ok ? t.value.id : "";
    expect(bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: id, source: "event", observedRev: 1, threadMetadata: { state: "dispatch", value: META }, threadProjectId: "p1" })).toMatchObject({ ok: true, value: { outcome: "bound" } });
    expect(h.one<{ state: string; last_error: string }>("SELECT state, last_error FROM outbox WHERE dedupe_key = 'dispatch:spawn:d1'")).toEqual({ state: "done", last_error: "present" });
  });

  it("inflight не трогается и не отменяется задним числом", async () => {
    h = createHarness();
    await h.hang();
    h.st.port.run("UPDATE outbox SET state = 'inflight' WHERE dedupe_key = 'dispatch:spawn:d1'");
    const t = await h.threads.spawnThread(FULL);
    const id = t.ok ? t.value.id : "";
    bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: id, source: "event", observedRev: 1, threadMetadata: { state: "dispatch", value: META }, threadProjectId: "p1" });
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE dedupe_key = 'dispatch:spawn:d1'")?.state).toBe("inflight");
  });

  it("повтор already_bound после восстановления: застрявшее намерение pending закрывается, второго вызова нет", async () => {
    h = createHarness();
    await h.hang();
    const t = await h.threads.spawnThread(FULL);
    const id = t.ok ? t.value.id : "";
    const ev = { dispatchId: "d1", threadNodeId: "n1", threadId: id, source: "event" as const, observedRev: 1, threadMetadata: { state: "dispatch" as const, value: META }, threadProjectId: "p1" };
    bindObservedThread(h.deps, ev);
    h.st.port.run("UPDATE outbox SET state = 'pending' WHERE dedupe_key = 'dispatch:spawn:d1'"); // имитация состояния до правки / обрыва
    const before = spawnCalls();
    expect(bindObservedThread(h.deps, { ...ev, observedRev: 2 })).toMatchObject({ ok: true, value: { outcome: "already_bound", changed: false } });
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE dedupe_key = 'dispatch:spawn:d1'")?.state).toBe("cancelled");
    await h.dispatcher.tick();
    expect(spawnCalls()).toBe(before);
  });

  it("сбой при закрытии намерения откатывает и привязку: запись unknown, намерение прежнее", async () => {
    h = createHarness();
    await h.hang();
    h.st.port.run("CREATE TRIGGER fail_intent BEFORE UPDATE ON outbox BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const t = await h.threads.spawnThread(FULL);
    const id = t.ok ? t.value.id : "";
    const res = bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: id, source: "event", observedRev: 1, threadMetadata: { state: "dispatch", value: META }, threadProjectId: "p1" });
    expect(res.ok).toBe(false);
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(h.one<{ state: string }>("SELECT state FROM outbox WHERE dedupe_key = 'dispatch:spawn:d1'")?.state).toBe("unknown");
    expect(attempt()).toMatchObject({ thread_id: null });
  });
});

describe("T404: блок сверки (dispatch_block) и пауза владельца", () => {
  it("чужой блок остаётся: владелец поставил паузу после эскалации — привязка её не снимает, вопрос закрывается одним событием", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    await run();
    h.fake.clock.advance(30_000);
    await run();
    expect(h.one("SELECT 1 AS x FROM meta WHERE key = 'dispatch_block:at1'")).toBeDefined();
    h.st.port.run("UPDATE task SET availability = 'paused', block_reason = 'paused_by_owner' WHERE id = 't1'");
    await h.threads.spawnThread(FULL);
    expect(await run()).toMatchObject({ result: "bound" });
    expect(task()).toEqual({ availability: "paused", block_reason: "paused_by_owner" });
    expect(h.one("SELECT 1 AS x FROM meta WHERE key = 'dispatch_block:at1'")).toBeUndefined();
    expect(events().filter((e) => e === "question.superseded:superseded")).toHaveLength(1);
    expect(h.sql<{ status: string }>("SELECT status FROM question")).toEqual([{ status: "superseded" }]);
  });

  it("блок, поставленный не сверкой (уже unknown_attempt_state без отметки), остаётся", async () => {
    h = createHarness({ sideEffecting: true });
    h.st.port.run("UPDATE task SET availability = 'unknown', block_reason = 'unknown_attempt_state' WHERE id = 't1'");
    await h.hang();
    await run();
    h.fake.clock.advance(30_000);
    await run();
    await h.threads.spawnThread(FULL);
    await run();
    expect(task()).toEqual({ availability: "unknown", block_reason: "unknown_attempt_state" });
  });
});

describe("reconcile.opened: открытие раунда сверки (P3D-03e)", () => {
  type Imperium = ThreadSnapshot["imperium"];
  const OURS: Imperium = { state: "dispatch", value: META };
  const BROKEN: Imperium = { state: "invalid", raw: { dispatchId: "d1" } };
  const snap = (id: string, imperium: Imperium, deletedAt: number | null = null): ThreadSnapshot => ({
    id, projectId: "p1", parentThreadId: null, lifecycleOwnerThreadId: null, providerId: "claude-code", model: null, status: "idle",
    failedTurn: null, title: null, visibility: "visible", environmentId: null, archivedAt: null, deletedAt, imperium,
  });
  /** Двойник чтения хоста: список тредов проекта в порядке, в котором его отдал хост; под записанным host — пусто. */
  const hostOf = (list: () => readonly ThreadSnapshot[], over: Partial<Harness["threads"]> = {}) => ({
    ...h.deps,
    threads: {
      ...h.threads,
      listThreads: async (f: { hostId?: string; threadIds?: readonly string[] }) => ({
        ok: true as const,
        value: f.hostId !== undefined ? [] : f.threadIds === undefined ? list() : list().filter((s) => f.threadIds!.includes(s.id)),
      }),
      ...over,
    },
  });
  const opened = () =>
    h.sql<{ seq: number; confidence: string; result: string; entity_refs_json: string; payload_json: string }>(
      "SELECT seq, confidence, result, entity_refs_json, payload_json FROM event WHERE action = 'reconcile.opened' ORDER BY seq",
    ).map((e) => ({ seq: e.seq, confidence: e.confidence, result: e.result, refs: JSON.parse(e.entity_refs_json) as unknown, body: JSON.parse(e.payload_json) as Record<string, unknown> }));
  const questionRows = () => h.sql("SELECT * FROM question ORDER BY id");
  const candidate = (thread_id: string, verdict: string, deleted = false) => ({ node_id: "n1", thread_id, verdict, deleted });
  const refuseOpenEvent = () => h.st.port.run("CREATE TRIGGER refuse_open BEFORE INSERT ON event WHEN NEW.action = 'reconcile.opened' BEGIN SELECT RAISE(ABORT, 'no open event'); END");

  /** Проверка (1): d1 с rev = 3 в unknown, намерение i1, записанный host h1, под ним тредов нет. */
  const unknownAtHost = async () => {
    h = createHarness({ hostId: "h1" });
    await h.hang();
    h.st.port.run("UPDATE outbox SET id = 'i1' WHERE dedupe_key = 'dispatch:spawn:d1'");
    h.st.port.run("UPDATE remote_dispatch SET rev = 3 WHERE dispatch_id = 'd1'");
  };
  const pastWindow = async (deps: Harness["deps"]) => {
    expect(await reconcile(deps, "d1")).toMatchObject({ value: { result: "waiting" } });
    h.fake.clock.advance(T_SETTLE_DEFAULT_MS);
    return reconcile(deps, "d1");
  };

  it("(1) attempt.host_mismatch: одно событие; кандидаты по возрастанию, не в порядке ответа хоста", async () => {
    await unknownAtHost();
    const deps = hostOf(() => [snap("t2", OURS), snap("t1", BROKEN)]);
    expect(await reconcile(deps, "d1")).toMatchObject({ value: { result: "host_mismatch" } });
    expect(opened()).toEqual([{
      seq: expect.any(Number), confidence: "reconciled", result: "opened", refs: [{ type: "outbox", id: "i1", rev: 0 }],
      body: {
        intent_id: "i1", kind: "spawn", attempt_id: "at1", dispatch_id: "d1", dispatch_rev: 3, question_id: "question:attempt.host_mismatch:at1",
        scope: { project_id: "p1" }, candidates: [candidate("t1", "forged"), candidate("t2", "owned")],
      },
    }]);
    expect(questions()).toEqual([{ id: "question:attempt.host_mismatch:at1", status: "open" }]);
  });

  it("(2)(3) тот же набор — события нет; появился t3 — новое событие, строка вопроса побайтно прежняя", async () => {
    await unknownAtHost();
    let listed = [snap("t2", OURS), snap("t1", BROKEN)];
    const deps = hostOf(() => listed);
    await reconcile(deps, "d1");
    const before = questionRows();
    h.fake.clock.advance(5_000);
    listed = [snap("t1", BROKEN), snap("t2", OURS)];
    await reconcile(deps, "d1");
    expect(opened()).toHaveLength(1);
    expect(questionRows()).toEqual(before);
    listed = [snap("t3", OURS), snap("t1", BROKEN), snap("t2", OURS)];
    await reconcile(deps, "d1");
    const [first, second] = opened();
    expect(opened()).toHaveLength(2);
    expect(second!.body.candidates).toEqual([candidate("t1", "forged"), candidate("t2", "owned"), candidate("t3", "owned")]);
    expect(second!.body.question_id).toBe("question:attempt.host_mismatch:at1");
    expect(second!.seq).toBeGreaterThan(first!.seq);
    expect(questionRows()).toEqual(before);
  });

  it("(3) тот же тред с иным вердиктом или удалённый — набор иной; возврат к прежнему набору после этого — снова событие", async () => {
    await unknownAtHost();
    let second = snap("t2", OURS);
    const deps = hostOf(() => [snap("t1", OURS), second]);
    for (const next of [snap("t2", OURS), snap("t2", BROKEN), snap("t2", BROKEN, 7), snap("t2", OURS)]) {
      second = next;
      await reconcile(deps, "d1");
    }
    expect(opened().map((e) => (e.body.candidates as unknown[])[1])).toEqual([
      candidate("t2", "owned"), candidate("t2", "forged"), candidate("t2", "forged", true), candidate("t2", "owned"),
    ]);
  });

  it("(1а) только недействительный тред: после окна — вопрос о подделке и один кандидат forged", async () => {
    h = createHarness();
    await h.hang();
    expect(await pastWindow(hostOf(() => [snap("t1", BROKEN)]))).toMatchObject({ value: { result: "unknown_attempt_state" } });
    expect(opened().map((e) => [e.body.question_id, e.body.candidates])).toEqual([
      ["question:dispatch.forged_thread_blocks_retry:at1", [candidate("t1", "forged")]],
    ]);
  });

  it("тред из списка, не подтверждённый getThread, в наборе forged; известный только журналу и не найденный — not_ours", async () => {
    h = createHarness();
    await h.hang();
    let listed = [snap("t1", OURS), snap("t9", BROKEN)];
    const deps = hostOf(() => listed, { getThread: async () => ({ ok: true as const, value: snap("t1", BROKEN) }) });
    await pastWindow(deps);
    listed = [snap("t1", OURS)];
    await reconcile(deps, "d1");
    expect(opened().map((e) => e.body.candidates)).toEqual([
      [candidate("t1", "forged"), candidate("t9", "forged")],
      [candidate("t1", "forged"), candidate("t9", "not_ours")],
    ]);
  });

  it("(4) вопрос без кандидатов — candidates = [], проект из задачи попытки", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    expect(await pastWindow(h.deps)).toMatchObject({ value: { result: "unknown_attempt_state" } });
    expect(opened().map((e) => [e.body.question_id, e.body.candidates, e.body.scope, e.body.kind])).toEqual([
      ["question:dispatch.unknown_attempt_state:at1", [], { project_id: "p1" }, "spawn"],
    ]);
  });

  it("проект из задачи попытки важнее проекта намерения", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    h.st.port.run("UPDATE task SET project_id = 'p9'");
    await pastWindow(h.deps);
    expect(opened().map((e) => e.body.scope)).toEqual([{ project_id: "p9" }]);
  });

  it("конфликт привязки без порядка создания: событие с обоими кандидатами и id вопроса", async () => {
    h = createHarness();
    await h.hang();
    const deps = hostOf(() => [snap("t2", OURS), snap("t1", OURS)], {
      listThreadEvents: async () => ({ ok: true as const, value: { events: [], nextAfterSeq: null } }),
    });
    expect(await reconcile(deps, "d1")).toMatchObject({ ok: false, error: { code: "creation_order_unknown" } });
    expect(opened().map((e) => [e.body.question_id, e.body.candidates])).toEqual([
      ["question:binding_conflict:d1", [candidate("t1", "owned"), candidate("t2", "owned")]],
    ]);
  });

  it("несколько тредов: ранний привязан, в событии весь показанный набор и rev привязанной записи", async () => {
    h = createHarness();
    await h.hang();
    const first = await h.threads.spawnThread(FULL);
    h.fake.clock.advance(10);
    const second = await h.threads.spawnThread(FULL);
    if (!first.ok || !second.ok) throw new Error("spawn failed");
    expect(await run()).toMatchObject({ result: "bound" });
    const rev = h.one<{ rev: number }>("SELECT rev FROM remote_dispatch")!.rev;
    expect(opened().map((e) => [e.body.question_id, e.body.dispatch_rev, e.body.candidates])).toEqual([
      ["question:binding_conflict:d1", rev, [first.value.id, second.value.id].sort().map((id) => candidate(id, "owned"))],
    ]);
  });

  it("конфликт привязки: ранний тред, не подтверждённый getThread, в наборе forged", async () => {
    h = createHarness();
    await h.hang();
    const at: Record<string, number> = { t0: 1, t1: 2, t2: 3 };
    const deps = hostOf(() => [snap("t2", OURS), snap("t0", OURS), snap("t1", OURS)], {
      getThread: async ({ threadId }) => ({ ok: true as const, value: snap(threadId, threadId === "t0" ? BROKEN : OURS) }),
      listThreadEvents: async ({ threadId }) => ({ ok: true as const, value: { events: [{ seq: 1, type: "t", at: at[threadId]!, text: null, detail: null }], nextAfterSeq: null } }),
    });
    await reconcile(deps, "d1");
    expect(opened().map((e) => [e.body.question_id, e.body.candidates])).toEqual([
      ["question:binding_conflict:d1", [candidate("t0", "forged"), candidate("t1", "owned"), candidate("t2", "owned")]],
    ]);
  });

  it("(6) сбой записи события откатывает вопрос и состояние: записей 0", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    await run();
    h.fake.clock.advance(T_SETTLE_DEFAULT_MS);
    refuseOpenEvent();
    const state = () => [attempt(), task(), row(), h.sql("SELECT seq FROM event"), h.sql("SELECT key FROM meta ORDER BY key")];
    const before = state();
    expect(await reconcile(h.deps, "d1")).toMatchObject({ ok: false });
    expect(questions()).toEqual([]);
    expect(state()).toEqual(before);
  });

  it("D735: новый поставленный вопрос при прежнем наборе — свой раунд; тот же вопрос — без события", async () => {
    h = createHarness({ hostId: "h1" });
    await h.hang();
    let atHost = [snap("t1", OURS), snap("t2", OURS)];
    const deps = hostOf(() => [snap("t1", OURS), snap("t2", OURS)], {
      listThreads: async (f: { hostId?: string }) => ({ ok: true as const, value: f.hostId === undefined ? [snap("t1", OURS), snap("t2", OURS)] : atHost }),
      listThreadEvents: async () => ({ ok: true as const, value: { events: [], nextAfterSeq: null } }),
    });
    expect(await reconcile(deps, "d1")).toMatchObject({ ok: false, error: { code: "creation_order_unknown" } });
    atHost = [];
    expect(await reconcile(deps, "d1")).toMatchObject({ value: { result: "host_mismatch" } });
    await reconcile(deps, "d1");
    const both = [candidate("t1", "owned"), candidate("t2", "owned")];
    expect(opened().map((e) => [e.body.question_id, e.body.candidates])).toEqual([
      ["question:binding_conflict:d1", both], ["question:attempt.host_mismatch:at1", both],
    ]);
    expect(questions().map((q) => q.id).sort()).toEqual(["question:attempt.host_mismatch:at1", "question:binding_conflict:d1"]);
  });

  it("F1: в раунд идёт снимок getThread, а не строка списка: удалённый — deleted", async () => {
    h = createHarness();
    await h.hang();
    await pastWindow(hostOf(() => [snap("t1", OURS)], { getThread: async () => ({ ok: true as const, value: snap("t1", BROKEN, 1_700_000_000_000) }) }));
    expect(opened().map((e) => e.body.candidates)).toEqual([[candidate("t1", "forged", true)]]);
  });

  const journal = (action: string, result: string, threadId: string) =>
    expect(h.uow.run((tx) => recordDispatchEvent(tx, h.deps, readDispatch(tx, "d1")!, 1, { action, result, confidence: "observed", threads: [{ nodeId: "n1", threadId }] })).ok).toBe(true);

  it("вопрос «повтор запрещён» несёт набор раунда, в том числе not_ours", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    journal("dispatch.binding_conflict", "other_thread_bound", "gone");
    await pastWindow(h.deps);
    expect(opened().map((e) => [e.body.question_id, e.body.candidates])).toEqual([["question:dispatch.unknown_attempt_state:at1", [candidate("gone", "not_ours")]]]);
  });

  it("отложенный повтор на старте: раунд называет увиденные треды", async () => {
    h = createHarness();
    const x = await h.loseResponse();
    const empty = hostOf(() => []);
    await pastWindow(empty);
    h.fake.clock.advance(10);
    const y = await h.threads.spawnThread(FULL);
    if (!y.ok) throw new Error("spawn failed");
    const deps = { ...h.deps, threads: { ...h.threads, listThreadEvents: async () => ({ ok: true as const, value: { events: [], nextAfterSeq: null } }) } };
    // D821: старт не отказывает; запись без повтора, вопрос о конфликте привязки открыт.
    expect(await reconcileOnStart(deps)).toMatchObject({ ok: true });
    expect(opened().at(-1)!.body.candidates).toEqual([x, y.value.id].sort().map((id) => candidate(id, "owned")));
  });

  it("закрытая задача: отказ права — ни вопроса, ни раунда", async () => {
    h = createHarness({ sideEffecting: true });
    await h.hang();
    h.st.port.run("UPDATE task SET phase = 'cancelled'");
    await pastWindow(h.deps);
    expect(events()).toContain("dispatch.late_response:task_closed");
    expect(questions()).toEqual([]);
    expect(opened()).toEqual([]);
  });

  const named = () => (JSON.parse(h.one<{ options_json: string }>("SELECT options_json FROM question")!.options_json) as { detail: { threadIds: string[] } }).detail.threadIds;
  const inRound = () => (opened()[0]!.body.candidates as { thread_id: string }[]).map((c) => c.thread_id);
  const questionText = () => h.one<{ text: string }>("SELECT text FROM question")!.text;

  // Запрос по ID идёт порциями по 200 (предел фильтра хоста): 201-й идентификатор не теряется ни в раунде, ни в вопросе.
  it("201 подделка из журнала: раунд и вопрос называют все треды, ни один не потерян", async () => {
    h = createHarness();
    await h.hang();
    for (let i = 0; i < 201; i++) journal("dispatch.metadata_anomaly", "forged_or_invalid", `t${String(i).padStart(3, "0")}`);
    expect(await pastWindow(hostOf(() => []))).toMatchObject({ value: { result: "unknown_attempt_state" } });
    expect(named()).toHaveLength(201);
    expect([...named()].sort()).toEqual(inRound());
    expect(inRound()).toContain("t200");
    expect(questionText()).not.toContain("Показаны не все");
  });

  it("тред из журнала, переставший заявлять запуск, не входит ни в раунд, ни в вопрос — его отсутствие названо числом", async () => {
    h = createHarness();
    await h.hang();
    journal("dispatch.metadata_anomaly", "forged_or_invalid", "t1");
    journal("dispatch.metadata_anomaly", "forged_or_invalid", "t2");
    expect(await pastWindow(hostOf(() => [snap("t1", { state: "absent" })]))).toMatchObject({ value: { result: "unknown_attempt_state" } });
    expect(named()).toEqual(["t2"]);
    expect(inRound()).toEqual(["t2"]);
    expect(questionText()).toContain("Показаны не все треды: 1 из 2.");
  });

  it("(6) то же на пути host_mismatch", async () => {
    await unknownAtHost();
    refuseOpenEvent();
    expect(await reconcile(hostOf(() => [snap("t1", OURS)]), "d1")).toMatchObject({ ok: false });
    expect(questions()).toEqual([]);
    expect(events().filter((e) => e.startsWith("attempt.host_mismatch"))).toEqual([]);
  });
});

describe("P3D-03f: сверка, которая не может прочитать хост (D803)", () => {
  const STUCK = "question:dispatch.reconcile_stuck:d1";
  const BAD = { code: "AdapterRejected" as const, message: "секретный текст ошибки", reason: "invalid_response" as const };
  const TIMEOUT = { code: "AdapterTimeout" as const, message: "t" };
  let lines: string[];
  const deps = () => ({ ...h.deps, diagnose: (line: string) => void lines.push(line) });
  const counter = () => h.one<{ value: string }>("SELECT value FROM meta WHERE key = 'dispatch_read_fail:d1'")?.value;
  const stuck = () => h.sql<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'dispatch.reconcile_stuck' ORDER BY seq").map((e) => JSON.parse(e.payload_json) as unknown);
  const failed = () => h.sql("SELECT seq FROM event WHERE action = 'dispatch.reconcile_failed'").length;
  const asked = () => h.sql<{ id: string; status: string }>("SELECT id, status FROM question ORDER BY id");
  const fail = (error: typeof BAD | typeof TIMEOUT) => vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: false, error });
  const passes = async (n: number) => {
    for (let i = 0; i < n; i++) expect(await reconcile(deps(), "d1")).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
  };
  const start = async () => {
    lines = [];
    h = createHarness();
    await h.hang();
    await run();
  };

  it("(9) два отказа — только счётчик; третий — один вопрос, событие и строка без текста ошибки; четвёртый +0", async () => {
    await start();
    fail(BAD);
    await passes(2);
    expect([failed(), asked(), stuck(), lines]).toEqual([2, [], [], []]);
    expect(JSON.parse(counter()!)).toEqual({ code: "invalid_response", count: 2 });
    await passes(1);
    expect(asked()).toEqual([{ id: STUCK, status: "open" }]);
    expect(stuck()).toEqual([{ code: "invalid_response" }]);
    expect(lines).toEqual(["dispatch.reconcile_stuck dispatch=d1 code=invalid_response"]);
    expect(row()?.state).toBe("unknown");
    const value = counter();
    await passes(1);
    expect([asked().length, stuck().length, lines.length, counter()]).toEqual([1, 1, 1, value]);
  });

  it("(10) удавшееся чтение удаляет счётчик; следующие два отказа вопроса не дают", async () => {
    await start();
    const broken = fail(BAD);
    await passes(2);
    broken.mockRestore();
    await run();
    expect(counter()).toBeUndefined();
    fail(BAD);
    await passes(2);
    expect(asked()).toEqual([]);
  });

  it("восстановление чтения закрывает открытый вопрос системно", async () => {
    await start();
    const broken = fail(BAD);
    await passes(3);
    broken.mockRestore();
    await run();
    expect(asked()).toEqual([{ id: STUCK, status: "superseded" }]);
    expect(events()).toContain("question.superseded:superseded");
    fail(BAD);
    await passes(3);
    expect(asked()).toEqual([{ id: STUCK, status: "open" }]);
    expect(stuck()).toHaveLength(2);
  });

  it("три отказа с другим кодом при открытом вопросе: второго вопроса, события и строки нет", async () => {
    await start();
    const broken = fail(BAD);
    await passes(3);
    broken.mockRestore();
    fail(TIMEOUT);
    await passes(3);
    expect([asked().length, stuck().length, lines.length]).toEqual([1, 1, 1]);
  });

  it("(11) иной код начинает счёт заново", async () => {
    await start();
    const broken = fail(BAD);
    await passes(2);
    broken.mockRestore();
    fail(TIMEOUT);
    await passes(1);
    expect(asked()).toEqual([]);
    expect(JSON.parse(counter()!)).toEqual({ code: "AdapterTimeout", count: 1 });
  });

  it("счёт переживает перезапуск: новые зависимости, та же база", async () => {
    await start();
    fail(BAD);
    await passes(2);
    expect(await reconcileOnStart({ ...deps() })).toMatchObject({ ok: true });
    expect(asked()).toEqual([{ id: STUCK, status: "open" }]);
  });

  it("сбой записи счётчика не считается успешным проходом: отказ хранения виден", async () => {
    await start();
    fail(BAD);
    h.st.port.run("CREATE TRIGGER refuse_counter BEFORE INSERT ON meta WHEN NEW.key LIKE 'dispatch_read_fail:%' BEGIN SELECT RAISE(ABORT, 'no'); END");
    expect(await reconcile(deps(), "d1")).toMatchObject({ ok: false, error: { code: expect.not.stringMatching("host_read_failed") } });
  });

  it("(12) соседняя запись с исправным чтением сверяется в тех же проходах", async () => {
    await start();
    h.st.port.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t2', 'cm1', 'p1', 'т', 'work', 'runnable', 'as2', 'at2', 1, 1, 'x')");
    h.st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, retry_on_absence, side_effecting, epoch, created_at, updated_at, created_by) VALUES ('as2', 't2', 'pr1', 'n1', '{}', 'active', 1, 0, 3, 1, 1, 'x')");
    h.st.port.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at2', 't2', 'as2', 1, 'n1', NULL, 3, 1, 'dispatching', 1, 1, 'x')");
    h.st.port.run("INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash, side, state, rev, created_at, updated_at, created_by) VALUES ('d2', 'c1', 'as2', 'at2', 3, 3, 1, 'cr2', 'h', 'executor', 'unknown', 1, 1, 1, 'x')");
    h.st.port.run("INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, created_at, updated_at, created_by) VALUES ('i2', 'thread.spawn', 'mutating', '{\"projectId\":\"p2\"}', 'dispatch:spawn:d2', 'unknown', 1, 1, 1, 'x')");
    const list = h.threads.listThreads.bind(h.threads);
    vi.spyOn(h.threads, "listThreads").mockImplementation((filter) => (filter.projectId === "p1" ? Promise.resolve({ ok: false as const, error: BAD }) : list(filter)));
    const seen: (string | undefined)[] = [];
    for (let i = 0; i < 3; i++) {
      const r = await reconcileOnStart(deps());
      if (!r.ok) throw new Error(r.error.code);
      seen.push(r.value.results.find((x) => x.dispatchId === "d2")?.result);
      h.fake.clock.advance(30_000);
    }
    expect(seen).toEqual(["waiting", "retry_scheduled", undefined]);
    expect(asked().map((q) => q.id)).toEqual([STUCK]);
  });

  it("(13) отказ упорядочивания кандидатов трижды → тот же вопрос, в событии и строке — тред, чтение которого отказало", async () => {
    await start();
    const first = await h.threads.spawnThread(FULL);
    const second = await h.threads.spawnThread(FULL);
    if (!first.ok || !second.ok) throw new Error("spawn failed");
    const read = h.threads.listThreadEvents.bind(h.threads);
    vi.spyOn(h.threads, "listThreadEvents").mockImplementation((request) => (request.threadId === second.value.id ? Promise.resolve({ ok: false as const, error: BAD }) : read(request)));
    await passes(3);
    expect(asked()).toEqual([{ id: STUCK, status: "open" }]);
    expect(stuck()).toEqual([{ code: "invalid_response", threadId: second.value.id }]);
    expect(lines).toEqual([`dispatch.reconcile_stuck dispatch=d1 thread=${second.value.id} code=invalid_response`]);
  });
});

describe("P3D-03f: отказ чтения у отложенного повтора (D815)", () => {
  const BAD = { code: "AdapterRejected" as const, message: "t", reason: "invalid_response" as const };
  const STUCK = "question:dispatch.reconcile_stuck:d1";
  const intentOfD = (id: string) => h.one<{ state: string }>(`SELECT state FROM outbox WHERE dedupe_key = 'dispatch:spawn:${id}'`)!.state;
  const recordOf = (id: string) => h.one<{ state: string }>(`SELECT state FROM remote_dispatch WHERE dispatch_id = '${id}'`)!.state;
  const spawns = () => h.fake.calls.filter((c) => c.method === "threads.spawn").length;
  const asked = () => h.sql<{ id: string }>("SELECT id FROM question ORDER BY id").map((q) => q.id);
  const start = async () => {
    const r = await reconcileOnStart(h.deps);
    if (!r.ok) throw new Error(r.error.code);
    return r.value;
  };
  /** Ещё один проект со своей записью в `unknown`, тредов у неё нет. */
  const healthy = (n: number) => {
    h.st.port.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, current_assignment_id, current_attempt_id, created_at, updated_at, created_by) VALUES ('t${n}', 'cm1', 'p${n}', 'т', 'work', 'runnable', 'as${n}', 'at${n}', 1, 1, 'x')`);
    h.st.port.run(`INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, retry_on_absence, side_effecting, epoch, created_at, updated_at, created_by) VALUES ('as${n}', 't${n}', 'pr1', 'n1', '{}', 'active', 1, 0, 3, 1, 1, 'x')`);
    h.st.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('at${n}', 't${n}', 'as${n}', 1, 'n1', NULL, 3, 1, 'dispatching', 1, 1, 'x')`);
    h.st.port.run(`INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id, payload_hash, side, state, rev, created_at, updated_at, created_by) VALUES ('d${n}', 'c1', 'as${n}', 'at${n}', 3, 3, 1, 'cr${n}', 'h', 'executor', 'unknown', 1, 1, 1, 'x')`);
    h.st.port.run(`INSERT INTO outbox (id, kind, effect_class, payload_json, dedupe_key, state, attempts, created_at, updated_at, created_by) VALUES ('i${n}', 'thread.spawn', 'mutating', '{"projectId":"p${n}"}', 'dispatch:spawn:d${n}', 'unknown', 1, 1, 1, 'x')`);
  };
  /** `d1`: повтор разрешён и стоит в очереди, ещё не выдан. */
  const pending = async () => {
    h = createHarness();
    await h.hang();
    await run();
    h.fake.clock.advance(T_SETTLE_DEFAULT_MS);
    expect(await run()).toEqual({ result: "retry_scheduled" });
    expect([recordOf("d1"), intentOfD("d1")]).toEqual(["spawning", "pending"]);
  };
  const brokenProject = () => {
    const list = h.threads.listThreads.bind(h.threads);
    return vi.spyOn(h.threads, "listThreads").mockImplementation((filter) => (filter.projectId === "p1" ? Promise.resolve({ ok: false as const, error: BAD }) : list(filter)));
  };

  it("один негодный тред и два здоровых проекта: старт идёт дальше, повтор d1 придержан, на третьем проходе вопрос", async () => {
    await pending();
    healthy(2);
    healthy(3);
    brokenProject();
    const first = await start();
    expect([recordOf("d1"), intentOfD("d1")]).toEqual(["unknown", "unknown"]);
    expect(first.results.map((r) => `${r.dispatchId}:${r.result ?? r.error}`)).toEqual(["d2:waiting", "d3:waiting"]);
    expect(asked()).toEqual([]);
    await h.dispatcher.tick();
    expect(spawns()).toBe(1);
    h.fake.clock.advance(T_SETTLE_DEFAULT_MS);
    const second = await start();
    expect(second.results.map((r) => `${r.dispatchId}:${r.result ?? r.error}`)).toEqual(["d1:host_read_failed", "d2:retry_scheduled", "d3:retry_scheduled"]);
    expect(asked()).toEqual([]);
    await start();
    expect(asked()).toEqual([STUCK]);
  });

  it("чтение восстановилось — придержанный повтор разрешается снова и выдаётся один раз", async () => {
    await pending();
    const broken = brokenProject();
    await start();
    broken.mockRestore();
    await start();
    h.fake.clock.advance(T_SETTLE_DEFAULT_MS);
    expect(await run()).toEqual({ result: "retry_scheduled" });
    await h.dispatcher.tick();
    expect(spawns()).toBe(2);
    expect(recordOf("d1")).toBe("bound");
  });

  it("удавшаяся проверка отложенного повтора сбрасывает счётчик", async () => {
    await pending();
    const offline = vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: false, error: { code: "AdapterUnavailable", message: "t" } });
    for (let i = 0; i < 2; i++) expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: false });
    offline.mockRestore();
    await start();
    expect(h.one("SELECT value FROM meta WHERE key = 'dispatch_read_fail:d1'")).toBeUndefined();
  });

  it("список не читается вовсе — старт отказывает кодом, намерение не тронуто; на третьем старте вопрос", async () => {
    await pending();
    vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: false, error: { code: "AdapterUnavailable", message: "t" } });
    for (let i = 0; i < 3; i++) {
      expect(await reconcileOnStart(h.deps)).toMatchObject({ ok: false, error: { code: "host_read_failed" } });
      expect([recordOf("d1"), intentOfD("d1")]).toEqual(["spawning", "pending"]);
    }
    expect(asked()).toEqual([STUCK]);
  });
});

it("сбой getThread из события отзывает прежнее подтверждение повтора", async () => {
  h = createHarness();
  await h.hang();
  pipelineCard();
  const deps = { ...h.deps, requiresNewAttempt: () => true };
  await reconcile(deps, "d1");
  h.fake.clock.advance(30_000);
  await reconcile(deps, "d1");
  const ready = () => h.one("SELECT 1 AS yes FROM meta WHERE key = 'dispatch_card_absence:d1'");
  expect(ready()).toEqual({ yes: 1 });
  const spawned = await h.threads.spawnThread(FULL);
  if (!spawned.ok) throw new Error("нет тестового треда");
  vi.spyOn(h.threads, "getThread").mockResolvedValueOnce({ ok: false, error: { code: "AdapterUnavailable", message: "fetch failed" } });
  expect(await reconcileCreatedThread(deps, spawned.value.id)).toBe(false);
  expect(ready()).toBeUndefined();
  expect(row()?.state).toBe("unknown");
});

it.each(["другая попытка", "главный тред"])("сверка не останавливает поздний ID, принадлежащий записи «%s»", async owner => {
  h = createHarness();
  const late = await h.loseResponse();
  pipelineCard();
  h.st.port.run("UPDATE task SET current_attempt_id = 'other' WHERE id = 't1'");
  h.st.port.run("UPDATE execution_attempt SET execution_state = 'failed_infra' WHERE id = 'at1'");
  if (owner === "другая попытка") {
    h.st.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, thread_id, thread_node_id, created_at, updated_at, created_by)
      SELECT 'other', task_id, assignment_id, 2, node_id, fence_epoch, fence_attempt + 1, 'running', ?, node_id, 1, 1, 'fixture' FROM execution_attempt WHERE id = 'at1'`, [late]);
  } else {
    h.st.port.run(`INSERT INTO pipeline_run (campaign_id, pipeline_id, branch, state, main_thread, created_at, updated_at, created_by)
      VALUES ('cm1','test','main','stopped',?,1,1,'fixture')`, [late]);
  }
  await reconcile({ ...h.deps, requiresNewAttempt: () => true }, "d1");
  expect(h.one("SELECT 1 FROM outbox WHERE kind = 'thread.stop'")).toBeUndefined();
  expect(questions()).toContainEqual({ id: "question:binding_conflict:d1", status: "open" });
});

it.each(["нашёл тред", "не нашёл без контроля"])("после суток первый проход действительно ищет старый запуск (%s)", async mode => {
  h = createHarness({ sideEffecting: true });
  await h.hang();
  pipelineCard();
  const deps = { ...h.deps, requiresNewAttempt: () => true };
  if (mode === "нашёл тред") {
    await reconcile(deps, "d1");
    h.fake.clock.advance(30_000);
    await reconcile(deps, "d1");
  }
  h.st.port.run("UPDATE task SET phase = 'cancelled' WHERE id = 't1'");
  h.fake.clock.advance(86_500_000);
  const old = mode === "нашёл тред" ? await h.threads.spawnThread(FULL) : undefined;
  const list = vi.spyOn(h.threads, "listThreads");
  const projectAbsence = async () => ({ ok: true as const, value: { canRetry: false, fingerprint: "полный список" } });
  await reconcile({ ...deps, projectAbsence }, "d1");
  expect(list.mock.calls.length).toBeGreaterThan(0);
  if (old?.ok) {
    expect(attempt()?.thread_id).toBe(old.value.id);
    expect(h.one("SELECT payload_json FROM outbox WHERE kind = 'thread.stop'"))
      .toEqual({ payload_json: JSON.stringify({ threadId: old.value.id }) });
  } else {
    expect(row()).toEqual({ state: "terminal", thread_id: null, last_error_code: "late_thread_not_seen" });
    expect(attempt()).toEqual({ execution_state: "failed_infra", thread_id: null });
    expect(outboxKinds()).toEqual([{ kind: "thread.spawn", state: "cancelled", dedupe_key: "dispatch:spawn:d1" }]);
  }
});

it.each([
  ["без изменений", undefined], ["новая ревизия", "spawn_recheck"],
  ["появился кандидат", "spawn_retry_blocked"], ["появилась привязка", "spawn_retry_blocked"],
] as const)("ворота повтора после полного снимка — %s", async (change, refusal) => {
  h = createHarness();
  await h.hang();
  pipelineCard();
  const next = { ...FULL, metadata: { ...FULL.metadata, attemptId: "api-repeat" } };
  h.st.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by)
    SELECT 'api-repeat', task_id, assignment_id, 2, node_id, fence_epoch, fence_attempt + 1, 'dispatching', 1, 1, 'fixture' FROM execution_attempt WHERE id = 'at1'`);
  expect(h.uow.run(tx => rememberRetrySource(tx, "at1", "api-repeat", 1)).ok).toBe(true);
  h.st.port.run("UPDATE task SET current_attempt_id = 'api-repeat' WHERE id = 't1'");
  h.st.port.run(`INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id,
    payload_hash, side, state, created_at, updated_at, created_by) SELECT 'api-second', cluster_id, assignment_id, 'api-repeat', epoch, fence_epoch,
    fence_attempt + 1, 'api-repeat', payload_hash, side, 'spawning', 1, 1, 'fixture' FROM remote_dispatch WHERE dispatch_id = 'd1'`);
  const source = { kind: "thread.spawn", payload: next, attempts: 0 } as Parameters<ReturnType<typeof cardRetryGate>>[0];
  const read = vi.fn(async () => ({ ok: true as const, value: { canRetry: true } }));
  const prepare = cardRetryGate(h.deps, () => ({ threads: h.threads, projectAbsence: read }));
  const decide = await prepare(source)!(new AbortController().signal);
  expect(read).toHaveBeenCalledTimes(1);
  if (change === "новая ревизия") h.st.port.run("UPDATE execution_attempt SET rev = rev + 1 WHERE id = 'at1'");
  if (change === "появилась привязка") h.st.port.run("UPDATE execution_attempt SET thread_id = 'thr-api' WHERE id = 'at1'");
  if (change === "появился кандидат") h.uow.run(tx => {
    const row = readDispatch(tx, "d1")!;
    recordDispatchEvent(tx, h.deps, row, row.rev, { action: "dispatch.thread_candidate", result: "observed", confidence: "observed",
      threads: [{ nodeId: "n1", threadId: "thr-api" }] });
  });
  const result = h.uow.run(tx => ({ refusal: decide(tx) }));
  expect(result).toEqual({ ok: true, value: { refusal } });
});

it("подтверждённая остановка позднего треда завершает неизвестную попытку закрытой заявки", async () => {
  h = createHarness();
  const late = await h.loseResponse();
  pipelineCard();
  h.st.port.run("UPDATE task SET phase = 'cancelled' WHERE id = 't1'");
  const deps = { ...h.deps, requiresNewAttempt: () => true };
  await reconcile(deps, "d1");
  await h.dispatcher.tick();
  h.fake.controls.confirmStop(late);
  await checkThreadPresence(deps, readDispatch(h.st.port, "d1")!);
  expect(attempt()).toEqual({ execution_state: "stopped", thread_id: late });
});

it.each([
  ["активен первый", "spawn_retry_blocked"], ["первый удалён", undefined],
  ["первый в архиве", undefined], ["остановка подтверждена", undefined], ["поздний тред остановлен", undefined],
  ["ход в архиве", "spawn_recheck"], ["ход в архиве по ID", "spawn_recheck"],
  ["ход в скрытом архиве после отметки об остановке", "spawn_recheck"],
  ["ход в архиве у чужого зеркала", "spawn_retry_blocked"], ["ход в архиве с чужой попыткой", "spawn_retry_blocked"],
  ["ход в архиве чужого проекта", "spawn_retry_blocked"],
] as const)("третий пуск API после двух потерянных ответов: %s", async (mode, expected) => {
  h = createHarness();
  const first = await h.loseResponse();
  const activeInArchive = mode.startsWith("ход в ");
  const foreign = mode === "ход в архиве у чужого зеркала" || mode === "ход в архиве с чужой попыткой" || mode === "ход в архиве чужого проекта";
  pipelineCard();
  const next = { ...FULL, metadata: { ...FULL.metadata, attemptId: "api-third" } };
  for (const [id, no, state] of [["api-second",2,"failed_infra"],["api-third",3,"dispatching"]] as const) {
    h.st.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by)
      SELECT ?, task_id, assignment_id, ?, node_id, fence_epoch, ?, ?, 1, 1, 'fixture' FROM execution_attempt WHERE id = 'at1'`, [id, no, no, state]);
    h.st.port.run(`INSERT INTO remote_dispatch (dispatch_id, cluster_id, assignment_id, attempt_id, epoch, fence_epoch, fence_attempt, correlation_id,
      payload_hash, side, state, created_at, updated_at, created_by) SELECT ?, cluster_id, assignment_id, ?, epoch, fence_epoch,
      ?, ?, payload_hash, side, ?, 1, 1, 'fixture' FROM remote_dispatch WHERE dispatch_id = 'd1'`,
      [id, id, no, id, no === 2 ? "unknown" : "spawning"]);
  }
  expect(h.uow.run(tx => {
    enqueue(tx, { id: "api-second-intent", kind: "thread.spawn", effectClass: "mutating", payload: FULL,
      dedupeKey: "dispatch:spawn:api-second", createdAt: 1, createdBy: "fixture" });
    rememberRetrySource(tx, "at1", "api-second", 1);
    rememberRetrySource(tx, mode === "активен первый" ? "api-second" : "at1", "api-third", 1);
  }).ok).toBe(true);
  h.st.port.run("UPDATE task SET current_attempt_id = 'api-third' WHERE id = 't1'");
  if (mode !== "активен первый") {
    h.st.port.run("UPDATE remote_dispatch SET state = 'bound', thread_id = ?, thread_node_id = 'n1' WHERE dispatch_id = 'd1'", [first]);
    h.st.port.run("UPDATE execution_attempt SET thread_id = ?, thread_node_id = 'n1' WHERE id = 'at1'", [first]);
    if (mode === "первый удалён") h.fake.controls.deleteThread(first);
    else if (mode === "первый в архиве" || activeInArchive) {
      h.fake.controls.archiveThread(first);
      h.fake.controls.confirmStop(first);
      if (activeInArchive) {
        const archivedOnly = mode === "ход в скрытом архиве после отметки об остановке";
        if (archivedOnly) h.st.port.run("UPDATE execution_attempt SET execution_state = 'stopped' WHERE id = 'at1'");
        const snapshot = await h.threads.getThread({ threadId: first });
        if (!snapshot.ok) throw new Error("нет тестового треда");
        const activeArchive: typeof snapshot.value = { ...snapshot.value, status: "active", archivedAt: 100_000,
          ...(mode === "ход в архиве у чужого зеркала" ? { imperium: { state: "invalid", raw: { kind: "mirror", dispatchId: "d1" } } } : {}),
          ...(mode === "ход в архиве с чужой попыткой" && snapshot.value.imperium.state === "dispatch"
            ? { imperium: { state: "dispatch", value: { ...snapshot.value.imperium.value, attemptId: "чужая" } } } : {}),
          ...(mode === "ход в архиве чужого проекта" ? { projectId: "чужой" } : {}) };
        const get = h.threads.getThread.bind(h.threads);
        vi.spyOn(h.threads, "getThread").mockImplementation(async (request, options) => {
          if (request.threadId !== first) return get(request, options);
          return archivedOnly ? { ok: false, error: { code: "AdapterRejected", message: "404", reason: "thread_not_found" } } : { ok: true, value: activeArchive };
        });
        const list = h.threads.listThreads.bind(h.threads);
        vi.spyOn(h.threads, "listThreads").mockImplementation(async (filter, options) => {
          const seen = await list(filter, options);
          if (!seen.ok) return seen;
          const showArchived = mode === "ход в архиве" || foreign || (archivedOnly && filter.archived && filter.threadIds?.includes(first));
          return { ok: true, value: [...seen.value.filter(thread => thread.id !== first), ...(showArchived ? [activeArchive] : [])] };
        });
      }
    }
    else if (mode === "остановка подтверждена") {
      h.fake.controls.confirmStop(first);
      h.st.port.run("UPDATE execution_attempt SET execution_state = 'stopped' WHERE id = 'at1'");
    } else {
      h.fake.controls.confirmStop(first);
      h.st.port.run("UPDATE execution_attempt SET execution_state = 'failed_infra' WHERE id = 'at1'");
      h.st.port.run(`INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
        VALUES ('api-stop','thread.stop','idempotent',?,'watch.stop:at1','done',1,1,'seed')`, [JSON.stringify({ threadId: first })]);
    }
  }
  const prepare = cardRetryGate(h.deps, () => ({
    threads: h.threads, projectAbsence: async () => ({ ok: true, value: { canRetry: true } }),
  }));
  const intent = { kind: "thread.spawn", payload: next, attempts: 0 } as Parameters<typeof prepare>[0];
  const decide = await prepare(intent)!(new AbortController().signal);
  expect(h.uow.run(tx => ({ refusal: decide(tx) }))).toEqual({ ok: true, value: { refusal: expected } });
  if (activeInArchive) {
    expect(h.one("SELECT payload_json FROM outbox WHERE dedupe_key = 'watch.stop:at1'"))
      .toEqual(foreign ? undefined : { payload_json: JSON.stringify({ threadId: first }) });
  }
});

it("после истёкшего чтения повтор даёт вопрос в срок даже при привязанном прежнем треде", async () => {
  h = createHarness();
  const first = await h.loseResponse();
  pipelineCard();
  h.st.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by)
    SELECT 'api-repeat', task_id, assignment_id, 2, node_id, fence_epoch, fence_attempt + 1, 'dispatching', 1, 1, 'fixture' FROM execution_attempt WHERE id = 'at1'`);
  expect(h.uow.run(tx => rememberRetrySource(tx, "at1", "api-repeat", h.fake.clock.now())).ok).toBe(true);
  h.st.port.run("UPDATE task SET current_attempt_id = 'api-repeat' WHERE id = 't1'");
  h.st.port.run("UPDATE remote_dispatch SET state = 'bound', thread_id = ?, thread_node_id = 'n1' WHERE dispatch_id = 'd1'", [first]);
  const prepare = cardRetryGate(h.deps, () => ({
    threads: h.threads,
    projectAbsence: async () => ({ ok: false, error: { code: "host_read_failed", reason: "AdapterTimeout" } }),
  }));
  const next = { ...FULL, metadata: { ...FULL.metadata, attemptId: "api-repeat" } };
  const intent = { kind: "thread.spawn", payload: next, attempts: 0 } as Parameters<typeof prepare>[0];
  const decide = await prepare(intent)!(new AbortController().signal);
  expect(h.uow.run(tx => decide(tx))).toEqual({ ok: true, value: "spawn_recheck" });
  expect(readDue(h.st.port, 30_000, h.fake.clock.now()).unknown)
    .toContainEqual({ dispatchId: "d1", reportOnly: true, reportAt: 700_000 });
  h.fake.clock.advance(599_999);
  expect(reportUnreadSpawn(h.deps, "d1").ok).toBe(true);
  expect(questions()).toEqual([]);
  h.fake.clock.advance(1);
  expect(reportUnreadSpawn(h.deps, "d1").ok).toBe(true);
  expect(questions()).toEqual([{ id: "question:dispatch.reconcile_stuck:d1", status: "open" }]);
});

it("одиночная сверка не сбрасывает срок сбоя двойного чтения повтора", async () => {
  h = createHarness();
  await h.hang();
  pipelineCard();
  h.st.port.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by)
    SELECT 'api-repeat', task_id, assignment_id, 2, node_id, fence_epoch, fence_attempt + 1, 'dispatching', 1, 1, 'fixture' FROM execution_attempt WHERE id = 'at1'`);
  expect(h.uow.run(tx => rememberRetrySource(tx, "at1", "api-repeat", h.fake.clock.now())).ok).toBe(true);
  h.st.port.run("UPDATE task SET current_attempt_id = 'api-repeat' WHERE id = 't1'");
  let fingerprint = "первый список";
  const prepare = cardRetryGate(h.deps, () => {
    const sampled = fingerprint;
    fingerprint = "другой список";
    return { threads: h.threads, projectAbsence: async () => ({ ok: true, value: { canRetry: false, fingerprint: sampled } }) };
  });
  const next = { ...FULL, metadata: { ...FULL.metadata, attemptId: "api-repeat" } };
  const intent = { kind: "thread.spawn", payload: next, attempts: 0 } as Parameters<typeof prepare>[0];
  const decide = await prepare(intent)!(new AbortController().signal);
  expect(h.uow.run(tx => decide(tx))).toEqual({ ok: true, value: "spawn_recheck" });
  h.fake.clock.advance(590_000);
  await reconcile({ ...h.deps, requiresNewAttempt: () => true,
    projectAbsence: async () => ({ ok: true, value: { canRetry: false, fingerprint: "одиночная сверка" } }),
  }, "d1");
  expect(questions()).toEqual([]);
  h.fake.clock.advance(10_000);
  expect(reportUnreadSpawn(h.deps, "d1").ok).toBe(true);
  expect(questions()).toEqual([{ id: "question:dispatch.reconcile_stuck:d1", status: "open" }]);
  await prepare(intent)!(new AbortController().signal);
  expect(questions()).toEqual([{ id: "question:dispatch.reconcile_stuck:d1", status: "superseded" }]);
});
