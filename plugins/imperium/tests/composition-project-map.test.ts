import { beginGraphJob, finishGraphJob, nextGraphJob, queueGraph, saveGraph } from "../src/core/storage/code-graph.ts";
import { beginSchemeProposal, proposeScheme, saveScheme } from "../src/core/storage/project-scheme.ts";
import { projectSourceKey } from "../src/adapters/bb/pipeline-files.ts";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { projectMapRecorder } from "../src/core/orchestration/pipeline/project-map-record.ts";
import { deleteRequest } from "../src/core/storage/delete-request.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { KNOWN_SCHEMA_VERSION, MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
import { deleteProjectMap, markStaleParts, readProjectMap, recordProjectMap, saveProjectMap } from "../src/core/storage/project-map.ts";
import { createUnitOfWork, type Tx } from "../src/core/storage/unit-of-work.ts";
import { createTestStorage, type TestStorage } from "./support/sqlite-port.ts";
import { meta, owned, sql, unloadAll } from "./support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "./support/fake-storage-host.ts";
import { bbOfSource } from "./support/p3c-repo-facts.ts";
import { fakeSource } from "./support/projects-kit.ts";
import { createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { OPEN_LAYERS } from "./support/ops-kit.ts";
import { imperiumParts } from "../src/composition/root.ts";

const original = "1111111111111111111111111111111111111111";
const newer = "2222222222222222222222222222222222222222";
const a = { key: "a", title: "Часть A", paths: ["a.ts"], purpose: "Принимает данные", mainFiles: ["a.ts"], dependsOn: [], tests: [] };
const b = { key: "b", title: "Часть B", paths: ["b.ts"], purpose: "Показывает данные", mainFiles: ["b.ts"], dependsOn: ["a"], tests: [] };
const aRead = { purpose: "Принимает данные", mainFiles: ["a.ts"], dependsOn: [], tests: [], unread: [] };
const bRead = { purpose: "Показывает данные", mainFiles: ["b.ts"], dependsOn: ["a"], tests: [], unread: [] };
const map = { overview: "Первая карта", parts: [a, b], howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [] };
let db: TestStorage;

beforeEach(() => {
  db = createTestStorage();
  const migrate = (defs: typeof MIGRATION_DEFS) => runMigrations({ holdBreaking: false, port: db.port, host: db.host, defs, now: () => 0 });
  expect(migrate(MIGRATION_DEFS.slice(0, 20))).toMatchObject({ ok: true });
  db.port.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Склад',1,1,'seed')");
  db.port.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('intro','p','Знакомство','completed',1,1,'seed')");
  expect(migrate(MIGRATION_DEFS)).toMatchObject({ ok: true });
});

afterEach(() => db.close());
afterEach(unloadAll);
afterAll(disposeStorageHosts);

function write(work: (tx: Tx) => void): void {
  expect(createUnitOfWork(db.port, () => null).run(work)).toMatchObject({ ok: true });
}

const saved = () => readProjectMap(db.port, "p");
const save = () => write(tx => saveProjectMap(tx, { projectId: "p", runId: "intro", commit: original, map, now: 10 }));

it("миграции 20 → текущая схема сохраняют существующие проекты и добавляют карту", () => {
  expect(db.port.get("SELECT value FROM meta WHERE key = 'schema_version'")).toEqual({ value: String(KNOWN_SCHEMA_VERSION) });
  expect(db.port.get("SELECT name FROM project WHERE id = 'p'")).toEqual({ name: "Склад" });
  save();
  expect(saved()).toMatchObject({ commit: "1111111111111111111111111111111111111111", createdAt: 10, stale: new Set(), incomplete: false });
});

it("только изменившаяся часть устаревает; неизвестный путь делает карту неполной; исчезнувший коммит устаревает всё", () => {
  save();
  write(tx => markStaleParts(tx, "p", newer, ["a.ts"]));
  expect(saved()).toMatchObject({ stale: new Set(["a"]), incomplete: false });
  write(tx => markStaleParts(tx, "p", newer, ["a.ts", "new.ts"]));
  expect(saved()).toMatchObject({ stale: new Set(["a"]), incomplete: true });
  write(tx => markStaleParts(tx, "p", newer, null));
  expect(saved()).toMatchObject({ stale: new Set(["a", "b"]), incomplete: true });
  write(tx => markStaleParts(tx, "p", original, []));
  expect(saved()).toMatchObject({ stale: new Set(), incomplete: false });
});

it("удаление заявки сохраняет карту, отдельная команда стирает карту", () => {
  save();
  write(tx => { expect(deleteRequest(tx, "intro", { now: 20, actor: "owner" })).toMatchObject({ ok: true }); });
  expect(db.port.get("SELECT id FROM campaign WHERE id='intro'")).toBeUndefined();
  expect(saved()?.map.overview).toBe("Первая карта");
  db.port.run("INSERT INTO project_scheme (project_id,scheme_json,updated_at) VALUES ('p','{\"blocks\":[],\"rules\":[]}',1)");
  write(tx => deleteProjectMap(tx, "p"));
  expect(saved()).toBeUndefined();
  expect(db.port.get("SELECT project_id FROM project_scheme")).toBeUndefined();
});

it("только полный набор принятых отчётов текущего круга заменяет карту", () => {
  save();
  const replacement = { ...map, overview: "Вторая карта", parts: {
    a: { purpose: "Принимает и сохраняет", mainFiles: ["a.ts"], dependsOn: [], tests: [] },
  } };
  const input = {
    projectId: "p", runId: "retry", options: { commit: newer, map: true, review: false }, planRound: 2, now: 30,
    parts: [a, b], excluded: [],
  };
  const record = (all: boolean) => write(tx => recordProjectMap(tx, {
    ...input, readIntroductionReports: (_reader, run, stage, round) => {
      expect([run, round]).toEqual(["retry", 2]);
      if (stage === "ex-map") return [{ partKey: null, report: replacement }];
      const rows = [{ partKey: "a", report: aRead }];
      return all ? [...rows, { partKey: "b", report: bRead }] : rows;
    },
  }));
  expect(() => record(false)).toThrow();
  expect(saved()?.map.overview).toBe("Первая карта");
  record(true);
  expect(saved()).toMatchObject({ commit: "2222222222222222222222222222222222222222", createdAt: 30, map: { overview: "Вторая карта", parts: [
    { key: "a", title: "Часть A", paths: ["a.ts"], purpose: "Принимает и сохраняет", mainFiles: ["a.ts"], dependsOn: [], tests: [] },
    { key: "b", title: "Часть B", paths: ["b.ts"], purpose: "Показывает данные", mainFiles: ["b.ts"], dependsOn: ["a"], tests: [] },
  ] }, stale: new Set() });
});


it("обязательные исключения большого репозитория не срывают запись готовой карты", () => {
  save();
  const excluded = Array.from({ length: 40_000 }, (_, i) => ({ path: `фото/очень длинная папка с именами/${i}.png`, reason: "binary" as const }));
  write(tx => recordProjectMap(tx, {
    projectId: "p", runId: "retry", options: { commit: newer, map: true, review: false }, planRound: 1, now: 20, parts: [a, b], excluded,
    readIntroductionReports: (_reader, _run, stage) => stage === "ex-map"
      ? [{ partKey: null, report: { ...map, parts: {}, unread: [], overview: "Большой репозиторий" } }]
      : [{ partKey: "a", report: aRead }, { partKey: "b", report: bRead }],
  }));
  expect(saved()).toMatchObject({ createdAt: 20, map: { overview: "Большой репозиторий" } });
  expect(saved()?.map.unread).toHaveLength(40_000);
});

it("порт записи берёт только разметку и отчёты принятого круга", () => {
  save();
  const plan = JSON.stringify({ ok: true, cards: [a, b], excluded: [] });
  db.port.run(`INSERT INTO task (id,campaign_id,project_id,title,phase,availability,created_at,updated_at,created_by)
    VALUES ('split','intro','p','Разметка','accepted','runnable',1,1,'seed')`);
  db.port.run(`INSERT INTO pipeline_card(task_id,campaign_id,stage_key,kind,round,plan_round,plan_json,created_at,updated_at,created_by)
    VALUES ('split','intro','ex-split','work',2,2,?,1,1,'seed')`, [plan]);
  const reports = vi.fn((_reader: unknown, _run: string, stage: string, _round: number) => stage === "ex-map"
    ? [{ partKey: null, report: { ...map, parts: {}, overview: "Принятая карта" } }]
    : [{ partKey: "a", report: aRead }, { partKey: "b", report: bRead }]);
  const record = projectMapRecorder(reports);
  const input = {
    projectId: "p", runId: "intro", options: { commit: newer, map: true, review: false, bindingId: "binding-b", sourceKey: "a".repeat(64) }, planRound: 2, now: 30, by: "pipeline",
  };
  expect(() => write(tx => record(tx, { ...input, planRound: 1 }))).toThrow();
  expect(reports).not.toHaveBeenCalled();
  expect(saved()?.map.overview).toBe("Первая карта");
  write(tx => record(tx, input));
  expect(reports.mock.calls.map(([, run, stage, round]) => [run, stage, round]))
    .toEqual([["intro", "ex-read", 2], ["intro", "ex-map", 2]]);
  expect(saved()).toMatchObject({ commit: "2222222222222222222222222222222222222222", bindingId: "binding-b", sourceKey: "a".repeat(64), map: { overview: "Принятая карта" } });
});


it("чтение карты сверяет Git один раз, отвязка сохраняет карту, удаление защищено от подмены", async () => {
  const repository = bbOfSource(fakeSource(), "fixture-node");
  const client = repository.hosts.experimental_client;
  const get = repository.sdk.projects.get;
  let changedSource = false;
  repository.sdk.projects.get = async input => changedSource ? { id: input.projectId, sources: [
    { type: "local_path", hostId: "host-own", path: "/srv/replacement", isDefault: true },
  ] } as never : get(input);
  const observe = vi.fn(async () => ({ ok: true, head: newer, changedPaths: ["a.ts", "new.ts"] }));
  repository.hosts.experimental_client = ((options: Parameters<typeof client>[0]) => {
    const transport = client(options);
    return { ...transport, call: async (method: string, ...args: unknown[]) => {
      if (method === "readProjectMapChanges") return Reflect.apply(observe, undefined, args);
      return Reflect.apply(transport.call, transport, [method, ...args]);
    } };
  }) as typeof client;
  const t = await owned({ loadSnapshot: imperiumParts.loadSnapshot }, { repo: repository });
  const port = sql(t.h);
  port.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('b1','p1',?,'bb-map','active',1,1,'seed')",
    [meta(t.h, "node_id")]);
  const keep = (runId: string, now: number) => createUnitOfWork(port, () => null).run(tx =>
    saveProjectMap(tx, { projectId: "p1", runId, bindingId: "b1", sourceKey: projectSourceKey({ type: "local_path", hostId: "host-own", path: "/srv/bb-map" }), commit: original, map, now }));
  expect(keep("intro-1", 10)).toMatchObject({ ok: true });
  const read = () => t.h.callRpc("projects.map", { projectId: "p1" });
  await expect(t.h.callRpc("projects.map", { projectId: "p1" }, { kind: "plugin" })).rejects.toThrow("transport_not_allowed");
  const shown = await read();
  expect(shown).toMatchObject({ ok: true, value: { bindingId: "b1", checked: true, saved: { stale: ["a"], incomplete: true } } });
  expect(observe).toHaveBeenCalledExactlyOnceWith(
    { path: "/srv/bb-map", commit: "1111111111111111111111111111111111111111" },
    expect.objectContaining({ hostId: "host-own", timeoutMs: 8_000, signal: expect.any(AbortSignal) }),
  );
  changedSource = true;
  expect(await read()).toMatchObject({ ok: true, value: { checked: false, saved: { stale: ["a"], incomplete: true,
    fingerprint: shown.value.saved.fingerprint } } });
  expect(observe).toHaveBeenCalledTimes(1);
  changedSource = false;
  expect(await t.signed("project.unbind", { scope: { project: "p1" }, payload: { binding_id: "b1" }, expected_rev: 1 }))
    .toMatchObject({ status: "ok" });
  expect(await read()).toMatchObject({ ok: true, value: { bindingId: null, checked: false, saved: { stale: ["a"], incomplete: true } } });
  expect(observe).toHaveBeenCalledTimes(1);
  port.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('b2','p1',?,'bb-other','active',2,2,'seed')",
    [meta(t.h, "node_id")]);
  expect(await read()).toMatchObject({ ok: true, value: { bindingId: null, checked: false, saved: { stale: ["a"] } } });
  expect(observe).toHaveBeenCalledTimes(1);

  const remove = (fingerprint: string) => t.h.callRpc("projects.map.delete", { projectId: "p1", fingerprint });
  expect(keep("intro-2", 20)).toMatchObject({ ok: true });
  expect(await remove(shown.value.saved.fingerprint)).toEqual({ ok: false, code: "rev_conflict" });
  const after = await read();
  expect(after.value.saved).toMatchObject({ createdAt: 20, stale: [], incomplete: false });
  expect(await remove(after.value.saved.fingerprint)).toEqual({ ok: true, value: null });
  expect(await read()).toEqual({ ok: true, value: { bindingId: "b2", checked: false, saved: null } });
});


it("чтение и удаление карты закрыты, когда проект скрыт правом campaign.view", async () => {
  const t = await owned({ loadSnapshot: createSnapshotLoader({ profileLayers: () => ({
    layers: { ...OPEN_LAYERS, project: { allow: "all", deny: [{ action: "campaign.view", scope: { project: "p1" } }] } },
    invariantClass: "ordinary",
  }) }) });
  const port = sql(t.h);
  expect(createUnitOfWork(port, () => null).run(tx =>
    saveProjectMap(tx, { projectId: "p1", runId: "intro", commit: original, now: 10, map }))).toMatchObject({ ok: true });
  expect(await t.h.callRpc("projects.list", {})).toEqual({ ok: true, value: [] });
  expect(await t.h.callRpc("projects.map", { projectId: "p1" })).toEqual({ ok: false, code: "not_found" });
  expect(await t.h.callRpc("projects.scheme", { projectId: "p1" })).toEqual({ ok: false, code: "not_found" });
  expect(await t.h.callRpc("projects.map.delete", { projectId: "p1", fingerprint: "a".repeat(64) }))
    .toEqual({ ok: false, code: "not_found" });
  expect(readProjectMap(port, "p1")?.map.overview).toBe("Первая карта");
});


it("право просмотра показывает карту, но не разрешает удалить её без project.bind", async () => {
  const t = await owned({ loadSnapshot: createSnapshotLoader({ profileLayers: () => ({
    layers: { ...OPEN_LAYERS, project: { allow: "all", deny: [{ action: "project.bind", scope: { project: "p1" } }] } },
    invariantClass: "ordinary",
  }) }) });
  const port = sql(t.h);
  expect(createUnitOfWork(port, () => null).run(tx =>
    saveProjectMap(tx, { projectId: "p1", runId: "intro", commit: original, now: 10, map }))).toMatchObject({ ok: true });
  expect(await t.h.callRpc("projects.map", { projectId: "p1" })).toMatchObject({ ok: true, value: {
    saved: { map: { overview: "Первая карта" }, fingerprint: null },
  } });
  expect(await t.h.callRpc("projects.map.delete", { projectId: "p1", fingerprint: "a".repeat(64) }))
    .toEqual({ ok: false, code: "permission_denied" });
});

it("владелец меняет настройку карты через RPC без чтения репозитория", async () => {
  const t = await owned();
  const settings = (enabled?: boolean) => t.h.callRpc("projects.map.settings", {
    projectId: "p1", ...(enabled === undefined ? {} : { enabled }),
  });
  expect(await settings()).toEqual({ ok: true, value: { enabled: true, editable: true } });
  expect(await settings(false)).toEqual({ ok: true, value: { enabled: false, editable: true } });
  expect(await settings()).toEqual({ ok: true, value: { enabled: false, editable: true } });
  expect(await settings(true)).toEqual({ ok: true, value: { enabled: true, editable: true } });
  await expect(t.h.callRpc("projects.map.settings", { projectId: "p1", enabled: false }, { kind: "plugin" }))
    .rejects.toThrow("transport_not_allowed");
});

it("зарегистрированное чтение схемы показывает части до составления", async () => {
  const { h } = await owned();
  const part = { key: "api", title: "Приём", purpose: "Описание", paths: ["src/api.ts"], mainFiles: [], dependsOn: [], tests: [] };
  const port = sql(h);
  expect(createUnitOfWork(port, () => null).run(tx =>
    saveProjectMap(tx, { projectId: "p1", runId: "intro", commit: original, now: 10, map: { ...map, parts: [part] } })).ok).toBe(true);
  expect(await h.callRpc("projects.scheme", { projectId: "p1" })).toMatchObject({
    ok: true, value: { composed: false, nodes: [{ id: "p:api", title: "Приём", size: 1 }],
      links: [], placed: { nodes: [{ id: "p:api", x: 12, y: 12 }] } },
  });
});

it("показывает взаимную связь блоков, части блока и непривязанную часть, тестовые связи считаются по переключателю", async () => {
  const { h } = await owned();
  const port = sql(h);
  port.run(`INSERT INTO project_binding(id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by)
    VALUES ('b1','p1',?,'bb-map','active',1,1,'seed')`, [meta(h, "node_id")]);
  const sourceKey = projectSourceKey({ type: "local_path", hostId: "host-own", path: "/srv/bb-map" });
  expect(createUnitOfWork(port, () => null).run(tx => {
    saveProjectMap(tx, { projectId: "p1", runId: "intro", bindingId: "b1", sourceKey, commit: original, now: 10,
      map: { ...map, parts: [{ ...a, paths: ["a.ts", "a.test.ts"] }, b, { ...a, key: "c", title: "Импорт", paths: ["c.ts"], mainFiles: [] }] } });
    saveScheme(tx, "p1", { blocks: [
      { key: "api", title: "Веб", purpose: "Описание", parts: ["a"] },
      { key: "core", title: "Ядро", purpose: "Описание", parts: ["b"] },
    ], rules: [] }, 10);
    queueGraph(tx, "p1", original, 10);
    const lease = beginGraphJob(tx, nextGraphJob(tx)!, { token: "lease", bindingId: "b1", sourceKey, commit: original })!;
    saveGraph(tx, "p1", "fixture", { ok: true, commit: original, files: [
      { from: "a.ts", to: "b.ts", line: 12 }, { from: "b.ts", to: "a.ts", line: 5 }, { from: "a.test.ts", to: "b.ts", line: 7 },
    ], counts: { files: 3, symbols: 0, edges: 3 }, bytes: 42, ms: 1 }, 11);
    finishGraphJob(tx, lease);
  }).ok).toBe(true);
  const scope = { projectId: "p1" };
  expect(await h.callRpc("projects.scheme", scope)).toMatchObject({ ok: true, value: {
    composed: true, checked: true, nodes: [{ id: "b:api", size: 1 }, { id: "b:core", size: 1 },
      { id: "unassigned", target: { kind: "unassigned" }, size: 1 }],
    links: [{ a: "b:api", b: "b:core", count: 1, back: 1, sample: [
      { from: "a.ts", to: "b.ts", line: 12 }, { from: "b.ts", to: "a.ts", line: 5 },
    ] }],
  } });
  expect(await h.callRpc("projects.scheme", { ...scope, includeTests: true })).toMatchObject({ ok: true, value: {
    links: [{ a: "b:api", b: "b:core", count: 2, back: 1 }],
  } });
  expect(await h.callRpc("projects.scheme", { ...scope, selection: { kind: "block", id: "api" } })).toMatchObject({
    ok: true, value: { title: "Веб", nodes: [{ id: "p:a", size: 2 }], links: [] },
  });
  expect(await h.callRpc("projects.scheme", { ...scope, selection: { kind: "unassigned" } })).toMatchObject({
    ok: true, value: { nodes: [{ id: "p:c", title: "Импорт", size: 1 }], links: [] },
  });
});

it("чтение схемы выбирает только предложение указанной заявки своего проекта", async () => {
  const { h } = await owned();
  const port = sql(h);
  for (const [run, project, title] of [["c1", "p1", "К"], ["r2", "p1", "Веб"], ["foreign", "p2", "Чужая"]]) {
    port.run("INSERT OR IGNORE INTO project(id,name,created_at,updated_at,created_by) VALUES (?,?,1,1,'seed')", [project, project]);
    port.run("INSERT OR IGNORE INTO campaign(id,project_id,title,state,created_at,updated_at,created_by) VALUES (?,?,?,'active',1,1,'seed')", [run, project, title]);
    port.run(`INSERT INTO pipeline_run(campaign_id,pipeline_id,version,branch,state,created_at,updated_at,created_by)
      VALUES (?,'development',1,'fixture','running',1,1,'seed')`, [run]);
  }
  expect(createUnitOfWork(port, () => null).run(tx => {
    for (const project of ["p1", "p2"]) {
      saveProjectMap(tx, { projectId: project, runId: "intro", commit: original, now: 10, map });
      saveScheme(tx, project, { blocks: [{ key: "api", title: "Приём", purpose: "", parts: ["a"] }], rules: [] }, 10);
    }
    for (const [run, project, title] of [["c1", "p1", "Первый"], ["r2", "p1", "Веб-вход"], ["foreign", "p2", "Чужой"]]) {
      beginSchemeProposal(tx, run!, project!, 11);
      expect(proposeScheme(tx, run!, [{ op: "put_block", why: "Разделение", block: {
        key: "api", title: title!, purpose: "", parts: ["a"],
      } }], 12).ok).toBe(true);
    }
    expect(proposeScheme(tx, "r2", [
      { op: "put_block", why: "Выделить ядро", block: { key: "core", title: "Ядро", purpose: "", parts: ["b"] } },
      { op: "put_rule", rule: { from: "api", to: "core", state: "allowed", why: "Передача заявки" } },
    ], 13, true).ok).toBe(true);
  }).ok).toBe(true);
  const scope = { projectId: "p1" };
  expect(await h.callRpc("projects.scheme", scope)).toMatchObject({ ok: true, value: {
    proposals: [{ id: "c1", title: "К" }, { id: "r2", title: "Веб" }], nodes: [{ title: "Приём" }, { id: "unassigned" }],
  } });
  expect(await h.callRpc("projects.scheme", { ...scope, variant: { kind: "proposed", runId: "r2" } }))
    .toMatchObject({ ok: true, value: {
      nodes: [{ title: "Веб-вход" }, { title: "Ядро" }],
      rules: [{ from: "b:api", to: "b:core", state: "allowed", why: "Передача заявки" }],
      placed: { lines: [{ a: "b:api", b: "b:core", count: 0 }] },
    } });
  expect(await h.callRpc("projects.scheme", { ...scope, variant: { kind: "difference", runId: "r2" } }))
    .toMatchObject({ ok: true, value: { difference: { diff: { blocks: { changed: [{
      before: { title: "Приём" }, after: { title: "Веб-вход" },
    }] } } } } });
  expect(await h.callRpc("projects.scheme", { ...scope, variant: { kind: "proposed", runId: "foreign" } }))
    .toEqual({ ok: false, code: "not_found" });
});
