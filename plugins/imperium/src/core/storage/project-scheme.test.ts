import { afterEach, beforeEach, expect, it } from "vitest";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { beginGraphJob, finishGraphJob, nextGraphJob, queueGraph, saveGraph } from "./code-graph.ts";
import { deleteRequest } from "./delete-request.ts";
import { runMigrations } from "./migrate.ts";
import { KNOWN_SCHEMA_VERSION, MIGRATION_DEFS } from "./migrations/index.ts";
import { deleteProjectMap, saveProjectMap } from "./project-map.ts";
import { acceptProposedScheme, beginSchemeProposal, proposalDiff, proposeScheme, readScheme, readSchemeLinks, saveScheme } from "./project-scheme.ts";
import { createUnitOfWork, type Tx } from "./unit-of-work.ts";

const commit = "1234567890123456789012345678901234567890";
const sourceKey = "a".repeat(64);
const scheme = {
  blocks: [
    { key: "a", title: "Приём", purpose: "Принимает", parts: ["input"] },
    { key: "b", title: "Вывод", purpose: "Выводит", parts: ["output"] },
  ],
  rules: [],
};
let db: TestStorage;
let uow: ReturnType<typeof createUnitOfWork>;

beforeEach(() => {
  db = createTestStorage();
  uow = createUnitOfWork(db.port, () => null);
});
afterEach(() => db.close());

function migrate(version = KNOWN_SCHEMA_VERSION) {
  expect(runMigrations({ holdBreaking: false, port: db.port, host: db.host,
    defs: MIGRATION_DEFS.filter(item => item.version <= version), now: () => 1 }).ok).toBe(true);
}

function write(action: (tx: Tx) => void) {
  expect(uow.run(action)).toMatchObject({ ok: true });
}

function seed() {
  write(tx => {
    tx.run("INSERT INTO project (id,name,created_at,updated_at,created_by) VALUES ('p','Стенд',1,1,'seed')");
    tx.run("INSERT INTO project_binding (id,project_id,node_id,bb_project_id,state,created_at,updated_at,created_by) VALUES ('b','p','n','bb','active',1,1,'seed')");
    tx.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES ('r','p','Заявка','cancelled',1,1,'seed')");
    tx.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,branch,state,created_at,updated_at,created_by) VALUES ('r','p0','fixture','stopped',1,1,'seed')");
  });
}

function map(parts: readonly { key: string; paths: string[] }[]) {
  write(tx => saveProjectMap(tx, { projectId: "p", runId: "r", bindingId: "b", sourceKey, commit, now: 1,
    map: { overview: "Карта", howTo: { build: null, run: null, install: null, check: null }, external: [], unread: [],
      parts: parts.map(part => ({ ...part, title: part.key, purpose: "Назначение", mainFiles: [], dependsOn: [], tests: [] })) } }));
}

it("сливает независимую правку поверх принятой и оставляет принятую схему при конфликте блока", () => {
  migrate();
  seed();
  map([{ key: "input", paths: ["input.ts"] }, { key: "output", paths: ["output.ts"] }]);
  write(tx => {
    saveScheme(tx, "p", scheme, 2);
    for (const id of ["r", "r2", "r3"]) {
      if (id !== "r") {
        tx.run("INSERT INTO campaign (id,project_id,title,state,created_at,updated_at,created_by) VALUES (?,'p','Заявка','active',1,1,'seed')", [id]);
        tx.run("INSERT INTO pipeline_run (campaign_id,pipeline_id,version,branch,state,created_at,updated_at,created_by) VALUES (?,'p0',1,'fixture','running',1,1,'seed')", [id]);
      }
      beginSchemeProposal(tx, id, "p", 3);
    }
    const change = (key: "a" | "b", title: string) => ({ op: "put_block" as const, block: {
      key, title, purpose: "Назначение", parts: [key === "a" ? "input" : "output"],
    }, why: "Новая граница" });
    expect(proposeScheme(tx, "r", [change("a", "Первый")], 4).ok).toBe(true);
    expect(proposeScheme(tx, "r2", [change("b", "Второй")], 5).ok).toBe(true);
    expect(proposeScheme(tx, "r3", [change("a", "Третий")], 6).ok).toBe(true);
    expect(proposalDiff(tx, "r3")?.reasons).toEqual({ "block:a": "Новая граница" });
    expect(acceptProposedScheme(tx, "r", 7)).toEqual([]);
    expect(acceptProposedScheme(tx, "r2", 8)).toEqual([]);
    expect(acceptProposedScheme(tx, "r3", 9)).toEqual([{ place: "block:a", title: "Третий" }]);
  });
  expect(readScheme(db.port, "p")?.blocks.map(({ title }) => title)).toEqual(["Первый", "Второй"]);
  expect(proposalDiff(db.port, "r3")?.reasons).toEqual({ "block:a": "Новая граница" });
});

it("разрешает правку после исчезновения части и сообщает конфликт правила по обоим блокам", () => {
  migrate();
  seed();
  map([{ key: "input", paths: ["input.ts"] }, { key: "output", paths: ["output.ts"] }]);
  const rule = { from: "a", to: "b", state: "allowed" as const, why: "Общий канал" };
  write(tx => {
    saveScheme(tx, "p", { ...scheme, rules: [rule] }, 2);
    beginSchemeProposal(tx, "r", "p", 3);
  });
  map([{ key: "input", paths: ["input.ts"] }]);
  write(tx => {
    expect(proposeScheme(tx, "r", [{ op: "put_rule", rule: { ...rule, state: "forbidden", why: "Граница" } }], 4).ok).toBe(true);
    saveScheme(tx, "p", { blocks: [{ ...scheme.blocks[0]!, parts: ["input"] }, { ...scheme.blocks[1]!, parts: [] }],
      rules: [{ ...rule, why: "Новая причина владельца" }] }, 5);
    expect(acceptProposedScheme(tx, "r", 6)).toEqual([{ place: 'rule:["a","b"]', title: "a → b" }]);
  });
  expect(readScheme(db.port, "p")?.rules).toEqual([{ from: "a", to: "b", state: "allowed", why: "Новая причина владельца" }]);
});

it("обновляется с 22 до 23 на заполненной базе, хранит одну схему и удаляет обе схемы с проектом", () => {
  migrate(22);
  seed();
  map([{ key: "input", paths: ["input.ts"] }, { key: "output", paths: ["output.ts"] }]);
  migrate(23);
  expect(db.port.get("SELECT value FROM meta WHERE key='schema_version'")).toEqual({ value: "23" });
  expect(db.port.get("SELECT project_id,title FROM campaign WHERE id='r'")).toEqual({ project_id: "p", title: "Заявка" });
  expect(db.port.get("SELECT source_run_id FROM project_map WHERE project_id='p'")).toEqual({ source_run_id: "r" });
  expect(readScheme(db.port, "p")).toBeUndefined();
  write(tx => saveScheme(tx, "p", scheme, 2));
  write(tx => saveScheme(tx, "p", { ...scheme, rules: [{ from: "a", to: "b", state: "allowed", why: "Ответ" }] }, 3));
  migrate(23);
  expect(db.port.all("SELECT project_id,updated_at FROM project_scheme")).toEqual([{ project_id: "p", updated_at: 3 }]);
  expect(readScheme(db.port, "p")).toEqual({
    blocks: [
      { key: "a", title: "Приём", purpose: "Принимает", parts: ["input"] },
      { key: "b", title: "Вывод", purpose: "Выводит", parts: ["output"] },
    ],
    rules: [{ from: "a", to: "b", state: "allowed", why: "Ответ" }],
    unassigned: [],
  });
  write(tx => tx.run("INSERT INTO project_scheme_proposal (campaign_id,project_id,base_json,scheme_json,updated_at) VALUES ('r','p','{}','{}',3)"));
  write(tx => tx.run("DELETE FROM project WHERE id='p'"));
  expect(db.port.all("SELECT project_id FROM project_scheme")).toEqual([]);
  expect(db.port.all("SELECT campaign_id FROM project_scheme_proposal")).toEqual([]);
});

it("удаляет предложение вместе с заявкой, сохраняя принятую схему", () => {
  migrate();
  seed();
  write(tx => saveScheme(tx, "p", { blocks: [], rules: [] }, 2));
  write(tx => tx.run("INSERT INTO project_scheme_proposal (campaign_id,project_id,base_json,scheme_json,updated_at) VALUES ('r','p','{}','{}',3)"));
  expect(uow.run(tx => deleteRequest(tx, "r", { now: 4, actor: "seed" }))).toEqual({ ok: true, value: { ok: true } });
  expect(db.port.all("SELECT id FROM campaign")).toEqual([]);
  expect(db.port.all("SELECT campaign_id FROM project_scheme_proposal")).toEqual([]);
  expect(db.port.all("SELECT project_id FROM project_scheme")).toEqual([{ project_id: "p" }]);
});

it("проецирует свежие части и считает рёбра из графа до ограничения примеров", () => {
  migrate();
  seed();
  const testPaths = ["a0.test.ts", "a1.test.tsx", "a2.spec.ts", "a3_test.go"];
  map([{ key: "input", paths: [...testPaths, "x.ts"] }, { key: "output", paths: ["z.ts"] }]);
  write(tx => saveScheme(tx, "p", scheme, 2));
  write(tx => {
    queueGraph(tx, "p", commit, 3);
    const lease = beginGraphJob(tx, nextGraphJob(tx)!, { token: "lease", bindingId: "b", sourceKey, commit })!;
    saveGraph(tx, "p", "ast-bro", { ok: true, commit, files: [
      ...testPaths.map(from => ({ from, to: "z.ts", line: 2 })),
      { from: "x.ts", to: "z.ts", line: 4 },
    ], counts: { files: 6, symbols: 0, edges: 5 }, bytes: 42, ms: 1 }, 4);
    finishGraphJob(tx, lease);
  });
  expect(readSchemeLinks(db.port, "p")).toEqual([
    { a: "a", b: "b", count: 1, back: 0, sample: [{ from: "x.ts", to: "z.ts", line: 4 }] },
  ]);
  map([{ key: "input", paths: ["x.ts"] }, { key: "new", paths: ["z.ts"] }]);
  expect(readScheme(db.port, "p")).toMatchObject({ blocks: [{ key: "a", parts: ["input"] }, { key: "b", parts: [] }], unassigned: ["new"] });
  expect(readSchemeLinks(db.port, "p")).toEqual([]);
});

it("удаление карты снимает предложение, повторная карта с теми же ключами его не оживляет", () => {
  migrate();
  seed();
  const parts = [{ key: "input", paths: ["input.ts"] }, { key: "output", paths: ["output.ts"] }];
  map(parts);
  write(tx => {
    tx.run("UPDATE pipeline_run SET state='running',version=1 WHERE campaign_id='r'");
    saveScheme(tx, "p", scheme, 2);
    beginSchemeProposal(tx, "r", "p", 3);
    expect(proposeScheme(tx, "r", [{ op: "put_block", block: {
      key: "a", title: "Правка старого предложения", purpose: "Принимает", parts: ["input"],
    }, why: "Уточнение" }], 4).ok).toBe(true);
  });
  map(parts);
  expect(proposalDiff(db.port, "r")?.ids).toEqual(["block:a"]);
  write(tx => deleteProjectMap(tx, "p"));
  expect(db.port.all("SELECT campaign_id FROM project_scheme_proposal")).toEqual([]);
  map(parts);
  write(tx => {
    saveScheme(tx, "p", scheme, 5);
    beginSchemeProposal(tx, "r", "p", 5);
    expect(proposalDiff(tx, "r")).toBeUndefined();
    expect(tx.all("SELECT campaign_id FROM project_scheme_proposal")).toEqual([]);
    expect(acceptProposedScheme(tx, "r", 6)).toEqual([]);
  });
  expect(readScheme(db.port, "p")?.blocks.map(({ title }) => title)).toEqual(["Приём", "Вывод"]);
  expect(db.port.get("SELECT state FROM pipeline_run WHERE campaign_id='r'")).toEqual({ state: "running" });
});
