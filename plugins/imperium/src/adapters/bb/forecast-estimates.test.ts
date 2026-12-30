// P3B-07, В3 (T1215): инструмент и RPC оценки. Субъект даёт только разрешатель хоста; без него регистрации нет.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, describedTransport, OWNER, type Kit } from "../../../tests/support/ops-kit.ts";
import { createOperationRegistry } from "../../core/application/registry.ts";
import { createApplication } from "../../core/application/execute.ts";
import { createEstimateOperations } from "../../core/application/forecast/estimate-ops.ts";
import { registerCatalogOperations } from "../../core/application/ops/register.ts";
import { PERMISSION_ACTIONS } from "../../core/application/permissions/vocab.ts";
import { runMigrations } from "../../core/storage/migrate.ts";
import { MIGRATION_DEFS } from "../../core/storage/migrations/index.ts";
import { createUnitOfWork } from "../../core/storage/unit-of-work.ts";
import { registerEstimateRpc, registerEstimateTools, type EstimateTransportDeps } from "./forecast-estimates.ts";

let kit: Kit;
let transport: EstimateTransportDeps;
let tools: any[];
let rpc: { contract: any; handlers: any }[];
let seen: unknown[];
let described: ReturnType<typeof describedTransport>;

const agents = { registerTool: (tool: unknown) => void tools.push(tool) } as never;
const bbRpc = { register: (contract: unknown, handlers: unknown) => void rpc.push({ contract, handlers }) } as never;

const INPUT = { task_id: "x", plan_rev: 0, expected_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false };
const CONTEXT = { threadId: "th", projectId: "bb-project" };
const rows = () => kit.rows("SELECT rev, given_by_actor, min_s FROM task_estimate ORDER BY rev");

beforeEach(() => {
  kit = createOpsKit();
  const defs = MIGRATION_DEFS;
  expect(runMigrations({ holdBreaking: false, port: kit.st.port, host: kit.st.host, defs, now: () => 0 }).ok).toBe(true);
  kit.seedCampaign("c1");
  kit.seedTask("x");
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createEstimateOperations({ originNodeId: "node-1", authorize: () => ({ allowed: true }) }));
  const uow = createUnitOfWork(kit.st.port, () => null);
  let n = 0;
  const newId = () => "01930000-0000-7000-8004-" + String(++n).padStart(12, "0");
  const application = createApplication({
    uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 7, newId, reportPersistFailure: () => undefined,
    boundary: kit.subjects.boundary, ownerProof: kit.subjects.ownerProof,
  });
  described = describedTransport(kit.evidence, application);
  transport = { application: described.application, read: (fn) => uow.read(fn), now: () => 7, newCommandId: newId };
  tools = [];
  rpc = [];
  seen = [];
});
afterEach(() => kit.close());

const resolveOwner = (context: unknown) => {
  seen.push(context);
  return described.resolve(OWNER);
};
const tool = (name: string) => tools.find((t) => t.name === name)!;
const call = async (name: string, params: unknown) => JSON.parse(await tool(name).execute(params, CONTEXT));

it("без разрешателя субъекта ничего не регистрируется", () => {
  expect(registerEstimateTools(agents, transport, undefined as never)).toBe(false);
  expect(registerEstimateRpc(bbRpc, transport, undefined as never)).toBe(false);
  expect([tools, rpc]).toEqual([[], []]);
});

describe("инструменты", () => {
  beforeEach(() => expect(registerEstimateTools(agents, transport, resolveOwner)).toBe(true));

  it("зарегистрированы два инструмента с русскими описаниями и строгими параметрами", () => {
    expect(tools.map((t) => t.name)).toEqual(["imperium_estimate_set", "imperium_estimate_get"]);
    for (const t of tools) expect(t.description).toMatch(/[а-яё]/i);
    expect(tool("imperium_estimate_set").parameters.safeParse(INPUT).success).toBe(true);
    for (const extra of [{ actor: OWNER }, { assurance: "A2" }, { attempt_id: "a" }]) {
      expect(tool("imperium_estimate_set").parameters.safeParse({ ...INPUT, ...extra }).success).toBe(false);
    }
  });

  it("set пишет версию от субъекта разрешателя, get возвращает её", async () => {
    expect(await call("imperium_estimate_set", INPUT)).toMatchObject({ status: "ok", new_rev: 1 });
    expect(seen).toEqual([CONTEXT]);
    expect(rows()).toEqual([{ rev: 1, given_by_actor: "owner", min_s: 60 }]);
    expect(await call("imperium_estimate_get", { task_id: "x" })).toMatchObject({
      result: { status: "ok", new_rev: 1 }, estimate: { task_id: "x", rev: 1, min_s: 60, likely_s: 120, max_s: 300 },
    });
  });

  it("get с rev отдаёт названную версию, а не последнюю", async () => {
    await call("imperium_estimate_set", INPUT);
    await call("imperium_estimate_set", { ...INPUT, expected_rev: 1, min_s: 70 });
    expect((await call("imperium_estimate_get", { task_id: "x", rev: 1 })).estimate).toMatchObject({ rev: 1, min_s: 60 });
    expect((await call("imperium_estimate_get", { task_id: "x" })).estimate).toMatchObject({ rev: 2, min_s: 70 });
  });

  it("get без оценок и отсутствующей версии — пустой ответ", async () => {
    expect(await call("imperium_estimate_get", { task_id: "x" })).toMatchObject({ result: { status: "ok" }, estimate: null });
    await call("imperium_estimate_set", INPUT);
    expect((await call("imperium_estimate_get", { task_id: "x", rev: 2 })).estimate).toBeNull();
    expect((await call("imperium_estimate_get", { task_id: "ghost" }))).toMatchObject({ result: { status: "rejected" }, estimate: null });
  });

  it("каждый вызов — новая команда: повтор с прежней expected_rev даёт конфликт", async () => {
    await call("imperium_estimate_set", INPUT);
    expect(await call("imperium_estimate_set", INPUT)).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect(rows()).toHaveLength(1);
  });
});

it("субъект не определён → отказ без записи и без чтения оценки", async () => {
  registerEstimateTools(agents, transport, () => undefined);
  const refusal = { status: "rejected", error: { code: "permission_denied", params: { reason: "snapshot_unavailable" }, retryable: true } };
  expect(await call("imperium_estimate_set", INPUT)).toMatchObject(refusal);
  expect(await call("imperium_estimate_get", { task_id: "x" })).toMatchObject({ result: refusal, estimate: null });
  expect(rows()).toEqual([]);
  expect(kit.row("SELECT count(*) n FROM command_log")).toEqual({ n: 0 });
});

it("RPC: методы taskEstimateSet и taskEstimateGet, субъект — из контекста вызова", async () => {
  expect(registerEstimateRpc(bbRpc, transport, resolveOwner)).toBe(true);
  const { contract, handlers } = rpc[0]!;
  expect(Object.keys(contract)).toEqual(["taskEstimateSet", "taskEstimateGet"]);
  expect(contract.taskEstimateSet.input.safeParse({ ...INPUT, actor: OWNER }).success).toBe(false);
  const context = { experimental_caller: { kind: "client" } };
  const command_id = "01930000-0000-7000-8006-000000000001";
  expect(await handlers.taskEstimateSet({ ...INPUT, command_id }, context)).toMatchObject({ status: "ok", new_rev: 1 });
  expect(await handlers.taskEstimateGet({ task_id: "x", rev: 1, command_id: "01930000-0000-7000-8006-000000000002" }, context))
    .toMatchObject({ estimate: { rev: 1, given_by_kind: "owner" } });
  expect(seen).toEqual([context, context]);
  expect(kit.rows("SELECT command_id, name FROM command_log ORDER BY name")).toEqual([
    { command_id: "01930000-0000-7000-8006-000000000002", name: "task.estimate.get" },
    { command_id, name: "task.estimate.set" },
  ]);
});

it("RPC: запрос панели без идентификатора команды → invalid_envelope, записей и оценки нет", async () => {
  registerEstimateRpc(bbRpc, transport, () => kit.subjects.rpc());
  const { handlers } = rpc[0]!;
  const refusal = { status: "rejected", error: { code: "invalid_envelope" } };
  expect(await handlers.taskEstimateSet(INPUT, {})).toMatchObject(refusal);
  expect(await handlers.taskEstimateGet({ task_id: "x" }, {})).toMatchObject({ result: refusal, estimate: null });
  expect(rows()).toEqual([]);
  expect(kit.row("SELECT count(*) n FROM command_log")).toEqual({ n: 0 });
});

it("инструмент идентификатор команды не принимает: его выдаёт адаптер", () => {
  registerEstimateTools(agents, transport, resolveOwner);
  for (const name of ["imperium_estimate_set", "imperium_estimate_get"]) {
    expect(tool(name).parameters.safeParse({ task_id: "x", command_id: "01930000-0000-7000-8006-000000000009" }).success).toBe(false);
  }
});
