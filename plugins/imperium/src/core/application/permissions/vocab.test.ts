// P3B-02: закрытый словарь v1. Ожидаемые значения переписаны вручную из `agent-profiles/permissions.md` §2, §5, §5а.
import { describe, expect, it } from "vitest";
import type { CommandActor } from "../envelope.ts";
import { AUTOMATION_POLICIES } from "../automation-policies.ts";
import { check, type CheckInput } from "./guard.ts";
import type { PermissionLayer } from "./effective.ts";
import { seedRevisionFromTemplate } from "./templates.ts";
import {
  A0_ACTIONS, ACCEPTANCE_ACTIONS, CLAIMED_ACTIONS, OWNER_UI_ONLY_ACTIONS, PERMISSION_ACTIONS, actionClass, actionSubjects, assuranceDenial,
  isPermissionAction, type PermissionAction,
} from "./vocab.ts";

const OBSERVE = ["task.view", "campaign.view", "history.view", "journal.view", "node.view"];
const ADMIN = [
  "release.publish", "node.request_admission", "node.admit", "node.revoke", "controller.transfer", "credential.connect", "grant.expand",
  "budget.raise", "secret.read",
  // P3B-03, T301 (permissions.md §2): операции ключа владельца.
  "owner.rotate", "owner.recovery_code.reissue", "owner.recover.cancel",
  // P3B-13.
  "revoke_authority",
];
const RECOVERY = ["owner.recover.request", "owner.recover.apply"];
const GOVERN = [
  "change.decide", "requirement.modify", "criteria.modify", "review.verify", "acceptance.record", "special.assassinorum.authorize",
  "upstream.accept", "criteria.weaken",
  // P3B-13.
  "reconcile.resolve", "campaign.create", "effects.release",
];

describe("словарь v1", () => {
  it("содержит ровно перечисленные действия", () => {
    expect([...PERMISSION_ACTIONS].sort()).toEqual(
      [
        ...OBSERVE, ...ADMIN, ...GOVERN, ...RECOVERY,
        "comment.add", "context.request", "change.create", "question.ask", "question.answer", "result.report",
        "task.create", "task.update", "task.assign", "task.handoff", "task.pause", "task.resume", "thread.send", "command.run",
        "workspace.write", "mcp.call", "campaign.pause", "campaign.finish", "backup.run", "export.run", "profile.edit", "profile.publish",
        "skill.bind", "mcp.bind", "mcp.test", "node.preflight", "node.drain", "upstream.check", "freeze_new", "request_stop",
        "pause.override", "retry.unbounded",
        // P3B-07b.
        "task.estimate.set",
        // P3B-09.
        "project.bind",
        // P3B-13.
        "task.cancel", "task.archive", "review.request", "attempt.start", "check.run",
      ].sort(),
    );
    expect(PERMISSION_ACTIONS.length).toBe(70);
    expect(new Set(PERMISSION_ACTIONS).size).toBe(70);
  });
  it("P3B-09: project.bind — operate, только пользователь, вне наборов A0 и claimed", () => {
    expect(actionClass("project.bind")).toBe("operate");
    expect(actionSubjects("project.bind")).toEqual(["user"]);
    expect([A0_ACTIONS.has("project.bind"), CLAIMED_ACTIONS.has("project.bind")]).toEqual([false, false]);
    expect(PERMISSION_ACTIONS.filter((a) => a.startsWith("project."))).toEqual(["project.bind"]);
  });
  it("классы: observe, govern и admin — по таблице", () => {
    expect(PERMISSION_ACTIONS.filter((a) => actionClass(a) === "observe").sort()).toEqual([...OBSERVE].sort());
    expect(PERMISSION_ACTIONS.filter((a) => actionClass(a) === "govern").sort()).toEqual([...GOVERN].sort());
    expect(PERMISSION_ACTIONS.filter((a) => actionClass(a) === "admin").sort()).toEqual([...ADMIN].sort());
  });
  it("класс recovery — ровно request и apply; субъект — владелец (A0 + код восстановления)", () => {
    expect(PERMISSION_ACTIONS.filter((a) => actionClass(a) === "recovery").sort()).toEqual([...RECOVERY].sort());
    for (const a of RECOVERY) expect(actionSubjects(a as never)).toEqual(["user"]);
    expect(assuranceDenial("user", "A0", "owner.recover.request")).toBeUndefined();
    expect(assuranceDenial("user", "A0", "owner.recover.apply")).toBeUndefined();
    expect(assuranceDenial("user", "A0", "owner.rotate")).toBe("assurance_too_low");
  });
  it("admin — только владелец: ни агент, ни автоматизация, ни peer; secret.read — никто", () => {
    for (const a of ADMIN.filter((x) => x !== "secret.read")) expect(actionSubjects(a as never)).toEqual(["user"]);
    expect(actionSubjects("secret.read")).toEqual([]);
  });
  it("субъекты отдельных строк таблицы", () => {
    expect(actionSubjects("command.run")).toEqual(["agent"]);
    expect(actionSubjects("thread.send")).toEqual(["user", "agent", "peer_node"]);
    expect(actionSubjects("criteria.modify")).toEqual(["user"]);
    expect(actionSubjects("task.resume")).toEqual(["user", "agent", "automation"]);
    expect(actionSubjects("node.drain")).toEqual(["user", "automation"]);
    expect(actionSubjects("question.answer")).toEqual(["user", "agent", "automation"]);
  });
  it("запрещённые всем criteria.weaken, pause.override, retry.unbounded — в словаре без субъектов", () => {
    for (const a of ["criteria.weaken", "pause.override", "retry.unbounded"] as const) {
      expect(isPermissionAction(a)).toBe(true);
      expect(actionSubjects(a)).toEqual([]);
    }
  });
  it("нет действия «одобрить за владельца» и имён root/audit.disable/acceptance.self", () => {
    expect(PERMISSION_ACTIONS.filter((a) => /approve_as_owner/.test(a))).toEqual([]);
    for (const n of ["root", "audit.disable", "acceptance.self", "code.write", "", "TASK.VIEW"]) expect(isPermissionAction(n)).toBe(false);
    expect(isPermissionAction(undefined)).toBe(false);
  });
});

describe("наборы уровней (§5, §5а)", () => {
  it("A0: чтение, предложения и ограничивающие действия", () => {
    expect([...A0_ACTIONS].sort()).toEqual(
      [...OBSERVE, "comment.add", "context.request", "change.create", "task.pause", "campaign.pause", "freeze_new", "request_stop"].sort(),
    );
  });
  it("A1 claimed: весь A0 и result.report, ничего больше", () => {
    expect([...CLAIMED_ACTIONS].sort()).toEqual([...A0_ACTIONS, "result.report"].sort());
  });
  it("приёмка: review.verify и acceptance.record", () => {
    expect([...ACCEPTANCE_ACTIONS].sort()).toEqual(["acceptance.record", "review.verify"]);
  });
});

describe("assuranceDenial", () => {
  it.each([
    ["user", "A0", "task.view", undefined],
    ["user", "A0", "task.resume", "assurance_too_low"],
    ["user", "A0", "grant.expand", "assurance_too_low"],
    ["user", "A2", "grant.expand", undefined],
    ["agent", "A1attested", "task.assign", undefined],
    ["agent", "A1attested", "change.decide", "assurance_too_low"],
    ["agent", "A1attested", "review.verify", undefined],
    ["agent", "A1attested", "question.ask", undefined],
    ["agent", "A1claimed", "result.report", undefined],
    ["agent", "A1claimed", "freeze_new", undefined],
    ["agent", "A1claimed", "task.pause", undefined],
    ["agent", "A1claimed", "review.verify", "claimed_closed_set"],
    ["agent", "A1claimed", "acceptance.record", "claimed_closed_set"],
    ["agent", "A1claimed", "task.assign", "claimed_closed_set"],
    ["agent", "A1claimed", "mcp.call", "claimed_closed_set"],
    ["agent", "A1claimed", "question.ask", "claimed_closed_set"],
    ["agent", "A0", "result.report", "assurance_too_low"],
    ["agent", "A0", "freeze_new", undefined],
    ["agent", "A3", "task.view", "assurance_too_low"],
    ["automation", "internal", "task.assign", undefined],
    ["automation", "A2", "task.assign", "assurance_too_low"],
    ["peer_node", "A3", "thread.send", undefined],
    ["peer_node", "A2", "thread.send", "assurance_too_low"],
  ] as const)("%s %s %s → %s", (kind, assurance, action, expected) => {
    expect(assuranceDenial(kind, assurance, action)).toBe(expected);
  });
});

describe("P3B-13: новые действия словаря", () => {
  const AGENT_ACTIONS = ["task.cancel", "task.archive", "review.request"] as const;
  const OWNER_ACTIONS = [
    ["reconcile.resolve", "govern"], ["campaign.create", "govern"], ["effects.release", "govern"], ["revoke_authority", "admin"],
    ["attempt.start", "operate"],
  ] as const;

  it("check.run: operate, пользователь и автоматизация (К4), вне наборов A0 и claimed", () => {
    expect([actionClass("check.run"), actionSubjects("check.run")]).toEqual(["operate", ["user", "automation"]]);
    expect([A0_ACTIONS.has("check.run"), CLAIMED_ACTIONS.has("check.run")]).toEqual([false, false]);
  });

  it.each(AGENT_ACTIONS)("%s: operate, пользователь и агент, вне наборов A0 и claimed", (action) => {
    expect([actionClass(action), actionSubjects(action)]).toEqual(["operate", ["user", "agent"]]);
    expect([A0_ACTIONS.has(action), CLAIMED_ACTIONS.has(action)]).toEqual([false, false]);
    expect(assuranceDenial("agent", "A1attested", action)).toBeUndefined();
  });

  it.each(OWNER_ACTIONS)("%s: %s, только пользователь, вне наборов A0 и claimed", (action, cls) => {
    expect([actionClass(action), actionSubjects(action)]).toEqual([cls, ["user"]]);
    expect([A0_ACTIONS.has(action), CLAIMED_ACTIONS.has(action)]).toEqual([false, false]);
  });

  it("только панели — семь действий", () => {
    expect([...OWNER_UI_ONLY_ACTIONS].sort()).toEqual([
      "owner.recover.apply", "owner.recover.cancel", "owner.recover.request", "owner.recovery_code.reissue", "owner.rotate",
      "reconcile.resolve", "revoke_authority",
    ]);
  });

  // (7) Уровень: claimed — закрытый набор, агент без основания — уровень.
  it.each(["task.cancel", "review.request", "question.answer"] as const)("%s: claimed — claimed_closed_set, A0 — assurance_too_low", (action) => {
    expect(assuranceDenial("agent", "A1claimed", action)).toBe("claimed_closed_set");
    expect(assuranceDenial("agent", "A0", action)).toBe("assurance_too_low");
  });
});

const openLayer: PermissionLayer = { allow: "all" };
const OPEN = { organization: openLayer, project: openLayer, role: openLayer, task: openLayer, platform: openLayer };
const decide = (action: PermissionAction, actor: CommandActor, over: Partial<CheckInput> = {}, role: PermissionLayer = openLayer) => {
  const layers = { ...OPEN, role };
  const result = check({
    action, actor, scope: {}, now: 1, attemptId: actor.attempt_id, snapshot: { layers, invariantClass: "ordinary" },
    ownerConfigured: true, ownerProofEnabled: true, ...over,
  });
  return result.allowed ? "allowed" : result.code;
};
const agent = (assurance: CommandActor["assurance"]): CommandActor =>
  ({ kind: "agent", id: "a", via: "tool", assurance, ...(assurance === "A0" ? {} : { attempt_id: "att-1" }) });
const foreign: readonly CommandActor[] = [
  agent("A1attested"), agent("A1claimed"), agent("A0"),
  { kind: "automation", id: "scheduler", via: "scheduler", assurance: "internal" },
  { kind: "peer_node", id: "n2", via: "federation", assurance: "A3" },
];
const user = (via: CommandActor["via"], assurance: CommandActor["assurance"]): CommandActor => ({ kind: "user", id: "owner", via, assurance });
const signed = { ownerProofVerified: true, ownerEnvMode: "P" as const };

describe("P3B-13 (8а): действия владельца на уровне проверки права", () => {
  it.each(["reconcile.resolve", "revoke_authority", "campaign.create", "effects.release"] as const)("%s", (action) => {
    expect(foreign.map((actor) => decide(action, actor))).toEqual(foreign.map(() => "unknown_action_for_subject"));
    expect(decide(action, user("cli", "A0"))).toBe("assurance_too_low");
    // Искусственный вход «уровень A2 без подтверждения»: так проверка права видит пользователя панели без подписи.
    expect(decide(action, user("ui", "A2"))).toBe("approval_required");
    expect(decide(action, user("ui", "A2"), { ...signed, ownerProofEnabled: false })).toBe("approval_required");
    expect(decide(action, user("ui", "A2"), signed)).toBe("allowed");
  });

  // Канал `cli` проверка права понижает до A0 раньше набора «только панель» — отказ по уровню; прочие каналы доходят до набора.
  it.each(["reconcile.resolve", "revoke_authority"] as const)("%s с подписью не через ui — отказ", (action) => {
    expect(["tool", "scheduler", "federation"].map((via) => decide(action, user(via as CommandActor["via"], "A2"), signed)))
      .toEqual(["unknown_action_for_subject", "unknown_action_for_subject", "unknown_action_for_subject"]);
    expect(decide(action, user("cli", "A2"), signed)).toBe("assurance_too_low");
  });

  it("check.run: агенту и узлу не выдаётся, автоматизации — выдаётся (К4)", () => {
    expect(foreign.filter((actor) => actor.kind !== "automation").map((actor) => decide("check.run", actor))).toEqual(Array(4).fill("unknown_action_for_subject"));
    expect(foreign.filter((actor) => actor.kind === "automation").map((actor) => decide("check.run", actor))).toEqual(["allowed"]);
    expect(decide("check.run", user("ui", "A2"))).toBe("assurance_too_low");
    expect(decide("check.run", user("ui", "A2"), signed)).toBe("allowed");
  });

  it.each(["attempt.start"] as const)("%s", (action) => {
    expect(foreign.map((actor) => decide(action, actor))).toEqual(foreign.map(() => "unknown_action_for_subject"));
    expect(decide(action, user("ui", "A0"))).toBe("assurance_too_low");
    expect(decide(action, user("ui", "A2"))).toBe("assurance_too_low");
    expect(decide(action, user("ui", "A2"), signed)).toBe("allowed");
  });
});

describe("P3B-13 (8б): ответ агента на вопрос", () => {
  it("attested с действием в ревизии — разрешено, без действия — not_granted слоя роли", () => {
    expect(decide("question.answer", agent("A1attested"), {}, { allow: [{ action: "question.answer" }] })).toBe("allowed");
    const none = check({
      action: "question.answer", actor: agent("A1attested"), scope: {}, now: 1, attemptId: "att-1",
      snapshot: { layers: { ...OPEN, role: { allow: [] } }, invariantClass: "ordinary" }, ownerConfigured: true, ownerProofEnabled: true,
    });
    expect(none).toEqual({ allowed: false, code: "not_granted", layer: "role" });
  });

  it("шаблон hq действия не даёт, и ни одна политика автоматизации его не несёт", () => {
    expect(seedRevisionFromTemplate("hq").allow).not.toContainEqual({ action: "question.answer" });
    expect(Object.values(AUTOMATION_POLICIES).flatMap((policy) => [...policy.actions]).filter((action) => (action as string) === "question.answer")).toEqual([]);
  });
});
