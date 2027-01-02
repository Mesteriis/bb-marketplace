import { afterAll, afterEach, expect, it } from "vitest";
import { developmentPipeline } from "../src/core/orchestration/pipeline/builtin-development.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { addCard, startRun } from "../src/core/orchestration/pipeline/store.ts";
import { deleteRequest } from "../src/core/storage/delete-request.ts";
import { ruleOffers } from "../src/core/storage/project-rules.ts";
import { reopenReviewAnswers, saveReviewFindings } from "../src/core/storage/review-findings.ts";
import { createUnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { owned, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { OPEN_LAYERS } from "./support/ops-kit.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);

it("владелец сохраняет и убирает правило по ревизии без подтверждения", async () => {
  const { h } = await owned();
  const projectId = "p1";
  expect(await h.callRpc("view.project.rules", { projectId })).toEqual({ ok: true, value: { offers: [], rules: [] } });
  const added = await h.callRpc("project.rule.save", { projectId, action: "add", text: "Закрывай файлы", command: "make check" });
  expect(added).toMatchObject({ ok: true, value: { rules: [{ text: "Закрывай файлы", command: "make check", rev: 1 }] } });
  const id = added.value.rules[0].id;
  expect(await h.callRpc("project.rule.save", { projectId, action: "remove", id, rev: 1 })).toEqual({
    ok: true, value: { offers: [], rules: [] },
  });
  expect(await h.callRpc("project.rule.save", { projectId, action: "edit", id, rev: 1, text: "Вернуть" })).toEqual({
    ok: false, code: "stale_revision",
  });
  expect(sql(h).all("SELECT state,text,command,rev FROM project_rule")).toEqual([{ state: "dismissed", text: null, command: null, rev: 2 }]);
});

it("при четырнадцати правилах две записи занимают только одно свободное место", async () => {
  const { h } = await owned();
  const projectId = "p1";
  for (let index = 0; index < 14; index++) {
    expect(await h.callRpc("project.rule.save", { projectId, action: "add", text: `Правило ${index}` })).toMatchObject({ ok: true });
  }
  const results = await Promise.all([
    h.callRpc("project.rule.save", { projectId, action: "add", text: "Последнее правило" }),
    h.callRpc("project.rule.save", { projectId, action: "add", text: "Ещё одно правило" }),
  ]);
  expect(results.map(result => result.ok).sort()).toEqual([false, true]);
  expect(results.find(result => !result.ok)).toEqual({ ok: false, code: "rule_limit" });
  expect(sql(h).get("SELECT count(*) AS total FROM project_rule WHERE state='active'")).toEqual({ total: 15 });
});

it("RPC правил требует прав проекта и клиентского транспорта", async () => {
  const { h } = await owned({ loadSnapshot: createSnapshotLoader({ profileLayers: () => ({
    layers: { ...OPEN_LAYERS, project: { allow: "all", deny: [
      { action: "campaign.view", scope: { project: "p1" } }, { action: "project.bind", scope: { project: "p1" } },
    ] } }, invariantClass: "ordinary",
  }) }) });
  const projectId = "p1";
  expect(await h.callRpc("view.project.rules", { projectId })).toEqual({ ok: false, code: "not_found" });
  expect(await h.callRpc("project.rule.save", { projectId, action: "add", text: "Правило" })).toEqual({ ok: false, code: "permission_denied" });
  await expect(h.callRpc("project.rule.save", { projectId, action: "add", text: "Правило" }, { kind: "plugin" })).rejects.toThrow("transport_not_allowed");
  expect(sql(h).all("SELECT id FROM project_rule")).toEqual([]);
});

it("закрепляет правила на пуске обычной заявки и оставляет прежний снимок после правки", async () => {
  const { h } = await owned();
  const added = await h.callRpc("project.rule.save", { projectId: "p1", action: "add", text: "Проверяй ошибки закрытия" });
  const { id } = added.value.rules[0];
  const db = sql(h);
  db.run("INSERT INTO pipeline(id,name,state,head_version,created_at,updated_at,created_by) VALUES ('custom','Копия','active',1,1,1,'seed')");
  db.run("INSERT INTO pipeline_version(pipeline_id,version,body_json,created_at,updated_at,created_by) VALUES ('custom',1,?,1,1,'seed')",
    [JSON.stringify(developmentPipeline(family => ({ provider_id: "claude-code", model_id: `test-${family}` })).definition)]);
  db.run(`INSERT INTO pipeline_run(campaign_id,pipeline_id,branch,state,created_at,updated_at,created_by)
    VALUES ('c1','custom','imperium/c1','backlog',1,1,'seed')`);
  expect(createUnitOfWork(db, () => null).run(tx => startRun(tx, "c1", { now: 10, actor: "seed" }))).toEqual({ ok: true, value: true });
  expect(await h.callRpc("project.rule.save", { projectId: "p1", action: "edit", id, rev: 1, text: "Новая формулировка" })).toMatchObject({ ok: true });
  const saved = db.get<{ rules_json: string | null }>("SELECT rules_json FROM pipeline_run WHERE campaign_id='c1'")!;
  expect(JSON.parse(saved.rules_json ?? "null")).toEqual([{ id, text: "Проверяй ошибки закрытия" }]);
});

async function rulesWorld() {
  const { h } = await owned();
  const db = sql(h);
  const uow = createUnitOfWork(db, () => null);
  const stamp = { now: 10, actor: "seed" };
  const projectId = "p1";
  const back = (run: string, key: string, at: number, ref?: number, measured?: string) => {
    const taskId = `task-${key}`;
    const work = `review-${key}`;
    db.run(`INSERT OR IGNORE INTO campaign(id,project_id,title,state,created_at,updated_at,created_by)
      VALUES (?,?,'Заявка','active',1,1,'seed')`, [run, projectId]);
    db.run(`INSERT OR IGNORE INTO pipeline_run(campaign_id,pipeline_id,branch,state,created_at,updated_at,created_by)
      VALUES (?,'development',?,'stopped',1,1,'seed')`, [run, `imperium/${run}`]);
    expect(uow.run(tx => {
      addCard(tx, { task_id: taskId, campaign_id: run, stage_key: "dev-build", kind: "work", plan_key: key,
        role: null, label: null, what: null, commands: null, subject_task_id: null, step: null, round: 2 }, stamp);
      saveReviewFindings(tx, { work, taskId, round: 1, step: 0 }, [
        { place: `${key}.ts:7`, problem: "Не закрывает файл", need: "Проверить ошибку при закрытии" },
      ], []);
      addCard(tx, { task_id: work, campaign_id: run, stage_key: "dev-build", kind: "verify", plan_key: null,
        role: "imperium-reviewer", label: null, what: null, commands: null, subject_task_id: taskId, step: 0, round: 2 }, stamp);
      if (measured) {
        const head = "b".repeat(40);
        tx.run("UPDATE pipeline_card SET head_commit=? WHERE task_id=?", [head, taskId]);
        tx.run(`INSERT INTO pipeline_check(task_id,step,round,run_id,commit_sha,started_at,finished_at,outcome,created_at,updated_at,created_by)
          VALUES (?,2,2,?,?,1,2,'pass',1,1,'seed')`, [taskId, work, head]);
        tx.run(`INSERT INTO check_command_output(run_id,criterion_id,command,exit_code,timed_out,tail,duration_ms,created_at,updated_at,created_by)
          VALUES (?,'1',?,0,0,'',1,1,1,'seed')`, [work, measured]);
      }
      saveReviewFindings(tx, { work, taskId, round: 2, step: 0 }, [], [{
        no: 1, state: "fixed", note: `${key}.ts:7`, ...(ref === undefined ? {} : { rule: { ref, text: "Проверяй ошибки закрытия", command: measured ?? "echo wrong" } }),
      }]);
      tx.run("UPDATE pipeline_card SET verdict='pass',verdict_at=? WHERE task_id=?", [at, work]);
    })).toMatchObject({ ok: true });
  };
  const read = () => h.callRpc("view.project.rules", { projectId });
  return { h, db, uow, stamp, projectId, back, read };
}

it("две заявки предлагают правило, лишняя команда пропускается, повтор после отказа не предлагает снова", async () => {
  const { h, db, uow, stamp, projectId, back, read } = await rulesWorld();
  back("c1", "a", 1);
  back("c1", "extra", 2, 1);
  expect((await read()).value.offers).toEqual([]);
  back("c2", "repeat", 2, 1);
  const [offer] = (await read()).value.offers;
  expect(offer).toMatchObject({ text: "Проверяй ошибки закрытия", examples: [
    { runId: "c1", place: "extra.ts:7" }, { runId: "c2", place: "repeat.ts:7" },
  ] });
  expect(offer).not.toHaveProperty("command");
  expect(ruleOffers(db, "c1")).toEqual([]);
  expect(ruleOffers(db, "c2")).toMatchObject([{ text: "Проверяй ошибки закрытия" }]);
  expect(uow.run(tx => reopenReviewAnswers(tx, "review-repeat")).ok).toBe(true);
  expect((await read()).value.offers).toEqual([]);
  expect(await h.callRpc("project.rule.save", { projectId, action: "accept", id: offer.id, hash: offer.hash })).toEqual({ ok: false, code: "stale_offer" });
  back("c2", "b2", 4, 1, "make close-check");
  const [fresh] = (await read()).value.offers;
  expect(fresh.command).toBe("make close-check");
  expect(await h.callRpc("project.rule.save", { projectId, action: "dismiss", id: fresh.id, hash: fresh.hash })).toEqual({
    ok: true, value: { offers: [], rules: [] },
  });
  back("c3", "c", 5, 1);
  expect((await read()).value.offers).toEqual([]);

  back("c4", "d", 6);
  back("c5", "e", 7, 1);
  expect((await read()).value.offers).toMatchObject([{ examples: [{ runId: "c4" }, { runId: "c5" }] }]);
  expect(uow.run(tx => deleteRequest(tx, "c4", stamp), { immediate: true })).toEqual({ ok: true, value: { ok: true } });
  expect((await read()).value.offers).toEqual([]);
  expect(db.all("SELECT id,state FROM project_rule")).toEqual([{ id: fresh.id, state: "dismissed" }]);
});

it.each([
  ["dismiss", "dismissed", []],
  ["accept", "active", [{ text: "Проверяй ошибки закрытия", rev: 1 }]],
] as const)("решение %s переживает повторную сдачу номера и удаление заявки", async (action, state, rules) => {
  const { h, db, uow, stamp, projectId, back, read } = await rulesWorld();
  back("c1", "a", 1);
  back("c2", "b", 2, 1);
  const [offer] = (await read()).value.offers;
  expect(offer.examples.map((example: { runId: string }) => example.runId)).toEqual(["c1", "c2"]);
  expect(await h.callRpc("project.rule.save", { projectId, action, id: offer.id, hash: offer.hash }))
    .toMatchObject({ ok: true, value: { offers: [], rules } });

  expect(uow.run(tx => {
    tx.run("UPDATE pipeline_card SET verdict=NULL,verdict_at=NULL WHERE task_id='review-b'");
    reopenReviewAnswers(tx, "review-b");
  }).ok).toBe(true);
  expect(db.get("SELECT no,state,note FROM review_finding WHERE task_id='task-b'")).toEqual({ no: 1, state: "open", note: null });
  expect(uow.run(tx => {
    saveReviewFindings(tx, { work: "review-b", taskId: "task-b", round: 2, step: 0 }, [], [
      { no: 1, state: "fixed", note: "Файл закрывается на строке 10" },
    ]);
    tx.run("UPDATE pipeline_card SET verdict='pass',verdict_at=3 WHERE task_id='review-b'");
  }).ok).toBe(true);

  back("c3", "c", 4, 1);
  expect(ruleOffers(db, "c3")).toEqual([]);
  expect((await read()).value).toMatchObject({ offers: [], rules });

  expect(uow.run(tx => deleteRequest(tx, "c2", stamp), { immediate: true })).toEqual({ ok: true, value: { ok: true } });
  back("c4", "d", 5, 1);
  expect((await read()).value).toMatchObject({ offers: [], rules });
  expect(db.all("SELECT id,state FROM project_rule")).toEqual([{ id: offer.id, state }]);
});
