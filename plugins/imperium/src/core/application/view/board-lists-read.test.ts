// P4-05b (2)–(4), (5), (8): списки карточки — кампании для создания и пары «ревизия × узел» для назначения.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTestStorage } from "../../../../tests/support/sqlite-port.ts";
import { appendEvent } from "../../storage/journal.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import type { SqlValue } from "../../storage/sql-port.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import type { CommandScope } from "../envelope.ts";
import type { BoardAccess } from "./board-access.ts";
import { LIST_LIMIT, readAssignOptions, readCreateTargets } from "./board-lists-read.ts";

type Row = Record<string, SqlValue>;

function open() {
  const st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  const uow = createUnitOfWork(st.port, () => null);
  const put = (table: string, row: Row, at = 1) => {
    const all = { created_at: at, updated_at: at, created_by: "seed", ...row };
    const columns = Object.keys(all);
    st.port.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, Object.values(all));
  };
  let seq = 0;
  const probe = (nodeId: string, hostId: string, bootId = "boot-1") => void uow.run((tx) => {
    seq += 1;
    appendEvent(tx, {
      id: `ev${seq}`, originNodeId: nodeId, sourceTs: seq, receivedTs: seq, confidence: "observed", actor: { kind: "system", id: "environment-preflight" },
      action: "environment.preflight", correlationId: bootId, result: "ok",
      payload: { host_id: hostId, host_probe: "answered", reasons: [], unverified: [] }, entityRefs: [],
    });
  });
  const environment = (nodeId: string, hostId: string) =>
    put("host_environment", { node_id: nodeId, host_id: hostId, env_mode: "P", isolation: "gateway_only", at: 1 });
  const node = (id: string, admission: string) =>
    put("cluster_node", { node_id: id, cluster_id: "cl", role: "participant", key_fingerprint: `f-${id}`, admission, link_state: "up" });
  const profile = (id: string, over: Row = {}, hosts: unknown = ["h1"]) => {
    put("agent_profile", { id, name: `Профиль ${id}`, slug: id, department: "mechanicus", kind: "specialist", current_published_rev: `${id}-r1`, ...over });
    put("agent_profile_revision", {
      id: `${id}-r1`, profile_id: id, rev_no: 1, state: "published", content_hash: "a".repeat(64), body_json: JSON.stringify({ execution: { hosts } }),
    });
  };
  return { st, put, probe, environment, node, profile };
}

/** Литерал карточки: a1 опубликован, a2 в архиве, a3 без публикации; n1 admitted, n2 draining; host h1 с текущей записью. */
function literal() {
  const k = open();
  k.put("project", { id: "p1", name: "web" });
  k.put("project", { id: "p2", name: "чужой" });
  k.put("campaign", { id: "c1", project_id: "p1", title: "Запуск", state: "active" });
  k.put("campaign", { id: "c2", project_id: "p1", title: "Готово", state: "completed" });
  k.put("campaign", { id: "c3", project_id: null, title: "Без проекта", state: "active" });
  k.put("campaign", { id: "c4", project_id: "p2", title: "Секрет", state: "active" });
  k.put("task", { id: "t1", campaign_id: "c1", project_id: "p1", title: "Задача", phase: "ready", availability: "runnable" });
  k.put("task", { id: "t9", campaign_id: "c4", project_id: "p2", title: "Чужая", phase: "ready", availability: "runnable" });
  k.profile("a1");
  k.profile("a2", { archived: 1 });
  k.put("agent_profile", { id: "a3", name: "Черновик", slug: "a3", department: "mechanicus", kind: "specialist" });
  k.node("n1", "admitted");
  k.node("n2", "draining");
  k.environment("n1", "h1");
  k.probe("n1", "h1");
  k.environment("n2", "h1");
  k.probe("n2", "h1");
  return k;
}

const allowing = (...projects: string[]): BoardAccess => ({ allowsTarget: (s: CommandScope) => s.project !== undefined && projects.includes(s.project) });
const PORTS = { bootId: "boot-1" };

let k: ReturnType<typeof open>;
beforeEach(() => {
  k = literal();
});
afterEach(() => k.st.close());

const targets = (access: BoardAccess = allowing("p1")) => {
  const r = readCreateTargets(k.st.port, access);
  if (!r.ok) throw new Error(r.code);
  return r.value;
};
const options = (taskId: unknown = "t1", access: BoardAccess = allowing("p1")) => readAssignOptions(k.st.port, access, PORTS, { taskId });
const pairs = () => {
  const r = options();
  if (!r.ok) throw new Error(r.code);
  return r.value;
};
const PAIR = { profileRevisionId: "a1-r1", profileName: "Профиль a1", nodeId: "n1", hostId: "h1" };

describe("(3) createTargets", () => {
  it("одна строка p1/c1: без завершённой, без кампании без проекта, без чужого проекта", () => {
    expect(targets()).toEqual({
      targets: [{ projectId: "p1", projectName: "web", campaignId: "c1", campaignTitle: "Запуск" }],
      total: { total: 1, truncated: false },
    });
  });

  it("отменённая не предлагается, черновик и на паузе — предлагаются", () => {
    k.put("campaign", { id: "c5", project_id: "p1", title: "Отменена", state: "cancelled" });
    k.put("campaign", { id: "c6", project_id: "p1", title: "Черновик", state: "draft" });
    k.put("campaign", { id: "c7", project_id: "p1", title: "Пауза", state: "paused" });
    expect(targets().targets.map((t) => t.campaignId)).toEqual(["c1", "c6", "c7"]);
  });

  it("без разрешённых проектов — пусто; отказ по кампании прячет только её", () => {
    expect(targets(allowing())).toEqual({ targets: [], total: { total: 0, truncated: false } });
    k.put("campaign", { id: "c6", project_id: "p1", title: "Черновик", state: "draft" });
    const access: BoardAccess = { allowsTarget: (s) => s.project === "p1" && s.campaign !== "c1" };
    expect(targets(access).targets.map((t) => t.campaignId)).toEqual(["c6"]);
  });

  it("ровно предел кампаний — не обрезано", () => {
    for (let i = 101; i < 600; i += 1) k.put("campaign", { id: `z${i}`, project_id: "p1", title: "т", state: "active" });
    const v = targets();
    expect([v.targets.length, v.total]).toEqual([500, { total: 500, truncated: false }]);
  });

  it("перечень не длиннее предела, названо всего", () => {
    expect(LIST_LIMIT).toBe(500);
    for (let i = 100; i < 700; i += 1) k.put("campaign", { id: `z${i}`, project_id: "p1", title: "т", state: "active" });
    const v = targets();
    expect([v.targets.length, v.total]).toEqual([500, { total: 601, truncated: true }]);
  });
});

describe("(4)(8) assignOptions", () => {
  it("одна пара r1/n1 с host h1: без архивного, без неопубликованного, без draining", () => {
    expect(pairs()).toEqual({ options: [PAIR], total: { total: 1, truncated: false }, corrupt: 0 });
  });

  it("host без текущей записи среды: ревизия не предлагается", () => {
    k.profile("b1", {}, ["h2"]);
    expect(pairs().options).toEqual([PAIR]);
    k.environment("n1", "h2");
    expect(pairs().options).toEqual([PAIR]);
    k.probe("n1", "h2", "boot-0");
    expect(pairs().options).toEqual([PAIR]);
    k.probe("n1", "h2");
    expect(pairs().options.map((o) => [o.profileRevisionId, o.nodeId, o.hostId])).toEqual([["a1-r1", "n1", "h1"], ["b1-r1", "n1", "h2"]]);
  });

  it("запись среды host — у каждого узла своя", () => {
    k.node("n3", "admitted");
    expect(pairs().options).toEqual([PAIR]);
  });

  it("из разрешённых host берётся первый с текущей записью; пара на каждый такой узел", () => {
    k.profile("b1", {}, ["h9", "h3"]);
    k.node("n3", "admitted");
    for (const nodeId of ["n1", "n3"]) {
      k.environment(nodeId, "h3");
      k.probe(nodeId, "h3");
    }
    expect(pairs().options.filter((o) => o.profileRevisionId === "b1-r1").map((o) => [o.nodeId, o.hostId])).toEqual([["n1", "h3"], ["n3", "h3"]]);
  });

  it.each([
    ["указатель на пропавшую ревизию", "UPDATE agent_profile SET current_published_rev = 'нет' WHERE id = 'a1'"],
    ["ревизия чужого профиля", "UPDATE agent_profile SET current_published_rev = 'a2-r1' WHERE id = 'a1'"],
  ])("порча (%s) — пары нет, профиль посчитан", (_name, sql) => {
    k.st.port.run(sql);
    expect(pairs()).toEqual({ options: [], total: { total: 0, truncated: false }, corrupt: 1 });
  });

  it.each([["{не json"], ["{}"], ['{"execution":{"hosts":"h1"}}'], ['{"execution":{"hosts":[1]}}']])("тело %s — пары нет, профиль посчитан", (body) => {
    k.put("agent_profile", { id: "b1", name: "Б", slug: "b1", department: "mechanicus", kind: "specialist", current_published_rev: "b1-r1" });
    k.put("agent_profile_revision", { id: "b1-r1", profile_id: "b1", rev_no: 1, state: "published", content_hash: "a".repeat(64), body_json: body });
    expect(pairs()).toEqual({ options: [PAIR], total: { total: 1, truncated: false }, corrupt: 1 });
  });

  it("указатель на черновик — пары нет, профиль посчитан", () => {
    k.put("agent_profile", { id: "b1", name: "Б", slug: "b1", department: "mechanicus", kind: "specialist", current_published_rev: "b1-r1" });
    k.put("agent_profile_revision", { id: "b1-r1", profile_id: "b1", rev_no: 1, state: "draft", content_hash: "a".repeat(64), body_json: '{"execution":{"hosts":["h1"]}}' });
    expect(pairs()).toEqual({ options: [PAIR], total: { total: 1, truncated: false }, corrupt: 1 });
  });

  it("задача чужого проекта и отсутствующая неразличимы; неверное тело — invalid_input", () => {
    expect(options("t9")).toEqual({ ok: false, code: "not_found" });
    expect(options("нет")).toEqual({ ok: false, code: "not_found" });
    expect(options("t1", allowing())).toEqual({ ok: false, code: "not_found" });
    expect(options("t1", { allowsTarget: (s) => s.project === "p1" && s.task === undefined })).toEqual({ ok: false, code: "not_found" });
    expect(readAssignOptions(k.st.port, allowing("p1"), PORTS, {})).toEqual({ ok: false, code: "invalid_input" });
    expect(readAssignOptions(k.st.port, allowing("p1"), PORTS, { taskId: "t1", extra: 1 })).toEqual({ ok: false, code: "invalid_input" });
  });

  it("ровно предел пар — не обрезано", () => {
    for (let i = 101; i < 600; i += 1) k.profile(`z${i}`);
    const v = pairs();
    expect([v.options.length, v.total]).toEqual([500, { total: 500, truncated: false }]);
  });

  it("указатель на архивную ревизию — агент не предлагается и порчей не считается (D999)", () => {
    k.put("agent_profile", { id: "b1", name: "Б", slug: "b1", department: "mechanicus", kind: "specialist", current_published_rev: "b1-r1" });
    k.put("agent_profile_revision", { id: "b1-r1", profile_id: "b1", rev_no: 1, state: "archived", content_hash: "a".repeat(64), body_json: '{"execution":{"hosts":["h1"]}}' });
    expect(pairs()).toEqual({ options: [PAIR], total: { total: 1, truncated: false }, corrupt: 0 });
  });

  it("пар не больше предела, названо всего", () => {
    for (let i = 100; i < 700; i += 1) k.profile(`z${i}`);
    const v = pairs();
    expect([v.options.length, v.total]).toEqual([500, { total: 601, truncated: true }]);
  });
});

describe("(5) чтение списков не пишет", () => {
  it("событий и изменений не прибавляется", () => {
    const state = () => [k.st.port.get<{ n: number }>("SELECT count(*) AS n FROM event")!.n, k.st.port.get<{ n: number }>("SELECT total_changes() AS n")!.n];
    const before = state();
    targets();
    pairs();
    expect(state()).toEqual(before);
  });
});
