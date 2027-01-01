import { expect, it, vi } from "vitest";
import { createPipelineForecastService } from "../src/core/application/forecast/pipeline-service.ts";
import type { PipelineForecastInput } from "../src/core/ports/pipeline-forecast.ts";
import { forecastWorld } from "./support/pipeline-forecast-world.ts";
import { pipelineInputs, type RunForecastFacts } from "../src/core/application/forecast/pipeline-inputs.ts";
import { projectForecast } from "../src/core/application/forecast/pipeline-output.ts";
import { estimatedStep } from "../src/core/application/forecast/pipeline-input-steps.ts";
import type { ForecastReason } from "../src/core/application/forecast/pipeline-view.ts";

const model = { provider_id: "codex", model_id: "model" };
const PLAN = { key: "plan", kind: "plan", title: "План" } as const;
const BUILD = { key: "build", kind: "fanout", title: "Работа", roles: [{ role: "author", model }], parallel: 2 } as const;
const END = { key: "end", kind: "owner", title: "Итог" } as const;
const FACTS = {
  runId: "run", projectId: "p1", runRev: 4, version: 1, pipelineId: "p", state: "running",
  stageKey: "build", startedAt: 0, readyAt: null, readySource: null, endedAt: null, ownerWaitMs: null,
  stages: [PLAN, BUILD, END], cards: [], plans: [], links: [], waits: [], pausedAt: null, wait: null,
  resources: { caps: { authors: 2, reviewers: 1 }, outsideRelease: { authors: [], reviewers: [] },
    seatQueue: [], halted: [], providerLimits: [] },
} satisfies RunForecastFacts;
const work = (key: string, after: string[], seconds: number) => ({
  key, after, estimate: { author: [seconds, seconds, seconds] as [number, number, number], finish: [1, 1, 1] as [number, number, number] },
});

it("до плана обязательный остаток неизвестен и не получает исторической оценки", () => {
  const { input } = pipelineInputs(FACTS, 0, false);
  expect(input.cards.some(card => card.required && card.steps.some(step => step.estimate === null))).toBe(true);
  expect(JSON.stringify(input)).not.toContain("samples_ms");
});

it("принятый план разворачивает две последовательные стосекундные работы до создания карточек", () => {
  const { input } = pipelineInputs({
    ...FACTS, stages: [BUILD, END],
    plans: [{ planTaskId: "plan-1", planRound: 1, stageKey: "plan", fanoutKey: "build",
      cards: [work("a", [], 99), work("b", ["a"], 99)] }],
  }, 0, false);
  const a = input.cards.find(card => card.stage_key === "build" && card.plan_order === 0)!;
  const b = input.cards.find(card => card.stage_key === "build" && card.plan_order === 1)!;
  expect([a.visible, b.visible]).toEqual([false, false]);
  expect(b.after).toEqual([a.id]);
  expect(b.steps.map(step => step.estimate)).toEqual([
    { kind: "triangle", triangle_ms: ["99000", "99000", "99000"], hard: true },
    { kind: "triangle", triangle_ms: ["1000", "1000", "1000"], hard: true },
  ]);
});

it("прогноз разделяет очередь авторов между заявками и оставляет отдельные пределы стадий", () => {
  const author = { ...FACTS, stages: [BUILD, END], plans: [{ planTaskId: "plan-1", planRound: 1,
    stageKey: "plan", fanoutKey: "build", cards: [work("a", [], 19)] }] };
  const peer = { ...author, runId: "second", startedAt: 20, plans: [{ ...author.plans[0]!, planTaskId: "plan-2" }],
    resources: { ...author.resources, lastLaunch: { author: [25, 4], review: [27, 8] } as const } };
  const { input } = pipelineInputs(author, 30, false, [peer]);
  expect(input.focus_campaign).toBe("run");
  expect(input.campaigns).toEqual([{ id: "run", started_ms: "0" },
    { id: "second", started_ms: "20", last_author: ["25", 4], last_review: ["27", 8] }]);
  expect(input.cards.filter(card => card.stage_key === "build")).toMatchObject([
    { campaign: "run", required: true, steps: [{ needs: ["authors", "stage:build"] }, { needs: ["merge"] }] },
    { campaign: "second", required: false, visible: false, steps: [{ needs: ["authors", "peer:second:stage:build"] }, { needs: ["peer:second:merge"] }] },
  ]);
  expect(input.pools.map(pool => pool.id)).toEqual(["authors", "reviewers", "merge", "stage:build", "peer:second:merge", "peer:second:stage:build"]);
});

it("одиночный запрос учитывает доступную соседнюю очередь и возвращает только запрошенную заявку", async () => {
  const { st, uow, plan } = forecastWorld();
  try {
    plan(1);
    st.port.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p2','Соседний проект',1,1,'seed')");
    st.port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('c2','p2','Соседняя заявка','active',1,1,'seed')");
    st.port.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,started_at,created_at,updated_at,created_by)
      VALUES ('c2','forecast',1,'imperium/c2','running','plan',1,1,1,'seed')`);
    const calls: PipelineForecastInput[] = [];
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule: input => {
      calls.push(input);
      return literal(input);
    } });
    const result = await service.read(request, () => true);
    expect(result.ok && result.value.forecasts.map(run => run.runId)).toEqual(["c1"]);
    expect(calls[0]?.focus_campaign).toBe("c1");
    expect(calls[0]?.cards.filter(card => card.campaign === "c2").map(card => [card.id, card.visible, card.required]))
      .toEqual([["peer:c2:stage:plan", false, false], ["peer:c2:pending-plan:build", false, false], ["peer:c2:stage:end", false, false]]);
    const both = await service.read({ runIds: ["c2", "c1"] }, () => true);
    const single = await service.read({ runIds: ["c1"] }, () => true);
    expect(both.ok && both.value.forecasts.map(run => run.runId)).toEqual(["c1", "c2"]);
    expect(single.ok && single.value.forecasts.map(run => run.runId)).toEqual(["c1"]);
    await service.read(request, (_, project) => project === "p1");
    expect(calls.at(-1)?.focus_campaign).toBeUndefined();
  } finally {
    st.close();
  }
});

it("граница провайдера применяется к будущему авторскому шагу и не скрывает условный расчёт открытого вопроса", () => {
  const run = { ...FACTS, stages: [BUILD, END],
    plans: [{ planTaskId: "plan-1", planRound: 1, stageKey: "plan", fanoutKey: "build", cards: [work("a", [], 19)] }] };
  const at = (until: number | null) => pipelineInputs({ ...run,
    resources: { ...run.resources, providerLimits: [{ provider: "codex", since: 0, until }] } }, 0, false).input.cards[0]?.steps[0]?.gate;
  expect(at(130000)).toEqual({ code: "provider_limit", until_ms: "130000" });
  expect(at(null)).toEqual({ code: "provider_limit", until_ms: null, conditional: true });
});

it("после подтверждения стадии повторный вопрос не появляется, роль плана задаёт провайдера", () => {
  const stage = { ...BUILD, waitOwner: true, roles: [
    { role: "обычный", model }, { role: "другой", model: { ...model, provider_id: "claude-code" } },
  ] };
  const { input } = pipelineInputs({
    ...FACTS,
    stages: [stage, END],
    plans: [{ planTaskId: "plan-1", planRound: 1, stageKey: "plan", fanoutKey: "build", cards: [work("a", [], 19)] }],
    resources: { ...FACTS.resources, providerLimits: [{ provider: "claude-code", since: 0, until: 130000 }] },
    routing: { confirmedStage: "build", deadlineAt: null, roles: new Map([['["build","a"]', "другой"]]), work: new Map() },
  }, 0, false);
  expect(input.cards.map(card => card.id)).toEqual(["plan:plan-1:a", "stage:end"]);
  expect(input.cards[0]?.steps[0]?.gate).toEqual({ code: "provider_limit", until_ms: "130000" });
});

it("самостоятельное решение конфликта предшествует приёмке исходной карточки", () => {
  const base = { rev: 1, round: 1, stageKey: "build", label: null, no: 1, createdAt: 0, phase: "ready", returns: 0,
    acceptedAt: null, wait: null, provider: null, model: null, executionState: null, steps: [], currentAttemptId: null, bbQueue: false };
  const { input } = pipelineInputs({
    ...FACTS, stages: [BUILD, END],
    cards: [
      { ...base, cardId: "work", kind: "work", planKey: "a" },
      { ...base, cardId: "fix", kind: "conflict", planKey: null },
    ],
    plans: [{ planTaskId: "plan-1", planRound: 1, stageKey: "plan", fanoutKey: "build", cards: [work("a", [], 19)] }],
    routing: { confirmedStage: null, deadlineAt: null, roles: new Map(), work: new Map([["fix", { subject: "work", provider: null, state: null }]]) },
  }, 0, false);
  expect(input.cards[0]).toMatchObject({ id: "work", after: ["fix"], required: true });
  expect(input.cards[1]).toMatchObject({ id: "fix", after: [], required: true });
});

it("граница завершённой стадии хранит момент последней приёмки", () => {
  const stageAfter = { ...BUILD, key: "after-build", kind: "agent" as const };
  const prior = { rev: 1, round: 1, kind: "work" as const, stageKey: "build", label: null, no: 1, createdAt: 0,
    phase: "accepted", returns: 0, wait: null, provider: null, model: null, executionState: null, steps: [], currentAttemptId: null, bbQueue: false };
  const { input } = pipelineInputs({
    ...FACTS, stageKey: "after-build", stages: [BUILD, stageAfter, END],
    plans: [{ planTaskId: "plan-1", planRound: 1, stageKey: "plan", fanoutKey: "build", cards: [work("a", [], 1), work("b", [], 1)] }],
    cards: [
      { ...prior, cardId: "a", planKey: "a", acceptedAt: 10 },
      { ...prior, cardId: "b", planKey: "b", acceptedAt: 20 },
    ],
  }, 30, false);
  expect(input.cards.find(card => card.id === "after:build")).toMatchObject({
    actual_ms: "20", steps: [], after: ["a", "b"],
  });
});

it("ответ Rust даёт две абсолютные даты и только остатки внутри условной пары", () => {
  const reason = { code: "waiting_owner" };
  const held = { status: "unknown" as const, reasons: [reason] };
  const value = { status: "value" as const, remaining_ms: "7200000" };
  const result = projectForecast({ target: "result_ready", source: "lead", method: "common_pace_100", sample_count: 0,
    assumptions: ["pass_remaining_checks"], p50: held, p90: held,
    conditional: { conditions: [reason], p50: value, p90: value } }, 1000, []);
  expect(result).toEqual({ target: "result_ready", source: "lead", method: "common_pace_100", sampleCount: 0,
    assumptions: ["pass_remaining_checks"], blockers: [{ code: "waiting_owner" }], gaps: [],
    p50: { status: "unknown" }, p90: { status: "unknown" },
    conditional: { conditions: [{ code: "waiting_owner" }],
      p50: { status: "value", remainingMs: 7200000 }, p90: { status: "value", remainingMs: 7200000 } } });
  expect(projectForecast({ target: "accepted", source: "lead", method: "point", sample_count: 0, assumptions: [],
    p50: { status: "value", remaining_ms: "150000" }, p90: { status: "value", remaining_ms: "150000" } }, 1000, []).p90)
    .toEqual({ status: "value", remainingMs: 150000, at: 151000 });
});


const request = { runIds: ["c1"], detailRunId: "c1" };
const allowed = () => true;
const literal = (input: PipelineForecastInput, remaining = "200000") => {
  const p = { status: "value", remaining_ms: remaining };
  const common = { source: "lead", method: "point", sample_count: 0, assumptions: [] };
  return { v: 1, as_of_ms: input.as_of_ms, horizon_ms: input.horizon_ms,
    ready: { ...common, target: "result_ready", p50: p, p90: p },
    cards: input.cards.filter(card => card.visible).map(card => ({
      card_id: card.id, forecast: { ...common, target: "accepted", p50: p, p90: p },
    })),
  };
};

it("после последнего отказа ждёт решения ещё до записи вопроса", () => {
  const stage = { ...BUILD, returns: 3 };
  const blockers: ForecastReason[] = [];
  const step = estimatedStep(FACTS, { id: "work", stage, card: {
    cardId: "work", rev: 1, round: 4, stageKey: "build", kind: "work", planKey: "a", label: null, no: 5,
    createdAt: 1, phase: "review", returns: 3, acceptedAt: null, wait: null, provider: null, model: null,
    executionState: null, currentAttemptId: null, bbQueue: false,
    steps: [{ kind: "review", taskId: "rv", attemptId: null, step: 2, round: 4, role: null, createdAt: 1,
      startedAt: 1, endedAt: 2, prestartMs: 0, prestartReason: null, calendarMs: 1, measuredMs: 1, outcome: "fail" }],
  } }, { key: "verify:3", role: "review", needs: ["reviewers"], index: 2 }, blockers, { limits: new Set(), reserves: new Map() });
  expect(step?.gate).toEqual({ code: "returns_exceeded", until_ms: null });
  expect(blockers).toEqual([{ code: "returns_exceeded", cardId: "work", stageKey: "build", step: "verify:3" }]);
});

it("фактическая очередь видна в заявке и ожидающей карточке при известном сроке", async () => {
  const { st, uow, plan } = forecastWorld();
  try {
    plan(2);
    st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:seat-queue:c1','[\"work-1\"]',1,1,'seed')");
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule: literal });
    expect(await service.read(request, allowed)).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { blockers: [{ code: "seat_queue", cardId: "work-1" }], p50: { status: "value", at: 201000 } },
      cards: expect.arrayContaining([
        { cardId: "work-0", rev: 1, round: 1, forecast: expect.objectContaining({ blockers: [] }) },
        { cardId: "work-1", rev: 1, round: 1, forecast: expect.objectContaining({ blockers: [{ code: "seat_queue", cardId: "work-1" }] }) },
      ]),
    }] } });
  } finally { st.close(); }
});

it.each([30, 500])("%i карточек обновляют расчёт по часам не чаще раза в минуту", async count => {
  const { st, uow, plan } = forecastWorld();
  try {
    plan(count);
    let time = 1000;
    const schedule = vi.fn(literal);
    const service = createPipelineForecastService({ uow, now: () => time, schedule });
    const sql = vi.spyOn(st.port, "all");
    expect(await service.read(request, allowed)).toMatchObject({
      ok: true, value: { forecasts: [{ cards: expect.any(Array), ready: { p90: { status: "value", at: 201000 } } }] },
    });
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(schedule.mock.calls[0]?.[0].cards.filter(card => card.stage_key === "build" && card.visible)).toHaveLength(count);
    const scans = () => sql.mock.calls.filter(([statement]) => statement.includes("WITH visible AS")).length;
    expect(scans()).toBe(1);
    expect(await service.read(request, allowed)).toMatchObject({ ok: true });
    expect(schedule).toHaveBeenCalledTimes(1);
    time = 16000;
    expect(await service.read(request, allowed)).toMatchObject({
      ok: true, value: { now: 16000, forecasts: [{ asOf: 1000, ready: { p90: { status: "value", at: 201000 } } }] },
    });
    expect(schedule).toHaveBeenCalledTimes(1);
    time = 60999;
    await service.read(request, allowed);
    expect(schedule).toHaveBeenCalledTimes(1);
    time = 61000;
    expect(await service.read(request, allowed)).toMatchObject({
      ok: true, value: { now: 61000, forecasts: [{ asOf: 61000, ready: { p90: { status: "value", at: 261000 } } }] },
    });
    expect(schedule).toHaveBeenCalledTimes(2);
    expect(scans()).toBe(1);
  } finally {
    st.close();
  }
});

it("в новом круге сохраняет оценки автора, проверок и слияния и подписывает допущение", async () => {
  const { st, uow, plan } = forecastWorld();
  try {
    plan(1);
    st.port.run("UPDATE pipeline_card SET returns=1,round=2 WHERE task_id='work-0'");
    const schedule = vi.fn(literal);
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule });
    const result = await service.read(request, allowed);
    expect(schedule.mock.calls[0]?.[0].cards.find(card => card.id === "work-0")?.steps.map(step => step.estimate)).toEqual([
      { kind: "triangle", triangle_ms: ["98000", "98000", "98000"], hard: true },
      { kind: "triangle", triangle_ms: ["1000", "1000", "1000"], hard: true },
      { kind: "triangle", triangle_ms: ["1000", "1000", "1000"], hard: true },
    ]);
    expect(result).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { assumptions: ["rework_as_first_pass"] },
      cards: expect.arrayContaining([expect.objectContaining({ cardId: "work-0", forecast: expect.objectContaining({ assumptions: ["rework_as_first_pass"] }) })]),
    }] } });
  } finally {
    st.close();
  }
});

it("смена мест без смены runRev инвалидирует кэш и десять чтений ничего не пишут", async () => {
  const { st, uow, plan } = forecastWorld();
  try {
    plan(2);
    const schedule = vi.fn(literal);
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule });
    const read = () => service.read(request, allowed);
    const first = await read();
    st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('team.max_executors','2',1,1,'seed')");
    const snapshot = () => ["pipeline_run", "pipeline_card", "task", "execution_attempt", "acceptance", "meta", "outbox", "event"]
      .map(table => st.port.all(`SELECT * FROM ${table} ORDER BY rowid`));
    const before = snapshot();
    const results = [];
    for (let i = 0; i < 10; i++) results.push(await read());
    expect(snapshot()).toEqual(before);
    expect(results).toHaveLength(10);
    expect(results.every(result => result.ok)).toBe(true);
    expect(schedule).toHaveBeenCalledTimes(2);
    expect(schedule.mock.calls.map(([input]) => input.pools.find(pool => pool.id === "authors")?.capacity)).toEqual([5, 2]);
    expect(first).toMatchObject({ ok: true, value: { forecasts: [{ runRev: 2 }] } });
    expect(results[0]).toMatchObject({ ok: true, value: { forecasts: [{ runRev: 2 }] } });
  } finally {
    st.close();
  }
});

it("чужая и пропавшая заявки одинаковы, отзыв права в полёте скрывает ответ", async () => {
  const { st, uow, plan } = forecastWorld();
  try {
    plan(2);
    let permitted = true;
    const schedule = vi.fn(async (input: PipelineForecastInput) => {
      permitted = false;
      return literal(input);
    });
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule });
    const missing = await service.read({ runIds: ["нет"] }, allowed);
    expect(missing).toMatchObject({ ok: true, value: { forecasts: [] } });
    expect(await service.read({ runIds: ["c1"] }, () => false)).toEqual(missing);
    expect(await service.read(request, () => permitted)).toEqual(missing);
    expect(schedule).toHaveBeenCalledTimes(1);
  } finally {
    st.close();
  }
});

it("ответ старого круга отбрасывается, отказ wasm остаётся причиной прогноза", async () => {
  const { st, uow, plan } = forecastWorld();
  try {
    plan(2);
    const schedule = vi.fn(literal).mockImplementationOnce(input => {
      st.port.run("UPDATE pipeline_card SET round = 2 WHERE task_id = 'work-0'");
      return literal(input);
    }).mockImplementationOnce(input => literal(input, "100000"));
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule });
    expect(await service.read(request, allowed)).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "value", remainingMs: 100000 } }, cards: expect.arrayContaining([{ cardId: "work-0", round: 2, rev: 1,
        forecast: expect.objectContaining({ p50: { status: "value", remainingMs: 100000, at: 101000 } }) }]),
    }] } });
    const broken = createPipelineForecastService({ uow, now: () => 1000, schedule: () => { throw new Error("wasm"); } });
    expect(await broken.read(request, allowed)).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, gaps: [{ code: "forecast_unavailable" }] },
    }] } });
  } finally {
    st.close();
  }
});


it("доделывание блокирует прогноз новых карточек и следующей стадии даже при полных оценках", () => {
  const { input } = pipelineInputs({
    ...FACTS, finishStarted: true, stages: [BUILD, END],
    plans: [{ planTaskId: "plan-1", planRound: 1, stageKey: "plan", fanoutKey: "build",
      cards: [work("history", [], 90), work("history-api", ["history"], 120), work("history-ui", ["history-api"], 180)] }],
  }, 0, true);
  expect(input.cards.filter(card => card.stage_key === "build" || card.stage_key === "end")
    .map(card => card.steps[0]?.gate)).toEqual([
    { code: "finish_started", until_ms: null },
    { code: "finish_started", until_ms: null },
    { code: "finish_started", until_ms: null },
    { code: "finish_started", until_ms: null },
    { code: "finish_started", until_ms: null },
  ]);
});
