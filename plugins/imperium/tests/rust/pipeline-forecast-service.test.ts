import { beforeAll, expect, it, vi } from "vitest";
import { createPipelineForecastCore } from "../../src/composition/pipeline-forecast-core.ts";
import { createRustCore } from "../../src/adapters/bb/rust-core.ts";
import { readPipelineForecastFacts } from "../../src/core/application/forecast/pipeline-facts.ts";
import { pipelineInputs, type CardForecastFacts } from "../../src/core/application/forecast/pipeline-inputs.ts";
import { createPipelineForecastService } from "../../src/core/application/forecast/pipeline-service.ts";
import { forecastWorld } from "../support/pipeline-forecast-world.ts";
import { buildCoreWasm } from "../support/rust-artifact.ts";

let artifactPath: string;
beforeAll(() => { artifactPath = buildCoreWasm().path; }, 120_000);

function core() {
  let close: () => void = () => undefined;
  const schedule = createPipelineForecastCore({ onDispose: fn => { close = () => { void fn(); }; } },
    () => createRustCore({ artifactPath }));
  return { schedule, close: () => close() };
}

const query = { runIds: ["c1"], detailRunId: "c1" };
const allowed = () => true;

it("работающий этап после двух принятых карточек не делает срез несовместимым с ядром", async () => {
  const { st, uow, plan } = forecastWorld();
  const wasm = core();
  try {
    plan(2);
    const facts = uow.read(reader => readPipelineForecastFacts(reader, { runIds: ["c1"], asOfMs: 1000, allowed })).runs[0]!;
    const [planStage, workStage, owner] = facts.stages;
    const stage = { ...workStage!, key: "publish", kind: "agent" as const };
    const cards = facts.cards.map(card => card.stageKey === "build"
      ? { ...card, phase: "accepted", acceptedAt: 500 } : card);
    const publishing: CardForecastFacts = {
      ...cards[0]!, cardId: "publish-1", stageKey: "publish", phase: "work", planKey: null,
      acceptedAt: null, executionState: "running", currentAttemptId: "attempt",
      steps: [{ kind: "author", taskId: "publish-1", attemptId: "attempt", step: null, round: 1, role: null,
        createdAt: 600, startedAt: 600, endedAt: null, prestartMs: 0, prestartReason: null, calendarMs: null, measuredMs: null, outcome: null }],
    };
    const { input } = pipelineInputs({
      ...facts, stageKey: "publish", stages: [planStage!, workStage!, stage, owner!], cards: [...cards, publishing],
    }, 1000, false);
    expect(await wasm.schedule(input)).toMatchObject({
      ready: { p50: { status: "unknown", reasons: [{ code: "incomplete", card_id: "publish-1", step: "author" }] } },
      cards: expect.arrayContaining([expect.objectContaining({ card_id: "work-0", forecast: {
        target: "accepted", source: "actual", method: "none", sample_count: 0, assumptions: [],
        p50: { status: "actual", at_ms: "500" }, p90: { status: "actual", at_ms: "500" },
      } })]),
    });
  } finally {
    wasm.close();
    st.close();
  }
});

it("настоящий wasm читает цепь из плана, открытый вопрос и факт предложения итога", async () => {
  const { st, uow, plan } = forecastWorld();
  const wasm = core();
  try {
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule: wasm.schedule });
    const read = () => service.read(query, allowed);
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, p90: { status: "unknown" }, gaps: [{ code: "no_plan" }] },
    }] } });
    plan(2);
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "value", remainingMs: 200000, at: 201000 }, p90: { status: "value", remainingMs: 200000, at: 201000 },
        detail: { estimates: expect.arrayContaining([expect.objectContaining({
          planKey: "work-0", actorId: "lead", role: "Техлид", author: [98, 98, 98],
        })]) } },
    }] } });
    st.port.run("UPDATE pipeline_run SET state='waiting_owner', wait_reason='stage_ready', wait_params_json='{}', wait_since=1000 WHERE campaign_id='c1'");
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, p90: { status: "unknown" },
        conditional: { p50: { status: "value", remainingMs: 200000 }, p90: { status: "value", remainingMs: 200000 } } },
    }] } });
    st.port.run("UPDATE pipeline_run SET wait_reason='result_ready' WHERE campaign_id='c1'");
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      readySource: "result_ready", ready: { p50: { status: "actual", at: 1000 }, p90: { status: "actual", at: 1000 } },
    }] } });
  } finally {
    wasm.close();
    st.close();
  }
});

it("считает очередь после автора, который занимает единственное место до 101000", async () => {
  const { st, uow, plan } = forecastWorld();
  const wasm = core();
  try {
    plan(2, true);
    st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('team.max_executors','1',1,1,'seed')");
    st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('pipeline:seat-queue:c1','[\"work-1\"]',1,1,'seed')");
    st.port.run("INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by) VALUES ('active','work-0','as1',1,'n1','h1',1,1,'running',3000,3000,'seed')");
    st.port.run("UPDATE task SET current_attempt_id='active',phase='work' WHERE id='work-0'");
    let now = 33000;
    const schedule = vi.fn(wasm.schedule);
    const service = createPipelineForecastService({ uow, now: () => now, schedule });
    expect(await service.read(query, allowed)).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "value", at: 201000 }, p90: { status: "value", at: 201000 }, blockers: [{ code: "seat_queue", cardId: "work-1" }] },
      cards: expect.arrayContaining([expect.objectContaining({ cardId: "work-1", forecast: expect.objectContaining({
        p50: { status: "value", remainingMs: 168000, at: 201000 }, blockers: [{ code: "seat_queue", cardId: "work-1" }],
      }) })]),
    }] } });
    now = 48000;
    expect(await service.read(query, allowed)).toMatchObject({ ok: true, value: {
      now: 48000, forecasts: [{ asOf: 33000, ready: { p50: { status: "value", at: 201000 } } }],
    } });
    expect(schedule).toHaveBeenCalledTimes(1);
  } finally {
    wasm.close();
    st.close();
  }
});

it("известный отказ ревью прогнозирует доработку до записи нового круга", async () => {
  const { st, uow, plan } = forecastWorld();
  const wasm = core();
  try {
    plan(1);
    st.port.run("UPDATE task SET phase='review' WHERE id='work-0'");
    st.port.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('rv','c1','p1','Ревью','work','runnable',1,1,'seed')");
    st.port.run(`INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,subject_task_id,step,round,verdict,verdict_at,created_at,updated_at,created_by)
      VALUES ('rv','c1','build','verify','work-0',0,1,'fail',900,1,900,'seed')`);
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule: wasm.schedule });
    expect(await service.read(query, allowed)).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { assumptions: expect.arrayContaining(["rework_as_first_pass"]),
        p50: { status: "value", remainingMs: 100000, at: 101000 }, p90: { status: "value", remainingMs: 100000, at: 101000 } },
    }] } });
    expect(st.port.get("SELECT round,returns FROM pipeline_card WHERE task_id='work-0'")).toEqual({ round: 1, returns: 0 });
    st.port.run("UPDATE pipeline_card SET round=4,returns=3 WHERE task_id='work-0'");
    st.port.run("UPDATE pipeline_card SET round=4 WHERE task_id='rv'");
    expect(await service.read(query, allowed)).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, gaps: [], blockers: [{ code: "returns_exceeded", cardId: "work-0", step: "verify:1" }] },
    }] } });
    st.port.run("UPDATE pipeline_card SET asked_round=4, wait_reason='returns_exceeded',wait_since=950,wait_params_json='{}' WHERE task_id='work-0'");
    expect(await service.read(query, allowed)).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, gaps: [], blockers: [{ code: "waiting_owner", cardId: "work-0" }] },
    }] } });
  } finally {
    wasm.close();
    st.close();
  }
});

it("провайдер до 130 с и работа на 20 с дают 150 с, открытый вопрос оставляет только условный остаток", async () => {
  const { st, uow, plan } = forecastWorld();
  const wasm = core();
  try {
    plan(1);
    st.port.run("UPDATE pipeline_card SET plan_json=json_set(plan_json,'$.cards[0].estimate.author',json('[18,18,18]')) WHERE task_id='plan-1'");
    st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('watch:limit:c1:codex',?,1,1,'seed')",
      [JSON.stringify({ provider: "codex", failures: 1, rejectedAt: 1, until: 131000 })]);
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule: wasm.schedule });
    const read = () => service.read(query, allowed);
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "value", at: 151000, remainingMs: 150000 }, p90: { status: "value", at: 151000, remainingMs: 150000 } },
    }] } });
    st.port.run("UPDATE meta SET value=json_set(value,'$.owner','work-0') WHERE key='watch:limit:c1:codex'");
    st.port.run("UPDATE pipeline_card SET asked_round=1,wait_reason='thread_failed',wait_since=1,wait_params_json=? WHERE task_id='work-0'",
      ['{"rate_limit":"codex","limit":"codex"}']);
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, p90: { status: "unknown" },
        conditional: { p50: { status: "value", remainingMs: 20000 }, p90: { status: "value", remainingMs: 20000 } } },
    }] } });
  } finally {
    wasm.close();
    st.close();
  }
});

it("в момент 0 открытый вопрос оставляет условные 7200000 мс без дат", async () => {
  const { st, uow, plan } = forecastWorld(0);
  const wasm = core();
  try {
    plan(1);
    st.port.run("UPDATE pipeline_card SET plan_json=json_set(plan_json,'$.cards[0].estimate.author',json('[7198,7198,7198]')) WHERE task_id='plan-1'");
    st.port.run("UPDATE pipeline_run SET state='waiting_owner',wait_reason='stage_ready',wait_params_json='{}',wait_since=0 WHERE campaign_id='c1'");
    const service = createPipelineForecastService({ uow, now: () => 0, schedule: wasm.schedule });
    const reply = await service.read(query, allowed);
    expect(reply).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, p90: { status: "unknown" } },
    }] } });
    if (!reply.ok) throw new Error(reply.code);
    expect(reply.value.forecasts[0]?.ready.conditional).toEqual({
      conditions: [{ code: "waiting_owner", since: 0 }],
      p50: { status: "value", remainingMs: 7200000 }, p90: { status: "value", remainingMs: 7200000 },
    });
  } finally {
    wasm.close();
    st.close();
  }
});

it("если прогноз за лимитом заявки, остаётся условный остаток и лимит не меняется", async () => {
  const { st, uow, plan } = forecastWorld();
  const wasm = core();
  try {
    plan(2);
    st.port.run("UPDATE pipeline_run SET deadline_at=150000 WHERE campaign_id='c1'");
    const service = createPipelineForecastService({ uow, now: () => 1000, schedule: wasm.schedule });
    const reply = await service.read(query, allowed);
    expect(reply).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, p90: { status: "unknown" }, blockers: [{ code: "run_deadline", until: 150000 }] },
    }] } });
    if (!reply.ok) throw new Error(reply.code);
    expect(reply.value.forecasts[0]?.ready.conditional).toEqual({
      conditions: [{ code: "run_deadline", until: 150000 }],
      p50: { status: "value", remainingMs: 200000 }, p90: { status: "value", remainingMs: 200000 },
    });
    expect(st.port.get("SELECT deadline_at FROM pipeline_run WHERE campaign_id='c1'")).toEqual({ deadline_at: 150000 });
  } finally {
    wasm.close();
    st.close();
  }
});

it.each([30, 500])("стенд с %i карточками, холодный и тёплый срез", async count => {
  const { st, uow, plan } = forecastWorld(1, true);
  const wasm = core();
  try {
    plan(count, true);
    let now = 1000;
    const service = createPipelineForecastService({ uow, now: () => now, schedule: wasm.schedule });
    for (const phase of ["холодный", "тёплый"]) {
      const start = performance.now();
      const value = await service.read(query, allowed);
      const ms = performance.now() - start;
      const peakKib = process.resourceUsage().maxRSS;
      if (process.env.IMPERIUM_FORECAST_MEASURE === "1") console.log(JSON.stringify({ count, phase, ms, peakKib, reason: value.ok ? value.value.forecasts[0]?.ready.gaps : value.code }));
      expect(value).toMatchObject({ ok: true, value: { forecasts: [{ ready: {
        method: "common_pace_100", p50: { status: "value" }, p90: { status: "value" },
      } }] } });
      if (value.ok) expect(value.value.forecasts[0]?.cards).toHaveLength(count + 1);
      now = 16000;
    }
  } finally {
    wasm.close();
    st.close();
  }
}, 20_000);
