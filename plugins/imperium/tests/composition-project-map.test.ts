import { projectSourceKey } from "../src/adapters/bb/pipeline-files.ts";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { projectMapRecorder } from "../src/core/orchestration/pipeline/project-map-record.ts";
import { deleteRequest } from "../src/core/storage/delete-request.ts";
import { runMigrations } from "../src/core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../src/core/storage/migrations/index.ts";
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

it("миграции 20 → 22 сохраняют существующие проекты и добавляют карту", () => {
  expect(db.port.get("SELECT value FROM meta WHERE key = 'schema_version'")).toEqual({ value: "22" });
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
  write(tx => deleteProjectMap(tx, "p"));
  expect(saved()).toBeUndefined();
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
