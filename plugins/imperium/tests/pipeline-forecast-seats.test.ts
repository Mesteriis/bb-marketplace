import { expect, it } from "vitest";
import { createPipelineForecastCore } from "../src/composition/pipeline-forecast-core.ts";
import { createRustCore } from "../src/adapters/bb/rust-core.ts";
import { createPipelineForecastService } from "../src/core/application/forecast/pipeline-service.ts";
import { readPipelineForecastFacts } from "../src/core/application/forecast/pipeline-facts.ts";
import { pipelineInputs } from "../src/core/application/forecast/pipeline-inputs.ts";
import { exhaustedRemaining } from "../src/core/application/forecast/pipeline-seat-time.ts";
import { noteAttemptWait } from "../src/core/storage/pipeline-wait-events.ts";
import { forecastWorld } from "./support/pipeline-forecast-world.ts";

const query = { runIds: ["c1"], detailRunId: "c1" };
const allowed = () => true;

it("разбор занимает соседнее место и меняет историю прогноза и ключ кэша", async () => {
  const { st, uow, plan } = forecastWorld();
  let close: () => void = () => undefined;
  const rust = createPipelineForecastCore({ onDispose: fn => { close = () => { void fn(); }; } }, createRustCore);
  try {
    plan(1);
    st.port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('c2','p1','Соседняя','active',1,1,'seed')");
    st.port.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,started_at,created_at,updated_at,created_by) VALUES ('c2','forecast',1,'imperium/c2','running','build',1,1,1,'seed')");
    for (const id of ["c1", "c2"]) {
      const task = `analysis-${id}`;
      st.port.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES (?,?,'p1','Разбор','work','runnable',1,1,'seed')", [task, id]);
      st.port.run("INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,plan_key,round,created_at,updated_at,created_by) VALUES (?,?,'build','work',?,1,1,1,'seed')", [task, id, `change:${id}`]);
      st.port.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,thread_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
        VALUES (?,?,'as1',1,'n1','h1',?,1,1,'awaiting_input',3000,3000,'seed')`, [task, task, task]);
      st.port.run("UPDATE task SET current_attempt_id=? WHERE id=?", [task, task]);
    }
    const { runs: [focus], peers } = readPipelineForecastFacts(st.port, { runIds: ["c1"], asOfMs: 33000,
      allowed, includePeers: true, ignoreOwnAnalysis: true });
    expect(peers.map(peer => peer.runId)).toEqual(["c2"]);
    expect(focus?.resources.occupied).toEqual([]);
    expect(focus?.resources.outsideRelease.authors).toEqual([{ attemptId: "analysis-c2", at: null }]);
    const { input } = pipelineInputs(focus!, 33000, false, peers);
    expect(input.campaigns).toEqual([{ id: "c1", started_ms: "1", last_author: ["3000", 1] }, { id: "c2", started_ms: "1", last_author: ["3000", 2] }]);
    expect(input.pools.find(pool => pool.id === "authors")).toMatchObject({ held_until_ms: [null] });
    expect(input.cards.some(card => card.id.includes("analysis-"))).toBe(false);
    st.port.run("UPDATE execution_attempt SET execution_state='finished' WHERE id='analysis-c1'");
    const launches: unknown[] = [];
    const service = createPipelineForecastService({ uow, now: () => 33000, schedule: data => {
      launches.push(data.campaigns?.find(campaign => campaign.id === "c1")?.last_author);
      return rust(data);
    } });
    expect(await service.read({ runIds: ["c1"] }, allowed)).toMatchObject({ ok: true });
    const calls = launches.length;
    expect(calls).toBeGreaterThan(0);
    expect(await service.read({ runIds: ["c1"] }, allowed)).toMatchObject({ ok: true });
    expect(launches).toHaveLength(calls);
    st.port.run("UPDATE execution_attempt SET created_at=4000 WHERE id='analysis-c1'");
    expect(await service.read({ runIds: ["c1"] }, allowed)).toMatchObject({ ok: true });
    expect(launches.at(-1)).toEqual(["4000", 1]);
  } finally { close(); st.close(); }
});

it.each([
  [90000, 300000, [90000, 180000]],
  [90000, 120000, [90000, 120000]],
  [10000, 100000, [30000, 60000]],
  [90000, 20000, [20000, 20000]],
] as const)("ограничивает грубый остаток при затратах %i мс и лимите через %i мс", (spent, remaining, expected) => {
  expect(exhaustedRemaining(spent, remaining)).toEqual(expected);
});

it("две заявки делят места с известным остатком, запасом и открытым вопросом", async () => {
  const { st, uow, plan } = forecastWorld();
  let close: () => void = () => undefined;
  const schedule = createPipelineForecastCore({ onDispose: fn => { close = () => { void fn(); }; } }, createRustCore);
  try {
    plan(1);
    st.port.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p2','Соседний проект',1,1,'seed')");
    st.port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('c2','p2','Соседняя заявка','active',1,1,'seed')");
    st.port.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,started_at,created_at,updated_at,created_by) VALUES ('c2','forecast',1,'imperium/c2','running','build',1,1,1,'seed')");
    for (const [id, phase] of [["other-plan", "accepted"], ["other-work", "work"]]) {
      st.port.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES (?,'c2','p2',?,?,'runnable',1,1,'seed')",[id, id, phase]);
    }
    st.port.run("INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,round,plan_round,plan_json,created_at,updated_at,created_by) SELECT 'other-plan','c2','plan','work',1,1,plan_json,1,1,'seed' FROM pipeline_card WHERE task_id='plan-1'");
    st.port.run("INSERT INTO acceptance (id,task_id,by_identity,result,created_at,updated_at,created_by) VALUES ('other-accepted','other-plan','owner','accepted',1,1,'seed')");
    st.port.run("INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,plan_key,round,created_at,updated_at,created_by) VALUES ('other-work','c2','build','work','work-0',1,1,1,'seed')");
    st.port.run("INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,thread_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by) VALUES ('other-attempt','other-work','as1',1,'n1','h1','other-thread',1,1,'running',3000,3000,'seed')");
    st.port.run("UPDATE task SET current_attempt_id='other-attempt' WHERE id='other-work'");
    st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('team.max_executors','1',1,1,'seed')");
    let now = 33000;
    const service = createPipelineForecastService({ uow, now: () => now, schedule });
    const read = () => service.read({ ...query, runIds: ["c1", "c2"] }, (_, project) => project === "p1");
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      runId: "c1", ready: { p50: { status: "value", at: 201000 } },
    }] } });
    now = 123000;
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "value", at: 343000 }, p90: { status: "value", at: 463000 },
        assumptions: expect.arrayContaining(["estimate_exceeded"]) },
    }] } });
    st.port.run("UPDATE pipeline_card SET plan_json=json_remove(plan_json,'$.cards[0].estimate') WHERE task_id='other-plan'");
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "value", at: 3703000 }, assumptions: expect.arrayContaining(["card_time_limit"]) },
    }] } });
    st.port.run("UPDATE execution_attempt SET execution_state='awaiting_input' WHERE id='other-attempt'");
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, blockers: [expect.objectContaining({ code: "pool_release_unknown" })] },
    }] } });
    st.port.run("UPDATE meta SET value='2' WHERE key='team.max_executors'");
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "value", at: 223000 } },
    }] } });
    st.port.run(`UPDATE pipeline_card SET plan_json=json_set(plan_json, '$.cards[1]',
      json_set(json_extract(plan_json,'$.cards[0]'),'$.key','work-1','$.estimate.author',json('[98,98,98]'))) WHERE task_id='other-plan'`);
    st.port.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('other-running','c2','p2','Работа','work','runnable',1,1,'seed')");
    st.port.run("INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,plan_key,round,created_at,updated_at,created_by) VALUES ('other-running','c2','build','work','work-1',1,1,1,'seed')");
    st.port.run("INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,thread_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by) VALUES ('running','other-running','as1',1,'n1','h1','running-thread',1,1,'running',100000,100000,'seed')");
    st.port.run("UPDATE task SET current_attempt_id='running' WHERE id='other-running'");
    const projected = await read();
    expect(projected).toMatchObject({ ok: true, value: { forecasts: [{ ready: { p50: { status: "value", at: 298000 } } }] } });
    expect(JSON.stringify(projected)).not.toContain("other-running");
    const waits = uow.run(tx => {
      noteAttemptWait(tx, "c2", "running", true, 102000);
      noteAttemptWait(tx, "c2", "running", false, 112000);
    });
    expect(waits).toMatchObject({ ok: true });
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{ ready: { p50: { status: "value", at: 308000 } } }] } });

    st.port.run("UPDATE task SET phase='review' WHERE id='other-running'");
    st.port.run("UPDATE pipeline_card SET plan_json=json_set(plan_json,'$.cards[1].estimate.verify',json('[[8,8,8]]')) WHERE task_id='other-plan'");
    st.port.run("UPDATE pipeline_card SET plan_json=json_set(plan_json,'$.cards[0].estimate.author',json('[1,1,1]')) WHERE task_id='plan-1'");
    st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('team.max_reviewers','1',1,1,'seed')");
    st.port.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('other-review','c2','p2','Ревью','work','runnable',1,1,'seed')");
    st.port.run(`INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,subject_task_id,step,round,created_at,updated_at,created_by)
      VALUES ('other-review','c2','build','verify','other-running',0,1,1,1,'seed')`);
    st.port.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,thread_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
      VALUES ('reviewing','other-review','as1',1,'n1','h1','review-thread',1,1,'running',120000,120000,'seed')`);
    st.port.run("UPDATE task SET current_attempt_id='reviewing' WHERE id='other-review'");
    expect(await read()).toMatchObject({ ok: true, value: { forecasts: [{ ready: { p50: { status: "value", at: 130000 } } }] } });
  } finally {
    close();
    st.close();
  }
});

it("исчерпанная оценка автора даёт два срока очереди с учётом лимита карточки", async () => {
  const { st, uow, plan } = forecastWorld();
  let close: () => void = () => undefined;
  const schedule = createPipelineForecastCore({ onDispose: fn => { close = () => { void fn(); }; } }, createRustCore);
  try {
    plan(2, true);
    st.port.run("INSERT INTO meta (key,value,created_at,updated_at,created_by) VALUES ('team.max_executors','1',1,1,'seed')");
    st.port.run("INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,host_id,thread_id,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by) VALUES ('active','work-0','as1',1,'n1','h1','active-thread',1,1,'running',3000,3000,'seed')");
    st.port.run("UPDATE task SET current_attempt_id='active',phase='work' WHERE id='work-0'");
    st.port.run("UPDATE pipeline_card SET plan_json=json_set(plan_json,'$.cards[0].estimate.author',json('[60,60,60]')) WHERE task_id='plan-1'");
    const service = createPipelineForecastService({ uow, now: () => 93000, schedule });
    expect(await service.read(query, allowed)).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "value", remainingMs: 190000 }, p90: { status: "value", remainingMs: 280000 },
        assumptions: expect.arrayContaining(["estimate_exceeded"]) },
    }] } });
    st.port.run(`INSERT INTO pipeline_version (pipeline_id,version,body_json,created_at,updated_at,created_by)
      SELECT pipeline_id,2,json_set(body_json,'$.stages[1].cardMinutes',4),1,1,'seed'
      FROM pipeline_version WHERE pipeline_id='forecast' AND version=1`);
    st.port.run("UPDATE pipeline_run SET version=2 WHERE campaign_id='c1'");
    expect(await service.read(query, allowed)).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "value", remainingMs: 190000 }, p90: { status: "value", remainingMs: 250000 },
        assumptions: expect.arrayContaining(["estimate_exceeded"]) },
    }] } });
    st.port.run("UPDATE execution_attempt SET execution_state='awaiting_input' WHERE id='active'");
    st.port.run("UPDATE meta SET value='2' WHERE key='team.max_executors'");
    const waiting = await service.read(query, allowed);
    expect(waiting).toMatchObject({ ok: true, value: { forecasts: [{
      ready: { p50: { status: "unknown" }, blockers: expect.arrayContaining([expect.objectContaining({ code: "waiting_owner", cardId: "work-0" })]) },
    }] } });
    expect(waiting.ok && waiting.value.forecasts[0]?.cards.find(card => card.cardId === "work-1")?.forecast.p50)
      .toEqual({ status: "value", at: 193000, remainingMs: 100000 });
  } finally {
    close();
    st.close();
  }
});
