// P3D-06: модель coordinator_session (ADR-0003 §8; R10-01…R10-03; A13). Ожидания — литералы из требований карточки.
// Единственность active и отказ индекса проверяются на настоящей схеме в session.index.test.ts.
import { describe, expect, it } from "vitest";
import {
  activateCoordinator,
  failCoordinator,
  retireCoordinator,
  routeCoordinatorCommand,
  type CampaignCoordination,
  type CoordinatorSession,
} from "./session.ts";

const session = (id: string, generation: number, state: "active" | "retired" | "failed"): CoordinatorSession => ({
  id,
  campaignId: "c1",
  generation,
  state,
  threadNodeId: `node-${id}`,
  threadId: `thr-${id}`,
  retiredReason: state === "retired" ? "replaced" : null,
});

const campaign = (over: Partial<CampaignCoordination> = {}): CampaignCoordination => ({
  id: "c1",
  sessions: [],
  decisionIds: [],
  questionIds: [],
  planRevisionId: null,
  workerRefs: [],
  awaitingDecisionIds: [],
  acceptedExecutionIds: [],
  ...over,
});

const candidate = (id: string, generation: number) => ({ id, generation, threadNodeId: "node-A", threadId: "thr-A" });

describe("activateCoordinator: generation (R10-03)", () => {
  it("первый координатор кампании принимается с generation 1 и состоянием active", () => {
    const r = activateCoordinator(campaign(), candidate("s1", 1));
    expect(r).toEqual({
      ok: true,
      value: campaign({
        sessions: [{ id: "s1", campaignId: "c1", generation: 1, state: "active", threadNodeId: "node-A", threadId: "thr-A", retiredReason: null }],
      }),
    });
  });

  it.each([0, 1, 2, 3, 5])("generation %i при max=3 (нет действующего) → stale_generation", (generation) => {
    const c = campaign({ sessions: [session("a", 1, "retired"), session("b", 2, "retired"), session("c", 3, "retired")] });
    expect(activateCoordinator(c, candidate("s4", generation))).toEqual({ ok: false, code: "stale_generation" });
  });

  it("generation ровно max+1 (4) при max=3 принимается", () => {
    const c = campaign({ sessions: [session("a", 1, "retired"), session("b", 2, "retired"), session("c", 3, "retired")] });
    const r = activateCoordinator(c, candidate("s4", 4));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.sessions.at(-1)).toMatchObject({ id: "s4", generation: 4, state: "active" });
  });

  it("второй активный при generation = max+1 отклоняется coordinator_already_active", () => {
    const c = campaign({ sessions: [session("a", 1, "active")] });
    expect(activateCoordinator(c, candidate("s2", 2))).toEqual({ ok: false, code: "coordinator_already_active" });
  });

  it("занятый id координатора отклоняется session_id_taken", () => {
    const c = campaign({ sessions: [session("a", 1, "retired")] });
    expect(activateCoordinator(c, candidate("a", 2))).toEqual({ ok: false, code: "session_id_taken" });
  });
});

describe("цепочка fail → activate(2) → retire: поколение не возвращается", () => {
  it("упавший предшественник блокирует activate(2) (predecessor_live); поколение 1 после retire не принимает команд", () => {
    const active = activateCoordinator(campaign(), candidate("g1", 1));
    if (!active.ok) throw new Error("setup");
    const failed = failCoordinator(active.value);
    if (!failed.ok) throw new Error("setup");
    expect(activateCoordinator(failed.value, candidate("g2", 2))).toEqual({ ok: false, code: "predecessor_live" });
    const retired = retireCoordinator(failed.value, "operator_retired");
    if (!retired.ok) throw new Error("setup");
    expect(routeCoordinatorCommand(retired.value, { id: "cmd-s", generation: 1, kind: "strategic" })).toEqual({ ok: false, code: "no_active_coordinator" });
    expect(routeCoordinatorCommand(retired.value, { id: "ex-s", generation: 1, kind: "execution", executionId: "ex-1" })).toEqual({ ok: false, code: "no_active_coordinator" });
  });

  it("после retire поколение растёт: активация получает max+1 = 2, поколение 1 остаётся ушедшим", () => {
    const c = campaign({ sessions: [session("g1", 1, "retired")] });
    const r = activateCoordinator(c, candidate("g2", 2));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.sessions.map((s) => [s.id, s.generation, s.state])).toEqual([["g1", 1, "retired"], ["g2", 2, "active"]]);
  });
});

describe("retireCoordinator", () => {
  it("активный координатор уходит с причиной retired", () => {
    const r = retireCoordinator(campaign({ sessions: [session("a", 1, "active")] }), "operator_retired");
    expect(r).toEqual({ ok: true, value: campaign({ sessions: [{ ...session("a", 1, "retired"), retiredReason: "operator_retired" }] }) });
  });

  it("пустая причина → invalid_reason", () => {
    expect(retireCoordinator(campaign({ sessions: [session("a", 1, "active")] }), "   ")).toEqual({ ok: false, code: "invalid_reason" });
  });

  it("нет активного и упавшего координатора → no_active_coordinator", () => {
    expect(retireCoordinator(campaign({ sessions: [session("a", 1, "retired")] }), "x")).toEqual({ ok: false, code: "no_active_coordinator" });
  });
});

describe("routeCoordinatorCommand: команды несут generation", () => {
  const live = campaign({ sessions: [session("a", 2, "retired"), session("b", 3, "active")] });

  it("команда прежнего координатора generation=2 при действующем 3 → stale_generation", () => {
    expect(routeCoordinatorCommand(live, { id: "cmd-old", generation: 2, kind: "strategic" })).toEqual({ ok: false, code: "stale_generation" });
  });

  it("команда с generation больше действующего (4 при 3) → stale_generation", () => {
    expect(routeCoordinatorCommand(live, { id: "cmd-future", generation: 4, kind: "strategic" })).toEqual({ ok: false, code: "stale_generation" });
  });

  it("стратегическая команда действующего координатора (3) исполняется", () => {
    expect(routeCoordinatorCommand(live, { id: "cmd-new", generation: 3, kind: "strategic" })).toEqual({ ok: true, value: { campaign: live, outcome: "executed" } });
  });

  it("снимок с упавшим поколением 1 и ушедшим поколением 2 (в обход домена): действующего нет, поколение 1 не принимается", () => {
    const forged = campaign({ sessions: [session("g1", 1, "failed"), session("g2", 2, "retired")] });
    expect(routeCoordinatorCommand(forged, { id: "cmd-g1", generation: 1, kind: "strategic" })).toEqual({ ok: false, code: "no_active_coordinator" });
    expect(routeCoordinatorCommand(forged, { id: "cmd-g2", generation: 2, kind: "strategic" })).toEqual({ ok: false, code: "no_active_coordinator" });
    const next = activateCoordinator(forged, candidate("g3", 3));
    expect(next.ok).toBe(true);
    if (next.ok) expect(routeCoordinatorCommand(next.value, { id: "cmd-g1", generation: 1, kind: "strategic" })).toEqual({ ok: false, code: "stale_generation" });
  });

  it("без действующего координатора → no_active_coordinator", () => {
    const none = campaign({ sessions: [session("a", 1, "retired")] });
    expect(routeCoordinatorCommand(none, { id: "cmd", generation: 1, kind: "strategic" })).toEqual({ ok: false, code: "no_active_coordinator" });
  });
});

describe("падение главного треда (A13, R10-02)", () => {
  const healthy = campaign({
    sessions: [session("b", 1, "active")],
    decisionIds: ["d-1"],
    acceptedExecutionIds: ["ex-1", "ex-2"],
  });

  it("failCoordinator переводит активного в failed и не меняет принятые исполнения и решения", () => {
    const r = failCoordinator(healthy);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.sessions[0]).toMatchObject({ id: "b", state: "failed" });
    expect(r.value.acceptedExecutionIds).toEqual(["ex-1", "ex-2"]);
    expect(r.value.decisionIds).toEqual(["d-1"]);
  });

  it("failCoordinator без активного → no_active_coordinator", () => {
    expect(failCoordinator(campaign({ sessions: [session("a", 1, "retired")] }))).toEqual({ ok: false, code: "no_active_coordinator" });
  });

  it("изменение ТЗ при упавшем штабе → awaiting_decision и в очереди; повтор той же команды не дублирует очередь", () => {
    const failed = failCoordinator(healthy);
    if (!failed.ok) throw new Error("setup");
    const first = routeCoordinatorCommand(failed.value, { id: "cmd-tz-1", generation: 1, kind: "strategic" });
    if (!first.ok) throw new Error("setup");
    expect(first.value.outcome).toBe("awaiting_decision");
    const second = routeCoordinatorCommand(first.value.campaign, { id: "cmd-tz-2", generation: 1, kind: "strategic" });
    if (!second.ok) throw new Error("setup");
    expect(second.value.outcome).toBe("awaiting_decision");
    expect(second.value.campaign.awaitingDecisionIds).toEqual(["cmd-tz-1", "cmd-tz-2"]);
    const repeat = routeCoordinatorCommand(second.value.campaign, { id: "cmd-tz-1", generation: 1, kind: "strategic" });
    if (!repeat.ok) throw new Error("setup");
    expect(repeat.value.campaign.awaitingDecisionIds).toEqual(["cmd-tz-1", "cmd-tz-2"]);
    expect(repeat.value.campaign.acceptedExecutionIds).toEqual(["ex-1", "ex-2"]);
  });

  it("утверждённое исполнение (id есть в acceptedExecutionIds) при упавшем штабе продолжается без изменения кампании", () => {
    const failed = failCoordinator(healthy);
    if (!failed.ok) throw new Error("setup");
    expect(routeCoordinatorCommand(failed.value, { id: "cmd-ex-1", generation: 1, kind: "execution", executionId: "ex-1" })).toEqual({
      ok: true,
      value: { campaign: failed.value, outcome: "continue_approved" },
    });
  });

  it("неутверждённое новое исполнение при упавшем штабе → coordinator_failed, кампания не меняется", () => {
    const failed = failCoordinator(healthy);
    if (!failed.ok) throw new Error("setup");
    expect(routeCoordinatorCommand(failed.value, { id: "cmd-ex-new", generation: 1, kind: "execution", executionId: "ex-new" })).toEqual({
      ok: false,
      code: "coordinator_failed",
    });
  });

  it("id команды, совпавший с утверждённым исполнением, не даёт права: executionId не утверждён → coordinator_failed", () => {
    const failed = failCoordinator(healthy);
    if (!failed.ok) throw new Error("setup");
    expect(routeCoordinatorCommand(failed.value, { id: "ex-1", generation: 1, kind: "execution", executionId: "ex-9" })).toEqual({
      ok: false,
      code: "coordinator_failed",
    });
  });

  it("команда с executionId утверждённого исполнения, но собственным id, продолжается", () => {
    const failed = failCoordinator(healthy);
    if (!failed.ok) throw new Error("setup");
    expect(routeCoordinatorCommand(failed.value, { id: "anything", generation: 1, kind: "execution", executionId: "ex-2" })).toMatchObject({
      ok: true,
      value: { outcome: "continue_approved" },
    });
  });
});
