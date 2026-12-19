// P3D-03: сверка неопределённого исхода (ADR-0005 §2, §2а, §4; ADR-0003 §4) на двойнике fake-bb за настоящим адаптером потоков.
// Часы внедрены (fake.clock). Ожидания — литералы из карточки и ADR, не вычисленные проверяемым кодом.
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, FULL, META, type Harness } from "../../../../tests/support/dispatch-harness.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import { buildMessageMarker } from "../dispatcher/message-marker.ts";
import { bindObservedThread, recordDispatchEvent, readDispatch, type DispatchRow } from "./registry.ts";
import { reconcile, reconcileOnStart, T_SETTLE_DEFAULT_MS, type ReconcileResult } from "./reconcile.ts";
import { reconcileSend } from "./message-correlation.ts";
import { recoverSpawningDispatches } from "./spawn-flow.ts";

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

describe("reconcile: поиск и привязка", () => {
  it("(1) тред с метаданными d1 и совпадающим payloadHash → bound; привязка reconciled; модель проверена", async () => {
    h = createHarness();
    const id = await h.loseResponse();
    expect(row()).toMatchObject({ state: "unknown", thread_id: null });
    expect(await run()).toEqual({ result: "bound", thread: { nodeId: "n1", threadId: id } });
    expect(row()).toMatchObject({ state: "bound", thread_id: id });
    expect(attempt()).toEqual({ execution_state: "unknown", thread_id: id });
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
    expect(events()).toContain("dispatch.escalation_cleared:bound");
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

describe("T388 S-02 (PC): поздний тред по событию после retry_scheduled — ждёт решения архитектора (Q-T388-1)", () => {
  // `it.fails`: тест описывает ожидаемое (spawn после привязки событием — 0) и пока КРАСНЫЙ по существу; вариант решения (а/б) не выбран.
  it.fails("PC: после retry_scheduled тред привязан событием; тик диспетчера не делает второго spawn", async () => {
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
  });
});
