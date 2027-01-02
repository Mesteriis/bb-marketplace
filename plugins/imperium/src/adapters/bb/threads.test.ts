// P3C-02: адаптер потоков поверх `bb.sdk.threads.*` на двойнике SDK. Живая проверка (ADR4:A-1, A-3, A-5) — P3C-07, `blocked_provider`.
// Ожидаемые значения — литералы из карточки P3C-02 и ADR-0004 §2а, не вычисляются тем же кодом.
import { describe, expect, it, vi } from "vitest";
import {
  ThreadSnapshotSchema,
  type AdapterResult,
  type SpawnThreadRequest,
  type ThreadSnapshot,
  type ThreadsPort,
} from "../../core/ports/index.ts";
import { createFakeBb, FakeBbHttpError, type FakeBb } from "../../../tests/support/fake-bb.ts";
import { MIN_MUTATING_REMAINING_MS, createThreadsAdapter, listProjectCandidates, reconciliationSdk, type ThreadsSdk } from "./threads.ts";
import { FULL, createHarness } from "../../../tests/support/dispatch-harness.ts";
import { runSpawn } from "../../core/orchestration/dispatch/spawn-flow.ts";
import { projectReading } from "./reconcile-reads.ts";

const METADATA = { clusterId: "c1", dispatchId: "d1", assignmentId: "a1", attemptId: "t1", epoch: 3, fence: 1, payloadHash: "h1" };

const REQUEST = {
  projectId: "p1",
  prompt: "do it",
  providerId: "claude-code",
  model: "claude-sonnet-5-5",
  environment: { type: "project-default" },
  title: "task",
  metadata: METADATA,
} satisfies SpawnThreadRequest;

function setup(overrides: Partial<ThreadsSdk> = {}, timeoutMs = 20): { fake: FakeBb; port: ThreadsPort } {
  const fake = createFakeBb();
  const port = createThreadsAdapter({ threads: { ...fake.sdk.threads, ...overrides }, defaultTimeoutMs: timeoutMs });
  return { fake, port };
}

function value<T>(res: AdapterResult<T>): T {
  if (!res.ok) throw new Error(`expected ok, got ${JSON.stringify(res.error)}`);
  return res.value;
}

/** Сигнал отмены — служебная часть вызова, в сравнения литералов не входит. */
const withoutSignal = (args: unknown): unknown => {
  const { signal: _signal, ...rest } = args as Record<string, unknown>;
  return rest;
};
const spawnCalls = (fake: FakeBb) => fake.calls.filter((c) => c.method === "threads.spawn");
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

describe("spawnThread: аргументы хоста (проверки (1), (2), (10))", () => {
  it("(1) хост получает ровно объект из карточки", async () => {
    const { fake, port } = setup();
    value(await port.spawnThread(REQUEST));
    expect(spawnCalls(fake).map((c) => c.args)).toEqual([
      {
        projectId: "p1",
        prompt: "do it",
        providerId: "claude-code",
        model: "claude-sonnet-5-5",
        environment: { type: "project-default" },
        title: "🦅 task",
        pluginMetadata: { imperium: METADATA },
      },
    ]);
  });
  it("(1) agentContextSeed не передаётся; необязательные поля — только заданные", async () => {
    const { fake, port } = setup();
    value(await port.spawnThread({ ...REQUEST, reasoningLevel: "high", permissionMode: "auto" }));
    const args = spawnCalls(fake)[0]?.args as Record<string, unknown>;
    expect(Object.keys(args).sort()).toEqual([
      "environment", "model", "permissionMode", "pluginMetadata", "projectId", "prompt", "providerId", "reasoningLevel", "title",
    ]);
  });
  it("(2) модель снимка — наблюдаемая (defaultExecutionOptions), отдельного поля modelObserved нет", async () => {
    const { fake, port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    expect(snap.model).toBe("claude-sonnet-5-5");
    expect(snap).not.toHaveProperty("modelObserved");
    expect(fake.calls.map((c) => c.method)).toContain("threads.defaultExecutionOptions");
  });
  it("(10) пара nodeId+hostId → environment host с managed-worktree от именованной ветки", async () => {
    const { fake, port } = setup();
    value(
      await port.spawnThread({
        ...REQUEST,
        environment: { type: "host", hostId: "h7", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "main" } } },
      }),
    );
    expect((spawnCalls(fake)[0]?.args as { environment: unknown }).environment).toEqual({
      type: "host", hostId: "h7", workspace: { type: "managed-worktree", baseBranch: { kind: "named", name: "main" } },
    });
  });
  it("(3) без environment (обход типов) — локальный отказ invalid_request, хост не вызывался", async () => {
    const { fake, port } = setup();
    const { environment: _omitted, ...rest } = REQUEST;
    const res = await port.spawnThread(rest as unknown as SpawnThreadRequest);
    expect(res).toEqual({
      ok: false,
      error: { code: "AdapterRejected", message: "invalid spawn request: environment", beforeCreation: true, reason: "invalid_request" },
    });
    expect(spawnCalls(fake)).toEqual([]);
  });
  it("(3) HTTP 400 invalid_request хоста сохраняет оригинал тела", async () => {
    const { port } = setup({ spawn: async () => { throw new FakeBbHttpError(400, "invalid_request", "environment is required"); } });
    expect(await port.spawnThread(REQUEST)).toEqual({
      ok: false,
      error: {
        code: "AdapterRejected",
        message: "host rejected the request: 400 invalid_request",
        originalDetail: '{"status":400,"code":"invalid_request","message":"environment is required"}',
        reason: "invalid_request",
      },
    });
  });
  it("недопустимый permissionMode → локальный отказ invalid_request, хост не вызывался", async () => {
    const { fake, port } = setup();
    const res = await port.spawnThread({ ...REQUEST, permissionMode: "yolo" });
    expect(res).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request", beforeCreation: true } });
    expect(spawnCalls(fake)).toEqual([]);
  });
});

describe("spawnThread: родитель только локальный (инвариант 5)", () => {
  it("существующий родитель передаётся хосту", async () => {
    const { fake, port } = setup({}, 5_000);
    const parent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    const snap = value(await port.spawnThread({ ...REQUEST, parentThreadId: parent, lifecycleOwnerThreadId: parent }));
    expect(snap.parentThreadId).toBe(parent);
    expect(spawnCalls(fake)[0]?.args).toMatchObject({ parentThreadId: parent, lifecycleOwnerThreadId: parent });
  });
  it("родитель с другого сервера (на этом хосте его нет) → AdapterRejected local_parent_only, до создания", async () => {
    const { fake, port } = setup();
    expect(await port.spawnThread({ ...REQUEST, parentThreadId: "thr_remote_9" })).toEqual({
      ok: false,
      error: { code: "AdapterRejected", message: "parentThreadId is not a thread of this server", beforeCreation: true, reason: "local_parent_only" },
    });
    expect(spawnCalls(fake)).toEqual([]);
  });
  it("то же правило для lifecycleOwnerThreadId", async () => {
    const { port } = setup();
    expect(await port.spawnThread({ ...REQUEST, lifecycleOwnerThreadId: "thr_remote_9" })).toMatchObject({
      ok: false, error: { code: "AdapterRejected", reason: "local_parent_only", beforeCreation: true },
    });
  });
});

describe("spawnThread: отказные пути (проверка (7))", () => {
  it("потеря ответа после создания → AdapterUnknownOutcome; тред виден в list; повторов нет", async () => {
    const { fake, port } = setup();
    fake.faults.nextSpawn("lose-response");
    const res = await port.spawnThread(REQUEST);
    expect(res).toEqual({
      ok: false,
      error: {
        code: "AdapterUnknownOutcome",
        message: "outcome of the host call is unknown: connection lost: ECONNRESET",
        originalDetail: "connection lost: ECONNRESET",
      },
    });
    expect(spawnCalls(fake)).toHaveLength(1);
    const listed = value(await port.listThreads({ projectId: "p1" }));
    expect(listed.map((t) => t.imperium)).toEqual([{ state: "dispatch", value: METADATA }]);
  });
  it("зависание после создания + таймаут адаптера → AdapterUnknownOutcome, не AdapterTimeout", async () => {
    const { fake, port } = setup();
    fake.faults.nextSpawn("hang-after-create");
    const res = await port.spawnThread(REQUEST);
    expect(res).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
    expect(spawnCalls(fake)).toHaveLength(1);
    expect(value(await port.listThreads({ projectId: "p1" }))).toHaveLength(1);
  });
  it("зависание до создания + таймаут → тоже AdapterUnknownOutcome (адаптер не знает, создан ли тред)", async () => {
    const { fake, port } = setup();
    fake.faults.nextSpawn("hang");
    expect(await port.spawnThread(REQUEST)).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
    expect(value(await port.listThreads({ projectId: "p1" }))).toEqual([]);
  });
  it("таймаут из options.timeoutMs перекрывает умолчание адаптера", async () => {
    const { fake, port } = setup({}, 60_000);
    fake.faults.nextSpawn("hang");
    const started = Date.now();
    expect(await port.spawnThread(REQUEST, { timeoutMs: 15 })).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
    expect(Date.now() - started).toBeLessThan(5_000);
  });
  it("отмена сигналом во время вызова → AdapterUnknownOutcome", async () => {
    const { fake, port } = setup({}, 60_000);
    fake.faults.nextSpawn("hang");
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 10);
    expect(await port.spawnThread(REQUEST, { signal: ctl.signal })).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
  });
  it("сигнал, отменённый до вызова → хост не вызывается; отказ отличим от неопределённости (AdapterUnavailable)", async () => {
    const { fake, port } = setup();
    const ctl = new AbortController();
    ctl.abort();
    expect(await port.spawnThread(REQUEST, { signal: ctl.signal })).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", beforeCreation: true } });
    expect(spawnCalls(fake)).toEqual([]);
  });
  it("502 dispatch_hook_failed → AdapterRejected, beforeCreation=true, reason=dispatch_hook_failed, оригинал тела", async () => {
    const { fake, port } = setup();
    fake.faults.nextSpawn("hook-failed");
    expect(await port.spawnThread(REQUEST)).toEqual({
      ok: false,
      error: {
        code: "AdapterRejected",
        message: "host rejected the request: 502 dispatch_hook_failed",
        originalDetail: '{"status":502,"code":"dispatch_hook_failed","message":"message.dispatch hook returned an invalid decision"}',
        beforeCreation: true,
        reason: "dispatch_hook_failed",
      },
    });
    // «фантомный» тред created+deleted в list не виден
    expect(value(await port.listThreads({ projectId: "p1" }))).toEqual([]);
  });
  it("сбой чтения после успешного spawn — AdapterUnknownOutcome (тред уже создан), а не успех и не отказ", async () => {
    const { fake, port } = setup({ getPluginMetadata: async () => { throw new Error("socket hang up"); } });
    const res = await port.spawnThread(REQUEST);
    expect(res).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome", originalDetail: "socket hang up" } });
    expect(spawnCalls(fake)).toHaveLength(1);
  });
});

describe("getThread / listThreads (проверки (4), (7), (8))", () => {
  it("(7) таймаут getThread → AdapterTimeout", async () => {
    const { port } = setup({ get: () => never() });
    expect(await port.getThread({ threadId: "thr_fake_1" })).toEqual({
      ok: false,
      error: { code: "AdapterTimeout", message: "host call timed out after 20 ms" },
    });
  });
  it("404 → AdapterRejected thread_not_found", async () => {
    const { port } = setup();
    expect(await port.getThread({ threadId: "thr_none" })).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "thread_not_found" } });
  });
  it("(8) четыре состояния imperium: снимок проходит ThreadSnapshotSchema, повторный разбор равен, ключи — литеральный список", async () => {
    const { fake, port } = setup();
    const dispatch = value(await port.spawnThread(REQUEST));
    const absent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    const mirror = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium", providerId: "imperium-mirror" });
    fake.controls.setPluginMetadata(mirror, { imperium: { kind: "mirror" } });
    const invalid = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    fake.controls.setPluginMetadata(invalid, { imperium: { dispatchId: 7 } });
    const snaps: ThreadSnapshot[] = [dispatch, value(await port.getThread({ threadId: absent })), value(await port.getThread({ threadId: mirror })), value(await port.getThread({ threadId: invalid }))];
    expect(snaps.map((s) => s.imperium)).toEqual([
      { state: "dispatch", value: METADATA },
      { state: "absent" },
      { state: "mirror" },
      { state: "invalid", raw: { dispatchId: 7 } },
    ]);
    for (const s of snaps) {
      expect(ThreadSnapshotSchema.parse(s)).toEqual(s);
      expect(Object.keys(s).sort()).toEqual([
        "archivedAt", "deletedAt", "environmentId", "failedTurn", "id", "imperium", "lifecycleOwnerThreadId", "model", "parentThreadId",
        "projectId", "providerId", "status", "title", "visibility",
      ]);
    }
  });
  it("(8) неизвестный статус хоста → unknown, без исключения", async () => {
    const fake = createFakeBb();
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    const port = createThreadsAdapter({
      threads: { ...fake.sdk.threads, get: async (a) => ({ ...(await fake.sdk.threads.get(a)), status: "levitating" as never }) },
    });
    expect(value(await port.getThread({ threadId: id })).status).toBe("unknown");
  });
  it("(8) error + failedTurn → ThreadSnapshot.failedTurn; причина отказа хода — в событиях (detail)", async () => {
    const fake = createFakeBb({ unlaunchableProviders: ["claude-code"] });
    const port = createThreadsAdapter({ threads: fake.sdk.threads, defaultTimeoutMs: 50 });
    const snap = value(await port.spawnThread(REQUEST));
    expect(snap.status).toBe("starting");
    fake.controls.settleTurns();
    const after = value(await port.getThread({ threadId: snap.id }));
    expect(after.status).toBe("error");
    expect(after.failedTurn).toEqual({ inputAccepted: false, retryQueued: false, turnRequestId: "req_thr_fake_1" });
    const page = value(await port.listThreadEvents({ threadId: snap.id }));
    expect(page.events.at(-1)).toEqual({
      seq: 3, type: "client/turn/rejected", at: 0, text: null, detail: "command_failed: bb could not find the Claude Code CLI",
    });
  });
  it("(4) includeHidden + originPluginId: все три страницы по 50, всего 120", async () => {
    const { fake, port } = setup();
    for (let i = 0; i < 120; i++) {
      const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
      if (i % 10 === 0) fake.controls.hideThread(id);
    }
    fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "other" });
    const res = value(await port.listThreads({ projectId: "p1", originPluginId: "imperium", includeHidden: true }));
    expect(res).toHaveLength(120);
    expect(new Set(res.map((t) => t.id)).size).toBe(120);
    expect(fake.calls.filter((c) => c.method === "threads.list").map((c) => withoutSignal(c.args))).toEqual([
      { projectId: "p1", originPluginId: "imperium", includeHidden: true, limit: 50, offset: 0 },
      { projectId: "p1", originPluginId: "imperium", includeHidden: true, limit: 50, offset: 50 },
      { projectId: "p1", originPluginId: "imperium", includeHidden: true, limit: 50, offset: 100 },
    ]);
  });
  it("list по hostId: фильтр передаётся хосту; hostId в снимок не входит", async () => {
    const { fake, port } = setup();
    fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    expect(value(await port.listThreads({ hostId: "host_fake" }))).toHaveLength(1);
    expect(value(await port.listThreads({ hostId: "host_other" }))).toEqual([]);
  });
  it("threadIds больше 200 → AdapterRejected invalid_request (отказ хоста), страницы не листаются", async () => {
    const { port } = setup();
    const ids = Array.from({ length: 201 }, (_, i) => `thr_${i}`);
    expect(await port.listThreads({ threadIds: ids })).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request" } });
  });
});

describe("events, queue, metadata", () => {
  it("(9) маркер сообщения находится на второй странице событий (nextAfterSeq) и в очереди", async () => {
    const { fake, port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    for (let i = 0; i < 99; i++) value(await port.sendToThread({ threadId: snap.id, text: `m${i} ⟦imperium:msg:m${i}⟧` }));
    const first = value(await port.listThreadEvents({ threadId: snap.id }));
    expect(first.events).toHaveLength(100);
    expect(first.nextAfterSeq).toBe(100);
    expect(first.events.some((e) => e.text?.includes("⟦imperium:msg:m98⟧"))).toBe(false);
    const second = value(await port.listThreadEvents({ threadId: snap.id, afterSeq: 100 }));
    expect(second.events.map((e) => e.text)).toEqual(["m98 ⟦imperium:msg:m98⟧"]);
    expect(second.nextAfterSeq).toBeNull();
    fake.faults.queueSends(true);
    expect(value(await port.sendToThread({ threadId: snap.id, text: "q ⟦imperium:msg:mq⟧" }))).toEqual({ delivery: "queued", queuedMessageId: "q_fake_1" });
    expect(value(await port.listQueuedMessages({ threadId: snap.id }))).toEqual([{ id: "q_fake_1", text: "q ⟦imperium:msg:mq⟧", state: "queued" }]);
  });
  it("фильтр types и пределы страницы передаются хосту; limit вне 1…100 → отказ invalid_request", async () => {
    const { fake, port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    const page = value(await port.listThreadEvents({ threadId: snap.id, limit: 1, types: ["client/turn/requested"] }));
    expect(page.events.map((e) => e.type)).toEqual(["client/turn/requested"]);
    expect(withoutSignal(fake.calls.filter((c) => c.method === "threads.events.list").at(-1)?.args)).toEqual({
      threadId: snap.id, limit: 1, types: ["client/turn/requested"],
    });
    expect(await port.listThreadEvents({ threadId: snap.id, limit: 101 })).toMatchObject({ ok: false, error: { reason: "invalid_request" } });
  });
  it("пустой список types не передаётся (SDK требует непустой кортеж)", async () => {
    const { fake, port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    value(await port.listThreadEvents({ threadId: snap.id, types: [] }));
    expect(withoutSignal(fake.calls.filter((c) => c.method === "threads.events.list").at(-1)?.args)).toEqual({ threadId: snap.id, limit: 100 });
  });
  it("getThreadMetadata возвращает результат ImperiumMetadataFromHostSchema", async () => {
    const { fake, port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    expect(value(await port.getThreadMetadata({ threadId: snap.id }))).toEqual({ state: "dispatch", value: METADATA });
    const foreign = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    expect(value(await port.getThreadMetadata({ threadId: foreign }))).toEqual({ state: "absent" });
  });
});

describe("главный тред: остановка при пуске и по первому ходу", () => {
  const MAIN = { ...REQUEST, metadata: { kind: "main" as const, clusterId: "c1", runId: "r1" }, stopAtOnce: true as const };
  const stops = (fake: FakeBb) => fake.calls.filter((c) => c.method === "threads.stop").length;

  it("stopAtOnce: сразу за ответом на пуск уходит stop, до чтения снимка; обычный пуск не останавливается", async () => {
    const { fake, port } = setup();
    value(await port.spawnThread(MAIN));
    expect(fake.calls.map((c) => c.method).slice(0, 2)).toEqual(["threads.spawn", "threads.stop"]);
    value(await port.spawnThread(REQUEST));
    expect(stops(fake)).toBe(1);
  });
  it("остановка при пуске не прошла — пуск всё равно удался", async () => {
    const { port } = setup({ stop: async () => { throw new FakeBbHttpError(409, "thread_stop_unfinished", "still starting"); } });
    expect(await port.spawnThread(MAIN)).toMatchObject({ ok: true });
  });
  it("firstTurnOnly: пока в треде одно сообщение — останавливает; владелец написал второе — не трогает", async () => {
    const { fake, port } = setup();
    const { id } = value(await port.spawnThread(REQUEST));
    value(await port.stopThread({ threadId: id, firstTurnOnly: true }));
    expect(stops(fake)).toBe(1);
    await fake.sdk.threads.send({ threadId: id, input: [{ type: "text", text: "Как дела?", mentions: [] }], mode: "auto" });
    expect(await port.stopThread({ threadId: id, firstTurnOnly: true })).toEqual({ ok: true, value: { status: "unknown" } });
    expect(stops(fake)).toBe(1);
  });
  it("firstTurnOnly: сообщение владельца ещё в очереди BB — тоже не трогает", async () => {
    const { fake, port } = setup();
    const { id } = value(await port.spawnThread(REQUEST));
    fake.controls.holdThread(id);
    value(await port.stopThread({ threadId: id, firstTurnOnly: true }));
    expect(stops(fake)).toBe(0);
  });
});

describe("sendToThread, stopThread, archiveThread (проверки (5), (6), (9))", () => {
  it("(6) маркер ⟦imperium:msg:<id>⟧ уходит хосту ровно один раз; delivery=sent с messageSequence", async () => {
    const { fake, port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    expect(value(await port.sendToThread({ threadId: snap.id, text: "next ⟦imperium:msg:m1⟧" }))).toEqual({ delivery: "sent", messageSequence: 3 });
    expect(fake.controls.sentMessages(snap.id)).toEqual(["next ⟦imperium:msg:m1⟧"]);
    const sent = fake.calls.filter((c) => c.method === "threads.send").map((c) => c.args);
    expect(sent).toEqual([{ threadId: snap.id, input: [{ type: "text", text: "next ⟦imperium:msg:m1⟧", mentions: [] }], mode: "queue-if-active" }]);
  });
  it("(6) текст без маркера или с двумя маркерами не отправляется: AdapterRejected invalid_request", async () => {
    const { fake, port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    for (const text of ["no marker", "a ⟦imperium:msg:m1⟧ b ⟦imperium:msg:m2⟧"]) {
      expect(await port.sendToThread({ threadId: snap.id, text })).toEqual({
        ok: false,
        error: { code: "AdapterRejected", message: "message text must carry exactly one ⟦imperium:msg:<id>⟧ marker", beforeCreation: true, reason: "invalid_request" },
      });
    }
    expect(fake.calls.filter((c) => c.method === "threads.send")).toEqual([]);
  });
  it("send: потеря ответа → AdapterUnknownOutcome (адаптер не повторяет)", async () => {
    const calls: number[] = [];
    const { port, fake } = setup({ send: async () => { calls.push(1); throw new Error("ECONNRESET"); } });
    const snap = value(await port.spawnThread(REQUEST));
    expect(await port.sendToThread({ threadId: snap.id, text: "x ⟦imperium:msg:m1⟧" })).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
    expect(calls).toHaveLength(1);
    expect(fake.controls.sentMessages(snap.id)).toEqual([]);
  });
  it("send: таймаут → AdapterUnknownOutcome, не AdapterTimeout", async () => {
    const { port } = setup({ send: () => never() });
    expect(await port.sendToThread({ threadId: "thr_fake_1", text: "x ⟦imperium:msg:m1⟧" })).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
  });
  it("(5) stop на двойнике без подтверждения возвращает stopping, а не подтверждение", async () => {
    const { fake, port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    expect(value(await port.stopThread({ threadId: snap.id }))).toEqual({ status: "stopping" });
    expect(value(await port.getThread({ threadId: snap.id })).status).toBe("stopping");
    fake.controls.confirmStop(snap.id);
    expect(value(await port.getThread({ threadId: snap.id })).status).toBe("idle");
  });
  it("stop: неизвестный статус в ответе хоста → unknown", async () => {
    const { port } = setup({ stop: async () => ({ ok: true, progress: "in-progress", status: "hovering" as never }) });
    expect(value(await port.stopThread({ threadId: "thr_fake_1" }))).toEqual({ status: "unknown" });
  });
  it("stop и archive: таймаут → AdapterUnknownOutcome", async () => {
    const { port } = setup({ stop: () => never(), archive: () => never() });
    expect(await port.stopThread({ threadId: "t" })).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
    expect(await port.archiveThread({ threadId: "t" })).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
  });
  it("archive: {archived:true}, когда хост вернул этот тред среди архивированных", async () => {
    const { port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    expect(value(await port.archiveThread({ threadId: snap.id }))).toEqual({ archived: true });
    expect(value(await port.getThread({ threadId: snap.id })).archivedAt).toBe(0);
  });
  it("archive: хост ответил без этого треда → {archived:false}", async () => {
    const { port } = setup({ archive: async () => ({ ok: true, archivedThreadIds: [] }) });
    expect(value(await port.archiveThread({ threadId: "thr_fake_1" }))).toEqual({ archived: false });
  });
});

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe("T107 R1/D-04: после возврата ответа хостовых вызовов нет (ADR-0004 §2а.5а, проверка (11))", () => {
  it("медленный get предпроверки + короткий таймаут → определённый отказ до создания; после ожидания spawn = 0", async () => {
    const fake = createFakeBb();
    const parent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    const slowGet: ThreadsSdk["get"] = async (a) => {
      await sleep(60);
      return fake.sdk.threads.get(a);
    };
    const port = createThreadsAdapter({ threads: { ...fake.sdk.threads, get: slowGet }, defaultTimeoutMs: 20 });
    const res = await port.spawnThread({ ...REQUEST, parentThreadId: parent });
    expect(res).toEqual({ ok: false, error: { code: "AdapterTimeout", message: "host call timed out after 20 ms", beforeCreation: true } });
    expect(spawnCalls(fake)).toHaveLength(0);
    await sleep(150);
    expect(spawnCalls(fake)).toHaveLength(0);
  });
  it("отмена во время предпроверки → определённый отказ (AdapterUnavailable, beforeCreation); spawn не вызывается и позже", async () => {
    const fake = createFakeBb();
    const parent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    const slowGet: ThreadsSdk["get"] = async (a) => {
      await sleep(60);
      return fake.sdk.threads.get(a);
    };
    const port = createThreadsAdapter({ threads: { ...fake.sdk.threads, get: slowGet }, defaultTimeoutMs: 60_000 });
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 10);
    const res = await port.spawnThread({ ...REQUEST, lifecycleOwnerThreadId: parent }, { signal: ctl.signal });
    expect(res).toEqual({ ok: false, error: { code: "AdapterUnavailable", message: "host call aborted", beforeCreation: true } });
    await sleep(150);
    expect(spawnCalls(fake)).toHaveLength(0);
  });
  it("сбой get предпроверки (не 404) → AdapterUnavailable с beforeCreation=true, не UnknownOutcome", async () => {
    const fake = createFakeBb();
    const port = createThreadsAdapter({ threads: { ...fake.sdk.threads, get: async () => { throw new Error("socket hang up"); } }, defaultTimeoutMs: 50 });
    expect(await port.spawnThread({ ...REQUEST, parentThreadId: "thr_x" })).toEqual({
      ok: false,
      error: { code: "AdapterUnavailable", message: "host call failed: socket hang up", originalDetail: "socket hang up", beforeCreation: true },
    });
    expect(spawnCalls(fake)).toHaveLength(0);
  });
  it("тайм-аут spawn после успешной предпроверки по-прежнему AdapterUnknownOutcome", async () => {
    const { fake, port } = setup({}, MIN_MUTATING_REMAINING_MS + 50);
    const parent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
    fake.faults.nextSpawn("hang");
    expect(await port.spawnThread({ ...REQUEST, parentThreadId: parent })).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
    expect(spawnCalls(fake)).toHaveLength(1);
  });
});

const notFound = (id: string) => new FakeBbHttpError(404, "not_found", `thread ${id} not found`);

describe("T113 N1/N2: метаданные строки списка (ADR-0004 §2а.5а, условия 3–4)", () => {
  /** Два треда на двойнике (свой или переданный, уже заселённый); подменяется только чтение метаданных. */
  function twoThreads(meta: ThreadsSdk["getPluginMetadata"], existing?: FakeBb) {
    const fake = existing ?? createFakeBb();
    if (existing === undefined) {
      fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
      fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    }
    return { port: createThreadsAdapter({ threads: { ...fake.sdk.threads, getPluginMetadata: meta }, defaultTimeoutMs: 200 }) };
  }
  it("404 метаданных + успешный get → строка остаётся, метаданные перечитаны; model=null, failedTurn=null", async () => {
    let first = true;
    const fake = createFakeBb();
    const ida = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const idb = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    // первый вызов по треду ida — 404, повторный — успех
    const { port } = twoThreads(async (args) => {
      if (args.threadId === ida && first) {
        first = false;
        throw notFound(ida);
      }
      return fake.sdk.threads.getPluginMetadata(args);
    }, fake);
    const res = value(await port.listThreads({ projectId: "p1" }));
    expect(res.map((t) => [t.id, t.imperium, t.model, t.failedTurn])).toEqual([
      [ida, { state: "absent" }, null, null],
      [idb, { state: "absent" }, null, null],
    ]);
  });
  it("404 метаданных у обоих (метаданные и get) → строка исключена, остальные возвращаются", async () => {
    const fake = createFakeBb();
    const a = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const b = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const port = createThreadsAdapter({
      threads: {
        ...fake.sdk.threads,
        getPluginMetadata: async (args) => {
          if (args.threadId === a) throw notFound(a);
          return fake.sdk.threads.getPluginMetadata(args);
        },
        get: async (args) => {
          if (args.threadId === a) throw notFound(a);
          return fake.sdk.threads.get(args);
        },
      },
      defaultTimeoutMs: 200,
    });
    expect(value(await port.listThreads({ projectId: "p1" })).map((t) => [t.id, t.imperium])).toEqual([[b, { state: "absent" }]]);
  });
  it("устойчивый 404 метаданных при живом треде → отказ всего списка (AdapterUnavailable), строка не пропадает молча", async () => {
    const { port } = twoThreads(async (args) => { throw notFound(args.threadId); });
    expect(await port.listThreads({ projectId: "p1" })).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
  });
  it("404 «маршрута» (route_not_found) на метаданных → AdapterUnsupported, не пустой успешный список", async () => {
    const { port } = twoThreads(async () => { throw new FakeBbHttpError(404, "route_not_found", "no such route"); });
    expect(await port.listThreads({ projectId: "p1" })).toEqual({
      ok: false,
      error: {
        code: "AdapterUnsupported",
        message: "host does not support the call: 404 route_not_found",
        originalDetail: '{"status":404,"code":"route_not_found","message":"no such route"}',
      },
    });
  });
  it("(N2) сбой метаданных не 404 → отказ всего listThreads, литеральный код; invalid не создаётся", async () => {
    const { port } = twoThreads(async () => { throw new Error("socket hang up"); });
    expect(await port.listThreads({ projectId: "p1" })).toEqual({
      ok: false,
      error: { code: "AdapterUnavailable", message: "host call failed: socket hang up", originalDetail: "socket hang up" },
    });
  });
  it("сбой подтверждающего get (не 404) → отказ всего списка с классифицированным кодом", async () => {
    const fake = createFakeBb();
    const a = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const port = createThreadsAdapter({
      threads: {
        ...fake.sdk.threads,
        getPluginMetadata: async () => { throw notFound(a); },
        get: async () => { throw new Error("socket hang up"); },
      },
      defaultTimeoutMs: 200,
    });
    expect(await port.listThreads({ projectId: "p1" })).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", originalDetail: "socket hang up" } });
  });
});

describe("T113 N3: после результата хост не вызывается (условие 1)", () => {
  function counters(fake: FakeBb, slowMs: number) {
    const n = { list: 0, get: 0, meta: 0, model: 0, spawn: 0 };
    const threads: ThreadsSdk = {
      ...fake.sdk.threads,
      list: async (a) => { n.list++; await sleep(slowMs); return fake.sdk.threads.list(a); },
      get: async (a) => { n.get++; await sleep(slowMs); return fake.sdk.threads.get(a); },
      getPluginMetadata: async (a) => { n.meta++; return fake.sdk.threads.getPluginMetadata(a); },
      defaultExecutionOptions: async (a) => { n.model++; return fake.sdk.threads.defaultExecutionOptions(a); },
      spawn: async (a) => { n.spawn++; await sleep(slowMs); return fake.sdk.threads.spawn(a); },
    };
    return { n, threads };
  }
  const total = (n: Record<string, number>) => Object.values(n).reduce((x, y) => x + y, 0);

  it("listThreads: таймаут → страницы и метаданные дальше не читаются (хост игнорирует сигнал)", async () => {
    const fake = createFakeBb();
    for (let i = 0; i < 120; i++) fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const { n, threads } = counters(fake, 30);
    const port = createThreadsAdapter({ threads, defaultTimeoutMs: 40 });
    expect(await port.listThreads({ projectId: "p1" })).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
    const atReturn = { ...n };
    await sleep(300);
    expect(n).toEqual(atReturn);
    expect(n.meta).toBe(0);
  });
  it("getThread: таймаут → метаданные и модель после позднего ответа не читаются", async () => {
    const fake = createFakeBb();
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const { n, threads } = counters(fake, 60);
    const port = createThreadsAdapter({ threads, defaultTimeoutMs: 20 });
    expect(await port.getThread({ threadId: id })).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
    await sleep(200);
    expect(total(n)).toBe(1);
    expect(n.get).toBe(1);
  });
  it("spawnThread: поздний ответ spawn после UnknownOutcome не порождает getPluginMetadata/defaultExecutionOptions", async () => {
    const fake = createFakeBb();
    const { n, threads } = counters(fake, 60);
    const port = createThreadsAdapter({ threads, defaultTimeoutMs: 20 });
    expect(await port.spawnThread(REQUEST)).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
    await sleep(200);
    expect(n).toEqual({ list: 0, get: 0, meta: 0, model: 0, spawn: 1 });
  });
  it("отмена сигналом во время listThreads прекращает чтения", async () => {
    const fake = createFakeBb();
    for (let i = 0; i < 120; i++) fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const { n, threads } = counters(fake, 30);
    const port = createThreadsAdapter({ threads, defaultTimeoutMs: 60_000 });
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 40);
    expect(await port.listThreads({ projectId: "p1" }, { signal: ctl.signal })).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    const atReturn = { ...n };
    await sleep(300);
    expect(n).toEqual(atReturn);
  });
});

describe("T113 N4, M10: бюджет времени предпроверки и spawn (условие 2)", () => {
  it("литерал MIN_MUTATING_REMAINING_MS = 1000", () => {
    expect(MIN_MUTATING_REMAINING_MS).toBe(1000);
  });
  function withSlowGet(fake: FakeBb, ms: number) {
    return createThreadsAdapter({
      threads: { ...fake.sdk.threads, get: async (a) => { await sleep(ms); return fake.sdk.threads.get(a); } },
    });
  }
  it("остаток после предпроверки меньше минимума → AdapterTimeout, beforeCreation=true, spawn не вызывается", async () => {
    vi.useFakeTimers();
    try {
      const fake = createFakeBb();
      const parent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
      const port = withSlowGet(fake, 600);
      const p = port.spawnThread({ ...REQUEST, parentThreadId: parent }, { timeoutMs: 1500 });
      await vi.advanceTimersByTimeAsync(600);
      expect(await p).toMatchObject({ ok: false, error: { code: "AdapterTimeout", beforeCreation: true } });
      await vi.advanceTimersByTimeAsync(5_000);
      expect(spawnCalls(fake)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
  it("остаток не меньше минимума → spawn выполняется", async () => {
    vi.useFakeTimers();
    try {
      const fake = createFakeBb();
      const parent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
      const port = withSlowGet(fake, 500);
      const p = port.spawnThread({ ...REQUEST, parentThreadId: parent }, { timeoutMs: 1500 });
      await vi.advanceTimersByTimeAsync(500);
      expect((await p).ok).toBe(true);
      expect(spawnCalls(fake)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("M10: бюджет общий — spawn получает остаток (1300 мс), а не полный таймаут", async () => {
    vi.useFakeTimers();
    try {
      const fake = createFakeBb();
      const parent = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
      const port = withSlowGet(fake, 200);
      fake.faults.nextSpawn("hang");
      let settled = false;
      const p = port.spawnThread({ ...REQUEST, parentThreadId: parent }, { timeoutMs: 1500 }).then((r) => { settled = true; return r; });
      await vi.advanceTimersByTimeAsync(200 + 1299);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await p).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
      expect(spawnCalls(fake)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
  it("без предпроверок весь таймаут принадлежит spawn (минимум не применяется)", async () => {
    const { fake, port } = setup({}, 20);
    expect((await port.spawnThread(REQUEST)).ok).toBe(true);
    expect(spawnCalls(fake)).toHaveLength(1);
  });
});

describe("T113 N5: по одному тесту на код отказа (ADR-0004 §2а.3)", () => {
  it("AdapterUnsupported: вариант окружения provider и 501 хоста", async () => {
    const { fake, port } = setup();
    const env = { type: "provider", providerId: "x" } as unknown as SpawnThreadRequest["environment"];
    expect(await port.spawnThread({ ...REQUEST, environment: env })).toEqual({
      ok: false,
      error: { code: "AdapterUnsupported", message: "environment variant is not supported: provider", beforeCreation: true },
    });
    expect(spawnCalls(fake)).toEqual([]);
    const notImplemented = setup({ get: async () => { throw new FakeBbHttpError(501, "not_implemented", "no such method"); } });
    expect(await notImplemented.port.getThread({ threadId: "t" })).toEqual({
      ok: false,
      error: {
        code: "AdapterUnsupported",
        message: "host does not support the call: 501",
        originalDetail: '{"status":501,"code":"not_implemented","message":"no such method"}',
      },
    });
  });
  it("AdapterTimeout: таймаут чтения", async () => {
    const { port } = setup({ get: () => never() });
    expect(await port.getThread({ threadId: "t" })).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
  });
  it("AdapterRejected: четыре причины", async () => {
    const { fake, port } = setup();
    fake.faults.nextSpawn("hook-failed");
    expect(await port.spawnThread(REQUEST)).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "dispatch_hook_failed" } });
    expect(await port.spawnThread({ ...REQUEST, parentThreadId: "thr_remote" })).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "local_parent_only" } });
    expect(await port.getThread({ threadId: "thr_none" })).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "thread_not_found" } });
    const bad = setup({ spawn: async () => { throw new FakeBbHttpError(400, "invalid_request", "x"); } });
    expect(await bad.port.spawnThread(REQUEST)).toMatchObject({ ok: false, error: { code: "AdapterRejected", reason: "invalid_request" } });
  });
  it("AdapterUnavailable: отмена до вызова и сбой связи при чтении", async () => {
    const { port } = setup({ get: async () => { throw new Error("socket hang up"); } });
    expect(await port.getThread({ threadId: "t" })).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    const ctl = new AbortController();
    ctl.abort();
    expect(await port.getThread({ threadId: "t" }, { signal: ctl.signal })).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
  });
  it("AdapterUnknownOutcome: потеря ответа после вызова изменяющего метода", async () => {
    const { fake, port } = setup();
    fake.faults.nextSpawn("lose-response");
    expect(await port.spawnThread(REQUEST)).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome" } });
  });
});

describe("T107 D-03, D-01: заголовок и маркер", () => {
  it("заголовок, уже начинающийся с «🦅 », префикс не дублирует", async () => {
    const { fake, port } = setup();
    value(await port.spawnThread({ ...REQUEST, title: "🦅 already" }));
    expect((spawnCalls(fake)[0]?.args as { title: string }).title).toBe("🦅 already");
  });
  it("маркер с пустым id не считается маркером: отказ, хост не вызывается", async () => {
    const { fake, port } = setup();
    const snap = value(await port.spawnThread(REQUEST));
    expect(await port.sendToThread({ threadId: snap.id, text: "x ⟦imperium:msg:⟧" })).toMatchObject({
      ok: false, error: { code: "AdapterRejected", reason: "invalid_request", beforeCreation: true },
    });
    expect(fake.calls.filter((c) => c.method === "threads.send")).toEqual([]);
  });
});

describe("T121 S1: начатые чтения прерываются при возврате результата (ADR-0004 §2а.5а условие 1)", () => {
  it("getThread: отказ чтения метаданных → сигнал висящего defaultExecutionOptions отменён", async () => {
    const fake = createFakeBb();
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    let seen: AbortSignal | undefined;
    const port = createThreadsAdapter({
      threads: {
        ...fake.sdk.threads,
        getPluginMetadata: async () => { throw new Error("socket hang up"); },
        defaultExecutionOptions: (a) => {
          seen = a.signal;
          return never();
        },
      },
      defaultTimeoutMs: 60_000,
    });
    expect(await port.getThread({ threadId: id })).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", originalDetail: "socket hang up" } });
    expect(seen).toBeDefined();
    expect(seen?.aborted).toBe(true);
  });
  it("getThreadMetadata: отказ get → сигнал висящего getPluginMetadata отменён", async () => {
    const fake = createFakeBb();
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    let seen: AbortSignal | undefined;
    const port = createThreadsAdapter({
      threads: {
        ...fake.sdk.threads,
        get: async () => { throw new Error("socket hang up"); },
        getPluginMetadata: (a) => {
          seen = a.signal;
          return never();
        },
      },
      defaultTimeoutMs: 60_000,
    });
    expect(await port.getThreadMetadata({ threadId: id })).toMatchObject({ ok: false, error: { code: "AdapterUnavailable", originalDetail: "socket hang up" } });
    expect(seen).toBeDefined();
    expect(seen?.aborted).toBe(true);
  });
});

describe("T121 D-1: подтверждающий get не стартует после возврата результата", () => {
  it("listThreads: поздний 404 метаданных после таймаута не порождает подтверждающий get", async () => {
    const fake = createFakeBb();
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    let getCalls = 0;
    const port = createThreadsAdapter({
      threads: {
        ...fake.sdk.threads,
        getPluginMetadata: async () => { await sleep(60); throw notFound(id); },
        get: async (a) => { getCalls++; return fake.sdk.threads.get(a); },
      },
      defaultTimeoutMs: 20,
    });
    expect(await port.listThreads({ projectId: "p1" })).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
    await sleep(200);
    expect(getCalls).toBe(0);
  });
  it("listThreads: отмена сигналом до позднего 404 метаданных — подтверждающего get нет", async () => {
    const fake = createFakeBb();
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    let getCalls = 0;
    const port = createThreadsAdapter({
      threads: {
        ...fake.sdk.threads,
        getPluginMetadata: async () => { await sleep(60); throw notFound(id); },
        get: async (a) => { getCalls++; return fake.sdk.threads.get(a); },
      },
      defaultTimeoutMs: 60_000,
    });
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 10);
    expect(await port.listThreads({ projectId: "p1" }, { signal: ctl.signal })).toMatchObject({ ok: false, error: { code: "AdapterUnavailable" } });
    await sleep(200);
    expect(getCalls).toBe(0);
  });
});

describe("T121 D-3: повторное чтение метаданных успешно — строка остаётся независимо от deletedAt", () => {
  it("404 один раз, повтор успешен, get с deletedAt≠null → строка остаётся, deletedAt как есть", async () => {
    const fake = createFakeBb();
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    let first = true;
    const port = createThreadsAdapter({
      threads: {
        ...fake.sdk.threads,
        getPluginMetadata: async (a) => {
          if (first) {
            first = false;
            throw notFound(id);
          }
          return fake.sdk.threads.getPluginMetadata(a);
        },
        // удаление помечено и в строке списка, и в ответе `get`: значение в обоих одно, источник снимка тестом не фиксируется
        list: async (a) => (await fake.sdk.threads.list(a)).map((r) => ({ ...r, deletedAt: 1764547200000 })),
        get: async (a) => ({ ...(await fake.sdk.threads.get(a)), deletedAt: 1764547200000 }),
      },
      defaultTimeoutMs: 200,
    });
    const res = value(await port.listThreads({ projectId: "p1" }));
    expect(res.map((t) => [t.id, t.deletedAt, t.imperium, t.model, t.failedTurn])).toEqual([
      [id, 1764547200000, { state: "absent" }, null, null],
    ]);
  });
});

describe("P3C-02d (2): источник deletedAt снимка списка — строка списка", () => {
  it("строка списка deletedAt=null, get deletedAt≠null, перечитывание метаданных успешно → снимок deletedAt=null", async () => {
    const fake = createFakeBb();
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    let first = true;
    const port = createThreadsAdapter({
      threads: {
        ...fake.sdk.threads,
        getPluginMetadata: async (a) => {
          if (first) {
            first = false;
            throw notFound(id);
          }
          return fake.sdk.threads.getPluginMetadata(a);
        },
        get: async (a) => ({ ...(await fake.sdk.threads.get(a)), deletedAt: 1764547200000 }),
      },
      defaultTimeoutMs: 200,
    });
    const res = value(await port.listThreads({ projectId: "p1" }));
    expect(res.map((t) => [t.id, t.deletedAt])).toEqual([[id, null]]);
  });
});

describe("T121 M3: route_not_found изменяющего вызова — определённый отказ до действия", () => {
  const routeMissing = () => new FakeBbHttpError(404, "route_not_found", "no such route");
  const expected = {
    ok: false,
    error: {
      code: "AdapterUnsupported",
      message: "host does not support the call: 404 route_not_found",
      originalDetail: '{"status":404,"code":"route_not_found","message":"no such route"}',
      beforeCreation: true,
    },
  };
  it("spawn", async () => {
    const { port } = setup({ spawn: async () => { throw routeMissing(); } });
    expect(await port.spawnThread(REQUEST)).toEqual(expected);
  });
  it("send", async () => {
    let sendCalls = 0;
    const { port } = setup({ send: async () => { sendCalls++; throw routeMissing(); } });
    const snap = value(await port.spawnThread(REQUEST));
    expect(await port.sendToThread({ threadId: snap.id, text: "x ⟦imperium:msg:m1⟧" })).toEqual(expected);
    expect(sendCalls).toBe(1); // адаптер ничего не повторяет
  });
  it("stop и archive", async () => {
    const { port } = setup({ stop: async () => { throw routeMissing(); }, archive: async () => { throw routeMissing(); } });
    expect(await port.stopThread({ threadId: "t" })).toEqual(expected);
    expect(await port.archiveThread({ threadId: "t" })).toEqual(expected);
  });
  it("501 изменяющего вызова → AdapterUnsupported, beforeCreation=true (R157-01)", async () => {
    const notImplemented = () => new FakeBbHttpError(501, "not_implemented", "no such method");
    const detail = '{"status":501,"code":"not_implemented","message":"no such method"}';
    const unsupported = { ok: false, error: { code: "AdapterUnsupported", message: "host does not support the call: 501", originalDetail: detail, beforeCreation: true } };
    const { port } = setup({ spawn: async () => { throw notImplemented(); }, send: async () => { throw notImplemented(); }, stop: async () => { throw notImplemented(); }, archive: async () => { throw notImplemented(); } });
    expect(await port.spawnThread(REQUEST)).toEqual(unsupported);
    expect(await port.sendToThread({ threadId: "t", text: "x ⟦imperium:msg:m1⟧" })).toEqual(unsupported);
    expect(await port.stopThread({ threadId: "t" })).toEqual(unsupported);
    expect(await port.archiveThread({ threadId: "t" })).toEqual(unsupported);
  });
  it("чтение: beforeCreation не ставится (литерал прежнего теста)", async () => {
    const { port } = setup({ get: async () => { throw routeMissing(); } });
    expect(await port.getThread({ threadId: "t" })).toEqual({
      ok: false,
      error: { code: "AdapterUnsupported", message: "host does not support the call: 404 route_not_found", originalDetail: expected.error.originalDetail },
    });
  });
});

describe("T105 R4: источник модели снимка различим (defaultExecutionOptions, не запрос)", () => {
  it("модель снимка — из defaultExecutionOptions хоста, а не из запроса spawn", async () => {
    const fake = createFakeBb();
    const port = createThreadsAdapter({
      threads: { ...fake.sdk.threads, defaultExecutionOptions: async () => ({ model: "model-from-host", permissionMode: "auto", reasoningLevel: "high", serviceTier: "default", source: "client/turn/requested" }) },
      defaultTimeoutMs: 200,
    });
    const snap = value(await port.spawnThread(REQUEST));
    expect(snap.model).toBe("model-from-host");
    expect(spawnCalls(fake)[0]?.args).toMatchObject({ model: "claude-sonnet-5-5" });
  });
  it("defaultExecutionOptions не прочитан → model=null, снимок не ломается", async () => {
    const fake = createFakeBb();
    const id = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const port = createThreadsAdapter({
      threads: { ...fake.sdk.threads, defaultExecutionOptions: async () => { throw new Error("boom"); } },
      defaultTimeoutMs: 200,
    });
    expect(value(await port.getThread({ threadId: id })).model).toBeNull();
  });
});

// P3C-02e: вид ответа SDK. Таблица исходов карточки: создание → `AdapterUnknownOutcome`, чтение → `AdapterRejected`, причина `invalid_response`.
const BAD_REPLIES: ReadonlyArray<readonly [string, unknown]> = [
  ["null", null],
  ["undefined", undefined],
  ["строка", "x"],
  ["число", 7],
  ["объект без id", {}],
  ["пустой id", { id: "" }],
  ["id не строка", { id: 5 }],
];
const REFUSED_CREATE = { ok: false, error: { code: "AdapterUnknownOutcome", message: "host reply has an unexpected shape", reason: "invalid_response" } };
const REFUSED_READ = { ok: false, error: { code: "AdapterRejected", message: "host reply has an unexpected shape", reason: "invalid_response" } };

/** Ответ хоста вопреки типам SDK. */
const replies = (reply: unknown) => vi.fn(async () => reply as never);
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 10));

describe("P3C-02e (1), (9): ответ spawn не того вида", () => {
  it.each(BAD_REPLIES)("%s → AdapterUnknownOutcome invalid_response, spawn 1, чтений после ответа 0", async (_name, reply) => {
    const spawn = replies(reply);
    const getPluginMetadata = replies({});
    const defaults = replies({ model: "m" });
    const { port } = setup({ spawn, getPluginMetadata, defaultExecutionOptions: defaults }, 500);
    expect(await port.spawnThread(REQUEST)).toStrictEqual(REFUSED_CREATE);
    await settle();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(getPluginMetadata).toHaveBeenCalledTimes(0);
    expect(defaults).toHaveBeenCalledTimes(0);
  });
});

describe("P3C-02e (2), (9): ответ get не того вида", () => {
  it.each(BAD_REPLIES)("getThread: %s → AdapterRejected invalid_response, метаданные не читаются", async (_name, reply) => {
    const getPluginMetadata = replies({});
    const defaults = replies({ model: "m" });
    const { port } = setup({ get: replies(reply), getPluginMetadata, defaultExecutionOptions: defaults }, 500);
    expect(await port.getThread({ threadId: "t" })).toStrictEqual(REFUSED_READ);
    await settle();
    expect(getPluginMetadata).toHaveBeenCalledTimes(0);
    expect(defaults).toHaveBeenCalledTimes(0);
  });
  it.each(BAD_REPLIES)("getThreadMetadata: строка %s → AdapterRejected invalid_response", async (_name, reply) => {
    const { port } = setup({ get: replies(reply), getPluginMetadata: replies({}) }, 500);
    expect(await port.getThreadMetadata({ threadId: "t" })).toStrictEqual(REFUSED_READ);
  });
  it("предпроверка родителя: get отвечает null → отказ до создания, spawn не вызывается", async () => {
    const { fake, port } = setup({ get: replies(null) }, 5_000);
    expect(await port.spawnThread({ ...REQUEST, parentThreadId: "parent" })).toStrictEqual({
      ok: false,
      error: { ...REFUSED_READ.error, beforeCreation: true },
    });
    expect(spawnCalls(fake)).toEqual([]);
  });
});

/** Три треда плагина в настоящем двойнике: строки списка берутся у него. */
async function threeRows(): Promise<{ fake: FakeBb; rows: unknown[] }> {
  const fake = createFakeBb();
  for (let i = 0; i < 3; i++) fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
  return { fake, rows: await fake.sdk.threads.list({ limit: 50, offset: 0 }) };
}
const listPort = (fake: FakeBb, overrides: Partial<ThreadsSdk>): ThreadsPort =>
  createThreadsAdapter({ threads: { ...fake.sdk.threads, ...overrides }, defaultTimeoutMs: 500 });

describe("P3C-02e (3): список целиком или отказ целиком", () => {
  it("три строки без подмен — три снимка (прежнее поведение)", async () => {
    const { fake, rows } = await threeRows();
    expect(value(await listPort(fake, { list: replies(rows) }).listThreads({}))).toHaveLength(3);
  });
  it.each(BAD_REPLIES)("вторая строка из трёх — %s → отказ всего списка, метаданных 0", async (_name, reply) => {
    const { fake, rows } = await threeRows();
    const getPluginMetadata = replies({});
    const port = listPort(fake, { list: replies([rows[0], reply, rows[2]]), getPluginMetadata });
    expect(await port.listThreads({})).toStrictEqual(REFUSED_READ);
    expect(getPluginMetadata).toHaveBeenCalledTimes(0);
  });
  it.each([["null", null], ["undefined", undefined], ["строка", "x"], ["число", 7], ["объект", {}]])("сам ответ list — %s, не массив", async (_name, reply) => {
    const { fake } = await threeRows();
    expect(await listPort(fake, { list: replies(reply) }).listThreads({})).toStrictEqual(REFUSED_READ);
  });
  it("негодная строка на второй странице отказывает весь список", async () => {
    const { fake, rows } = await threeRows();
    const first = Array.from({ length: 50 }, (_, i) => ({ ...(rows[0] as object), id: `r${i}` }));
    const list = vi.fn(async (args?: { offset?: number }) => (args?.offset === 0 ? first : [null]) as never);
    expect(await listPort(fake, { list }).listThreads({})).toStrictEqual(REFUSED_READ);
  });
  it("подтверждающий get после 404 метаданных отвечает null → отказ, а не «тред жив»", async () => {
    const { fake, rows } = await threeRows();
    const port = listPort(fake, {
      list: replies([rows[0]]),
      getPluginMetadata: async () => { throw new FakeBbHttpError(404, "not_found", "thread is gone"); },
      get: replies(null),
    });
    expect(await port.listThreads({})).toStrictEqual(REFUSED_READ);
  });
});

const BAD_METADATA: ReadonlyArray<readonly [string, unknown]> = [["null", null], ["undefined", undefined], ["строка", "x"], ["число", 7], ["true", true], ["массив", []]];

describe("P3C-02e (2): ответ чтения метаданных не того вида", () => {
  it.each(BAD_METADATA)("%s → getThread, getThreadMetadata и listThreads отказывают", async (_name, reply) => {
    const { fake, rows } = await threeRows();
    const id = (rows[0] as { id: string }).id;
    const port = listPort(fake, { getPluginMetadata: replies(reply) });
    expect(await port.getThread({ threadId: id })).toStrictEqual(REFUSED_READ);
    expect(await port.getThreadMetadata({ threadId: id })).toStrictEqual(REFUSED_READ);
    expect(await port.listThreads({})).toStrictEqual(REFUSED_READ);
  });
  it("после создания треда: неопределённость с причиной invalid_response", async () => {
    const { port } = setup({ getPluginMetadata: replies(null) }, 500);
    expect(await port.spawnThread(REQUEST)).toStrictEqual({
      ok: false,
      error: { code: "AdapterUnknownOutcome", message: "thread was created but could not be read back", reason: "invalid_response" },
    });
  });
  it("повторное чтение метаданных отвечает null → отказ всего списка", async () => {
    const { fake, rows } = await threeRows();
    const getPluginMetadata = vi.fn<ThreadsSdk["getPluginMetadata"]>()
      .mockRejectedValueOnce(new FakeBbHttpError(404, "not_found", "thread is gone"))
      .mockResolvedValue(null as never);
    expect(await listPort(fake, { list: replies([rows[0]]), getPluginMetadata }).listThreads({})).toStrictEqual(REFUSED_READ);
  });
});

describe("P3C-02e, строка 4: строка с id, но не по снимку порта — прежний отказ", () => {
  it("после создания → «snapshot is unreadable»", async () => {
    const fake = createFakeBb();
    const port = listPort(fake, { spawn: async (args) => ({ ...(await fake.sdk.threads.spawn(args)), projectId: "" }) });
    const res = await port.spawnThread(REQUEST);
    expect(res).toMatchObject({ ok: false, error: { code: "AdapterUnknownOutcome", message: "thread was created but its snapshot is unreadable" } });
    expect(res).not.toHaveProperty("error.reason");
  });
});

describe("P3C-02e (4): сквозной прогон на стенде диспетчера", () => {
  it("spawn отвечает null: запуск `unknown`, попытка не `running`, второй тик не создаёт тред повторно", async () => {
    const h = createHarness();
    try {
      const real = h.fake.sdk.threads.spawn.bind(h.fake.sdk.threads);
      const spawn = vi.spyOn(h.fake.sdk.threads, "spawn").mockImplementation(async (args) => {
        await real(args); // тред на хосте создан, а ответ пуст
        return null as never;
      });
      expect(runSpawn(h.deps, "d1", FULL).ok).toBe(true);
      await h.dispatcher.tick();
      expect(h.one("SELECT state, last_error_code FROM remote_dispatch WHERE dispatch_id = 'd1'")).toEqual({ state: "unknown", last_error_code: "AdapterUnknownOutcome: host reply has an unexpected shape" });
      expect(h.one("SELECT execution_state FROM execution_attempt WHERE id = 'at1'")).toEqual({ execution_state: "unknown" });
      h.fake.clock.advance(600_000);
      await h.dispatcher.tick();
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(await h.fake.sdk.threads.list({ limit: 50, offset: 0 })).toHaveLength(1);
    } finally {
      h.close();
    }
  });
});

describe("spawnThread: главный тред заявки", () => {
  const CHILD = { ...REQUEST, parentThreadId: "", parentNotifications: "off", parentOptional: true } as const;
  const lastSpawn = (fake: FakeBb) => spawnCalls(fake).at(-1)?.args as { parentThreadId?: string; parentNotifications?: string };
  const withParent = async () => {
    const world = setup({}, 5_000);
    const parent = value(await world.port.spawnThread(REQUEST)).id;
    return { ...world, parent };
  };

  it("живой родитель — пуск под ним", async () => {
    const { fake, port, parent } = await withParent();
    value(await port.spawnThread({ ...CHILD, parentThreadId: parent }));
    expect(lastSpawn(fake)).toMatchObject({ parentThreadId: parent, parentNotifications: "off" });
  });

  const CLOSED = { ok: false, error: { code: "AdapterRejected", beforeCreation: true, message: expect.stringContaining("parent_closed") } };

  it.each(["нет такого", "в архиве"])("родителя %s — пуск отклонён как «главный закрыт», тред не создан", async (how) => {
    const { fake, port, parent } = await withParent();
    if (how === "в архиве") fake.controls.archiveThread(parent);
    const before = spawnCalls(fake).length;
    expect(await port.spawnThread({ ...CHILD, parentThreadId: how === "в архиве" ? parent : "thr_missing" })).toMatchObject(CLOSED);
    expect(spawnCalls(fake)).toHaveLength(before);
  });

  it("родитель удалён между проверкой и пуском — тот же отказ, а не пуск без родителя", async () => {
    const fake = createFakeBb();
    let parent = "";
    let tried = 0;
    const port = createThreadsAdapter({ threads: { ...fake.sdk.threads, spawn: async (args) => {
      if (args.parentThreadId === undefined) return fake.sdk.threads.spawn(args);
      tried += 1;
      fake.controls.deleteThread(parent);
      throw new FakeBbHttpError(404, "not_found", "parent thread not found");
    } }, defaultTimeoutMs: 1_000 });
    parent = value(await port.spawnThread(REQUEST)).id;
    expect(await port.spawnThread({ ...CHILD, parentThreadId: parent })).toMatchObject(CLOSED);
    expect(tried).toBe(1);
  });

  /** Родитель не читается первые `failures` раз. */
  const unreadable = async (failures: number) => {
    const fake = createFakeBb();
    let parent = "";
    const reads: number[] = [];
    const port = createThreadsAdapter({ threads: { ...fake.sdk.threads, get: async (args) => {
      if (args.threadId === parent) {
        reads.push(Date.now());
        if (reads.length <= failures) throw new FakeBbHttpError(500, "internal", "read failed");
      }
      return fake.sdk.threads.get(args);
    } }, defaultTimeoutMs: 1_000 });
    parent = value(await port.spawnThread(REQUEST)).id;
    return { fake, port, parent, reads };
  };

  const UNREAD = { ok: false, error: { code: "AdapterUnavailable", beforeCreation: true, message: "parent_unreadable" } };

  it("единственный сбой чтения не отвязывает карточку от главного треда", async () => {
    const { fake, port, parent, reads } = await unreadable(1);
    expect(await port.spawnThread({ ...CHILD, parentThreadId: parent })).toMatchObject(UNREAD);
    expect(spawnCalls(fake)).toHaveLength(1);
    expect(reads).toHaveLength(1);
    value(await port.spawnThread({ ...CHILD, parentThreadId: parent }));
    expect(lastSpawn(fake)).toMatchObject({ parentThreadId: parent, parentNotifications: "off" });
  });

  it("без родителя пускает лишь при третьем последовательном сбое чтения", async () => {
    const { fake, port, parent, reads } = await unreadable(3);
    const request = { ...CHILD, parentThreadId: parent };
    expect(await port.spawnThread(request)).toMatchObject(UNREAD);
    expect(await port.spawnThread(request)).toMatchObject(UNREAD);
    expect(spawnCalls(fake)).toHaveLength(1);
    const afterTwoFailures = { ...request, allowUnreadParent: true as const };
    value(await port.spawnThread(afterTwoFailures));
    expect(lastSpawn(fake)).not.toHaveProperty("parentThreadId");
    expect(lastSpawn(fake)).not.toHaveProperty("parentNotifications");
    expect(spawnCalls(fake)).toHaveLength(2);
    expect(reads).toHaveLength(3);
    value(await port.spawnThread(afterTwoFailures));
    expect(lastSpawn(fake)).toMatchObject({ parentThreadId: parent, parentNotifications: "off" });
  });
});

it("пуск подставляет подготовленную копию и сохраняет метку запуска", async () => {
  const fake = createFakeBb();
  const prepare = vi.fn(async () => ({ type: "reuse" as const, environmentId: "copy-ready" }));
  const port = createThreadsAdapter(fake.sdk, undefined, "imperium", undefined, prepare);
  value(await port.spawnThread(REQUEST));
  expect(prepare).toHaveBeenCalledOnce();
  expect(spawnCalls(fake).map(c => c.args)).toEqual([
    {
      projectId: "p1", prompt: "do it", providerId: "claude-code", model: "claude-sonnet-5-5",
      environment: { type: "reuse", environmentId: "copy-ready" }, title: "🦅 task",
      pluginMetadata: { imperium: { clusterId: "c1", dispatchId: "d1", assignmentId: "a1", attemptId: "t1", epoch: 3, fence: 1, payloadHash: "h1" } },
    },
  ]);
});

it("если подготовленная копия уже занята, сверка ищет тред и нового пуска нет", async () => {
  const fake = createFakeBb();
  const port = createThreadsAdapter(fake.sdk, undefined, "imperium", undefined, async () => "occupied");
  expect(await port.spawnThread(REQUEST)).toEqual({
    ok: false, error: { code: "AdapterUnknownOutcome", message: "prepared environment already has a thread" },
  });
  expect(spawnCalls(fake)).toEqual([]);
});

it("занятая до пуска подготовка возвращает определённый отказ до создания", async () => {
  const fake = createFakeBb();
  const port = createThreadsAdapter(fake.sdk, undefined, "imperium", undefined, async () => "busy");
  expect(await port.spawnThread(REQUEST)).toEqual({
    ok: false, error: { code: "AdapterUnavailable", message: "toolset_busy", beforeCreation: true },
  });
  expect(spawnCalls(fake)).toEqual([]);
});

it("перед SDK тред повторно проверяется после чтения очереди остановки", async () => {
  const fake = createFakeBb();
  const thread = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
  let ownedElsewhere = false;
  const port = createThreadsAdapter({ threads: {
    ...fake.sdk.threads, queue: { list: async () => {
      ownedElsewhere = true;
      return [];
    } },
  } }, undefined, "imperium");
  const check = vi.fn(() => ownedElsewhere);
  expect(await port.stopThread({ threadId: thread }, { refuseBeforeStop: check })).toEqual({ ok: true, value: { status: "unknown" } });
  expect(check).toHaveBeenCalledTimes(2);
  expect(fake.calls.filter(call => call.method === "threads.stop")).toEqual([]);
});

describe("полная сверка проекта", () => {
  it.each([[1, 1], [10, 4], [100, 4]] as const)(
    "один список из 50 тредов для %i неизвестных, не более четырёх чтений",
    async (attempts, peak) => {
      const fake = createFakeBb();
      const known = Array.from({ length: 46 }, () => fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" }));
      const count = peak;
      for (let i = 0; i < count; i++) fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
      for (let i = count; i < 4; i++) fake.controls.seedForeignThread({ projectId: "p1", originPluginId: null });
      let active = 0;
      let maximum = 0;
      const original = fake.sdk.threads.getPluginMetadata;
      const metadata = vi.fn(async (args: Parameters<typeof original>[0]) => {
        maximum = Math.max(maximum, ++active);
        await new Promise(resolve => setImmediate(resolve));
        try { return await original(args); }
        finally { active--; }
      });
      const sdk = reconciliationSdk({ threads: { ...fake.sdk.threads, getPluginMetadata: metadata,
        experimental_listPluginMetadata: async ({ threadIds }) => ({
          threads: threadIds.filter(id => known.includes(id)).map(threadId => ({ threadId, metadata: {} })),
        }),
      } });
      const batch = projectReading(sdk, { threads: createThreadsAdapter({ threads: sdk }), pluginId: "imperium" }, "p1",
        new Set(known), new Set(known), new AbortController().signal);
      const results = await Promise.all(Array.from({ length: attempts }, () => batch.threads.listThreads({ projectId: "p1", originPluginId: "imperium" })));
      expect(results).toHaveLength(attempts);
      for (const result of results) expect(result).toMatchObject({ ok: true });
      expect(await batch.projectAbsence?.()).toEqual({ ok: true, value: { canRetry: true } });
      expect(fake.calls.filter(call => call.method === "threads.list").map(call => (call.args as { offset: number }).offset)).toEqual([0, 49]);
      expect(metadata).toHaveBeenCalledTimes(peak);
      expect(maximum).toBe(peak);
    },
  );

  it("обрезанная страница с пропавшим контрольным тредом не подтверждает отсутствие", async () => {
    const fake = createFakeBb();
    const control = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const sdk = reconciliationSdk({ threads: { ...fake.sdk.threads, list: async () => [], count: async () => ({ total: 51 }) } });
    expect(await listProjectCandidates({ threads: sdk }, "imperium", "p1", new Set([control]), new Set(), new AbortController().signal))
      .toMatchObject({ ok: true, value: { canRetry: false, incomplete: true } });
  });

  it("обрезанная вторая страница не подтверждает отсутствие даже при видимом контрольном треде", async () => {
    const fake = createFakeBb();
    const ids = Array.from({ length: 51 }, () => fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" }));
    const sdk = reconciliationSdk({ threads: { ...fake.sdk.threads, list: args => (args?.offset ?? 0) >= 49 ? Promise.resolve([]) : fake.sdk.threads.list(args),
      count: async () => ({ total: 51 }) } });
    const reading = projectReading(sdk, { threads: createThreadsAdapter({ threads: sdk }), pluginId: "imperium" }, "p1",
      new Set([ids[0]!]), new Set(ids), new AbortController().signal);
    expect(await reading.projectAbsence?.()).toEqual({ ok: false, error: { code: "host_read_failed", reason: "project_list_incomplete" } });
  });

  it("сдвиг на стыке страниц при том же count требует перечитать список", async () => {
    const fake = createFakeBb();
    const ids = Array.from({ length: 52 }, () => fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" }));
    const control = ids[20]!;
    const known = new Set(ids);
    const rows = [...await fake.sdk.threads.list({ projectId: "p1", limit: 50, offset: 0 }),
      ...await fake.sdk.threads.list({ projectId: "p1", limit: 50, offset: 50 })];
    const shifted = rows.slice(1);
    let starts = 0;
    let found: string[] = [];
    const sdk = { ...fake.sdk.threads,
      list: async (args: Parameters<typeof fake.sdk.threads.list>[0]) => {
        const offset = args?.offset ?? 0;
        if (offset === 0) starts++;
        const source = starts === 1 && offset === 0 ? rows.slice(0, 51) : shifted;
        return source.slice(offset, offset + (args?.limit ?? 50));
      },
      count: async () => ({ total: 51 }),
      experimental_listPluginMetadata: async ({ threadIds }: { threadIds: string[] }) => {
        found = threadIds;
        return { threads: [] };
      },
    };
    // Переносится именно строка за стыком, которую при сдвиге пропустило бы чтение с offset=50.
    const behind = rows[50]!.id;
    known.delete(behind);
    const reading = await listProjectCandidates({ threads: sdk }, "imperium", "p1", new Set([control]), known, new AbortController().signal);
    expect(reading).toMatchObject({ ok: true, value: { incomplete: false } });
    expect(starts).toBe(2);
    expect(found).toHaveLength(51);
    expect(found).toContain(behind);
  });

  it("удалённый контроль пропускается, затем без контролей остаётся сверка по двум спискам", async () => {
    const fake = createFakeBb();
    const removed = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const live = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    fake.controls.deleteThread(removed);
    const read = (controls: string[]) => listProjectCandidates({ threads: fake.sdk.threads }, "imperium", "p1",
      new Set(controls), new Set(controls), new AbortController().signal);
    expect(await read([removed, live])).toMatchObject({ ok: true, value: { canRetry: true, incomplete: false } });
    expect(fake.calls.filter(call => call.method === "threads.get").map(call => call.args)).toMatchObject([{ threadId: live }]);
    fake.controls.deleteThread(live);
    expect(await read([removed, live])).toMatchObject({ ok: true, value: { canRetry: false, incomplete: false, fingerprint: expect.any(String) } });
  });
});

it("привязка главного треда не скрывает метаданные чужого для него пуска", async () => {
  const fake = createFakeBb();
  const main = fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
  fake.controls.setPluginMetadata(main, { imperium: METADATA });
  const result = await listProjectCandidates(fake.sdk, "imperium", "p1", new Set([main]), new Set([main]), new AbortController().signal);
  expect(result).toMatchObject({ ok: true, value: { threads: [{ id: main, imperium: { state: "dispatch", value: { dispatchId: "d1" } } }] } });
});

it.each([[190, false], [375, true]] as const)("полная сверка 2000 тредов при %i мс на запрос", async (delay, hasControl) => {
  vi.useFakeTimers();
  try {
    const fake = createFakeBb();
    const ids = Array.from({ length: 2000 }, () => fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" }));
    const wait = () => new Promise(resolve => setTimeout(resolve, delay));
    const list = vi.fn(async (args: Parameters<typeof fake.sdk.threads.list>[0]) => { await wait(); return fake.sdk.threads.list({ ...args, limit: 20 }); });
    const sdk = { ...fake.sdk.threads, list, experimental_listPluginMetadata: async ({ threadIds }: { threadIds: string[] }) => {
      await wait(); return { threads: threadIds.map(threadId => ({ threadId, metadata: {} })) };
    } };
    const controls = new Set(hasControl ? [ids[0]!] : []);
    const read = () => listProjectCandidates({ threads: sdk, defaultTimeoutMs: 20_000 }, "imperium", "p1", controls, new Set(), new AbortController().signal);
    const checked = (async () => {
      const first = await read();
      if (!first.ok || first.value.canRetry) return first;
      const second = await read();
      expect(second.ok && second.value.fingerprint).toBe(first.value.fingerprint);
      return second;
    })();
    await vi.advanceTimersByTimeAsync(180_000);
    expect(await checked).toMatchObject({ ok: true, value: { canRetry: hasControl, incomplete: false } });
    expect(list.mock.calls.filter(([args]) => args?.offset === 0)).toHaveLength(hasControl ? 1 : 2);
  } finally { vi.useRealTimers(); }
});

it("общий срок прохода в 180 секунд прерывает дальнейшие страницы", async () => {
  vi.useFakeTimers();
  try {
    const fake = createFakeBb();
    for (let i = 0; i < 2000; i++) fake.controls.seedForeignThread({ projectId: "p1", originPluginId: "imperium" });
    const list = vi.fn(async (args: Parameters<typeof fake.sdk.threads.list>[0]) => {
      await new Promise(resolve => setTimeout(resolve, 10_000));
      return fake.sdk.threads.list(args);
    });
    const reading = listProjectCandidates({ threads: { ...fake.sdk.threads, list } }, "imperium", "p1", new Set(), new Set(), new AbortController().signal);
    await vi.advanceTimersByTimeAsync(180_000);
    expect(await reading).toMatchObject({ ok: false, error: { code: "AdapterTimeout" } });
    expect(list).toHaveBeenCalledTimes(18);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(list).toHaveBeenCalledTimes(18);
  } finally { vi.useRealTimers(); }
});
