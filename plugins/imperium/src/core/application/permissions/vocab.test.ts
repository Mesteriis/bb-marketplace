// P3B-02: закрытый словарь v1. Ожидаемые значения переписаны вручную из `agent-profiles/permissions.md` §2, §5, §5а.
import { describe, expect, it } from "vitest";
import { A0_ACTIONS, ACCEPTANCE_ACTIONS, CLAIMED_ACTIONS, PERMISSION_ACTIONS, actionClass, actionSubjects, assuranceDenial, isPermissionAction } from "./vocab.ts";

const OBSERVE = ["task.view", "campaign.view", "history.view", "journal.view", "node.view"];
const ADMIN = [
  "release.publish", "node.request_admission", "node.admit", "node.revoke", "controller.transfer", "credential.connect", "grant.expand",
  "budget.raise", "secret.read",
  // P3B-03, T301 (permissions.md §2): операции ключа владельца.
  "owner.rotate", "owner.recovery_code.reissue", "owner.recover.cancel"
];
const RECOVERY = ["owner.recover.request", "owner.recover.apply"];
const GOVERN = [
  "change.decide", "requirement.modify", "criteria.modify", "review.verify", "acceptance.record", "special.assassinorum.authorize",
  "upstream.accept", "criteria.weaken",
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
      ].sort(),
    );
    expect(PERMISSION_ACTIONS.length).toBe(59);
    expect(new Set(PERMISSION_ACTIONS).size).toBe(59);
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
    expect(actionSubjects("question.answer")).toEqual(["user", "automation"]);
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
