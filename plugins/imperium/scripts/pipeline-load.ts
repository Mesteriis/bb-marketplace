// Из каталога плагина: node_modules/.bin/esbuild scripts/pipeline-load.ts --bundle --platform=node --format=esm --packages=external --outfile=node_modules/.cache/pipeline-load.mjs
// Затем: node node_modules/.cache/pipeline-load.mjs 50 50000. Каждый запуск получает свою временную SQLite.
import assert from "node:assert/strict";
import { startImperium } from "../src/adapters/bb/imperium-start.ts";
import { createHostSql } from "../src/adapters/bb/storage.ts";
import { createPipelineSection } from "../src/composition/pipeline.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import type { SqlPort } from "../src/core/storage/sql-port.ts";
import { createStorageHost } from "../tests/support/fake-storage-host.ts";
import { createTransportsHost, type TransportsHost } from "../tests/support/transports-host.ts";

const now = Date.now();
const model = "claude-sonnet-5-6";
const definition = developmentPipeline(() => ({ provider_id: "claude-code", model_id: model })).definition;

function base(port: SqlPort) {
  port.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p1','Север',?,?, 'стенд'), ('p2','Юг',?,?, 'стенд')", [now, now, now, now]);
  port.run("INSERT INTO pipeline (id,name,state,head_version,created_at,updated_at,created_by) VALUES ('development','Разработка','active',1,?,?,'стенд')", [now, now]);
  port.run("INSERT INTO pipeline_version (pipeline_id,version,body_json,created_at,updated_at,created_by) VALUES ('development',1,?,?,?,'стенд')", [JSON.stringify(definition), now, now]);
}

function addRun(port: SqlPort, index: number, done: boolean) {
  const id = `r${index}`;
  const project = index % 2 === 0 ? "p1" : "p2";
  const stage = done ? "dev-build" : "dev-requirements";
  const role = done ? "imperium-developer" : "imperium-analyst";
  port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES (?,?,?,?,?,?,'стенд')",
    [id, project, `Заявка ${index}`, done ? "completed" : "active", now, now]);
  port.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,stage_key,limits_json,started_at,ended_at,result,created_at,updated_at,created_by)
    VALUES (?,'development',1,?,?,?,?,?,?,?,?,?,'стенд')`,
    [id, `imperium/${id}`, done ? "done" : "running", stage, JSON.stringify(definition.limits), now, done ? now : null, done ? "merged" : null, now, now]);
  for (let n = 1; n <= (done ? 50 : 1); n++) {
    const task = `${id}-${n}`;
    port.run("INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES (?,?,?,?,?,'runnable',?,?,'стенд')",
      [task, id, project, `Карточка ${n}`, done ? "accepted" : "work", now, now]);
    port.run("INSERT INTO pipeline_card (task_id,campaign_id,stage_key,kind,plan_key,role,round,no,created_at,updated_at,created_by) VALUES (?,?,?,'work',?,?,1,?,?,?,'стенд')",
      [task, id, stage, task, role, n, now, now]);
    if (done) port.run("INSERT INTO acceptance (id,task_id,by_identity,result,created_at,updated_at,created_by) VALUES (?,?,'owner','accepted',?,?,'стенд')",
      [`accept-${task}`, task, now - index * 100 - n, now]);
  }
}

function addActiveAttempt(port: SqlPort, index: number, node: string, thread: string) {
  const task = `r${index}-1`;
  const assignment = `assignment-${task}`;
  const attempt = `attempt-${task}`;
  port.run(`INSERT INTO assignment (id,task_id,profile_revision_id,assignee_node_id,authority_json,state,created_at,updated_at,created_by)
    VALUES (?,?,'роль стенда',?,'{}','active',?,?,'стенд')`, [assignment, task, node, now, now]);
  port.run(`INSERT INTO execution_attempt (id,task_id,assignment_id,attempt_no,node_id,thread_node_id,thread_id,provider_id,model,
    fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by) VALUES (?,?,?,1,?,?,?,'claude-code',?,0,1,'running',?,?,'стенд')`,
    [attempt, task, assignment, node, node, thread, model, now, now]);
  port.run("UPDATE task SET current_attempt_id = ?, current_assignment_id = ? WHERE id = ?", [attempt, assignment, task]);
}

function activeThreads(host: TransportsHost) {
  return ["p2", "p1", "p2"].map((projectId) => {
    const id = host.fake.controls.seedForeignThread({ projectId, originPluginId: null, providerId: "claude-code" });
    assert.ok(host.fake.controls.beginTurn(id));
    return id;
  });
}

function addEvents(port: SqlPort, count: number, done: number) {
  port.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < ?)
    INSERT INTO event (id,origin_node_id,origin_seq,source_ts,received_ts,confidence,actor_json,action,entity_refs_json,result,payload_json,created_at,updated_at,created_by)
    SELECT 'event-'||i,'журнал стенда',i,?+i,?+i,'observed','{"kind":"user","id":"owner"}',
      CASE i%4 WHEN 0 THEN 'task.transition' WHEN 1 THEN 'result.report' WHEN 2 THEN 'check.run' ELSE 'review.request' END,
      json_array(json_object('type','task','id','r'||(1+i%CAST(? AS INTEGER))||'-'||(1+(i/CAST(? AS INTEGER))%50),'rev',1),
        json_object('type','campaign','id','r'||(1+i%CAST(? AS INTEGER)),'rev',1)),
      'ok',json_object('note','Синтетическое событие журнала','number',i),?,?, 'стенд' FROM n`,
    [count, now, now, done, done, done, now, now]);
}

function bytes(port: SqlPort) {
  return port.get<{ bytes: number }>("SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()")!.bytes;
}

async function measure(take: () => Promise<unknown>) {
  await take();
  const times: number[] = [];
  const sizes: number[] = [];
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    const answer = await take();
    times.push(performance.now() - start);
    sizes.push(answer === undefined ? 0 : Buffer.byteLength(JSON.stringify(answer)));
  }
  return { ms: times.toSorted((a, b) => a - b)[2], bytes: sizes.toSorted((a, b) => a - b)[2], samplesMs: times };
}

async function bench(done: number, events: number) {
  const storage = createStorageHost({ directory: false });
  const host = createTransportsHost(storage);
  const threads = activeThreads(host);
  let turn: (() => Promise<void>) | undefined;
  const manualPipeline = createPipelineSection((tick) => {
    turn = tick;
    return () => { turn = undefined; };
  });
  const participants = imperiumParts.participants.filter(({ section }) => section !== "pipeline-seed")
    .map((part) => part.section === "pipeline" ? manualPipeline : part);
  const started = await startImperium(host.bb, { ...imperiumParts, participants, presence: undefined });
  const db = createHostSql(storage.storage);
  try {
    assert.equal(started.status().outcome, "ready");
    assert.ok(turn);
    const tick = turn;
    const port = db.port;
    base(port);
    const node = port.get<{ value: string }>("SELECT value FROM meta WHERE key = 'node_id'")!.value;
    port.transaction(() => threads.forEach((thread, position) => {
      const index = -position - 1;
      addRun(port, index, false);
      addActiveAttempt(port, index, node, thread);
    }));
    const initialBytes = bytes(port);
    port.transaction(() => { for (let n = 1; n <= done; n++) addRun(port, n, true); });
    const beforeJournalBytes = bytes(port);
    addEvents(port, events, done);
    const databaseBytes = bytes(port);
    const results: Record<string, Awaited<ReturnType<typeof measure>>> = {};
    for (const [name, input] of [["view.cards", {}], ["view.runs", {}], ["view.run", { runId: "r1" }], ["view.journal", { projectId: "p1" }]] as const) {
      results[name] = await measure(async () => {
        const answer = await host.callRpc(name, input);
        if (!answer.ok) throw new Error(`${name}: ${answer.code}`);
        if (name === "view.cards") assert.equal(answer.value.doneTotal, done * 50);
        if (name === "view.runs") assert.equal(answer.value.runs.length, done + 3);
        if (name === "view.run") assert.equal(answer.value.cards.length, 50);
        if (name === "view.journal") assert.equal(answer.value.rows.length, 50);
        return answer;
      });
    }
    results.tick = await measure(tick);
    assert.equal(port.get("SELECT count(*) AS n FROM pipeline_run WHERE state = 'running'")?.n, 3);
    assert.deepEqual(host.logs.filter((log) => log.includes("Конвейер: проход не завершён")), []);
    return { done, events, databaseBytes, bytesPerCompletedRun: (beforeJournalBytes - initialBytes) / done, journalBytes: databaseBytes - beforeJournalBytes, results };
  } finally {
    await host.unload();
    db.release();
    storage.dispose();
  }
}

const done = Number(process.argv[2]);
const events = Number(process.argv[3]);
assert.ok([10, 50, 200].includes(done) && [50_000, 200_000].includes(events), "Укажите число заявок (10, 50, 200) и событий (50000 или 200000)");
const start = performance.now();
const result = await bench(done, events);
console.log(JSON.stringify({ ...result, elapsedMs: performance.now() - start }));
