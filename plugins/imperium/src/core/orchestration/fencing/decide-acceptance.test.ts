// P3D-04 (F-03): правило приёма результата — чистая функция «факты → решение», без хранилища и времени. Ожидания — литералы.
import { describe, expect, it } from "vitest";
import { decideAcceptance, type AcceptanceFacts } from "./decide-acceptance.ts";

const GOOD: AcceptanceFacts = {
  write: { kind: "result" }, task: { phase: "work", id: "t1", rev: 5, current_attempt_id: "at1", current_assignment_id: "as1", availability: "runnable", block_reason: null },
  attempt: { id: "at1", state: "running", assignment_id: "as1", fence_epoch: 1, fence_attempt: 3 },
  assignment: { id: "as1", state: "active", epoch: 1 },
  ownAssignment: { id: "as1", state: "active" },
  acceptedBefore: null,
  response: { attempt_id: "at1", assignment_id: "as1", epoch: 1, fence_epoch: 1, fence_attempt: 3 },
};
const over = (o: { task?: Partial<NonNullable<AcceptanceFacts["task"]>>; accepted?: AcceptanceFacts["acceptedBefore"]; attempt?: Partial<NonNullable<AcceptanceFacts["attempt"]>>; response?: Partial<AcceptanceFacts["response"]> }): AcceptanceFacts => ({
  ...GOOD, acceptedBefore: o.accepted === undefined ? null : o.accepted, task: { ...GOOD.task!, ...o.task }, attempt: { ...GOOD.attempt!, ...o.attempt }, response: { ...GOOD.response, ...o.response },
});

describe("decideAcceptance", () => {
  it("всё совпало, running + finished → accept", () => {
    expect(decideAcceptance(GOOD, "finished")).toEqual({ kind: "accept" });
  });
  it("задачи нет → late task_not_found, владение не утрачено", () => {
    expect(decideAcceptance({ ...GOOD, task: null }, "finished")).toEqual({ kind: "late", reason: "task_not_found", ownershipLost: false });
  });
  it.each([
    ["stale_attempt", { task: { current_attempt_id: "at2" } }, true],
    ["attempt_terminal", { attempt: { state: "superseded" } }, true],
    ["attempt_terminal", { attempt: { state: "finished" }, response: { fence_attempt: 2 } }, false],
    ["stale_epoch", { response: { epoch: 2 } }, false],
    ["stale_fence", { response: { fence_attempt: 2 } }, false],
  ] as const)("%s → late, ownershipLost=%s (по связям задачи и попытки, а не по причине)", (reason, o, lost) => {
    expect(decideAcceptance(over(o as never), "finished")).toEqual({ kind: "late", reason, ownershipLost: lost });
  });
  it("superseded_assignment: назначение самой попытки заменено → владение утрачено", () => {
    expect(decideAcceptance({ ...GOOD, assignment: { id: "as1", state: "superseded", epoch: 1 }, ownAssignment: { id: "as1", state: "superseded" } }, "finished")).toEqual({ kind: "late", reason: "superseded_assignment", ownershipLost: true });
  });
  it("superseded_assignment: ошибка назначения в конверте (своё назначение попытки живо) → владение не утрачено", () => {
    expect(decideAcceptance({ ...GOOD, assignment: { id: "as0", state: "superseded", epoch: 1 }, response: { ...GOOD.response, assignment_id: "as0" } }, "finished")).toEqual({ kind: "late", reason: "superseded_assignment", ownershipLost: false });
  });
  it("dispatching + finished → late state_forbids_completion, владение не утрачено", () => {
    expect(decideAcceptance(over({ attempt: { state: "dispatching" } }), "finished")).toEqual({ kind: "late", reason: "state_forbids_completion", ownershipLost: false });
  });
  const ACCEPTED = { outcome: "finished", epoch: 1 } as const;
  it("дубль: принятый ранее тот же результат (попытка, назначение, fence, эпоха, исход) → duplicate; не требует, чтобы попытка оставалась текущей", () => {
    expect(decideAcceptance(over({ attempt: { state: "finished" }, accepted: ACCEPTED }), "finished")).toEqual({ kind: "duplicate" });
    expect(decideAcceptance(over({ attempt: { state: "finished" }, task: { current_attempt_id: "at2" }, accepted: ACCEPTED }), "finished")).toEqual({ kind: "duplicate" });
  });
  it("не дубль: принятого результата нет (первый failed_agent после таймаута) → late attempt_terminal, владение не утрачено", () => {
    expect(decideAcceptance(over({ attempt: { state: "failed_agent" } }), "failed_agent")).toEqual({ kind: "late", reason: "attempt_terminal", ownershipLost: false });
  });
  it.each([
    ["исход другой", { accepted: { outcome: "failed_agent", epoch: 1 } }],
    ["эпоха другая", { accepted: { outcome: "finished", epoch: 2 } }],
    ["fence другой", { accepted: ACCEPTED, response: { fence_attempt: 2 } }],
    ["fence_epoch другой", { accepted: ACCEPTED, response: { fence_epoch: 2 } }],
    ["назначение другое", { accepted: ACCEPTED, response: { assignment_id: "as9" } }],
    ["попытка другая", { accepted: ACCEPTED, response: { attempt_id: "at9" } }],
  ] as const)("не дубль: %s", (_n, o) => {
    expect(decideAcceptance(over({ attempt: { state: "finished" }, ...o } as never), "finished").kind).toBe("late");
  });
  it("перебор назначение × fence × эпоха × принятость: duplicate только при полном совпадении", () => {
    for (const asg of ["as1", "as0"]) for (const fa of [3, 2]) for (const ep of [1, 2]) for (const acc of [null, ACCEPTED]) {
      const d = decideAcceptance(over({ attempt: { state: "finished" }, accepted: acc, response: { assignment_id: asg, fence_attempt: fa, epoch: ep } }), "finished");
      expect(d.kind === "duplicate").toBe(acc !== null && asg === "as1" && fa === 3 && ep === 1);
    }
  });
  it("перебор текущая попытка × состояние попытки × своё назначение: владение утрачено только при смене текущей, superseded или неживом назначении", () => {
    for (const current of ["at1", "at2"]) for (const state of ["finished", "superseded", "stopped"]) for (const own of ["active", "superseded", "completed"]) {
      const d = decideAcceptance({ ...over({ attempt: { state }, task: { current_attempt_id: current } }), ownAssignment: { id: "as1", state: own } }, "finished");
      if (d.kind === "late") expect(d.ownershipLost).toBe(current === "at2" || state === "superseded" || own !== "active");
    }
  });
  it("функция чистая: те же факты — то же решение, факты не изменяются", () => {
    const copy = JSON.stringify(GOOD);
    expect(decideAcceptance(GOOD, "finished")).toEqual(decideAcceptance(GOOD, "finished"));
    expect(JSON.stringify(GOOD)).toBe(copy);
  });
});
