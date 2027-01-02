import { writeFileSync } from "node:fs";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { canonicalJson, sha256Hex } from "../src/core/storage/hash-chain.ts";
import { host, openLayers, sql, start, unloadAll } from "./support/adapter-bb-kit.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import type { UnitOfWork } from "../src/core/storage/unit-of-work.ts";
import { imperiumParts } from "../src/composition/root.ts";
import { OPEN_LAYERS } from "./support/ops-kit.ts";
import { createStorageHost, disposeStorageHosts } from "./support/fake-storage-host.ts";

afterEach(unloadAll);
afterAll(disposeStorageHosts);
const presence = { available: async () => ({ available: true as const }), confirm: async () => "confirmed" as const };

it("владелец получает один проверяемый файл выбранной заявки с очищенной историей и без чужих записей", async () => {
  const h = host(createStorageHost({ settings: { mcp_token: "контрольный-секрет-экспорта" } }));
  await start(h, { presence });
  const db = sql(h);
  db.run("INSERT INTO project (id, name, created_at, updated_at, created_by) VALUES ('p', 'Маяк', 1, 1, 'seed')");
  db.run(`INSERT INTO campaign (id, project_id, title, goal, state, created_at, updated_at, created_by) VALUES
    ('c1', 'p', 'Заявка №1', 'Собрать отчёт из /Users/example/private/report.md; контрольный-секрет-экспорта', 'completed', 1, 1, 'seed'),
    ('c2', 'p', 'Чужая заявка', NULL, 'draft', 2, 2, 'seed')`);
  db.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,branch,state,created_at,updated_at,created_by) VALUES ('c1','p0','fixture','stopped',1,1,'seed')");
  db.run(`INSERT INTO project_scheme (project_id,scheme_json,updated_at)
    VALUES ('p','{"blocks":[{"key":"a","title":"Принятая схема проекта","purpose":"Разделяет код","parts":[]}],"rules":[]}',1)`);
  db.run(`INSERT INTO project_scheme_proposal (campaign_id,project_id,base_json,scheme_json,updated_at)
    VALUES ('c1','p','{}','{"blocks":[{"key":"b","title":"Проект схемы заявки","purpose":"Меняет разделение","parts":[]}],"rules":[]}',1)`);
  db.run("INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES ('t1', 'c1', 'p', 'Карточка', 'accepted', 'runnable', 1, 1, 'seed')");
  db.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,created_at,updated_at,created_by)
    VALUES ('t1','c1','build','work',1,1,1,'seed')`);
  db.run(`INSERT INTO review_finding(task_id,no,round,step,place,problem,need,state,note)
    VALUES ('t1',1,1,0,'main.ts:4','Нет проверки','Добавить проверку','fixed','Проверка добавлена')`);
  db.run("INSERT INTO requirement (id, campaign_id, code, text, status, created_at, updated_at, created_by) VALUES ('r1', 'c1', 'R1', 'Проверить итог', 'active', 1, 1, 'seed')");
  db.run("INSERT INTO artifact (id, project_id, task_id, owner_node_id, kind, sha256, size, created_at, updated_at, created_by) VALUES ('a1', 'p', 't1', 'borrowed-node', 'result', ?, 3, 1, 1, 'seed')",
    ["ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"]);
  db.run(`INSERT INTO event (id, origin_node_id, origin_seq, source_ts, received_ts, confidence, hash, action, result, entity_refs_json, payload_json, created_at, updated_at, created_by)
    VALUES ('e1', 'borrowed-node', 1, 1, 1, 'observed', 'hash', 'task.accept', 'ok', '[{"type":"task","id":"t1","rev":1}]', '{"thread_id":"переписка","owner_proof":{"sig":"подпись"}}', 1, 1, 'seed')`);

  expect(await h.callRpc("export.list", {})).toMatchObject({ ok: true, value: {
    projects: [{ id: "p", title: "Маяк" }],
    requests: [{ id: "c1", title: "Заявка №1" }, { id: "c2", title: "Чужая заявка" }],
  } });
  const reply = await h.callRpc("export.make", { scope: "request", id: "c1" });
  expect(reply).toMatchObject({ ok: true, value: { name: "imperium-c1.json" } });
  const { content } = reply.value;
  const { sha256, ...document } = JSON.parse(content);
  expect(sha256).toBe(sha256Hex(canonicalJson(document)));
  expect(document).toMatchObject({ format: "imperium-export-v1", requests: [{
    request: { id: "c1", title: "Заявка №1" },
    cards: [{ id: "t1", title: "Карточка" }],
    reviewFindings: [{ taskId: "t1", no: 1, round: 1, step: 0, place: "main.ts:4", problem: "Нет проверки",
      need: "Добавить проверку", state: "fixed", note: "Проверка добавлена" }],
    requirements: [{ id: "r1", code: "R1", text: "Проверить итог" }],
    artifacts: [{ id: "a1", sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" }],
    journal: [{ id: "e1", action: "task.accept", actor: "unknown" }],
  }] });
  for (const excluded of ["Чужая заявка", "/Users/example", "контрольный-секрет-экспорта", "переписка", "подпись", "borrowed-node"]) {
    expect(content).not.toContain(excluded);
  }
  const projectContent = (await h.callRpc("export.make", { scope: "project", id: "p" })).value.content as string;
  expect((JSON.parse(projectContent).requests as { request: { id: string } }[]).map(({ request }) => request.id)).toEqual(["c1", "c2"]);
  for (const exported of [content, projectContent]) {
    expect(exported).not.toContain("Принятая схема проекта");
    expect(exported).not.toContain("Проект схемы заявки");
  }
  await expect(h.callRpc("export.make", { scope: "project", id: "p" }, { kind: "plugin" })).rejects.toThrow("transport_not_allowed");
});

it("превью и файл дают только разрешённые поля, а сломанную заявку пропускают с объяснением", async () => {
  const h = host();
  await start(h, { presence });
  const db = sql(h);
  db.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Маяк',1,1,'seed')");
  db.run(`INSERT INTO campaign (id,project_id,title,goal,state,created_at,updated_at,created_by) VALUES
    ('good','p','Заявка','Bearer bearerMarker; адрес name@example.invalid; логин: loginMarker; пароль: passMarker; -----BEGIN PUBLIC KEY----- publicPemMark -----END PUBLIC KEY-----','active',1,1,'seed'),
    ('bad','p','Повреждённая','Текст','active',1,1,'seed')`);
  db.run(`INSERT INTO task(id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES
    ('t1','good','p','Работа','work','runnable',1,1,'seed'), ('t2','bad','p','Ошибка','work','runnable',1,1,'seed')`);
  db.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,plan_json,created_at,updated_at,created_by) VALUES
    ('t1','good','plan','work',1,'{"messages":["chatMarker"],"public_key":"publicMarker","text":"Описание плана"}',1,1,'seed'),
    ('t2','bad','plan','work',1,'{',1,1,'seed')`);
  db.run("INSERT INTO question(id,campaign_id,addressee,text,status,created_at,updated_at,created_by) VALUES ('q','good','owner','Как принять итог?','open',1,1,'seed')");
  db.run(`INSERT INTO event(id,origin_node_id,origin_seq,source_ts,received_ts,confidence,hash,actor_json,action,result,reason,entity_refs_json,created_at,updated_at,created_by)
    VALUES ('stop.requested:[["nodeMarker","threadMarker"]]','n',1,1,1,'observed','hash','{"kind":"system","id":"nodeMarker"}',
      'stop.requested','unconfirmed','reasonMarker','[{"type":"task","id":"t1"}]',1,1,'seed')`);
  const result = await h.callRpc("export.make", { scope: "project", id: "p" });
  expect(result).toMatchObject({ ok: true, value: { skipped: [{ id: "bad", title: "Повреждённая", reason: "Не удалось прочитать данные заявки." }] } });
  const doc = JSON.parse(result.value.content);
  expect(doc.skipped).toEqual([{ id: "bad", title: "Повреждённая", reason: "Не удалось прочитать данные заявки." }]);
  expect(doc.requests).toHaveLength(1);
  expect(doc.requests[0].questions).toMatchObject([{ id: "q", text: "Как принять итог?" }]);
  expect(doc.requests[0].journal).toEqual([{ id: expect.stringMatching(/^stop-[a-f0-9]{64}$/), action: "stop.requested", at: 1, actor: "system", refs: [{ type: "task", id: "t1" }] }]);
  for (const text of ["bearerMarker", "name@example.invalid", "loginMarker", "passMarker", "reasonMarker", "chatMarker", "publicMarker", "publicPemMark", "nodeMarker", "threadMarker"]) {
    expect(result.value.content).not.toContain(text);
  }
});

it("экспорт подтверждается свидетельством панели без программы присутствия", async () => {
  const h = host();
  const confirm = vi.fn(async () => "declined" as const);
  const available = vi.fn(async () => ({ available: true as const }));
  await start(h, { presence: { available, confirm } });
  sql(h).run("INSERT INTO campaign (id,title,state,created_at,updated_at,created_by) VALUES ('c','Записка','active',1,1,'seed')");
  sql(h).run("INSERT INTO meta(key,value,created_at,updated_at,created_by) VALUES ('owner.confirm_mode','touchid',1,1,'seed')");
  expect(await h.callRpc("export.make", { scope: "request", id: "c" })).toMatchObject({ ok: true, value: { name: "imperium-c.json" } });
  expect(confirm).not.toHaveBeenCalled();
  expect(available).not.toHaveBeenCalled();
});

it("без действующего допущенного свидетельства интерфейса экспорт не выдаёт файл", async () => {
  const h = host();
  await start(h, { presence, subject: (ctx) => {
    const parts = imperiumParts.subject!(ctx);
    return { ...parts, boundary: { ...parts.boundary, establish: (rd, evidence, scope) => {
      const current = parts.boundary.establish(rd, evidence, scope);
      if (scope !== undefined || !current.ok) return current;
      const { unsigned: _unsigned, ...subject } = current.subject;
      return { ok: true, subject };
    } } };
  } });
  sql(h).run("INSERT INTO campaign (id,title,state,created_at,updated_at,created_by) VALUES ('c','Записка','active',1,1,'seed')");
  expect(await h.callRpc("export.make", { scope: "request", id: "c" })).toMatchObject({ ok: false, error: { code: "confirmation_required" } });
});

it.each(["task.view", "campaign.view", "history.view", "journal.view"] as const)("экспорт закрыт без права %s", async (action) => {
  const h = host();
  await start(h, { presence, loadSnapshot: createSnapshotLoader({ profileLayers: () => ({
    layers: { ...OPEN_LAYERS, project: { allow: "all", deny: [{ action, scope: { project: "p" } }] } }, invariantClass: "ordinary",
  }) }) });
  const db = sql(h);
  db.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Маяк',1,1,'seed')");
  db.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('c','p','Заявка','active',1,1,'seed')");
  expect(await h.callRpc("export.list", {})).toEqual({ ok: true, value: { projects: [], requests: [] } });
  for (const [scope, id] of [["project", "p"], ["request", "c"]]) {
    expect(await h.callRpc("export.make", { scope, id })).toMatchObject({ ok: false, error: { code: "not_found" } });
  }
});

it("в готовом документе модель, поставщик и остальные строки проходят очиститель", async () => {
  const secret = "registered-model-marker";
  const h = host(createStorageHost({ settings: { mcp_token: secret } }));
  await start(h, { presence });
  const db = sql(h);
  db.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Маяк',1,1,'seed')");
  db.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('c','p','Заявка','active',1,1,'seed')");
  db.run("INSERT INTO task(id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by) VALUES ('t','c','p','Работа','work','runnable',1,1,'seed')");
  db.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,plan_json,created_at,updated_at,created_by)
    VALUES ('t','c','plan','work',1,?,1,1,'seed')`, [JSON.stringify({
    model: secret, providerId: "sk-proj-abcdefghijkl", modelId: "модель с пробелами", reason: "Bearer tokenMarker", department: "valid.code",
  })]);
  const reply = await h.callRpc("export.make", { scope: "request", id: "c" });
  expect(reply).toMatchObject({ ok: true });
  const doc = JSON.parse(reply.value.content);
  expect(doc.requests[0].cards[0].plan).toEqual([
    { path: [], name: "model", value: "скрыто" }, { path: [], name: "providerId", value: "скрыто" },
    { path: [], name: "modelId", value: "скрыто" }, { path: [], name: "reason", value: "[токен удалён]" },
    { path: [], name: "department", value: "valid.code" },
  ]);
  expect(reply.value.content).not.toContain(secret);
  expect(reply.value.content).not.toContain("sk-proj-abcdefghijkl");
});

it("номер события и ревизии заявок на каждой границе читаются одним оператором", async () => {
  const h = host();
  let uow!: UnitOfWork;
  await start(h, { presence, participants: [...imperiumParts.participants, {
    section: "export-stamp-test", transports: (ctx) => { uow = ctx.storage.uow; },
  }] });
  sql(h).run("INSERT INTO campaign (id,title,state,created_at,updated_at,created_by) VALUES ('c','Записка','active',1,1,'seed')");
  const statements: string[] = [];
  const read = uow.read.bind(uow);
  const spy = vi.spyOn(uow, "read").mockImplementation((fn) => read((rd) => fn({
    all: (query, args) => { statements.push(query); return rd.all(query, args); },
    get: (query, args) => { statements.push(query); return rd.get(query, args); },
  })));
  try {
    expect(await h.callRpc("export.make", { scope: "request", id: "c" })).toMatchObject({ ok: true });
  } finally { spy.mockRestore(); }
  const stamps = statements.filter((query) => /SELECT (?:max\(seq\)|seq FROM event)/i.test(query));
  expect(stamps).toHaveLength(2);
  expect(stamps.map((query) => /campaign[\s\S]*rev|rev[\s\S]*campaign/i.test(query))).toEqual([true, true]);
});

it("скрытый проект не попадает в перечень и недоступен по обоим видам экспорта", async () => {
  const h = host();
  await start(h, { loadSnapshot: (request) => request.scope.project === "hidden" ? undefined : openLayers(request) });
  sql(h).run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('hidden','Чужой',1,1,'seed')");
  sql(h).run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('c','hidden','Скрытая','active',1,1,'seed')");
  expect(await h.callRpc("export.list", {})).toEqual({ ok: true, value: { projects: [], requests: [] } });
  for (const [scope, id] of [["project", "hidden"], ["request", "c"]]) {
    expect(await h.callRpc("export.make", { scope, id })).toMatchObject({ ok: false, error: { code: "not_found" } });
  }
});

it("проект из 100 заявок и 10 000 событий отдаёт управление и перечитывает изменившийся снимок", async () => {
  const h = host();
  await start(h, { presence });
  const db = sql(h);
  db.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Сводный',1,1,'seed')");
  db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100)
    INSERT INTO campaign(id,project_id,title,state,created_at,updated_at,created_by)
    SELECT 'c'||i,'p','Заявка '||i,'active',1,1,'seed' FROM n`);
  db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<20)
    INSERT INTO task(id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
    SELECT id||'t'||i,id,'p','Работа','accepted','runnable',1,1,'seed' FROM n CROSS JOIN campaign`);
  db.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<10000)
    INSERT INTO event(id,origin_node_id,origin_seq,source_ts,received_ts,confidence,hash,action,result,entity_refs_json,created_at,updated_at,created_by)
    SELECT 'e'||i,'n',i,1,1,'observed','hash','task.accept','ok',json_array(json_object('type','task','id','c'||(1+i%100)||'t'||(1+(i/100)%20))),1,1,'seed' FROM n`);
  const began = performance.now();
  let tick = began;
  let gap = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    gap = Math.max(gap, now - tick);
    tick = now;
  }, 1);
  const during = new Promise<number>((resolve) => setTimeout(() => {
    db.run("UPDATE campaign SET title='Изменена',rev=rev+1 WHERE id='c1'");
    resolve(performance.now() - began);
  }, 1));
  const result = await h.callRpc("export.make", { scope: "project", id: "p" }).finally(() => {
    gap = Math.max(gap, performance.now() - tick);
    clearInterval(timer);
  });
  const elapsed = Math.round(performance.now() - began);
  const delay = Math.round(await during);
  expect(result).toMatchObject({ ok: true });
  const requests = JSON.parse(result.value.content).requests;
  expect(requests).toHaveLength(100);
  expect(requests[0].request.title).toBe("Изменена");
  expect(requests.reduce((sum: number, x: { journal: unknown[] }) => sum + x.journal.length, 0)).toBe(10_000);
  expect(delay).toBeLessThan(400);
  expect(gap).toBeLessThan(400);
  const report = process.env.IMPERIUM_EXPORT_PROFILE;
  if (report) writeFileSync(report, JSON.stringify({ elapsed, delay, gap: Math.round(gap), requests: 100, events: 10000 }));
}, 30_000);

it("экспортирует заявки во всех состояниях закреплённой версии конвейера", async () => {
  const h = host();
  await start(h, { presence });
  const db = sql(h);
  db.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Сводный',1,1,'seed')");
  db.run("INSERT INTO pipeline(id,name,state,head_version,seq,created_at,updated_at,created_by) VALUES ('pipe','Мой','active',1,0,1,1,'seed')");
  db.run("INSERT INTO pipeline_version (pipeline_id,version,body_json,created_at,updated_at,created_by) VALUES ('pipe',1,'{\"stages\":[],\"limits\":{\"cards\":3,\"runHours\":1}}',1,1,'seed')");
  for (const state of ["backlog", "running", "paused", "waiting_owner", "stopped", "done"]) {
    db.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES (?,'p',?,'active',1,1,'seed')", [state, state]);
    db.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,seq,created_at,updated_at,created_by) VALUES (?,'pipe',1,'branch',?,0,1,1,'seed')", [state, state]);
  }
  const reply = await h.callRpc("export.make", { scope: "project", id: "p" });
  expect(reply).toMatchObject({ ok: true, value: { skipped: [] } });
  expect(JSON.parse(reply.value.content).requests.map(({ run }: { run: { state: string } }) => run.state)).toEqual([
    "backlog", "done", "paused", "running", "stopped", "waiting_owner",
  ]);
});

it("экспорт проекта несёт карту один раз, экспорт отдельной заявки оставляет карту в проекте", async () => {
  const h = host();
  await start(h, { presence });
  const db = sql(h);
  db.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('map-project','Архив',1,1,'seed')");
  db.run(`INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES
    ('intro','map-project','Знакомство','completed',1,1,'seed'), ('next','map-project','Улучшение','draft',2,2,'seed')`);
  db.run("INSERT INTO project_map (project_id,source_run_id,commit_sha,created_at,map_json,stale_json,incomplete) VALUES (?,?,?,?,?,?,?)", [
    "map-project", "intro", "1111111111111111111111111111111111111111", 10,
    '{"overview":"Файловый архив","parts":[],"howTo":{"build":null,"run":null,"check":null,"install":null},"external":[],"unread":[]}', "[]", 1,
  ]);
  const project = await h.callRpc("export.make", { scope: "project", id: "map-project" });
  expect(project).toMatchObject({ ok: true });
  const exported = JSON.parse(project.value.content);
  expect(exported.projectMap).toEqual({
    commit: "1111111111111111111111111111111111111111", createdAt: 10, incomplete: true, stale: [],
    map: { overview: "Файловый архив", parts: [], howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [] },
  });
  expect(exported.requests.map((row: { project: { map?: unknown } }) => row.project.map)).toEqual([undefined, undefined]);
  db.run("UPDATE project_map SET map_json=?", [JSON.stringify({
    ...exported.projectMap.map,
    unread: Array.from({ length: 1750 }, (_, i) => ({ path: `file-${i}.txt`, reason: "я".repeat(300) })),
  })]);
  const limited = await h.callRpc("export.make", { scope: "project", id: "map-project" });
  expect(limited).toMatchObject({ ok: true, value: { skipped: [], projectMapOmitted: "too_large" } });
  const fallback = JSON.parse(limited.value.content);
  expect(fallback.projectMapOmitted).toBe("too_large");
  expect(fallback).not.toHaveProperty("projectMap");
  expect(fallback.requests.map((row: { request: { id: string } }) => row.request.id)).toEqual(["intro", "next"]);
  const request = await h.callRpc("export.make", { scope: "request", id: "intro" });
  expect(JSON.parse(request.value.content).requests[0].project).not.toHaveProperty("map");
});


it("файл заявки сохраняет только включённый режим доделывания и опускает локальный признак карточки", async () => {
  const h = host();
  await start(h, { presence });
  const db = sql(h);
  db.run("INSERT INTO campaign (id,title,state,created_at,updated_at,created_by) VALUES ('invoices','История счетов','active',1,1,'seed')");
  db.run(`INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,wait_reason,wait_params_json,wait_since,created_at,updated_at,created_by)
    VALUES ('invoices','fixture',1,'imperium/invoices','paused','finish_started_done','{}',1,1,1,'seed')`);
  const exported = await h.callRpc("export.make", { scope: "request", id: "invoices" });
  expect(exported).toMatchObject({ ok: true });
  const doc = JSON.parse(exported.value.content);
  expect(doc.format).toBe("imperium-export-v1");
  expect(doc.requests[0].run).toEqual({ state: "paused", stage: null, branch: "imperium/invoices", head: null,
    result: null, startedAt: null, endedAt: null });

  db.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
    VALUES ('invoice-history','invoices','billing','Сохранить версии счетов','review','runnable',1,1,'seed'),
           ('invoice-api','invoices','billing','Отдать версии счетов через API','ready','runnable',1,1,'seed')`);
  db.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,plan_key,commands_json,continues_started,created_at,updated_at,created_by)
    VALUES ('invoice-history','invoices','build','work',2,'history','["go test ./internal/invoice/..."]',0,1,1,'seed'),
           ('invoice-api','invoices','build','work',1,'api','["go test ./internal/http/..."]',0,1,1,'seed')`);
  db.run(`INSERT INTO task_dependency(task_id,depends_on_task_id,kind,created_at,updated_at,created_by)
    VALUES ('invoice-api','invoice-history','blocks',1,1,'seed')`);
  db.run("UPDATE pipeline_run SET state='running', finish_started=1, rev=rev+1 WHERE campaign_id='invoices'");
  const active = await h.callRpc("export.make", { scope: "request", id: "invoices" });
  expect(active).toMatchObject({ ok: true });
  const snapshot = JSON.parse(active.value.content).requests[0];
  expect(snapshot.run).toEqual({ state: "running", stage: null, branch: "imperium/invoices", head: null,
    result: null, startedAt: null, endedAt: null, finishStarted: true });
  expect(snapshot.cards).toMatchObject([
    { id: "invoice-api", stage: "build", phase: "ready", round: 1 },
    { id: "invoice-history", stage: "build", phase: "review", round: 2 },
  ]);

  db.run("UPDATE pipeline_card SET continues_started=1, rev=rev+1 WHERE task_id='invoice-history'");
  const continued = await h.callRpc("export.make", { scope: "request", id: "invoices" });
  expect(continued).toMatchObject({ ok: true });
  expect(JSON.parse(continued.value.content).requests[0]).toEqual(snapshot);
  expect(continued.value.content).not.toMatch(/continues_started|continuesStarted/);
});
