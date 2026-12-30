// P3B-04g: замена цели зависимости в графе кампании. Ядро настоящее; ожидаемые значения — литералы карточки.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startGraphCore } from "../../../tests/support/rust-graph.ts";
import { createTestStorage, type TestStorage } from "../../../tests/support/sqlite-port.ts";
import { runMigrations } from "../storage/migrate.ts";
import { MIGRATION_DEFS } from "../storage/migrations/index.ts";
import { createUnitOfWork } from "../storage/unit-of-work.ts";
import type { RustCorePort } from "../domain/dependencies.ts";
import { graphRevision, replaceTaskDependency } from "./rust-task-graph.ts";

let core: RustCorePort;
let st: TestStorage;

beforeAll(async () => {
  core = await startGraphCore();
}, 600_000);

const task = (id: string, campaign = "c1") => st.port.run(
  "INSERT INTO task (id, campaign_id, project_id, title, phase, availability, created_at, updated_at, created_by) VALUES (?, ?, 'p1', ?, 'ready', 'runnable', 1, 1, 'seed')",
  [id, campaign, id]);
const depend = (from: string, on: string, kind = "blocks") => st.port.run(
  "INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by) VALUES (?, ?, ?, 1, 1, 'seed')",
  [from, on, kind]);
const edges = () => st.port.all<{ task_id: string; depends_on_task_id: string; kind: string }>(
  "SELECT task_id, depends_on_task_id, kind FROM task_dependency ORDER BY 1, 2, 3");
const version = () => st.port.get<{ value: string }>("SELECT value FROM meta WHERE key='task_graph_rev:c1'")?.value;
const edge = (from: string, on: string, kind = "blocks") => ({ task_id: from, depends_on_task_id: on, kind });

beforeEach(() => {
  st = createTestStorage();
  expect(runMigrations({ holdBreaking: false, port: st.port, host: st.host, defs: MIGRATION_DEFS, now: () => 0 }).ok).toBe(true);
  for (const id of ["A", "B", "C", "D"]) task(id);
  task("F", "c2");
  depend("B", "A");
  st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('task_graph_rev:c1', '4', 1, 1, 'seed')");
});
afterEach(() => void st.close());

type Input = { task?: string; from?: string; to?: string | null; expectedRev?: string };

function replace({ task: id = "B", from = "A", to = "C", expectedRev }: Input = {}, port: RustCorePort = core, immediate = true) {
  const run = createUnitOfWork(st.port, () => null).run(
    (tx) => replaceTaskDependency(tx, { campaignId: "c1", task: id, from, to, expectedRev }, { core: port, now: 7, createdBy: "owner" }),
    { immediate });
  if (!run.ok) throw new Error(run.error.code);
  return run.value;
}

/** Ядро, считающее вызовы; `fail` подменяет ответ названной по счёту операции брошенной ошибкой. */
function counting(fail?: { at: number; error: unknown }) {
  const calls: { op: string; payload: { nodes: string[]; existing: (number | string)[]; batch?: (number | string)[] } }[] = [];
  const port: RustCorePort = {
    call(op, payload) {
      calls.push({ op, payload });
      if (fail && calls.length === fail.at) throw fail.error;
      return core.call(op, payload);
    },
  };
  return { port, calls };
}

/** Отказ не оставляет ни строк, ни версии: сверяется содержимое таблиц, а не только код. */
function refused(input: Input, error: Record<string, unknown>, port: RustCorePort = core) {
  const before = { edges: edges(), version: version() };
  expect(replace(input, port)).toMatchObject({ ok: false, error });
  expect({ edges: edges(), version: version() }).toEqual(before);
}

describe("replaceTaskDependency: замена и снятие", () => {
  it("прежнее ребро удалено, новое вставлено, версия графа 4 → 5", () => {
    expect(replace()).toEqual({ ok: true, status: "ok", value: { graph_rev_before: 4, graph_rev_after: 5 } });
    expect(edges()).toEqual([edge("B", "C")]);
    expect(version()).toBe("5");
    expect(st.port.get("SELECT created_at, created_by FROM task_dependency")).toEqual({ created_at: 7, created_by: "owner" });
  });

  it("to = null: ребро только снято, вызовов ядра 0", () => {
    const { port, calls } = counting();
    expect(replace({ to: null }, port)).toEqual({ ok: true, status: "ok", value: { graph_rev_before: 4, graph_rev_after: 5 } });
    expect(edges()).toEqual([]);
    expect(version()).toBe("5");
    expect(calls).toEqual([]);
  });

  it("to ≠ null: ядро вызывается дважды — цикл во всём графе, затем новое ребро на графе без снимаемого", () => {
    depend("C", "D");
    const { port, calls } = counting();
    expect(replace({}, port).ok).toBe(true);
    expect(calls.map((call) => call.op)).toEqual(["find_cycle", "validate_dependency_edges"]);
    const named = ({ nodes, existing }: { nodes: string[]; existing: (number | string)[] }) =>
      Array.from({ length: existing.length / 3 }, (_, i) => `${nodes[existing[3 * i] as number]}>${nodes[existing[3 * i + 1] as number]}`);
    expect(named(calls[0]!.payload)).toEqual(["B>A", "C>D"]);
    expect(named(calls[1]!.payload)).toEqual(["C>D"]);
  });

  it("ребро иного вида той же пары остаётся", () => {
    depend("B", "A", "discovered_from");
    expect(replace().ok).toBe(true);
    expect(edges()).toEqual([edge("B", "A", "discovered_from"), edge("B", "C")]);
  });

  it("версия графа читается строкой, отсутствующий ключ — «0»", () => {
    expect(graphRevision(st.port, "c1")).toBe("4");
    expect(graphRevision(st.port, "c2")).toBe("0");
  });
});

describe("replaceTaskDependency: отказы без записи", () => {
  it("без BEGIN IMMEDIATE — immediate_required", () => {
    expect(replace({}, core, false)).toMatchObject({ ok: false, error: { code: "invalid_argument", params: { reason: "immediate_required" } } });
    expect(edges()).toEqual([edge("B", "A")]);
    expect(version()).toBe("4");
  });

  it("снимаемого ребра blocks нет — dependency_not_found", () => {
    refused({ from: "D" }, { code: "dependency_not_found" });
    depend("B", "D", "discovered_from");
    refused({ from: "D" }, { code: "dependency_not_found" });
    refused({ from: "D", to: null }, { code: "dependency_not_found" });
  });

  it("новое ребро уже есть — прежнее не снимается молча", () => {
    depend("B", "C");
    refused({}, { code: "dependency_target_invalid" });
  });

  it("новая цель другой кампании — ответ invalid_id ядра не нужен: dependency_target_invalid", () => {
    refused({ to: "F" }, { code: "dependency_target_invalid" });
  });

  it("устаревшая ожидаемая версия — rev_conflict", () => {
    refused({ expectedRev: "3" }, { code: "rev_conflict" });
    refused({ expectedRev: "3", to: null }, { code: "rev_conflict" });
  });

  it("замыкает цикл — dependency_cycle с путём", () => {
    depend("C", "D");
    depend("D", "B");
    refused({}, { code: "dependency_cycle", params: { path: ["C", "D", "B", "C"] } });
  });

  it("в графе кампании уже есть цикл — task_graph_corrupt с путём", () => {
    depend("C", "D");
    depend("D", "C");
    refused({}, { code: "task_graph_corrupt", params: { path: ["C", "D", "C"] } });
  });

  it("предел рёбер ядра — limit_exceeded", () => {
    st.port.run(`INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 200000) SELECT 'C', 'x' || i, 'blocks', 1, 1, 'seed' FROM n`);
    const before = version();
    expect(replace()).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    expect(st.port.get("SELECT count(*) AS n FROM task_dependency")).toEqual({ n: 200001 });
    expect(version()).toBe(before);
  }, 120_000);

  it("предел элементов на настоящем графе (340 000 рёбер): ядро отвечает invalid_request, операция — limit_exceeded", () => {
    st.port.run(`INSERT INTO task_dependency (task_id, depends_on_task_id, kind, created_at, updated_at, created_by)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 340000) SELECT 'C', 'x' || i, 'blocks', 1, 1, 'seed' FROM n`);
    let thrown: unknown;
    const watched: RustCorePort = {
      call(op, payload) {
        try { return core.call(op, payload); } catch (error) { thrown = error; throw error; }
      },
    };
    expect(replace({}, watched)).toMatchObject({ ok: false, error: { code: "limit_exceeded", retryable: false } });
    expect(thrown).toMatchObject({ code: "invalid_request", params: { what: "elements" } });
    expect(version()).toBe("4");
  }, 120_000);

  const refusal = (code: string, params: Record<string, unknown> = {}) => Object.assign(new Error(code), { code, params });
  it.each([
    ["invalid_request (слишком много элементов)", refusal("invalid_request", { what: "elements" }), "limit_exceeded", false],
    ["limit_exceeded (размер входа)", refusal("limit_exceeded", { direction: "input" }), "limit_exceeded", false],
    ["invalid_id", refusal("invalid_id"), "dependency_target_invalid", false],
    ["unsupported_value", refusal("unsupported_value"), "task_graph_corrupt", false],
    ["invalid_request по иной причине", refusal("invalid_request", { reason: "x" }), "core_unavailable", true],
    ["неизвестная ошибка", new Error("boom"), "core_unavailable", true],
  ])("отказ ядра %s — в обоих вызовах", (_name, error, code, retryable) => {
    refused({}, { code, retryable }, counting({ at: 1, error }).port);
    refused({}, { code, retryable }, counting({ at: 2, error }).port);
  });

  it("вид ребра вне перечня в самом графе — отказ, а не допуск", () => {
    depend("C", "D", "relates");
    refused({}, { code: "task_graph_corrupt" });
  });
});
