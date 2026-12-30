// P3B-05c: пределы политик автоматизации. Ожидания — литералы таблицы карточки и проверок (2)–(4); проверка права настоящая.
import { describe, expect, it } from "vitest";
import { OPEN_LAYERS } from "../../../tests/support/ops-kit.ts";
import { AUTOMATION_POLICIES, policyCoversScope, policyLayer, type AutomationPolicy } from "./automation-policies.ts";
import type { CommandScope } from "./envelope.ts";
import { effectiveRight } from "./permissions/effective.ts";
import { actionOpenTo, actionSubjects, PERMISSION_ACTIONS, type PermissionAction } from "./permissions/vocab.ts";

const TABLE = {
  scheduler: { invariantClass: "ordinary", actions: ["task.view", "campaign.view", "node.view"], scopes: ["task", "campaign", "node"] },
  commissar: {
    invariantClass: "supervision",
    actions: ["task.view", "campaign.view", "history.view", "journal.view", "task.pause", "task.resume", "freeze_new", "request_stop", "question.ask"],
    scopes: ["task", "campaign", "project"],
  },
  reconcile: {
    invariantClass: "ordinary",
    actions: ["task.view", "campaign.view", "history.view", "journal.view", "node.view", "task.pause", "freeze_new", "request_stop", "question.ask"],
    scopes: ["task", "campaign", "node"],
  },
  pipeline: {
    invariantClass: "ordinary",
    actions: [
      "task.view", "campaign.view", "task.create", "task.update", "task.assign", "attempt.start", "check.run", "review.request", "review.verify",
      "acceptance.record",
    ],
    scopes: ["task", "campaign", "project"],
  },
} as const;

const right = (policy: AutomationPolicy, action: PermissionAction, scope: CommandScope = { task: "t1" }) =>
  effectiveRight(
    { kind: "automation", id: policy, assurance: "internal", invariantClass: AUTOMATION_POLICIES[policy].invariantClass },
    action, scope, 1, { ...OPEN_LAYERS, role: policyLayer(policy) },
  );

describe("литерал политик (проверка 2)", () => {
  it("ровно четыре политики с классом, действиями и видами области; менять литерал нельзя", () => {
    expect(AUTOMATION_POLICIES).toStrictEqual(TABLE);
    for (const policy of Object.values(AUTOMATION_POLICIES)) {
      expect([policy, policy.actions, policy.scopes].every(Object.isFrozen)).toBe(true);
    }
  });

  it("действий словаря с буквой автоматизации двадцать; десять не получает ни одна политика", () => {
    const automation = PERMISSION_ACTIONS.filter((action) => actionSubjects(action).includes("automation"));
    const granted = new Set<string>(Object.values(AUTOMATION_POLICIES).flatMap((policy) => [...policy.actions]));
    expect(automation).toHaveLength(20);
    // Сверх букв словаря — только то, что открыто одному шагу конвейера (К6, T1575).
    expect([...granted].filter((action) => !automation.includes(action as PermissionAction)).sort())
      .toEqual(["acceptance.record", "attempt.start", "review.request", "review.verify", "task.create", "task.update"]);
    // Открыто именно субъекту-автоматизации с этим именем, а не всякому с таким идентификатором.
    expect([actionOpenTo("task.create", { kind: "automation", id: "pipeline" }), actionOpenTo("task.create", { kind: "peer_node", id: "pipeline" })])
      .toEqual([true, false]);
    expect(automation.filter((action) => !granted.has(action)).sort()).toEqual([
      "backup.run", "export.run", "node.drain", "node.preflight", "question.answer", "special.assassinorum.authorize",
      "task.handoff", "upstream.check",
    ]);
  });
});

describe("слой политики (проверка 3)", () => {
  it.each([["commissar", 9], ["scheduler", 3], ["reconcile", 9], ["pipeline", 10]] as const)("%s: записей без области %i", (name, count) => {
    const { allow } = policyLayer(name);
    expect(allow).toStrictEqual(TABLE[name].actions.map((action) => ({ action })));
    expect(allow).toHaveLength(count);
  });

  it.each(["worker", "s", "Commissar", "commissar ", "toString", "__proto__", undefined])("имя вне литерала %j: записей нет", (name) => {
    expect(policyLayer(name)).toStrictEqual({ allow: [] });
  });
});

describe("пределы действий через проверку права (проверка 4)", () => {
  it.each([["commissar", "task.assign"], ["scheduler", "task.pause"], ["scheduler", "task.assign"]] as const)(
    "%s и %s → not_granted, слой role", (policy, action) => {
      expect(right(policy, action)).toStrictEqual({ allowed: false, code: "not_granted", layer: "role" });
    });

  it("commissar и budget.raise → unknown_action_for_subject", () => {
    expect(right("commissar", "budget.raise")).toStrictEqual({ allowed: false, code: "unknown_action_for_subject" });
  });

  it("открытое шагу конвейера прочей автоматизации словарь не выдаёт (К6)", () => {
    for (const action of ["task.create", "task.update", "attempt.start", "review.verify", "acceptance.record"] as const) {
      expect(right("scheduler", action), action).toStrictEqual({ allowed: false, code: "unknown_action_for_subject" });
    }
  });

  it("действие из перечня политики разрешено", () => {
    expect(right("commissar", "freeze_new", { campaign: "c1" })).toMatchObject({ allowed: true });
  });
});

describe("виды области политики (выход (3))", () => {
  it.each<[AutomationPolicy, CommandScope, boolean]>([
    ["commissar", { campaign: "c1" }, true], ["commissar", { project: "p1" }, true], ["commissar", { task: "t1", campaign: "c1" }, true],
    ["commissar", { node: "n2" }, false], ["commissar", { campaign: "c1", node: "n2" }, false], ["commissar", {}, false],
    ["reconcile", { node: "n2" }, true], ["reconcile", { project: "p1" }, false], ["reconcile", { task: "t1", project: "p1" }, false],
    ["scheduler", { task: "t1" }, true], ["scheduler", { project: "p1" }, false], ["scheduler", {}, false],
  ])("%s, область %j → %s", (policy, scope, covered) => {
    expect(policyCoversScope(policy, scope)).toBe(covered);
  });
});
