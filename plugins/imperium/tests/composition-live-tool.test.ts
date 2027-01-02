import { join } from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { registerAgentConfiguration } from "../src/adapters/bb/agent-config.ts";
import { createLiveEvidence } from "../src/adapters/bb/live-evidence.ts";
import { createLiveHostHandlers } from "../src/adapters/bb/live-host.ts";
import { registerLiveTool } from "../src/adapters/bb/live-tool.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { addCard, createRun, saveVersion, startRun } from "../src/core/orchestration/pipeline/store.ts";
import type { LiveBasis } from "../src/core/ports/live.ts";
import { bindLiveAttempt, readLiveAttempt } from "../src/core/storage/live-store.ts";
import { requirementBasis } from "../src/core/storage/pipeline-requirement-facts.ts";
import { markRequirementsRun, saveRequirementsEdition } from "../src/core/storage/pipeline-requirements.ts";
import { wholeCheckKey } from "../src/core/storage/pipeline-whole-check.ts";
import { readPassport } from "../src/core/storage/project-passport.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { meta, owned, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { bbOfSource, createSandbox, OWN_HOST, type Sandbox } from "./support/p3c-repo-facts.ts";
import { fakeSource } from "./support/projects-kit.ts";

const boxes: Sandbox[] = [];
afterEach(async () => { await unloadAll(); for (const box of boxes.splice(0)) box.close(); });
afterAll(disposeStorageHosts);

const providerId = "claude-code";
const projectId = "bb-live";

function prepareDatabase(h: Awaited<ReturnType<typeof owned>>["h"], head: string, threadId: string): LiveBasis {
  const uow = createUnitOfWork(sql(h), () => null);
  const node = meta(h, "node_id");
  const by = { actor: "seed", now: 100 };
  const pipeline = developmentPipeline(family => ({ provider_id: providerId, model_id: `claude-${family}-5-6` }));
  const written = uow.run(tx => {
    expect(saveVersion(tx, { ...pipeline, base_version: 0 }, by)).toMatchObject({ ok: true });
    createRun(tx, { campaign_id: "c1", pipeline_id: pipeline.id, branch: "imperium/c1" }, by);
    startRun(tx, "c1", by);
    markRequirementsRun(tx, "c1", by);
    tx.run("UPDATE pipeline_run SET stage_key='dev-acceptance' WHERE campaign_id='c1'");
    tx.run("INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('b1','p1',?,?,'active',1,1,'seed')", [node, projectId]);
    for (const [id, stage, phase, kind, step] of [
      ["req", "dev-requirements", "review", "work", null], ["plan", "dev-plan", "accepted", "work", null],
      ["summary", "dev-acceptance", "work", "summary", null], ["live", "dev-acceptance", "work", "verify", -2],
    ] as const) {
      tx.run("INSERT INTO task(id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES (?,'c1','p1',?,?,'runnable',1,1,'seed')", [id, id, phase]);
      addCard(tx, { task_id: id, campaign_id: "c1", stage_key: stage, kind, step, round: 1, plan_key: null,
        role: id === "live" ? "imperium-acceptor" : null, label: null, what: null, commands: null, subject_task_id: id === "live" ? "summary" : null }, by);
    }
    const revision = { taskId: "req", round: 1, head, path: "requirements.md", fileHash: "hash" };
    tx.run("UPDATE pipeline_card SET head_commit=? WHERE task_id='req'", [head]);
    saveRequirementsEdition(tx, "c1", revision, { ok: true, items: [{ id: "R1", title: "Пробный ответ", check: "Открыть", expected: "200", notes: [], missing: [] }] }, by);
    tx.run("UPDATE task SET phase='accepted' WHERE id='req'");
    tx.run("UPDATE pipeline_card SET head_commit=?,plan_round=1,plan_json=? WHERE task_id='plan'",
      [head, JSON.stringify({ ok: true, requirementsRevision: revision, cards: [{ key: "work", covers: ["R1"] }] })]);
    tx.run("INSERT INTO assignment(id,task_id,profile_revision_id,assignee_node_id,authority_json,state,created_at,updated_at,created_by) VALUES ('s1','live','r1',?,'{}','active',1,1,'seed')", [node]);
    tx.run("INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,thread_node_id,thread_id,base_commit,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by) VALUES ('a1','live','s1',1,?,?,?,?,0,1,'running',1,1,'seed')",
      [node, node, threadId, head]);
    tx.run("UPDATE task SET current_attempt_id='a1',current_assignment_id='s1' WHERE id='live'");
    const basis = requirementBasis(tx, "c1");
    if (!basis) throw new Error("Не закреплены требования");
    tx.run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')",
      [wholeCheckKey("c1"), JSON.stringify({ runId: "c1", candidateHead: head, basis, outcome: "pass", checks: [] })]);
    const at = { campaignId: "c1", attemptId: "a1", head, basis, round: 1 };
    expect(bindLiveAttempt(tx, at, [{ id: "R1", level: "запуск" }])).toBe(true);
    return at;
  });
  if (!written.ok) throw new Error(written.error.code);
  return written.value;
}

it("зарегистрированный инструмент даётся текущему приёмщику этой вершины и останавливается после паузы или выхода", async () => {
  const box = createSandbox();
  boxes.push(box);
  const path = await box.repo("app");
  box.write(join(path, "server.cjs"), "if (process.argv[3] !== process.env.PORT) process.exit(1); require('node:http').createServer((_q,r)=>r.end('Проба')).listen(+process.env.PORT, '127.0.0.1')");
  const head = await box.commit(path, "Сервер");
  const machine = createLiveHostHandlers({ chrome: null });
  const repo = bbOfSource(fakeSource(), "probe-node");
  repo.hosts.experimental_client = (() => ({ call: (name: keyof typeof machine, input: never, options: { signal: AbortSignal }) =>
    machine[name](input, { signal: options.signal, experimental_paths: { dataDir: box.path() } }) })) as never;
  const ready = vi.fn();
  const action = vi.fn();
  const { h } = await owned({ participants: [...imperiumParts.participants.filter(part => part.section !== "transports" && part.section !== "pipeline"), {
    section: "live-probe", transports: context => {
      const evidence = createLiveEvidence(context.storage.uow);
      registerLiveTool(context, { readAttempt: readLiveAttempt, evidence: {
        ...evidence,
        ready: (at, session) => { ready(at, session); return evidence.ready(at, session); },
        act: (at, session, kind) => { action(at, session, kind); return evidence.act(at, session, kind); },
      } });
      registerAgentConfiguration(context, { idea: false, classify: false, live: readLiveAttempt });
    },
  }] }, { repo, getThread: async read => ({ ...await read(), providerId, environmentId: "env-live" }),
    areas: { environments: { get: async () => ({ hostId: OWN_HOST, path, branchName: null }) } } });
  const threadId = h.fake.controls.seedForeignThread({ projectId, providerId, originPluginId: "imperium" });
  expect(await h.bb.sdk.threads.get({ threadId })).toMatchObject({ id: threadId, projectId, providerId, environmentId: "env-live" });
  const initial = prepareDatabase(h, head, threadId);
  const tool = async (input: unknown, caller = threadId) => JSON.parse((await h.callTool("imperium_live", input, { threadId: caller, projectId })).content[0].text);
  const launch = { action: "start", head, command: "node server.cjs --port {PORT}" };
  expect(h.configure(threadId, providerId, { projectId }).tools).toContain("imperium_live");
  expect(h.configure(threadId, "gemini", { projectId }).tools).not.toContain("imperium_live");
  expect(await tool(launch, "другой-тред")).toEqual({ ok: false, reason: "not_current_acceptor" });
  expect(await tool({ ...launch, head: "f".repeat(40) })).toEqual({ ok: false, reason: "not_current_acceptor" });
  expect(await tool({ ...launch, command: "node server.cjs --port 0" })).toMatchObject({ ok: false, reason: "application_start_failed",
    message: "Приложение завершилось до готовности" });
  expect(readPassport(sql(h), "p1").run).toBeNull();
  const started = await tool(launch);
  expect(started, JSON.stringify(started)).toMatchObject({ ok: true, browser: false, recorded: true });
  expect(await tool({ action: "wait", head })).toMatchObject({ ok: true, state: "ready", port: started.port });
  expect(ready).toHaveBeenCalledTimes(1);
  expect(readPassport(sql(h), "p1").run).toEqual({ command: "node server.cjs --port {PORT}", ready: "/", stop: null, by: "agent" });
  expect(await tool({ action: "act", head, act: { kind: "http", path: "/" } })).toEqual({ ok: true, status: 200, text: "Проба" });
  expect(action).toHaveBeenCalledExactlyOnceWith(initial, expect.any(String), "http");
  const url = `http://127.0.0.1:${started.port}/`;
  const db = sql(h);
  db.run("UPDATE pipeline_run SET state='paused' WHERE campaign_id='c1'");
  await vi.waitFor(async () => { await expect(fetch(url, { signal: AbortSignal.timeout(250) })).rejects.toThrow(); }, { timeout: 5_000 });
  expect(await tool(launch)).toEqual({ ok: false, reason: "not_current_acceptor" });
  db.run("UPDATE pipeline_run SET state='running' WHERE campaign_id='c1'");
  const resumed = await tool({ action: "start", head });
  expect(resumed).toMatchObject({ ok: true });
  await h.threadSettled(threadId);
  await expect(fetch(`http://127.0.0.1:${resumed.port}/`, { signal: AbortSignal.timeout(250) })).rejects.toThrow();
  const cancelled = await tool(launch);
  expect(cancelled).toMatchObject({ ok: true });
  db.run("UPDATE task SET current_attempt_id=NULL WHERE id='live'");
  expect(await tool(launch)).toEqual({ ok: false, reason: "not_current_acceptor" });
  await vi.waitFor(async () => {
    await expect(fetch(`http://127.0.0.1:${cancelled.port}/`, { signal: AbortSignal.timeout(250) })).rejects.toThrow();
  }, { timeout: 5_000 });

  for (const [round, task, attempt] of [[2, "live-2", "a2"], [3, "live-3", "a3"]] as const) {
    const acceptor = h.fake.controls.seedForeignThread({ projectId, providerId, originPluginId: "imperium" });
    const written = createUnitOfWork(db, () => null).run(tx => {
      const by = { actor: "seed", now: 100 };
      tx.run("UPDATE pipeline_run SET stage_key='dev-build' WHERE campaign_id='c1'");
      tx.run("UPDATE task SET phase='accepted' WHERE id=? AND campaign_id='c1'", [round === 2 ? "live" : "live-2"]);
      tx.run("INSERT INTO task(id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES (?,'c1','p1',?,'work','runnable',1,1,'seed')", [task, task]);
      addCard(tx, { task_id: task, campaign_id: "c1", stage_key: "dev-acceptance", kind: "verify", step: -2, round, plan_key: null,
        role: "imperium-acceptor", label: null, what: null, commands: null, subject_task_id: "summary" }, by);
      tx.run(`INSERT INTO assignment(id,task_id,profile_revision_id,assignee_node_id,authority_json,state,created_at,updated_at,created_by)
        SELECT ?,?,profile_revision_id,assignee_node_id,'{}','active',1,1,'seed' FROM assignment WHERE id='s1'`, [task, task]);
      tx.run(`INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,thread_node_id,thread_id,base_commit,fence_epoch,fence_attempt,execution_state,created_at,updated_at,created_by)
        SELECT ?,?,?,1,node_id,thread_node_id,?,base_commit,0,1,'running',1,1,'seed' FROM execution_attempt WHERE id='a1'`,
      [attempt, task, task, acceptor]);
      tx.run("UPDATE task SET current_attempt_id=?,current_assignment_id=? WHERE id=?", [attempt, task, task]);
      return bindLiveAttempt(tx, { ...initial, attemptId: attempt, round }, [{ id: "R1", level: "запуск" }]);
    });
    expect(written).toEqual({ ok: true, value: true });
    expect(h.configure(acceptor, providerId, { projectId }).tools).toContain("imperium_live");
    expect(await tool({ action: "wait", head }, threadId)).toEqual({ ok: false, reason: "not_current_acceptor" });
    const started = await tool(launch, acceptor);
    expect(started).toMatchObject({ ok: true, browser: false, recorded: true });
    if (round === 2) {
      expect(await tool({ action: "stop", head }, acceptor)).toEqual({ ok: true });
    } else {
      await h.unload();
      await expect(fetch(`http://127.0.0.1:${started.port}/`, { signal: AbortSignal.timeout(250) })).rejects.toThrow();
    }
  }
});
