// P3D-06: смена координатора штаба (ADR-0003 §8; R10-03; A13). Ожидания — литералы из требований карточки.
import { describe, expect, it } from "vitest";
import { routeCoordinatorCommand, type CampaignCoordination, type CoordinatorSession } from "./session.ts";
import { succeed } from "./succession.ts";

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

const SUCCESSOR = { id: "s3", threadNodeId: "node-B", threadId: "thr-B" };

describe("succeed: преемник при упавшем штабе (A13, R10-03)", () => {
  const failedCampaign = campaign({
    sessions: [session("s1", 1, "retired"), session("s2", 2, "failed")],
    decisionIds: ["d-1", "d-2"],
    questionIds: ["q-1"],
    planRevisionId: "plan-7",
    workerRefs: ["w-1", "w-2"],
    awaitingDecisionIds: ["cmd-tz-1"],
    acceptedExecutionIds: ["ex-1"],
  });

  it("преемник получает generation 3 и состояние active; упавший уходит с причиной main_thread_failed", () => {
    const r = succeed(failedCampaign, SUCCESSOR);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.sessions).toEqual([
      session("s1", 1, "retired"),
      { ...session("s2", 2, "retired"), retiredReason: "main_thread_failed" },
      { id: "s3", campaignId: "c1", generation: 3, state: "active", threadNodeId: "node-B", threadId: "thr-B", retiredReason: null },
    ]);
  });

  it("решения, вопросы, план, ссылки на работников и очередь решений сохранены без потерь", () => {
    const r = succeed(failedCampaign, SUCCESSOR);
    if (!r.ok) throw new Error("setup");
    expect(r.value.decisionIds).toEqual(["d-1", "d-2"]);
    expect(r.value.questionIds).toEqual(["q-1"]);
    expect(r.value.planRevisionId).toBe("plan-7");
    expect(r.value.workerRefs).toEqual(["w-1", "w-2"]);
    expect(r.value.awaitingDecisionIds).toEqual(["cmd-tz-1"]);
    expect(r.value.acceptedExecutionIds).toEqual(["ex-1"]);
  });

  it("прежний координатор после смены fenced: его команда generation=2 → stale_generation", () => {
    const r = succeed(failedCampaign, SUCCESSOR);
    if (!r.ok) throw new Error("setup");
    expect(routeCoordinatorCommand(r.value, { id: "cmd-old", generation: 2, kind: "strategic" })).toEqual({ ok: false, code: "stale_generation" });
    expect(routeCoordinatorCommand(r.value, { id: "cmd-new", generation: 3, kind: "strategic" })).toMatchObject({ ok: true, value: { outcome: "executed" } });
  });

  it("цепочка fail → succeed(3) → retire → поколение 1 и 2 не принимают команд", () => {
    const r = succeed(failedCampaign, SUCCESSOR);
    if (!r.ok) throw new Error("setup");
    const retiredNext = { ...r.value, sessions: r.value.sessions.map((s) => (s.id === "s3" ? { ...s, state: "retired" as const, retiredReason: "operator_retired" } : s)) };
    expect(routeCoordinatorCommand(retiredNext, { id: "cmd-1", generation: 1, kind: "strategic" })).toEqual({ ok: false, code: "no_active_coordinator" });
    expect(routeCoordinatorCommand(retiredNext, { id: "cmd-2", generation: 2, kind: "strategic" })).toEqual({ ok: false, code: "no_active_coordinator" });
  });

  it("занятый id преемника (равный упавшей сессии) отклоняется session_id_taken", () => {
    expect(succeed(failedCampaign, { id: "s2", threadNodeId: "node-B", threadId: "thr-B" })).toEqual({ ok: false, code: "session_id_taken" });
  });
});

describe("succeed: замена действующего штаба (R10-03)", () => {
  it("активный координатор уходит с причиной replaced, преемник — generation 2", () => {
    const r = succeed(campaign({ sessions: [session("s1", 1, "active")] }), SUCCESSOR);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.sessions[0]).toEqual({ ...session("s1", 1, "retired"), retiredReason: "replaced" });
    expect(r.value.sessions[1]).toMatchObject({ id: "s3", generation: 2, state: "active" });
  });

  it("generation преемника = max+1 даже при разрыве нумерации (5 → 6)", () => {
    const r = succeed(campaign({ sessions: [session("s1", 1, "retired"), session("s5", 5, "failed")] }), SUCCESSOR);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.sessions.at(-1)).toMatchObject({ generation: 6, state: "active" });
  });
});

describe("succeed: отказы", () => {
  it("кампания без координатора → no_coordinator", () => {
    expect(succeed(campaign(), SUCCESSOR)).toEqual({ ok: false, code: "no_coordinator" });
  });

  it("только ушедшие координаторы → no_coordinator (нужен activateCoordinator)", () => {
    expect(succeed(campaign({ sessions: [session("s1", 1, "retired")] }), SUCCESSOR)).toEqual({ ok: false, code: "no_coordinator" });
  });
});
