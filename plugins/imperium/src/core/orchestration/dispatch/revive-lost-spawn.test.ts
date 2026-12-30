// P3D-03g: попытка, ставшая `unknown` из-за потерянного ответа пуска, снова `dispatching`, когда тред привязан. Прочие причины
// `unknown` и запреты (остановка, закрытая задача, устаревшее назначение или fence, конечное состояние, модель, второй тред) держат.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness, FULL, META, type Harness, type HarnessOptions } from "../../../../tests/support/dispatch-harness.ts";
import type { ThreadStatus } from "../../ports/threads.ts";
import { adapterError } from "../../ports/errors.ts";
import { appendEvent } from "../../storage/journal.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { requestStop } from "../stop/request-stop.ts";
import { reconcileSend } from "./message-correlation.ts";
import { guardDuplicates } from "./duplicate-guard.ts";
import { reconcile } from "./reconcile.ts";
import { bindObservedThread, readDispatch, restoreDuplicateQuestion } from "./registry.ts";
import { createSpawnOutcomeHandler, runSpawn } from "./spawn-flow.ts";

let h: Harness;
afterEach(() => h.close());

const attempt = () => h.one<{ execution_state: string }>("SELECT execution_state FROM execution_attempt WHERE id='at1'")!.execution_state;
const record = () => h.one<{ state: string }>("SELECT state FROM remote_dispatch WHERE dispatch_id='d1'")!.state;
const journal = () => h.one<{ n: number }>("SELECT count(*) AS n FROM event")!.n;
const write = (sql: string, params: (string | number | null)[] = []) => void h.st.port.run(sql, params);
const forceUnknown = () => write("UPDATE execution_attempt SET execution_state='unknown' WHERE id='at1'");
const pass = () => reconcile(h.deps, "d1");

/** Ответ на пуск потерян, тред на хосте создан. */
async function lost(options: HarnessOptions = {}) {
  h = createHarness(options);
  const threadId = await h.loseResponse();
  expect([record(), attempt()]).toEqual(["unknown", "unknown"]);
  return threadId;
}

const askStop = () => h.uow.run((tx) => void requestStop(tx, h.deps, "at1", { kind: "command", subjectKind: "user", subjectId: "owner", commandId: "c1" }));
const note = (action: string, thread?: string) => h.uow.run((tx) => {
  appendEvent(tx, { id: `seed-${action}`, originNodeId: "n1", sourceTs: 1, receivedTs: 1, confidence: "observed", actor: { kind: "system", id: "test" }, action, correlationId: "cr1",
    entityRefs: thread === undefined ? [{ type: "remote_dispatch", id: "d1", rev: 1 }] : [{ type: "thread", id: `n1:${thread}`, rev: 0 }], result: "seeded", payload: {} });
});
const response = (threadId: string, value: unknown = META) => ({ id: threadId, model: "claude-sonnet-5-5", imperium: { state: "dispatch", value } });
async function lateResponse(threadId: string, value?: unknown) {
  const row = h.one<{ payload_json: string }>("SELECT payload_json FROM outbox WHERE kind='thread.spawn'")!;
  await createSpawnOutcomeHandler(h.deps)({ kind: "thread.spawn", payload: JSON.parse(row.payload_json), attempts: 1 } as never, { status: "done", value: response(threadId, value) });
}

describe("все пути привязки возвращают попытку в работу", () => {
  it("сверка: dispatching один раз, дальше ни события, ни ревизии", async () => {
    await lost();
    expect(await pass()).toMatchObject({ value: { result: "bound" } });
    expect(attempt()).toBe("dispatching");
    const seen = () => [journal(), h.one("SELECT rev FROM execution_attempt"), h.one("SELECT rev,availability,block_reason FROM task")];
    const first = seen();
    await pass();
    await pass();
    expect([attempt(), seen()]).toEqual(["dispatching", first]);
  });

  it("событие thread.created", async () => {
    const threadId = await lost();
    expect(bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId, threadProjectId: "p1", threadMetadata: { state: "dispatch", value: META }, source: "event" })).toMatchObject({ value: { outcome: "bound" } });
    expect(attempt()).toBe("dispatching");
  });

  it("поздний ответ хоста", async () => {
    await lost();
    await lateResponse("thr_late");
    expect([record(), attempt()]).toEqual(["bound", "dispatching"]);
  });

  it("повтор после absent_confirmed, ответ повтора потерян", async () => {
    h = createHarness();
    await h.hang();
    expect(await pass()).toMatchObject({ value: { result: "waiting" } });
    h.fake.clock.advance(30_000);
    expect(await pass()).toMatchObject({ value: { result: "retry_scheduled" } });
    h.fake.faults.nextSpawn("lose-response");
    await h.dispatcher.tick();
    expect([record(), attempt()]).toEqual(["unknown", "unknown"]);
    expect(await pass()).toMatchObject({ value: { result: "bound" } });
    expect(attempt()).toBe("dispatching");
  });

  it.each([["намерение закрыто", "done"], ["рестарт до закрытия намерения", "unknown"]] as const)("прежняя база: привязка есть, попытка unknown, %s — сверка исправляет без событий", async (_name, intent) => {
    await lost();
    await pass();
    forceUnknown();
    write("UPDATE outbox SET state=? WHERE kind='thread.spawn'", [intent]);
    const before = journal();
    await pass();
    expect([attempt(), h.one("SELECT state FROM outbox WHERE kind='thread.spawn'"), journal()]).toEqual(["dispatching", { state: "done" }, before]);
  });

  it("прежняя база, чтение треда не удалось: попытка ждёт", async () => {
    await lost();
    await pass();
    forceUnknown();
    vi.spyOn(h.threads, "getThread").mockResolvedValue({ ok: false, error: { code: "host_unavailable" } } as never);
    await pass();
    expect(attempt()).toBe("unknown");
  });
});

describe("запреты: тред привязан, попытка не оживает", () => {
  it.each<[string, () => unknown, string]>([
    ["требование остановки", askStop, "unknown"],
    ["задача отменена", () => write("UPDATE task SET phase='cancelled'"), "unknown"],
    ["задача в архиве", () => write("UPDATE task SET phase='archived'"), "unknown"],
    ["попытка не текущая", () => write("UPDATE task SET current_attempt_id='at2'"), "unknown"],
    ["назначение не текущее", () => write("UPDATE task SET current_assignment_id='as2'"), "unknown"],
    ["назначение отозвано", () => write("UPDATE assignment SET state='withdrawn'"), "unknown"],
    ["fence попытки вырос", () => write("UPDATE execution_attempt SET fence_attempt=2"), "unknown"],
    ["эпоха назначения выросла", () => write("UPDATE assignment SET epoch=4"), "unknown"],
    ["попытка в конечном состоянии", () => write("UPDATE execution_attempt SET execution_state='failed_infra'"), "failed_infra"],
    ["модель треда не та", () => {
      const real = h.threads.getThread.bind(h.threads);
      vi.spyOn(h.threads, "getThread").mockImplementation(async (...args) => {
        const got = await real(...args);
        return got.ok ? { ok: true, value: { ...got.value, model: "claude-opus-5-5" } } : got;
      });
    }, "stopped"],
    ["расхождение узла в журнале", () => note("attempt.host_mismatch"), "unknown"],
    ["расхождение модели в журнале", () => note("dispatch.model_mismatch"), "unknown"],
    ["вопрос о пропавшем треде", () => write("INSERT INTO question (id,campaign_id,addressee,text,status,created_at,updated_at,created_by) VALUES ('question:attempt.thread_gone:at1','cm1','owner','x','superseded',1,1,'test')"), "unknown"],
    ["вопрос о дубликате", () => h.uow.run((tx) => restoreDuplicateQuestion(tx, h.deps, readDispatch(tx, "d1")!, ["n1:other"])), "unknown"],
  ])("%s", async (_name, spoil, expected) => {
    await lost();
    spoil();
    await pass();
    await pass();
    expect(attempt()).toBe(expected);
  });

  it("второй тред того же запуска: привязан ранний, конфликт, попытка unknown", async () => {
    await lost();
    expect((await h.threads.spawnThread(FULL)).ok).toBe(true);
    expect(await pass()).toMatchObject({ value: { result: "bound" } });
    expect(attempt()).toBe("unknown");
    await pass();
    expect(attempt()).toBe("unknown");
  });

  it("дубль после повтора: страж спрашивает владельца, попытка unknown", async () => {
    h = createHarness();
    await h.hang();
    await pass();
    h.fake.clock.advance(30_000);
    await pass();
    h.fake.faults.nextSpawn("lose-response");
    await h.dispatcher.tick();
    expect((await h.threads.spawnThread(FULL)).ok).toBe(true);
    await pass();
    expect(attempt()).toBe("unknown");
    await guardDuplicates(h.deps, "d1");
    await pass();
    expect(attempt()).toBe("unknown");
  });

  it("поздний ответ с поддельными метаданными: привязан, но не оживает", async () => {
    const threadId = await lost();
    await lateResponse(threadId, { ...META, payloadHash: "evil" });
    expect([record(), attempt()]).toEqual(["bound", "unknown"]);
    await pass();
    expect(attempt()).toBe("unknown");
  });

  it("чужой тред не привязывается и попытку не трогает", async () => {
    await lost();
    expect(bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: "thr_alien", threadProjectId: "p1", threadMetadata: { state: "dispatch", value: { ...META, payloadHash: "evil" } }, source: "event" })).toMatchObject({ value: { outcome: "thread_not_owned" } });
    expect([record(), attempt()]).toEqual(["unknown", "unknown"]);
  });
});

describe("unknown по другой причине не оживает", () => {
  it("обычный пуск без потерянного ответа", async () => {
    h = createHarness();
    expect(runSpawn(h.deps, "d1", FULL).ok).toBe(true);
    await h.dispatcher.tick();
    expect(record()).toBe("bound");
    forceUnknown();
    await pass();
    expect(attempt()).toBe("unknown");
  });

  it("неясная отправка в тред после восстановления", async () => {
    const threadId = await lost({ sideEffecting: true });
    await pass();
    expect(attempt()).toBe("dispatching");
    write("INSERT INTO outbox (id,kind,effect_class,payload_json,dedupe_key,state,attempts,next_at,created_at,updated_at,created_by) VALUES ('A','thread.send','mutating',?,'A','unknown',1,0,1,1,'test')", [JSON.stringify({ threadId })]);
    await reconcileSend(h.deps, "A");
    h.fake.clock.advance(30_000);
    expect(await reconcileSend(h.deps, "A")).toMatchObject({ value: { result: "reconciliation_required" } });
    expect(attempt()).toBe("unknown");
    await pass();
    expect(attempt()).toBe("unknown");
  });

  it("тред найден не на записанном узле, потом запись host исправлена", async () => {
    await lost({ hostId: "host-other" });
    expect(await pass()).toMatchObject({ value: { result: "host_mismatch" } });
    write("UPDATE execution_attempt SET host_id=NULL");
    expect(await pass()).toMatchObject({ value: { result: "bound" } });
    await pass();
    expect(attempt()).toBe("unknown");
  });
});

// Ревью T1496: модель и второй тред не должны открывать права ни на один проход.
describe("увиденная чужая модель не оживляет", () => {
  const model = (value: string | null) => {
    const real = h.threads.getThread.bind(h.threads);
    return vi.spyOn(h.threads, "getThread").mockImplementation(async (...args) => {
      const got = await real(...args);
      return got.ok ? { ok: true, value: { ...got.value, model: value } } : got;
    });
  };
  /** Первый вызов подтверждённо не создал тред, ответ повтора потерян. */
  async function lostRetry() {
    h = createHarness();
    await h.hang();
    await pass();
    h.fake.clock.advance(30_000);
    expect(await pass()).toMatchObject({ value: { result: "retry_scheduled" } });
    h.fake.faults.nextSpawn("lose-response");
    await h.dispatcher.tick();
    expect([record(), attempt()]).toEqual(["unknown", "unknown"]);
  }

  it("D992: расхождение модели записано при первой сверке после потери ответа повтора", async () => {
    await lostRetry();
    const read = model("claude-opus-5-5");
    await pass();
    expect([record(), attempt()]).toEqual(["bound", "stopped"]);
    expect(h.sql("SELECT result FROM event WHERE action='dispatch.model_mismatch'")).toEqual([{ result: "ModelMismatch" }]);
    read.mockRestore();
    model(null);
    await pass();
    expect(attempt()).toBe("stopped");
  });

  it("D992: при живом конкуренте наблюдение модели записано один раз без остановки", async () => {
    await lostRetry();
    h.fake.clock.advance(1_000);
    expect((await h.threads.spawnThread(FULL)).ok).toBe(true);
    model("claude-opus-5-5");
    await pass();
    await pass();
    const seen = h.sql<{ payload_json: string }>("SELECT payload_json FROM event WHERE action='dispatch.model_unverified'");
    expect(seen.map(({ payload_json }) => JSON.parse(payload_json).observed)).toEqual(["claude-opus-5-5"]);
    expect(attempt()).toBe("unknown");
    expect(h.sql("SELECT id FROM outbox WHERE kind='thread.stop'")).toEqual([]);
  });

  it("после повтора хост модель не отдал вовсе — прежнее правило, попытка в работе", async () => {
    await lostRetry();
    model(null);
    await pass();
    expect([record(), attempt()]).toEqual(["bound", "dispatching"]);
  });

  it("привязанный тред при чтении оказался другой модели", async () => {
    await lost();
    await pass();
    forceUnknown();
    model("claude-opus-5-5");
    await pass();
    expect(attempt()).toBe("unknown");
  });
});

describe("увиденный дубль переживает сбой стража", () => {
  /** Первое чтение списка в проходе удаётся (сверка), дальше хост не отвечает (страж). */
  const guardBlind = () => {
    const real = h.threads.listThreads.bind(h.threads);
    let calls = 0;
    return vi.spyOn(h.threads, "listThreads").mockImplementation(async (...args) =>
      (calls += 1) === 1 ? real(...args) : ({ ok: false, error: { code: "host_unavailable" } } as never));
  };

  it.each([["после повтора", true], ["без повтора", false]] as const)("%s: второй тред увиден, вопроса ещё нет — попытка unknown и после рестарта", async (_name, retried) => {
    h = createHarness();
    if (retried) {
      await h.hang();
      await pass();
      h.fake.clock.advance(30_000);
      await pass();
      h.fake.faults.nextSpawn("lose-response");
      await h.dispatcher.tick();
    } else await h.loseResponse();
    expect((await h.threads.spawnThread(FULL)).ok).toBe(true);
    const blind = guardBlind();
    await pass();
    expect([record(), attempt()]).toEqual(["bound", "unknown"]);
    blind.mockRestore();
    // Новые зависимости над той же базой: следующий проход помнит увиденное из журнала.
    const after = { ...h.deps, uow: createUnitOfWork(h.st.port, () => null) };
    await reconcile(after, "d1");
    await reconcile(after, "d1");
    expect(attempt()).toBe("unknown");
    expect(h.sql("SELECT result FROM event WHERE action='dispatch.rivals_seen'")).toEqual([{ result: "multiple_threads" }]);
  });
});

// Ревью T1496-r1 (D992): увиденный дубль держит попытку только вместе с открытым вопросом владельцу.
describe("увиденный дубль: тупика без вопроса нет", () => {
  const open = () => h.sql<{ id: string }>("SELECT id FROM question WHERE status='open' ORDER BY id").map((q) => q.id);
  const seen = () => h.one<{ n: number }>("SELECT count(*) AS n FROM event WHERE action='dispatch.rivals_seen'")!.n;
  /** Инвариант: попытка с увиденным дублем `unknown` только при открытом вопросе. */
  const noDeadEnd = () => expect(seen() > 0 && attempt() === "unknown" && open().length === 0).toBe(false);
  const closeByOwner = () => write("UPDATE question SET status='answered' WHERE status='open'");

  /** Ответ потерян (с повтором или без), на хосте два своих треда; `early` — тред, созданный первым. */
  async function twoThreads(retried: boolean) {
    h = createHarness();
    let early: string;
    if (retried) {
      await h.hang();
      await pass();
      h.fake.clock.advance(30_000);
      await pass();
      h.fake.faults.nextSpawn("lose-response");
      await h.dispatcher.tick();
      const listed = await h.threads.listThreads({ originPluginId: "imperium", includeHidden: true });
      early = listed.ok ? listed.value[0]!.id : "";
    } else early = await h.loseResponse();
    h.fake.clock.advance(1_000);
    const second = await h.threads.spawnThread(FULL);
    if (!second.ok) throw new Error("spawn");
    return { early, late: second.value.id };
  }
  /** `getThread` раннего треда отвечает чужими метаданными: сверка его отвергает и привязывает второй. */
  const rejectEarly = (early: string) => {
    const real = h.threads.getThread.bind(h.threads);
    return vi.spyOn(h.threads, "getThread").mockImplementation(async (request, ...rest) => {
      const got = await real(request, ...rest);
      return got.ok && request.threadId === early ? { ok: true, value: { ...got.value, imperium: { state: "dispatch", value: { ...META, payloadHash: "evil" } } } } : got;
    });
  };
  const questionOf = (retried: boolean) => (retried ? "question:duplicate_thread_needs_owner:d1" : "question:binding_conflict:d1");
  /** Проход драйвера по привязанной записи: сверка, затем страж. */
  const cycle = async () => {
    await pass();
    await guardDuplicates(h.deps, "d1");
  };
  const status = (retried: boolean) => h.one<{ status: string }>("SELECT status FROM question WHERE id=?", [questionOf(retried)])?.status;
  /** Как хост показывает тред `id` в списке и по id: `edit` вернул `undefined` — треда в удачном чтении нет. */
  const listed = (id: string, edit: (s: Record<string, unknown>) => Record<string, unknown> | undefined) => {
    const real = h.threads.listThreads.bind(h.threads);
    return vi.spyOn(h.threads, "listThreads").mockImplementation(async (...args) => {
      const got = await real(...args);
      return got.ok ? { ok: true, value: got.value.flatMap((t) => (t.id === id ? [edit(t as never) ?? []].flat() : [t])) as never } : got;
    });
  };
  const forged = (t: Record<string, unknown>) => ({ ...t, imperium: { state: "dispatch", value: { ...META, payloadHash: "evil" } } });
  const stops = (id: string) => h.sql("SELECT id FROM outbox WHERE kind='thread.stop' AND json_extract(payload_json,'$.threadId')=?", [id]).length;

  it.each([["без повтора", false], ["после повтора", true]] as const)("%s, ранний тред отвергнут getThread: вопрос есть сразу и держит", async (_name, retried) => {
    const { early, late } = await twoThreads(retried);
    rejectEarly(early);
    await cycle();
    expect([attempt(), h.one("SELECT thread_id FROM remote_dispatch"), seen(), open()]).toEqual(["unknown", { thread_id: late }, 1, [questionOf(retried)]]);
    await cycle();
    expect([attempt(), open()]).toEqual(["unknown", [questionOf(retried)]]);
  });

  it("без повтора, второй тред удалён: чтение это подтверждает, вопрос снимается, попытка в работе", async () => {
    const { early, late } = await twoThreads(false);
    const reject = rejectEarly(early);
    await pass();
    reject.mockRestore();
    expect(h.one("SELECT thread_id FROM remote_dispatch")).toEqual({ thread_id: late });
    h.fake.controls.deleteThread(early);
    await guardDuplicates(h.deps, "d1");
    expect(open()).toEqual([]);
    await pass();
    expect(attempt()).toBe("dispatching");
  });

  it("метаданные живого второго треда подменены: вопрос открыт, попытка unknown", async () => {
    const { late } = await twoThreads(false);
    await cycle();
    listed(late, forged);
    await cycle();
    await cycle();
    expect([attempt(), status(false)]).toEqual(["unknown", "open"]);
  });

  it("подделка, никогда не бывшая своей, вторым тредом не считается", async () => {
    await lost();
    const alien = await h.threads.spawnThread({ ...FULL, metadata: { ...META, payloadHash: "evil" } });
    expect(alien.ok).toBe(true);
    await cycle();
    await cycle();
    expect([attempt(), open()]).toEqual(["dispatching", []]);
  });

  it("второй тред пропал из удачного чтения и вернулся: вопрос снят, затем открыт снова", async () => {
    const { late } = await twoThreads(false);
    await cycle();
    const hidden = listed(late, () => undefined);
    await cycle();
    expect(status(false)).toBe("superseded");
    await cycle();
    expect(attempt()).toBe("dispatching");
    hidden.mockRestore();
    await cycle();
    expect([status(false), attempt()]).toEqual(["open", "dispatching"]);
  });

  it.each([["без повтора", false], ["после повтора", true]] as const)("%s, вопрос закрыт владельцем при живом втором: не оживает, вопрос открывается снова, событий не прибывает", async (_name, retried) => {
    const { early, late } = await twoThreads(retried);
    await cycle();
    closeByOwner();
    await pass();
    expect(attempt()).toBe("unknown");
    await cycle();
    expect([attempt(), status(retried)]).toEqual(["unknown", "open"]);
    const events = journal();
    await cycle();
    await cycle();
    expect([journal(), attempt()]).toEqual([events, "unknown"]);
    // После повтора второй тред автомат не останавливает.
    const bound = h.one<{ thread_id: string }>("SELECT thread_id FROM remote_dispatch")!.thread_id;
    if (retried) expect(stops(bound === early ? late : early)).toBe(0);
  });

  it("D1074 (2): закрытая задача с живым дублем не добавляет событий на повторной сверке", async () => {
    await twoThreads(true);
    await cycle();
    write("UPDATE task SET phase='cancelled'");
    await cycle();
    await cycle();
    expect(h.sql("SELECT result FROM event WHERE action='dispatch.late_response' AND result='task_closed'")).toEqual([]);
  });

  it("D1074 (3): архив дубля после отказа остановки не снимает вопрос", async () => {
    const { late } = await twoThreads(false);
    await cycle();
    expect([attempt(), status(false), stops(late)]).toEqual(["unknown", "open", 1]);
    h.fake.controls.archiveThread(late);
    write("UPDATE outbox SET state='failed' WHERE kind='thread.stop'");
    await cycle();
    await cycle();
    expect([attempt(), status(false)]).toEqual(["unknown", "open"]);
  });

  it("после тайм-аута остановки архив дубля не снимает вопрос, пока остановка ждёт повтора", async () => {
    const { late } = await twoThreads(false);
    h.fake.controls.activateThread(late);
    await cycle();
    const retryStop = h.threads.stopThread.bind(h.threads);
    const stop = vi.spyOn(h.threads, "stopThread").mockResolvedValueOnce({ ok: false, error: adapterError("AdapterTimeout", "Остановка не ответила") });
    expect(await h.dispatcher.tick()).toMatchObject({ retried: 1, done: 1 });
    expect(h.one("SELECT state, attempts FROM outbox WHERE kind='thread.stop'")).toEqual({ state: "pending", attempts: 1 });
    expect(h.one("SELECT state FROM outbox WHERE kind='thread.archive'")).toEqual({ state: "done" });

    await cycle();
    await cycle();
    expect([attempt(), status(false)]).toEqual(["unknown", "open"]);

    let finish = (): void => undefined;
    const wait = new Promise<void>((resolve) => { finish = resolve; });
    stop.mockImplementationOnce(async (...args) => {
      await wait;
      return retryStop(...args);
    });
    h.fake.clock.advance(60_000);
    const retry = h.dispatcher.tick();
    try {
      expect(h.one("SELECT state, attempts FROM outbox WHERE kind='thread.stop'")).toEqual({ state: "inflight", attempts: 2 });
      await cycle();
      expect([attempt(), status(false)]).toEqual(["unknown", "open"]);
    } finally {
      finish();
      await retry;
    }
    expect(await retry).toMatchObject({ done: 1 });
    await cycle();
    expect([attempt(), status(false)]).toEqual(["unknown", "open"]);
    h.fake.controls.confirmStop(late);
    await cycle();
    await cycle();
    expect([attempt(), status(false)]).toEqual(["dispatching", "superseded"]);
  });

  it("ручная остановка архивного дубля и ответ владельца завершают сверку после отказа остановки", async () => {
    const { late } = await twoThreads(false);
    h.fake.controls.activateThread(late);
    await cycle();
    vi.spyOn(h.threads, "stopThread").mockResolvedValueOnce({ ok: false, error: adapterError("AdapterRejected", "Остановка отказала") });
    expect(await h.dispatcher.tick()).toMatchObject({ failed: 1, done: 1 });

    closeByOwner();
    await cycle();
    expect([attempt(), status(false)]).toEqual(["unknown", "open"]);

    h.fake.controls.confirmStop(late);
    await cycle();
    expect([attempt(), status(false)]).toEqual(["unknown", "open"]);

    closeByOwner();
    await cycle();
    await cycle();
    expect([attempt(), status(false)]).toEqual(["dispatching", "answered"]);
  });

  const HELD = ["unknown", "open"] as const;
  const RESUMED = ["dispatching", "superseded"] as const;
  const ANSWERED = ["dispatching", "answered"] as const;
  const stopStates = [
    ["без записи", null, 0, false],
    ["pending/0", "pending", 0, false],
    ["pending/1", "pending", 1, false],
    ["inflight/1", "inflight", 1, false],
    ["inflight/2", "inflight", 2, false],
    ["done/1", "done", 1, false],
    ["done/2", "done", 2, false],
    ["failed без ответа", "failed", 1, false],
    ["failed с ответом", "failed", 1, true],
    ["unknown", "unknown", 1, false],
    ["cancelled", "cancelled", 1, false],
  ] as const;
  // Строки — наблюдаемое состояние архивного дубля. Столбцы идут в порядке stopStates.
  const archivedOutcomes = {
    active:   [HELD,    HELD,    HELD, HELD, HELD, HELD,    HELD,    HELD, HELD,     HELD, HELD],
    error:    [RESUMED, RESUMED, HELD, HELD, HELD, RESUMED, RESUMED, HELD, ANSWERED, HELD, RESUMED],
    idle:     [RESUMED, RESUMED, HELD, HELD, HELD, RESUMED, RESUMED, HELD, ANSWERED, HELD, RESUMED],
    pending:  [HELD,    HELD,    HELD, HELD, HELD, HELD,    HELD,    HELD, HELD,     HELD, HELD],
    starting: [HELD,    HELD,    HELD, HELD, HELD, HELD,    HELD,    HELD, HELD,     HELD, HELD],
    stopping: [HELD,    HELD,    HELD, HELD, HELD, HELD,    HELD,    HELD, HELD,     HELD, HELD],
    unknown:  [HELD,    HELD,    HELD, HELD, HELD, HELD,    HELD,    HELD, HELD,     HELD, HELD],
  } as const satisfies Record<ThreadStatus,
    readonly (typeof HELD | typeof RESUMED | typeof ANSWERED)[] & { readonly length: typeof stopStates.length }
  >;

  it.each(Object.entries(archivedOutcomes).flatMap(([thread, outcomes]) =>
    stopStates.map(([stop, state, attempts, answered], i) => ({ thread, stop, state, attempts, answered, expected: outcomes[i] })),
  ))("матрица архива: $thread × $stop → $expected", async ({ thread, state, attempts, answered, expected }) => {
    h = createHarness();
    const spawn = h.threads.spawnThread.bind(h.threads);
    vi.spyOn(h.threads, "spawnThread").mockImplementationOnce(async (...args) => {
      expect((await spawn(...args)).ok).toBe(true);
      return { ok: false, error: adapterError("AdapterUnknownOutcome", "Ответ на пуск потерян") };
    });
    expect(runSpawn(h.deps, "d1", FULL).ok).toBe(true);
    expect(await h.dispatcher.tick()).toMatchObject({ unknown: 1 });
    h.fake.clock.advance(1_000);
    const second = await h.threads.spawnThread(FULL);
    if (!second.ok) throw new Error("Не создан второй тред");
    const late = second.value.id;
    await cycle();
    expect([attempt(), status(false), stops(late)]).toEqual(["unknown", "open", 1]);

    h.fake.controls.archiveThread(late);
    listed(late, (snapshot) => ({ ...snapshot, status: thread }));
    if (state === null) write("DELETE FROM outbox WHERE kind='thread.stop'");
    else write("UPDATE outbox SET state=?, attempts=? WHERE kind='thread.stop'", [state, attempts]);
    if (answered) closeByOwner();
    await cycle();
    await cycle();
    expect([attempt(), status(false)]).toEqual(expected);
  });

  it("второй тред в архиве держит вопрос до конца хода", async () => {
    const { late } = await twoThreads(false);
    await cycle();
    expect([attempt(), status(false)]).toEqual(["unknown", "open"]);
    h.fake.controls.archiveThread(late);
    await cycle();
    expect([attempt(), status(false)]).toEqual(["unknown", "open"]);
    h.fake.controls.confirmStop(late);
    await cycle();
    expect(status(false)).toBe("superseded");
    await cycle();
    expect([attempt(), open()]).toEqual(["dispatching", []]);
  });

  it("второй тред в архиве, рядом подделка, никогда не бывшая своей: не держит", async () => {
    const { late } = await twoThreads(false);
    await cycle();
    expect((await h.threads.spawnThread({ ...FULL, metadata: { ...META, payloadHash: "evil" } })).ok).toBe(true);
    h.fake.controls.archiveThread(late);
    h.fake.controls.confirmStop(late);
    await cycle();
    await cycle();
    expect([attempt(), open()]).toEqual(["dispatching", []]);
  });

  it("второй тред отдан чтением как удалённый: не живой", async () => {
    const { late } = await twoThreads(false);
    await cycle();
    listed(late, (t) => ({ ...t, deletedAt: 1 }));
    await cycle();
    await cycle();
    expect([attempt(), open()]).toEqual(["dispatching", []]);
  });

  it("после повтора второй тред в архиве: вопрос о дубле чтением не снимается, после закрытия владельцем — в работе", async () => {
    const { early, late } = await twoThreads(true);
    await cycle();
    const bound = h.one<{ thread_id: string }>("SELECT thread_id FROM remote_dispatch")!.thread_id;
    const duplicate = bound === early ? late : early;
    h.fake.controls.archiveThread(duplicate);
    h.fake.controls.confirmStop(duplicate);
    await cycle();
    await cycle();
    expect([attempt(), status(true)]).toEqual(["unknown", "open"]);
    closeByOwner();
    await cycle();
    await cycle();
    expect([attempt(), open()]).toEqual(["dispatching", []]);
  });

  it("чтение списка не удалось: вопрос остаётся", async () => {
    const { early } = await twoThreads(false);
    rejectEarly(early);
    await pass();
    h.fake.controls.deleteThread(early);
    vi.spyOn(h.threads, "listThreads").mockResolvedValue({ ok: false, error: { code: "host_unavailable" } } as never);
    await guardDuplicates(h.deps, "d1");
    expect([attempt(), open()]).toEqual(["unknown", ["question:binding_conflict:d1"]]);
  });

  it.each([["без повтора", false, false], ["без повтора, ранний отвергнут", false, true], ["после повтора", true, false], ["после повтора, ранний отвергнут", true, true]] as const)(
    "%s: отказ любой записи прохода не оставляет unknown без вопроса", async (_name, retried, rejected) => {
      let failures = 0;
      for (let nth = 1; ; nth += 1) {
        const { early } = await twoThreads(retried);
        if (rejected) rejectEarly(early);
        const real = h.st.port.run.bind(h.st.port);
        let writes = 0;
        const broken = vi.spyOn(h.st.port, "run").mockImplementation((sql, params) => {
          if (/^\s*(INSERT|UPDATE|DELETE)/i.test(sql) && (writes += 1) === nth) throw new Error("запись не удалась");
          return real(sql, params);
        });
        await pass().catch(() => undefined);
        broken.mockRestore();
        noDeadEnd();
        const after = { ...h.deps, uow: createUnitOfWork(h.st.port, () => null) };
        for (let i = 0; i < 2; i += 1) {
          await reconcile(after, "d1").catch(() => undefined);
          await guardDuplicates(after, "d1");
          noDeadEnd();
        }
        expect([record(), seen() > 0, open().length > 0]).toEqual(["bound", true, true]);
        if (writes < nth) break;
        failures += 1;
        h.close();
      }
      expect(failures).toBeGreaterThan(5);
    }, 30_000);

  it.each([["без повтора", false], ["после повтора", true]] as const)("%s: запись конфликта сорвалась после привязки — вопрос уже стоит", async (_name, retried) => {
    const { early } = await twoThreads(retried);
    bindObservedThread(h.deps, { dispatchId: "d1", threadNodeId: "n1", threadId: early, threadProjectId: "p1", threadMetadata: { state: "dispatch", value: META }, source: "reconcile", rivals: [] });
    expect([attempt(), seen(), open().includes(questionOf(retried))]).toEqual(["unknown", 1, true]);
  });
});
