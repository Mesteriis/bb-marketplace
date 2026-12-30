import { describe, expect, it } from "vitest";
import type { BoardTask } from "../ports.ts";
import { activeFilters, matchesFilters } from "./filter-match.ts";

function task(taskId: string, over: Partial<BoardTask> = {}): BoardTask {
  return {
    taskId, rev: 1, title: taskId, priority: 0, project: { id: "p1", name: "web" }, campaign: { id: "c1", title: "Запуск" },
    phase: "work", stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null,
    reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [], ...over,
  };
}
const attempt = (nodeId: string, hostId: string | null) => ({ attemptNo: 1, executionState: "running" as const, nodeId, hostId });
const blocked = { availability: "blocked" as const, blockReason: "dependency_open" as const };

// Card P4-04 (3): t1 — n2/h7, blocked; t2 — n1/h7, blocked; t3 — n2/h7, runnable; t4 — no attempt, runnable.
const TASKS = [
  task("t1", { ...blocked, attempt: attempt("n2", "h7") }),
  task("t2", { ...blocked, attempt: attempt("n1", "h7") }),
  task("t3", { attempt: attempt("n2", "h7") }),
  task("t4"),
];
const found = (filters: Record<string, readonly string[]>, tasks = TASKS) => tasks.filter((t) => matchesFilters(t, filters)).map((t) => t.taskId);

describe("filter table", () => {
  it("the literal sets of the card", () => {
    expect(found({ server: ["n2"], host: ["h7"], blocked: ["yes"] })).toEqual(["t1"]);
    expect(found({ server: ["n1", "n2"] })).toEqual(["t1", "t2", "t3"]);
    expect(found({ host: ["h7"] })).toEqual(["t1", "t2", "t3"]);
    expect(found({ blocked: ["no"] })).toEqual(["t3", "t4"]);
    expect(found({ blocked: ["maybe"] })).toEqual([]);
    expect(found({ blocked: [], zzz: ["x"] })).toEqual(["t1", "t2", "t3", "t4"]);
  });
  it("values of one key are «or», keys are «and»", () => {
    expect(found({ blocked: ["yes", "no"] })).toEqual(["t1", "t2", "t3", "t4"]);
    expect(found({ host: ["h7"], blocked: ["no"] })).toEqual(["t3"]);
  });
  it("campaign, agent and phase", () => {
    const tasks = [
      task("a", { campaign: { id: "c2", title: "x" }, assignee: { profileId: "a1", name: "Механикус" } }),
      task("b", { phase: "review" }),
    ];
    expect(found({ campaign: ["c2"] }, tasks)).toEqual(["a"]);
    expect(found({ agent: ["a1"] }, tasks)).toEqual(["a"]);
    expect(found({ agent: ["a2"] }, tasks)).toEqual([]);
    expect(found({ phase: ["review"] }, tasks)).toEqual(["b"]);
  });
  it("no attempt under server or host, no host under host: no match", () => {
    expect(found({ server: ["n2"] }, [task("x")])).toEqual([]);
    expect(found({ host: ["null"] }, [task("x", { attempt: attempt("n2", null) })])).toEqual([]);
  });
  it("decision: yes is «waiting_decision», no is anything else", () => {
    const tasks = [task("w", { availability: "waiting_decision", blockReason: "decision_pending" }), task("r")];
    expect(found({ decision: ["yes"] }, tasks)).toEqual(["w"]);
    expect(found({ decision: ["no"] }, tasks)).toEqual(["r"]);
    expect(found({ decision: ["maybe"] }, tasks)).toEqual([]);
  });
  it("archived and cancelled are shown only when named in phase", () => {
    const tasks = [task("a", { phase: "archived" }), task("c", { phase: "cancelled" }), task("d", { phase: "accepted" })];
    expect(found({}, tasks)).toEqual(["d"]);
    expect(found({ campaign: ["c1"] }, tasks)).toEqual(["d"]);
    expect(found({ phase: ["archived"] }, tasks)).toEqual(["a"]);
    expect(found({ phase: ["cancelled", "accepted"] }, tasks)).toEqual(["c", "d"]);
  });
  it("active filters are the non-empty keys of the table, in its order", () => {
    expect(activeFilters({ zzz: ["x"], decision: ["yes"], campaign: ["c1"], blocked: [] })).toEqual([["campaign", ["c1"]], ["decision", ["yes"]]]);
  });
});
