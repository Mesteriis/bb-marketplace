import { describe, expect, it } from "vitest";
import { allot, mayReturn, planRules, runExpired } from "./limits.ts";

const author = (task_id: string, stage_key = "build") => ({ task_id, stage_key, reviewer: false });
const reviewer = (task_id: string) => ({ task_id, stage_key: "build", reviewer: true });
const wide = () => 9;

describe("пределы заявки", () => {
  it("авторов пускает не больше общего предела, считая идущих", () => {
    expect([...allot([author("a"), author("b"), author("c")], [author("x")], { authors: 2, reviewers: 1 }, wide)]).toEqual(["a"]);
  });

  it("держит предел стадии, даже когда общий свободен", () => {
    const narrow = (stage: string) => (stage === "build" ? 1 : 9);
    expect([...allot([author("a"), author("b"), author("c", "other")], [], { authors: 5, reviewers: 1 }, narrow)]).toEqual(["a", "c"]);
  });

  it("проверяющих считает отдельно от авторов", () => {
    const busy = [author("x"), author("y"), reviewer("r0")];
    expect([...allot([author("a"), reviewer("r1"), reviewer("r2")], busy, { authors: 2, reviewers: 2 }, wide)]).toEqual(["r1"]);
  });

  it("разрешает столько возвратов, сколько задано стадией", () => {
    expect([0, 1, 2].map((returns) => mayReturn(returns, 2))).toEqual([true, true, false]);
  });

  it("считает срок наступившим с его момента", () => {
    expect(runExpired(5_000, 4_999)).toBe(false);
    expect(runExpired(5_000, 5_000)).toBe(true);
    expect(runExpired(null, 9e12)).toBe(false);
  });

  it("отдаёт разбору плана остаток карточек и роли стадии разворота", () => {
    const model = { provider_id: "p", model_id: "m" };
    const work = (key: string, kind: "agent" | "plan" | "fanout", roles: string[]) =>
      ({ key, title: key, kind, roles: roles.map((role) => ({ role, model })), permissionMode: "full" as const, parallel: 1, verify: [], waitOwner: false, returns: 3, cardMinutes: 60 });
    const stages = [work("a", "agent", ["analyst"]), work("p", "plan", ["lead"]), work("b", "fanout", ["developer", "tester"]), { key: "o", title: "o", kind: "owner" as const }];
    expect(planRules(stages, { cards: 40, runHours: 12 }, "p")).toEqual({ maxCards: 37, roles: ["developer", "tester"] });
  });
});
