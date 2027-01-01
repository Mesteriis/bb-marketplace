import { afterEach, expect, it, vi } from "vitest";
import { host, openLayers, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";
import { imperiumParts } from "../src/composition/root.ts";
import type { TransportsContext } from "../src/adapters/bb/imperium-start.ts";
import { saveVersion } from "../src/core/orchestration/pipeline/store.ts";
import { tidyRefs } from "../src/adapters/bb/pipeline-tidy-refs.ts";
import { createStorageHost, disposeStorageHosts } from "./support/fake-storage-host.ts";

afterEach(async () => { await unloadAll(); disposeStorageHosts(); });

async function setup(denied: () => string | undefined = () => undefined) {
  const confirm = vi.fn(async () => "declined" as const);
  const h = host(createStorageHost());
  let context: TransportsContext | undefined;
  await start(h, { loadSnapshot: request => {
    const project = denied();
    return project !== undefined && request.scope.project === project ? undefined : openLayers(request);
  }, presence: { available: async () => ({ available: true }), confirm },
    participants: [...imperiumParts.participants, { section: "probe", transports: ctx => { context = ctx; } }],
  });
  const db = sql(h);
  db.run("UPDATE meta SET value='touchid' WHERE key='owner.confirm_mode'");
  db.run("INSERT OR IGNORE INTO meta(key,value,created_at,updated_at,created_by) VALUES ('owner.confirm_mode','touchid',1,1,'seed')");
  db.run(`INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Маяк',1,1,'seed')`);
  db.run(`INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES
    ('finished','p','Готовая','completed',1,1,'seed'), ('legacy','p','Текущие задачи','active',1,1,'seed'),
    ('active','p','Идущая','active',1,1,'seed')`);
  db.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES
    ('card','finished','p','Карточка','accepted','runnable',1,1,'seed'),
    ('old-card','legacy','p','Старая карточка','cancelled','runnable',1,1,'seed')`);
  db.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,seq,main_thread,created_at,updated_at,created_by) VALUES
    ('finished','pipe',1,'imperium/finished','done',1,'missing-thread',1,1,'seed'),
    ('active','pipe',1,'imperium/active','running',2,NULL,1,1,'seed')`);
  return { h, db, confirm, context: context! };
}

async function apply(h: ReturnType<typeof host>, ids: string[]) {
  const preview = await h.callRpc("request.delete.preview", { ids });
  return h.callRpc("request.delete.apply", { ids, fingerprint: preview.value.fingerprint });
}

it("панель одним подтверждением удаляет выбранные заявки и старую кампанию, без Touch ID", async () => {
  const { h, db, confirm } = await setup();
  expect(await h.callRpc("request.delete.preview", {})).toMatchObject({ ok: true, value: { rows: [
    { id: "finished", title: "Готовая", cards: 1 }, { id: "legacy", title: "Текущие задачи", cards: 1 },
  ] } });
  db.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by)
    VALUES ('card','finished','build','work',1,1,1,'seed')`);
  db.run(`INSERT INTO review_finding(task_id,no,round,step,place,problem,need,state)
    VALUES ('card',1,1,0,'main.ts:4','Нет проверки','Добавить проверку','open')`);
  const preview = await h.callRpc("request.delete.preview", { ids: ["finished", "legacy"] });
  const input = { ids: ["finished", "legacy"], fingerprint: preview.value.fingerprint };
  expect(await h.callRpc("request.delete.apply", input)).toEqual({ ok: true, value: { deleted: 2 } });
  expect(await h.callRpc("request.delete.apply", input)).toEqual({ ok: false, code: "request_changed" });
  expect(db.all("SELECT id FROM campaign ORDER BY id")).toEqual([{ id: "active" }]);
  expect(db.all("SELECT task_id FROM review_finding")).toEqual([]);
  expect(confirm).not.toHaveBeenCalled();
});

it("отказ в одной заявке сохраняет весь выбор и ничего не удаляет", async () => {
  const { h, db } = await setup();
  expect(await apply(h, ["finished", "active"])).toMatchObject({ ok: false, code: "request_changed" });
  expect(db.all("SELECT id FROM task ORDER BY id")).toEqual([{ id: "card" }, { id: "old-card" }]);
  await expect(h.callRpc("request.delete.apply", { ids: ["finished"], fingerprint: "a".repeat(64) }, { kind: "plugin" })).rejects.toThrow("transport_not_allowed");
  expect(h.toolNames().some(name => name.includes("delete"))).toBe(false);
  expect((await h.callCli(["delete", "finished"])).exitCode).not.toBe(0);
});

it("архивирует только тред заявки, не обращаясь к утраченному проекту BB", async () => {
  const { h, db } = await setup();
  const own = h.fake.controls.seedForeignThread({ projectId: "deleted-in-bb", originPluginId: "imperium" });
  const other = h.fake.controls.seedForeignThread({ projectId: "deleted-in-bb", originPluginId: "imperium" });
  h.fake.controls.confirmStop(own);
  db.run("UPDATE pipeline_run SET main_thread=? WHERE campaign_id='finished'", [own]);
  expect(await apply(h, ["finished"])).toEqual({ ok: true, value: { deleted: 1 } });
  expect((await h.fake.sdk.threads.get({ threadId: own })).archivedAt).not.toBeNull();
  expect((await h.fake.sdk.threads.get({ threadId: other })).archivedAt).toBeNull();
});

it("ошибка последнего удаления откатывает весь пакет вместе с разрешением триггерам", async () => {
  const { h, db } = await setup();
  db.run(`CREATE TRIGGER reject_legacy BEFORE DELETE ON campaign WHEN OLD.id='legacy'
    BEGIN SELECT RAISE(ABORT,'отказ теста'); END`);
  expect(await apply(h, ["finished", "legacy"])).toMatchObject({ ok: false });
  expect(db.all("SELECT id FROM campaign ORDER BY id")).toEqual([{ id: "active" }, { id: "finished" }, { id: "legacy" }]);
  expect(db.get("SELECT value FROM meta WHERE key='request:erase-in-progress'")).toBeUndefined();
});

it("пока уборка ветки читает проект, RPC просит повторить удаление", async () => {
  const { h, db, context } = await setup();
  db.run(`INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by)
    VALUES ('b','p',?,'bb-p','active',1,1,'seed')`, [context.nodeId]);
  db.run("UPDATE pipeline_run SET result='merged',result_head=? WHERE campaign_id='finished'", ["a".repeat(40)]);
  let enter!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  let release!: () => void;
  const wait = new Promise<undefined>(resolve => { release = () => resolve(undefined); });
  const cleaning = tidyRefs({ ...context, uow: context.storage.uow, now: () => 100_000, enabled: async () => true,
    signal: new AbortController().signal, machine: async () => { enter(); return wait; } });
  try {
    await Promise.race([entered, cleaning.then(() => { throw Error("Уборка не начала читать репозиторий"); })]);
    expect(await apply(h, ["finished"])).toEqual({ ok: false, code: "cleanup_busy" });
    expect(db.get("SELECT id FROM campaign WHERE id='finished'")).toEqual({ id: "finished" });
  } finally { release(); await cleaning; }
  expect(await apply(h, ["finished"])).toEqual({ ok: true, value: { deleted: 1 } });
});

it("не удаляет заявку, пока намерение фонового архивирования исполняется", async () => {
  const { h, db } = await setup();
  db.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('tidy','thread.archive','idempotent','{"threadId":"missing-thread","campaignId":"finished"}',
      'pipeline:tidy:delivery:missing-thread','inflight',1,1,'seed')`);
  expect(await apply(h, ["finished"])).toEqual({ ok: false, code: "effect_unsettled" });
  db.run("UPDATE outbox SET state='done' WHERE id='tidy'");
  expect(await apply(h, ["finished"])).toEqual({ ok: true, value: { deleted: 1 } });
});

it("старая кампания с незаконченной задачей не удаляется даже при конечном состоянии кампании", async () => {
  const { h, db } = await setup();
  db.run("UPDATE campaign SET state='completed' WHERE id='legacy'");
  db.run("UPDATE task SET phase='work' WHERE id='old-card'");
  expect(await h.callRpc("request.delete.preview", { ids: ["legacy"] })).toMatchObject({ ok: true, value: { rows: [] } });
  expect(await apply(h, ["legacy"])).toEqual({ ok: false, code: "request_changed" });
});

it.each(["agent", "automation"] as const)("субъект %s не может удалить заявку через RPC", async kind => {
  const h = host();
  await start(h, { subject: ctx => {
    const parts = imperiumParts.subject!(ctx);
    return { ...parts, boundary: { ...parts.boundary, establish: (reader, evidence, scope) => {
      const current = parts.boundary.establish(reader, evidence, scope);
      if (!current.ok) return current;
      return { ok: true, subject: { ...current.subject, actor: { ...current.subject.actor, kind } } };
    } } };
  } });
  expect(await h.callRpc("request.delete.preview", {})).toEqual({ ok: false, code: "permission_denied" });
  expect(await h.callRpc("request.delete.apply", { ids: ["finished"], fingerprint: "a".repeat(64) })).toEqual({ ok: false, code: "permission_denied" });
});

it("после удаления повтор исходной команды создания не воссоздаёт кампанию", async () => {
  const { h, db, context } = await setup();
  db.run(`INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by)
    VALUES ('b','p',?,'bb-p','active',1,1,'seed')`, [context.nodeId]);
  expect(context.storage.uow.run(tx => saveVersion(tx, { id: "p-replay", name: "Проверка повтора", base_version: 0, definition: {
    stages: [
      { key: "work", title: "Работа", kind: "agent", roles: [{ role: "imperium-developer", model: { provider_id: "claude-code", model_id: "m1" } }],
        permissionMode: "full", parallel: 1, verify: [], waitOwner: false, returns: 0, cardMinutes: 60 },
      { key: "owner", title: "Приёмка", kind: "owner" },
    ], limits: { cards: 10, runHours: 12 },
  } }, { actor: "seed", now: 1 }))).toEqual({ ok: true, value: { ok: true, version: 1 } });
  const body = {
    command_id: "01930000-0000-7000-8000-000000000057", correlation_id: "replay-test", scope: { project: "p" },
    payload: { title: "Текст для удаления", text: "Проверка", pipeline_id: "p-replay", start: false },
  };
  const initial = await h.callRpc("pipeline.run.create", body);
  expect(initial, JSON.stringify(initial.error)).toMatchObject({ status: "ok" });
  const created = db.get<{ id: string }>("SELECT id FROM campaign WHERE title='Текст для удаления'")!;
  db.run("UPDATE pipeline_run SET state='stopped' WHERE campaign_id=?", [created.id]);
  expect(await apply(h, [created.id])).toEqual({ ok: true, value: { deleted: 1 } });
  expect(await h.callRpc("pipeline.run.create", body)).toMatchObject({ status: "rejected", error: { code: "request_deleted" } });
  expect(await h.callRpc("pipeline.run.create", body)).toMatchObject({ status: "rejected", error: { code: "request_deleted" } });
  expect(db.get("SELECT id FROM campaign WHERE title='Текст для удаления'")).toBeUndefined();
});

it("отпечаток предпросмотра связывает подтверждение с заявкой и её состоянием", async () => {
  const { h, db } = await setup();
  const preview = await h.callRpc("request.delete.preview", { ids: ["finished"] });
  expect(preview.value.fingerprint).toMatch(/^[a-f0-9]{64}$/);
  expect(await h.callRpc("request.delete.apply", { ids: ["legacy"], fingerprint: preview.value.fingerprint }))
    .toEqual({ ok: false, code: "request_changed" });
  db.run("UPDATE campaign SET title='Другое название' WHERE id='finished'");
  expect(await h.callRpc("request.delete.apply", { ids: ["finished"], fingerprint: preview.value.fingerprint }))
    .toEqual({ ok: false, code: "request_changed" });
  expect(db.all("SELECT id FROM campaign ORDER BY id")).toEqual([{ id: "active" }, { id: "finished" }, { id: "legacy" }]);
});

it("отказ базы возвращает из архива тред этого вызова, ранее архивированный остаётся", async () => {
  const { h, db } = await setup();
  const own = h.fake.controls.seedForeignThread({ projectId: "p", originPluginId: "imperium" });
  const earlier = h.fake.controls.seedForeignThread({ projectId: "p", originPluginId: "imperium" });
  h.fake.controls.confirmStop(own);
  h.fake.controls.archiveThread(earlier);
  db.run("UPDATE pipeline_run SET main_thread=? WHERE campaign_id='finished'", [own]);
  db.run(`INSERT INTO coordinator_session (id,campaign_id,generation,thread_id,state,created_at,updated_at,created_by)
    VALUES ('old-thread','finished',1,?,'retired',1,1,'seed')`, [earlier]);
  db.run(`CREATE TRIGGER reject_legacy BEFORE DELETE ON campaign WHEN OLD.id='legacy'
    BEGIN SELECT RAISE(ABORT,'отказ теста'); END`);
  const preview = await h.callRpc("request.delete.preview", { ids: ["finished", "legacy"] });
  expect(await h.callRpc("request.delete.apply", { ids: ["finished", "legacy"], fingerprint: preview.value.fingerprint }))
    .toMatchObject({ ok: false });
  expect((await h.fake.sdk.threads.get({ threadId: own })).archivedAt).toBeNull();
  expect((await h.fake.sdk.threads.get({ threadId: earlier })).archivedAt).not.toBeNull();
});

it("сообщает об отказе возврата треда, если SDK не смог снять архив", async () => {
  const { h, db } = await setup();
  const thread = h.fake.controls.seedForeignThread({ projectId: "p", originPluginId: "imperium" });
  h.fake.controls.confirmStop(thread);
  db.run("UPDATE pipeline_run SET main_thread=? WHERE campaign_id='finished'", [thread]);
  db.run(`CREATE TRIGGER reject_delete BEFORE DELETE ON campaign BEGIN SELECT RAISE(ABORT,'отказ теста'); END`);
  vi.spyOn(h.fake.sdk.threads, "unarchive").mockRejectedValueOnce(Error("Отказ теста"));
  expect(await apply(h, ["finished"])).toEqual({ ok: false, code: "archive_rollback_failed" });
  expect(db.get("SELECT id FROM campaign WHERE id='finished'")).toEqual({ id: "finished" });
  expect((await h.fake.sdk.threads.get({ threadId: thread })).archivedAt).not.toBeNull();
});

it("после архивирования повторно проверяет показанное в транзакции и возвращает тред", async () => {
  const { h, db } = await setup();
  const thread = h.fake.controls.seedForeignThread({ projectId: "p", originPluginId: "imperium" });
  h.fake.controls.confirmStop(thread);
  db.run("UPDATE pipeline_run SET main_thread=? WHERE campaign_id='finished'", [thread]);
  const archive = h.fake.sdk.threads.archive.bind(h.fake.sdk.threads);
  vi.spyOn(h.fake.sdk.threads, "archive").mockImplementationOnce(async input => {
    const result = await archive(input);
    db.run("UPDATE campaign SET title='Изменена после предпросмотра' WHERE id='finished'");
    return result;
  });
  const preview = await h.callRpc("request.delete.preview", { ids: ["finished"] });
  expect(await h.callRpc("request.delete.apply", { ids: ["finished"], fingerprint: preview.value.fingerprint }))
    .toEqual({ ok: false, code: "request_changed" });
  expect(db.get("SELECT title FROM campaign WHERE id='finished'")).toEqual({ title: "Изменена после предпросмотра" });
  expect((await h.fake.sdk.threads.get({ threadId: thread })).archivedAt).toBeNull();
});

it("возвращает архивированный тред, если в ходе архивации он стал общим", async () => {
  const { h, db } = await setup();
  const thread = h.fake.controls.seedForeignThread({ projectId: "p", originPluginId: "imperium" });
  h.fake.controls.confirmStop(thread);
  db.run("UPDATE pipeline_run SET main_thread=? WHERE campaign_id='finished'", [thread]);
  const archive = h.fake.sdk.threads.archive.bind(h.fake.sdk.threads);
  vi.spyOn(h.fake.sdk.threads, "archive").mockImplementationOnce(async input => {
    const result = await archive(input);
    db.run("UPDATE pipeline_run SET main_thread=? WHERE campaign_id='active'", [thread]);
    return result;
  });
  expect(await apply(h, ["finished"])).toEqual({ ok: false, code: "request_changed" });
  expect(db.get("SELECT id FROM campaign WHERE id='finished'")).toEqual({ id: "finished" });
  expect((await h.fake.sdk.threads.get({ threadId: thread })).archivedAt).toBeNull();
});

it("при потерянном ответе проверяет, что тред действительно ушёл в архив", async () => {
  const { h, db } = await setup();
  const thread = h.fake.controls.seedForeignThread({ projectId: "p", originPluginId: "imperium" });
  h.fake.controls.confirmStop(thread);
  db.run("UPDATE pipeline_run SET main_thread=? WHERE campaign_id='finished'", [thread]);
  const archive = h.fake.sdk.threads.archive.bind(h.fake.sdk.threads);
  vi.spyOn(h.fake.sdk.threads, "archive").mockImplementationOnce(async input => {
    await archive(input);
    throw Error("Ответ архивации потерян");
  });
  expect(await apply(h, ["finished"])).toEqual({ ok: true, value: { deleted: 1 } });
  expect((await h.fake.sdk.threads.get({ threadId: thread })).archivedAt).not.toBeNull();
});

it("повтор настоящего чтения двух заявок не возвращает удалённую карточку", async () => {
  const { h, db, context } = await setup();
  db.run(`INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by)
    VALUES ('b','p',?,'bb-p','active',1,1,'seed')`, [context.nodeId]);
  db.run("UPDATE task SET phase='accepted' WHERE id='old-card'");
  const body = { command_id: "01930000-0000-7000-8000-000000000058", correlation_id: "read",
    scope: { project: "p" }, payload: {} };
  expect(await h.callRpc("view.filter", body)).toMatchObject({ status: "ok", entity_refs: [
    { type: "task", id: "card" }, { type: "task", id: "old-card" },
  ] });
  expect(await apply(h, ["finished"])).toEqual({ ok: true, value: { deleted: 1 } });
  expect(await h.callRpc("view.filter", body)).toMatchObject({ status: "rejected", error: { code: "request_deleted" } });
});

it("перечитывает владельца треда после проверки каскада перед вызовом архивации", async () => {
  const { h, db } = await setup();
  const thread = h.fake.controls.seedForeignThread({ projectId: "p", originPluginId: "imperium" });
  h.fake.controls.confirmStop(thread);
  db.run("UPDATE pipeline_run SET main_thread=? WHERE campaign_id='finished'", [thread]);
  const cascade = h.fake.sdk.threads.experimental_listCascade.bind(h.fake.sdk.threads);
  vi.spyOn(h.fake.sdk.threads, "experimental_listCascade").mockImplementationOnce(async input => {
    const result = await cascade(input);
    db.run("UPDATE pipeline_run SET main_thread=? WHERE campaign_id='active'", [thread]);
    return result;
  });
  const archive = vi.spyOn(h.fake.sdk.threads, "archive");
  expect(await apply(h, ["finished"])).toEqual({ ok: false, code: "request_changed" });
  expect(archive).not.toHaveBeenCalled();
});

it.each([null, ""])("удаляет через RPC заявку с обязательством и пустым тредом %j", async thread => {
  const { h, db } = await setup();
  db.run("UPDATE pipeline_run SET state='stopped' WHERE campaign_id='finished'");
  db.run("UPDATE task SET phase='cancelled',current_attempt_id='stopped-attempt',current_assignment_id='stopped-assignment' WHERE id='card'");
  db.run(`INSERT INTO execution_attempt(id,task_id,assignment_id,attempt_no,node_id,fence_epoch,fence_attempt,execution_state,thread_id,created_at,updated_at,created_by)
    VALUES ('stopped-attempt','card','stopped-assignment',1,'node',1,1,'stopped',?,1,1,'seed')`, [thread]);
  const get = vi.spyOn(h.fake.sdk.threads, "get");
  db.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,state,created_at,updated_at,created_by)
    VALUES ('stop-obligation','request_stop','idempotent','{"task_id":"card","attempt_id":"stopped-attempt","assignment_id":"stopped-assignment"}',
      'request_stop:card','pending',1,1,'seed')`);
  expect(await apply(h, ["finished"])).toEqual({ ok: true, value: { deleted: 1 } });
  expect(get).not.toHaveBeenCalledWith(expect.objectContaining({ threadId: "" }));
  expect(db.all("SELECT id FROM outbox")).toEqual([]);
  expect(db.all("SELECT id FROM campaign ORDER BY id")).toEqual([{ id: "active" }, { id: "legacy" }]);
});

it("удаляет старую кампанию без проекта, если проект карточки доступен", async () => {
  const { h, db } = await setup();
  db.run("UPDATE campaign SET project_id=NULL WHERE id='legacy'");
  expect(await apply(h, ["legacy"])).toEqual({ ok: true, value: { deleted: 1 } });
  expect(db.get("SELECT id FROM task WHERE id='old-card'")).toBeUndefined();
});

it("проверяет право на проект карточки старой кампании и при просмотре, и при удалении", async () => {
  let denied: string | undefined;
  const { h, db } = await setup(() => denied);
  db.run("UPDATE campaign SET project_id=NULL WHERE id='legacy'");
  const shown = await h.callRpc("request.delete.preview", { ids: ["legacy"] });
  denied = "p";
  expect(await h.callRpc("request.delete.apply", { ids: ["legacy"], fingerprint: shown.value.fingerprint }))
    .toEqual({ ok: false, code: "not_found" });
  expect(await h.callRpc("request.delete.preview", { ids: ["legacy"] }))
    .toMatchObject({ ok: true, value: { rows: [] } });
  expect(db.get("SELECT id FROM task WHERE id='old-card'")).toEqual({ id: "old-card" });
});
