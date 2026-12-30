// P3D-10: операция `attempt.start` — тело, область, ревизия, право и перевод исхода пуска в ответ команды. Само допущение
// и записи — `orchestration/dispatch/launch.ts`; здесь его подменяет двойник, сквозной путь — `tests/sim/manual-launch.test.ts`.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";
import type { CommandActor, CommandScope } from "../envelope.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createOperationRegistry } from "../registry.ts";
import { LAUNCH_ERRORS, type LaunchPort } from "./launch.ts";
import { authorizeWithGuard, createLaunchOperations, registerCatalogOperations } from "./register.ts";

type Result = ReturnType<LaunchPort>;
const LAUNCHED: Result = { ok: true, attemptId: "at-9", attemptNo: 2, dispatchId: "d-9", assignmentId: "as-t1", taskRev: 2 };

let k: Kit;
let calls: unknown[];
let result: Result;

beforeEach(() => {
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("t1", { phase: "ready" });
  for (const [key, value] of [["instance_uuid", "u1"], ["node_id", "n1"], ["role", "standalone"], ["persist_gen", "0"], ["key_state", "ok"]]) {
    k.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES (?, ?, 1, 1, 'seed')", [key!, value!]);
  }
  calls = [];
  result = LAUNCHED;
});
afterEach(() => k.close());

function application() {
  const guard = createPermissionGuard({
    loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }), ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, createLaunchOperations({
    authorize: authorizeWithGuard(guard),
    launch: (context, command) => (calls.push({ nodeId: context.nodeId, now: context.now, ...command }), result),
  }));
  let ids = 0;
  return k.application({ uow: k.uow, registry, guard, originNodeId: "n1", now: () => 10_000, newId: () => `01930000-0000-7000-800e-${String(++ids).padStart(12, "0")}`, reportPersistFailure: () => undefined });
}
let command = 0;
const start = (over: { payload?: unknown; scope?: CommandScope; expected_rev?: number | null } = {}, actor: CommandActor = OWNER) => {
  const rev = over.expected_rev === null ? {} : { expected_rev: over.expected_rev ?? 1 };
  return application().execute({
    command_id: `01930000-0000-7000-800f-${String(++command).padStart(12, "0")}`, name: "attempt.start",
    scope: over.scope ?? { task: "t1" }, payload: over.payload ?? {}, issued_at: 1, correlation_id: "corr", ...rev,
  }, actor);
};
const refused = (code: string, retryable = false) => ({ status: "rejected", error: { code, retryable } });

describe("attempt.start", () => {
  it("успех: статус ok, ревизия задачи из пуска, ссылки на созданное; намерения обработчик не возвращает", () => {
    expect(start()).toMatchObject({
      status: "ok", new_rev: 2,
      entity_refs: [{ type: "task", id: "t1", rev: 2 }, { type: "assignment", id: "as-t1" }, { type: "execution_attempt", id: "at-9" }, { type: "remote_dispatch", id: "d-9" }],
    });
    expect(calls).toEqual([{ nodeId: "n1", now: 10_000, taskId: "t1", correlationId: "corr", actor: expect.objectContaining({ kind: "user", id: "owner", via: "ui" }) }]);
    expect(k.rows("SELECT id FROM outbox")).toEqual([]);
    expect(JSON.parse(k.row("SELECT payload_json FROM event WHERE action = 'attempt.start'")!.payload_json as string))
      .toEqual({ attempt_id: "at-9", attempt_no: 2, dispatch_id: "d-9", assignment_id: "as-t1" });
  });

  it.each<[string, Parameters<typeof start>[0], string]>([
    ["тело не пустое", { payload: { model: "x" } }, "invalid_payload"],
    ["тело не объект", { payload: "x" }, "invalid_payload"],
    ["без expected_rev", { expected_rev: null }, "invalid_payload"],
    ["без задачи в области", { scope: { campaign: "c1" } }, "scope_required"],
    ["задачи нет", { scope: { task: "t9" } }, "task_not_found"],
    ["чужая кампания", { scope: { task: "t1", campaign: "c9" } }, "scope_mismatch"],
  ])("%s → %s, пуск не вызывается", (_name, over, code) => {
    expect(start(over)).toMatchObject(refused(code));
    expect(calls).toEqual([]);
  });

  it("ревизия задачи не равна ожидаемой → rev_conflict, пуск не вызывается", () => {
    expect(start({ expected_rev: 7 })).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
    expect(calls).toEqual([]);
  });

  it("отказ пуска — код и параметры без изменения", () => {
    result = { ok: false, code: "launch_limit_reached", params: { limit: 1, live: 1 }, temporary: false };
    expect(start()).toMatchObject({ status: "rejected", error: { code: "launch_limit_reached", retryable: false, params: { limit: 1, live: 1 } } });
    expect(k.rows("SELECT command_id FROM command_log")).toHaveLength(1);
  });

  it("временный отказ повторяем и в журнал команд не сохраняется", () => {
    result = { ok: false, code: "launch_not_prepared", params: {}, temporary: true };
    expect(start()).toMatchObject(refused("launch_not_prepared", true));
    expect(k.rows("SELECT command_id FROM command_log")).toEqual([]);
  });

  it("код вне перечня операции — ошибка программы, а не отказ домена", () => {
    result = { ok: false, code: "unheard_of", params: {}, temporary: false };
    expect(start()).toMatchObject(refused("internal_error", true));
  });

  it("каждый код перечня проходит как отказ домена", () => {
    for (const code of LAUNCH_ERRORS) {
      result = { ok: false, code, params: {}, temporary: false };
      expect(start().error?.code, code).toBe(code);
    }
  });

  it.each<[string, CommandActor]>([
    ["агент", { kind: "agent", id: "d", via: "tool", assurance: "A1attested", attempt_id: "att-d" }],
    ["автоматизация", { kind: "automation", id: "reconcile", via: "scheduler", assurance: "internal" }],
    ["cli", { kind: "user", id: "cli-unverified", via: "cli", assurance: "A0" }],
    ["узел", { kind: "peer_node", id: "node-2", via: "federation", assurance: "A3" }],
  ])("%s пуск не получает", (_name, actor) => {
    expect(start({}, actor)).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    expect(calls).toEqual([]);
  });
});
