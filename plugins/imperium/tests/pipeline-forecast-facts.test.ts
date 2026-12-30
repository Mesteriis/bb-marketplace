import { afterEach, beforeEach, expect, it } from "vitest";
import { pipelineInputs } from "../src/core/application/forecast/pipeline-inputs.ts";

import { seedLaunchWorld } from "./support/launch-world.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { addCard, closeRun, createRun, patchCard, patchRun, saveVersion, startRun } from "../src/core/orchestration/pipeline/store.ts";
import { noteSeatWaits } from "../src/core/orchestration/pipeline/wait-events.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { createUnitOfWork, InvalidArgument, tryWriteObservation, type Tx, type UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { measuredDuration, readPipelineForecastFacts } from "../src/core/application/forecast/pipeline-facts.ts";
import { cardSteps } from "../src/core/application/forecast/pipeline-steps.ts";
import { readCardFacts } from "../src/core/application/view/pipeline-facts.ts";
import { appendEvent } from "../src/core/storage/journal.ts";
import { closeCardWaits, noteAttemptWait, recordWait } from "../src/core/storage/pipeline-wait-events.ts";
import type { SqlReader } from "../src/core/storage/sql-port.ts";

let st: TestStorage;
let uow: UnitOfWork;
const by = (now: number) => ({ actor: "pipeline", now });
const write = (value: (tx: Tx) => void) => {
  const result = uow.run(value);
  expect(result, result.ok ? undefined : JSON.stringify(result.error)).toMatchObject({ ok: true });
};
const migrate = () => runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 });
const read = () => uow.read(reader => readPipelineForecastFacts(reader, { runIds: ["c1"], asOfMs: 2_000_000, allowed: project => project === "p1" }));
const take = (reader: SqlReader, previous?: ReturnType<typeof read>["journal"]) =>
  readPipelineForecastFacts(reader, { runIds: ["c1"], asOfMs: 2_000_000, allowed: () => true, ...(previous ? { previous } : {}) });
const rows = () => st.port.all<{ payload_json: string }>("SELECT payload_json FROM event WHERE action = 'pipeline.wait_changed' ORDER BY seq")
  .map(row => JSON.parse(row.payload_json));

beforeEach(() => {
  st = createTestStorage();
  migrate();
  uow = createUnitOfWork(st.port, () => null);
  write(tx => {
    seedLaunchWorld(tx);
    tx.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1', 'Проект', 1, 1, 'seed')");
    const model = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };
    expect(saveVersion(tx, { id: "forecast", name: "Конвейер", base_version: 0, definition: {
      stages: [{ key: "build", title: "Работа", kind: "agent", roles: [{ role: "dev", model }], parallel: 1, permissionMode: "full",
        verify: [{ kind: "agent", role: "review", model: { ...model, model_id: "claude-opus-5-6" } }], waitOwner: false, returns: 3, cardMinutes: 60 },
      { key: "end", title: "Итог", kind: "owner" }], limits: { cards: 10, runHours: 12 },
    } }, by(1))).toMatchObject({ ok: true });
    createRun(tx, { campaign_id: "c1", pipeline_id: "forecast", branch: "imperium/c1" }, by(1));
    expect(startRun(tx, "c1", by(1))).toBe(true);
    const base = { campaign_id: "c1", stage_key: "build", plan_key: null, role: null, label: null, what: null, commands: null, round: 1 } as const;
    addCard(tx, { ...base, task_id: "t1", kind: "work", subject_task_id: null, step: null }, by(1));
    tx.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by) VALUES ('rv', 'c1', 'p1', 'Ревью', 'accepted', 'runnable', 1, 121093, 999999, 'seed')");
    addCard(tx, { ...base, task_id: "rv", kind: "verify", subject_task_id: "t1", step: 0 }, by(121093));
    tx.run("INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('a-rv', 'rv', 'as1', 1, 'n1', 'h1', 1, 1, 'finished', 1648765, 1999999, 'seed')");
    patchCard(tx, "rv", { verdict: "pass", verdict_at: 1689143 }, by(1689143));
  });
});
afterEach(() => st.close());

function work(tx: Tx, task: string, round = 1): void {
  tx.run(`INSERT INTO task (id, campaign_id, project_id, title, phase, availability, rev, created_at, updated_at, created_by)
    VALUES (?, 'c1', 'p1', ?, 'work', 'runnable', 1, 1, 1, 'seed')`, [task, task]);
  addCard(tx, { campaign_id: "c1", task_id: task, stage_key: "build", kind: "work", plan_key: task, role: null, label: null,
    what: null, commands: null, subject_task_id: null, step: null, round }, by(1));
}

function attempt(tx: Tx, task: string, id: string, start: number, no = 1): void {
  tx.run(`INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, host_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by)
    VALUES (?, ?, 'as1', ?, 'n1', 'h1', 1, ?, 'finished', ?, ?, 'seed')`, [id, task, no, no, start, start]);
  tx.run("UPDATE task SET current_attempt_id = ? WHERE id = ?", [id, task]);
}

function submit(tx: Tx, task: string, at: number): void {
  appendEvent(tx, { id: `review-${task}-${at}`, originNodeId: "n1", sourceTs: at, receivedTs: at, confidence: "observed",
    actor: { kind: "system", id: "fixture" }, action: "task.transition", correlationId: `review-${task}-${at}`, result: "ok",
    entityRefs: [{ type: "task", id: task, rev: 1 }], payload: { from: "work", to: "review" } });
  tx.run("INSERT INTO acceptance (id, task_id, by_identity, result, created_at, updated_at, created_by) VALUES (?, ?, 'owner', 'pass', ?, ?, 'owner')",
    [`accept-${task}`, task, at, at]);
}

it("считает время автора и четырёх видов идущей проверки на момент среза", () => {
  write(tx => {
    attempt(tx, "t1", "author", 1990000);
    noteAttemptWait(tx, "c1", "author", true, 1991000);
    noteAttemptWait(tx, "c1", "author", false, 1993000);
    noteAttemptWait(tx, "c1", "author", true, 1997000);
    patchCard(tx, "rv", { verdict: null, verdict_at: null }, by(1995000));
    attempt(tx, "rv", "review-new", 1995000, 2);
    work(tx, "test");
    tx.run("UPDATE pipeline_card SET kind='verify', subject_task_id='t1', step=3 WHERE task_id='test'");
    attempt(tx, "test", "a-test", 1999000);
    for (const [step, start] of [[1, 1994000], [2, 1998000]] as const) {
      tx.run("INSERT INTO pipeline_check (task_id,step,round,commit_sha,started_at,created_at,updated_at,created_by) VALUES ('t1',?,1,'head',?,?,?,'seed')",
        [step, start, start, start]);
    }
  });
  const { stages, waits } = read().runs[0]!;
  const stage = stages[0]!;
  const steps = uow.read(reader => {
    const facts = readCardFacts(reader, "c1", "rows");
    const verify = stage.verify![0]!;
    return cardSteps(facts.cards.find(card => card.task_id === "t1")!,
      { ...stage, verify: [verify, { kind: "commands" }, { kind: "quality" }, verify] }, facts, [], waits, 2_000_000);
  });
  expect(steps.map(({ kind, measuredMs }) => [kind, measuredMs])).toEqual([
    ["author", 5000], ["review", 5000], ["test", 1000], ["commands", 6000], ["quality", 2000],
  ]);
});

it("открытое разрешение с неизвестным началом сохраняет неизвестное время", () => {
  write(tx => {
    attempt(tx, "t1", "author", 1990000);
    patchCard(tx, "t1", { asked_round: 1, wait_reason: "permission_pending", wait_since: 1997000, wait_params: { text: "Не прочли" } }, by(1997000));
    attempt(tx, "rv", "review-new", 1991000, 2);
    patchCard(tx, "rv", { verdict: null, verdict_at: null }, by(1992000));
  });
  expect(read().runs[0]?.cards[0]?.steps.map(({ kind, measuredMs }) => [kind, measuredMs])).toEqual([
    ["author", null], ["review", 9000],
  ]);
});

it("вычитает из десяти секунд две секунды очереди и четыре секунды ожидания разрешения", () => {
  write(tx => {
    attempt(tx, "t1", "author", 1000);
    noteAttemptWait(tx, "c1", "author", true, 2000);
    noteAttemptWait(tx, "c1", "author", false, 4000);
    patchCard(tx, "t1", { asked_round: 1, wait_reason: "permission_pending", wait_since: 5000, wait_params: {} }, by(5000));
    patchCard(tx, "t1", { asked_round: null, wait_reason: null, wait_since: null, wait_params: null }, by(9000));
    submit(tx, "t1", 11000);
  });
  expect(read().history[0]?.samples).toMatchObject([{ kind: "author", calendarMs: 10000, measuredMs: 4000 }]);
});

it("вопрос ревьюера на карточке предмета учитывается только в его времени", () => {
  write(tx => {
    attempt(tx, "t1", "author", 1648000);
    noteAttemptWait(tx, "c1", "author", true, 1651000);
    noteAttemptWait(tx, "c1", "author", false, 1653000);
    patchCard(tx, "t1", { asked_round: 1, wait_reason: "permission_pending", wait_since: 1655000, wait_params: { task: "rv" } }, by(1655000));
    patchCard(tx, "t1", { asked_round: null, wait_reason: null, wait_since: null, wait_params: null }, by(1659000));
    submit(tx, "t1", 1690000);
  });
  expect(read().history[0]?.samples).toMatchObject([
    { kind: "author", taskId: "t1", calendarMs: 42000, measuredMs: 40000 },
    { kind: "review", taskId: "rv", calendarMs: 40378, measuredMs: 36378 },
  ]);
});

it("отбрасывает образец с незакрытой границей перед следующей парой ожидания", () => {
  write(tx => {
    attempt(tx, "t1", "author", 1000);
    const scope = { runId: "c1", scope: "attempt", kind: "bb_queue", cardId: "t1", attemptId: "author", round: 1 } as const;
    recordWait(tx, { ...scope, at: 2000, before: null, after: { reason: "bb_queue", since: 2000, until: null } });
    const window = { reason: "bb_queue", since: 5000, until: null } as const;
    recordWait(tx, { ...scope, at: 5000, before: null, after: window });
    recordWait(tx, { ...scope, at: 7000, before: window, after: null });
    submit(tx, "t1", 11000);
  });
  const result = read();
  expect(result.runs[0]?.waits.find(wait => wait.at === 5000)).toMatchObject({ gapSince: 2000, before: null });
  expect(result.runs[0]?.cards[0]?.steps[0]).toMatchObject({ attemptId: "author", calendarMs: 10000, measuredMs: null });
  expect(result.history[0]?.samples).toEqual([]);
});

it.each([[15000, 19000], [11000, 19000], [0, 1000]])("ожидание вне шага [%s, %s) не подтверждает его время", (begin, end) => {
  write(tx => {
    attempt(tx, "t1", "author", 1000);
    submit(tx, "t1", 11000);
    patchCard(tx, "t1", { asked_round: 1, wait_reason: "merge_filter", wait_since: begin, wait_params: {} }, by(begin));
    patchCard(tx, "t1", { asked_round: null, wait_reason: null, wait_since: null, wait_params: null }, by(end));
  });
  const result = read();
  expect(result.runs[0]?.cards[0]?.steps[0]).toMatchObject({ calendarMs: 10000, measuredMs: null });
  expect(result.history[0]?.samples).toEqual([]);
});

it("новый вопрос при потерянном снятии прежнего отмечает разрыв и исключает образец", () => {
  write(tx => {
    attempt(tx, "t1", "author", 1000);
    patchCard(tx, "t1", { asked_round: 1, wait_reason: "permission_pending", wait_since: 2000, wait_params: {} }, by(2000));
    // Источник снял вопрос, но записать конец ожидания не удалось.
    tx.run("UPDATE pipeline_card SET asked_round = NULL, wait_reason = NULL, wait_since = NULL, wait_params_json = NULL WHERE task_id = 't1'");
    patchCard(tx, "t1", { asked_round: 1, wait_reason: "permission_pending", wait_since: 5000, wait_params: {} }, by(5000));
    patchCard(tx, "t1", { asked_round: null, wait_reason: null, wait_since: null, wait_params: null }, by(7000));
    submit(tx, "t1", 11000);
  });
  const result = read();
  expect(result.runs[0]?.waits.find(wait => wait.at === 5000)).toMatchObject({ gapSince: 2000, before: null });
  expect(result.history[0]?.samples).toEqual([]);
});

it("новая постановка той же попытки в очередь отмечает потерянное снятие", () => {
  write(tx => {
    attempt(tx, "t1", "author", 1000);
    noteAttemptWait(tx, "c1", "author", true, 2000);
    noteAttemptWait(tx, "c1", "author", true, 5000);
    noteAttemptWait(tx, "c1", "author", false, 7000);
    submit(tx, "t1", 11000);
  });
  const result = read();
  expect(result.runs[0]?.waits.find(wait => wait.at === 5000)).toMatchObject({ gapSince: 2000, before: null });
  expect(result.history[0]?.samples).toEqual([]);
});

it.each(["очередь", "разрешение"])("первая попытка карточки второго круга относится к доработке, наблюдение %s", (source) => {
  write(tx => {
    work(tx, "replacement", 2);
    attempt(tx, "replacement", "first", 1000);
    if (source === "очередь") {
      noteAttemptWait(tx, "c1", "first", true, 2000);
      noteAttemptWait(tx, "c1", "first", false, 4000);
    } else {
      patchCard(tx, "replacement", { asked_round: 2, wait_reason: "permission_pending", wait_since: 2000, wait_params: {} }, by(2000));
      patchCard(tx, "replacement", { asked_round: null, wait_reason: null, wait_since: null, wait_params: null }, by(4000));
    }
    submit(tx, "replacement", 11000);
    attempt(tx, "replacement", "retry", 12000, 2);
  });
  expect(read().history.find(card => card.cardId === "replacement")?.samples)
    .toMatchObject([{ kind: "author", attemptId: "first", round: 2, measuredMs: 8000 }]);
});

it("снимает тридцать карточек с места без выборок истории ожиданий", () => {
  const cards = Array.from({ length: 30 }, (_, index) => `seat-${index + 1}`);
  write(tx => {
    for (const card of cards) work(tx, card);
    noteSeatWaits(tx, "c1", [], cards, 2000);
  });
  let scans = 0;
  const observe = (sql: string) => {
    if (/SELECT\s+payload_json\s+FROM\s+event/i.test(sql)) scans++;
  };
  uow = createUnitOfWork({
    ...st.port,
    all: (sql, params) => { observe(sql); return st.port.all(sql, params); },
    get: (sql, params) => { observe(sql); return st.port.get(sql, params); },
  }, () => null);
  write(tx => noteSeatWaits(tx, "c1", cards, [], 7000));
  expect(scans).toBe(0);
  expect(rows()).toHaveLength(60);
  expect(rows().at(-1)).toMatchObject({ cardId: "seat-30", at: 7000, before: { since: 2000 }, after: null });
});

it("очистка метки после закрытия ожиданий карточки не создаёт вторую границу", () => {
  write(tx => {
    patchCard(tx, "t1", { asked_round: 1, wait_reason: "permission_pending", wait_since: 2000, wait_params: {} }, by(2000));
    closeCardWaits(tx, "t1", 5000);
    patchCard(tx, "t1", { asked_round: null, wait_reason: null, wait_since: null, wait_params: null }, by(6000));
  });
  expect(rows().map(({ at, after }) => [at, after?.reason ?? null])).toEqual([[2000, "permission_pending"], [5000, null]]);
});

it.each(["t1", "rv"])("закрытие карточки %s завершает запрос разрешения её проверки", (task) => {
  write(tx => {
    patchCard(tx, "t1", { asked_round: 1, wait_reason: "permission_pending", wait_since: 2000, wait_params: { task: "rv" } }, by(2000));
    closeCardWaits(tx, task, 5000);
  });
  expect(rows()).toMatchObject([
    { cardId: "t1", workId: "rv", after: { since: 2000 } },
    { cardId: "t1", workId: "rv", at: 5000, before: { since: 2000 }, after: null },
  ]);
});

it("добавление карточки в ту же заявку сохраняет границу чтения журнала", () => {
  write(tx => noteSeatWaits(tx, "c1", [], ["t1"], 2000));
  const first = read();
  expect(first.seq).toBe(3);
  write(tx => {
    work(tx, "added");
    noteSeatWaits(tx, "c1", ["t1"], ["t1", "added"], 4000);
  });
  const ranges = uow.read(reader => {
    const lowers: unknown[] = [];
    const warm = take({
      get: (sql, params) => reader.get(sql, params),
      all: (sql, params) => {
        if (sql.startsWith("WITH visible AS")) lowers.push(params?.[1]);
        return reader.all(sql, params);
      },
    }, first.journal);
    expect(warm.runs[0]?.waits.map(wait => wait.at)).toEqual([2000, 4000]);
    return lowers;
  });
  expect(ranges).toEqual([3]);
});

it("разделяет старый разрыв и проверку, скрывает внутреннюю работу и читает без записи", () => {
  const events = st.port.all("SELECT id FROM event ORDER BY seq");
  for (let i = 0; i < 2; i++) {
    const { runs } = read();
    expect(runs).toHaveLength(1);
    expect(runs[0]?.cards).toHaveLength(1);
    expect(runs[0]?.cards[0]).toMatchObject({ cardId: "t1", steps: expect.arrayContaining([{
      kind: "review", step: 0, round: 1, taskId: "rv", createdAt: 121093,
      startedAt: 1648765, endedAt: 1689143, prestartMs: 1527672, prestartReason: "unknown", calendarMs: 40378,
      measuredMs: null, outcome: "pass", attemptId: "a-rv", role: "review"
    }]) });
  }
  expect(st.port.all("SELECT id FROM event ORDER BY seq")).toEqual(events);
  expect(uow.read(reader => readPipelineForecastFacts(reader, { runIds: ["c1", "missing"], asOfMs: 2_000_000, allowed: () => false }))).toMatchObject({ runs: [] });
});

it("вычитает объединение полуоткрытых ожиданий и исключает незакрытое ожидание", () => {
  const waits = [{ since: 2000, until: 6000 }, { since: 4000, until: 7000 }];
  expect(measuredDuration(0, 10000, waits)).toBe(5000);
  expect([measuredDuration(0, 10000, [...waits, { since: 8000, until: null }])].filter(value => value !== null)).toEqual([]);
  expect(measuredDuration(0, 10000, [{ since: -100, until: 0 }, { since: 10000, until: 11000 }])).toBe(10000);
});

it("два одинаковых снимка и снятие оставляют две границы и переживают пересоздание читателя", () => {
  write(tx => {
    noteSeatWaits(tx, "c1", [], ["t1"], 2000);
    noteSeatWaits(tx, "c1", ["t1"], ["t1"], 3000);
    noteSeatWaits(tx, "c1", ["t1"], [], 4000);
  });
  const expected = [
    { runId: "c1", scope: "card", kind: "seat_queue", cardId: "t1", round: 1, at: 2000, before: null, after: { reason: "seat_queue", since: 2000, until: null } },
    { runId: "c1", scope: "card", kind: "seat_queue", cardId: "t1", round: 1, at: 4000, before: { reason: "seat_queue", since: 2000, until: null }, after: null },
  ];
  expect(rows()).toEqual(expected);
  uow = createUnitOfWork(st.port, () => null);
  const old = st.host.appliedCount();
  expect(migrate()).toMatchObject({ ok: true });
  expect(st.host.appliedCount() - old).toBe(0);
  expect(read().runs[0]?.waits).toEqual(expected);
});

it("различает предложение итога и приёмку и не откатывает источник при отказе журнала прогноза", () => {
  write(tx => patchRun(tx, "c1", { wait_reason: "result_ready", wait_params: {}, wait_since: 10000 }, by(10000)));
  write(tx => closeRun(tx, "c1", by(40000)));
  expect(read().runs[0]).toMatchObject({ readyAt: 10000, endedAt: 40000, ownerWaitMs: 30000 });

  st.port.run("CREATE TRIGGER reject_forecast BEFORE INSERT ON event WHEN NEW.action = 'pipeline.wait_changed' BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  write(tx => patchCard(tx, "t1", { asked_round: 1, wait_reason: "silent", wait_params: {}, wait_since: 50000 }, by(50000)));
  expect(st.port.get("SELECT wait_reason, wait_since FROM pipeline_card WHERE task_id = 't1'")).toEqual({ wait_reason: "silent", wait_since: 50000 });
});

it("изоляция необязательной записи сохраняет штатную транзакцию и не переживает её откат", () => {
  write(tx => {
    expect(tryWriteObservation(tx, () => {
      noteSeatWaits(tx, "c1", [], ["t1"], 2000);
      throw new InvalidArgument("Отказ записи наблюдения", "fixture");
    })).toBe(false);
    patchRun(tx, "c1", { wait_reason: "result_ready", wait_params: {}, wait_since: 10000 }, by(10000));
  });
  expect(rows()).toMatchObject([{ kind: "owner", at: 10000 }]);
  expect(() => uow.run(tx => {
    patchRun(tx, "c1", { wait_reason: null, wait_params: null, wait_since: null }, by(40000));
    throw new Error("отказ источника");
  })).toThrow("отказ источника");
  expect(rows()).toHaveLength(1);
  expect(read().runs[0]).toMatchObject({ readyAt: 10000 });
});

it("границы среза применяются к обеим датам, кэш не возвращает отозванные факты", () => {
  write(tx => noteSeatWaits(tx, "c1", [], ["t1"], 4000));
  const take = (asOfMs: number, previous?: ReturnType<typeof read>["journal"], allowed = true) => uow.read(reader =>
    readPipelineForecastFacts(reader, { runIds: ["c1"], asOfMs, allowed: () => allowed, ...(previous ? { previous } : {}) }));
  const old = take(3999);
  expect(old.runs[0]?.waits).toEqual([]);
  const current = take(4000, old.journal);
  expect(current.runs[0]?.waits).toMatchObject([{ at: 4000, kind: "seat_queue" }]);
  expect(take(4001, current.journal, false)).toMatchObject({ runs: [], journal: { rows: [] } });
  expect(take(4001, current.journal).journal.rows).toEqual(current.journal.rows);
});

it("прогноз резервирует пять минут на замер перед общей приёмкой без места агента", () => {
  write(tx => {
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:performance-plan:c1','{\"budgetMs\":300000,\"onEachCard\":false}',1,1,'seed')");
  });
  const result = pipelineInputs(read().runs[0]!, 2_000_000, true);
  expect(result.input.cards.find(card => card.stage_key === "end")?.steps).toMatchObject([
    { key: "performance", role: "check", needs: [], estimate: { triangle_ms: ["0", "150000", "300000"] } },
    { key: "summary" },
  ]);
});

it("во время общего замера прогноз вычитает прошедшие 240 секунд из резерва", () => {
  write(tx => {
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:performance-plan:c1','{\"budgetMs\":300000,\"onEachCard\":false}',1,1,'seed')");
    tx.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:check-starts:run:c1:','[\"head\",1]',1760000,1760000,'seed')");
  });
  const result = pipelineInputs(read().runs[0]!, 2_000_000, true);
  expect(result.input.cards.find(card => card.stage_key === "end")?.steps[0]).toMatchObject({
    key: "performance", role: "check", needs: [], state: "running", spent_ms: "240000",
    estimate: { triangle_ms: ["240000", "270000", "300000"] },
  });
});
