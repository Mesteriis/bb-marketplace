// T240 (T254): пробелы по отчёту QA T234 — неполные факты об идентичности (D-03), мутации M15, M27, M34, M36, M37, D-04.
import { describe, expect, it } from "vitest";
import { DENY_CODES, effectiveRight, type InvariantClass, type PermissionLayers, type PermissionSubject } from "./effective.ts";
import { check as rawCheck, type PermissionSnapshot } from "./guard.ts";
/** Флаги S-03/S-04 открыты: тесты ниже проверяют правила по существу; закрытое состояние по умолчанию — в блоках S2-01. */
const check: typeof rawCheck = (input) => rawCheck({ ownerConfigured: true, ownerProofEnabled: true, ...input });
import { A0_ACTIONS, actionSubjects, assuranceDenial } from "./vocab.ts";

const open = { allow: "all" as const };
const L: PermissionLayers = { organization: open, project: open, role: open, task: open, platform: open };
const NOW = 1;
const owner: PermissionSubject = { kind: "user", id: "owner", assurance: "A2", invariantClass: "ordinary" };
const agent: PermissionSubject = { idPermanent: true, kind: "agent", id: "ag1", assurance: "A1attested", invariantClass: "ordinary", profileId: "prof-a", attemptId: "att-1", envMode: "P" };

describe("D-03: неполный факт об авторе — отказ по умолчанию", () => {
  const BAD: [string, unknown][] = [
    ["пустой объект", {}], ["null", null], ["пустая строка", { actor_id: "" }], ["пробелы", { actor_id: "  " }],
    ["не строка", { actor_id: 5 }], ["не объект", "owner"], ["все поля пусты", { actor_id: "", profile_id: " ", attempt_id: "" }],
    ["одно поле верно, другое пусто", { actor_id: "x", profile_id: "" }],
  ];
  it.each(BAD)("criteria.modify, taskAuthor = %s → snapshot_unavailable", (_n, author) => {
    expect(effectiveRight(owner, "criteria.modify", {}, NOW, L, { taskAuthor: author as never })).toEqual({ allowed: false, code: "snapshot_unavailable" });
  });
  it.each(BAD)("review.verify и acceptance.record, resultAuthors = [%s] → snapshot_unavailable", (_n, author) => {
    for (const action of ["review.verify", "acceptance.record"]) {
      expect(effectiveRight(agent, action, {}, NOW, L, { resultAuthors: [{ actor_id: "ok" }, author as never] }), action).toEqual({ allowed: false, code: "snapshot_unavailable" });
    }
  });
  it("resultAuthors не массив (null) → snapshot_unavailable; пустой массив — «авторов нет» допустим", () => {
    expect(effectiveRight(agent, "review.verify", {}, NOW, L, { resultAuthors: null as never })).toEqual({ allowed: false, code: "snapshot_unavailable" });
    expect(effectiveRight(agent, "review.verify", {}, NOW, L, { resultAuthors: [] }).allowed).toBe(true);
  });
  it("полный факт по одному полю — по-прежнему сравнивается", () => {
    expect(effectiveRight(owner, "criteria.modify", {}, NOW, L, { taskAuthor: { profile_id: "x" } }).allowed).toBe(true);
    expect(effectiveRight(owner, "criteria.modify", {}, NOW, L, { taskAuthor: { actor_id: "owner" } }).allowed).toBe(true);
  });
  it("task.resume: неполный или неверный факт о паузе → snapshot_unavailable", () => {
    const auto: PermissionSubject = { kind: "automation", id: "c", assurance: "internal", invariantClass: "ordinary" };
    for (const pause of [{}, { by: "owner_signed" }, { by: "owner_signed", setBy: {} }, { by: "x", setBy: { actor_id: "a" } }, { by: "unverified", setBy: null }, "paused", 7]) {
      expect(effectiveRight(auto, "task.resume", {}, NOW, L, { pause: pause as never }), JSON.stringify(pause)).toEqual({ allowed: false, code: "snapshot_unavailable" });
    }
  });
});

describe("M15: admin требует A2", () => {
  it.each([["user", "A1attested"], ["user", "A1claimed"], ["user", "A0"]] as const)("%s %s → release.publish, grant.expand, node.admit: assurance_too_low", (kind, a) => {
    for (const action of ["release.publish", "grant.expand", "node.admit", "budget.raise"] as const) {
      expect(assuranceDenial(kind, a, action), `${a}:${action}`).toBe(a === "A1claimed" ? "claimed_closed_set" : "assurance_too_low");
    }
  });
  it("govern (кроме приёмки) тоже A2", () => {
    expect(assuranceDenial("user", "A1attested", "criteria.modify")).toBe("assurance_too_low");
    expect(assuranceDenial("user", "A1attested", "review.verify")).toBeUndefined();
  });
});

describe("M27: result.report — только агенту", () => {
  it("субъекты result.report", () => {
    expect(actionSubjects("result.report")).toEqual(["agent"]);
    expect(A0_ACTIONS.has("result.report")).toBe(false);
  });
  it("пользователь A2 и автоматизация не получают result.report", () => {
    expect(effectiveRight(owner, "result.report", {}, NOW, L)).toEqual({ allowed: false, code: "unknown_action_for_subject" });
    expect(effectiveRight({ kind: "automation", id: "a", assurance: "internal", invariantClass: "ordinary" }, "result.report", {}, NOW, L).allowed).toBe(false);
  });
});

describe("M34: запреты класса субъекта действуют для любого вида субъекта", () => {
  const FORBIDDEN: Record<Exclude<InvariantClass, "ordinary">, string[]> = {
    supervision: ["criteria.weaken", "budget.raise", "pause.override", "retry.unbounded"],
    assassinorum: ["secret.read", "criteria.modify", "criteria.weaken", "task.assign", "budget.raise", "pause.override", "retry.unbounded"],
  };
  for (const [cls, actions] of Object.entries(FORBIDDEN)) {
    it.each(actions)(`${cls}: %s у пользователя A2 → unknown_action_for_subject`, (a) => {
      expect(effectiveRight({ ...owner, invariantClass: cls as InvariantClass }, a, {}, NOW, L, { taskAuthor: { actor_id: "x" } })).toEqual({ allowed: false, code: "unknown_action_for_subject" });
    });
  }
  it("тот же пользователь без класса budget.raise получает", () => {
    expect(effectiveRight(owner, "budget.raise", {}, NOW, L).allowed).toBe(true);
  });
});

describe("M36, M37: подписанная пауза владельца", () => {
  const signed = { by: "owner_signed", setBy: { actor_id: "ag1" } } as const;
  it("агент, поставивший паузу, подписанную владельцем, её не снимает (M36)", () => {
    expect(effectiveRight(agent, "task.resume", {}, NOW, L, { pause: signed })).toEqual({ allowed: false, code: "pause_owned_by_owner" });
  });
  it("пользователь без A2 не снимает паузу владельца (M37)", () => {
    for (const assurance of ["A1attested", "A1claimed", "A0"] as const) {
      const u: PermissionSubject = { ...owner, assurance };
      const r = effectiveRight(u, "task.resume", {}, NOW, L, { pause: { by: "owner_signed", setBy: { actor_id: "someone" } } });
      expect(r.allowed, assurance).toBe(false);
    }
    expect(effectiveRight({ ...owner, assurance: "A1attested" }, "task.resume", {}, NOW, L, { pause: { by: "owner_signed", setBy: { actor_id: "someone" } } }))
      .toEqual({ allowed: false, code: "pause_owned_by_owner" });
  });
});

describe("D-04: каждый код отказа эмитируется настоящим guard и входит в перечень", () => {
  const snap = (over: Partial<PermissionSnapshot> = {}): PermissionSnapshot => ({ layers: L, invariantClass: "ordinary", profileId: "p", ...over });
  const actor = (over: object = {}) => ({ kind: "agent", id: "a", via: "tool", assurance: "A1attested", env_mode: "P", id_permanent: true, ...over }) as never;
  const run = (action: string, over: { actor?: object; snapshot?: PermissionSnapshot | undefined; attemptId?: string | undefined; proof?: boolean; now?: number } = {}) =>
    check({
      actor: actor(over.actor), attemptId: "attempt" in over ? over.attemptId : "att", action, scope: {}, now: over.now ?? NOW,
      snapshot: "snapshot" in over ? over.snapshot : snap(), ownerProofVerified: over.proof ?? false,
    });
  const SCENARIOS: Record<(typeof DENY_CODES)[number], () => unknown> = {
    unknown_action: () => run("code.write"),
    unknown_action_for_subject: () => run("grant.expand"),
    assurance_too_low: () => run("task.update", { actor: { assurance: "A0" } }),
    claimed_closed_set: () => run("task.update", { actor: { assurance: "A1claimed" } }),
    explicit_deny: () => run("task.update", { snapshot: snap({ layers: { ...L, task: { allow: "all", deny: [{ action: "task.update" }] } } }) }),
    not_granted: () => run("task.update", { snapshot: snap({ layers: { ...L, role: { allow: [] } } }) }),
    expired: () => run("task.update", { snapshot: snap({ layers: { ...L, role: { allow: [{ action: "task.update", not_after: 0 }] } } }), now: 5 }),
    separation_violation: () => run("review.verify", { snapshot: snap({ profileId: "pa", facts: { resultAuthors: [{ profile_id: "pa" }] } }) }),
    env_mode_required: () => run("review.verify", { proof: true, actor: { env_mode: undefined }, snapshot: snap({ facts: { resultAuthors: [] } }) }),
    pause_owned_by_owner: () => run("task.resume", { snapshot: snap({ facts: { pause: { by: "owner_signed", setBy: { actor_id: "o" } } } }) }),
    snapshot_unavailable: () => run("task.view", { snapshot: undefined }),
    approval_required: () => run("criteria.modify", { actor: { kind: "user", assurance: "A2", id: "o" }, snapshot: snap({ facts: { taskAuthor: { actor_id: "z" } } }) }),
    identity_not_permanent: () => run("review.verify", { actor: { id_permanent: false }, snapshot: snap({ facts: { resultAuthors: [] } }) }),
  };
  it.each(DENY_CODES)("сценарий для %s даёт именно этот код", (code) => {
    expect(SCENARIOS[code]()).toMatchObject({ allowed: false, code });
  });
  it("сценариев ровно по числу кодов", () => {
    expect(Object.keys(SCENARIOS).sort()).toEqual([...DENY_CODES].sort());
  });
});

describe("приёмщик без признака постоянного идентификатора (P3B-05b)", () => {
  it("guard: те же право и независимые авторы → identity_not_permanent", () => {
    const actor = { kind: "agent", id: "a", via: "tool", assurance: "A1attested", env_mode: "P" } as const;
    const snapshot: PermissionSnapshot = { layers: L, invariantClass: "ordinary", profileId: "p", facts: { resultAuthors: [] } };
    expect(check({ actor, attemptId: "att", action: "review.verify", scope: {}, now: NOW, snapshot }))
      .toMatchObject({ allowed: false, code: "identity_not_permanent" });
  });
});
