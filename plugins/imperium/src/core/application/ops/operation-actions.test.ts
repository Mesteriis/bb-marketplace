// P3B-04, результат 1 (T257 D10): таблица «операция → действие права». Литералы переписаны вручную из ADR-0006 §3 и `permissions.md`.
import { describe, expect, it } from "vitest";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { OPERATION_ACTIONS, actionOf } from "./operation-actions.ts";

/** ADR-0006 §3, каталог операций, и две операции оценки P3B-07 и замена зависимости P3B-04g: операции проекта P3B-09 и остановка с заморозкой P3D-05b: 62 имени (литерал). */
const CATALOG = [
  "freeze_new", "launch.unfreeze", "request_stop",
  "task.create", "task.update", "task.transition", "task.accept", "task.assign", "task.handoff", "task.pause", "task.resume", "task.cancel", "task.archive",
  "task.dependency_replace", "task.dependency_add", "task.estimate.set", "task.estimate.get",
  "view.filter", "view.history", "view.search", "context.request",
  "change.create", "change.analyze", "change.decide", "question.ask", "question.answer", "result.report",
  "review.request", "review.verify", "review.reject", "campaign.pause", "campaign.resume", "campaign.finish",
  "backup.run", "backup.verify", "export.run",
  "profile.create", "profile.clone", "profile.edit", "profile.validate", "profile.publish", "profile.archive", "profile.export", "profile.import", "profile.trial",
  "skill.bind", "mcp.bind", "mcp.grant", "mcp.revoke", "mcp.test",
  "node.preflight", "node.request_admission", "node.admit", "node.drain", "node.revoke", "node.quarantine_release",
  "controller.transfer_plan", "controller.transfer_commit",
  "special.assassinorum.propose", "special.assassinorum.authorize", "special.assassinorum.create",
  "upstream.check", "upstream.decide",
  "project.bind", "project.unbind", "project.introduce", "project.scheme.compose",
  // P3B-13.
  "reconcile.resolve", "revoke_authority", "campaign.create", "attempt.start", "effects.release", "check.run", "criteria.modify",
  "node.admit_local", "role.create", "role.resources.set", "role.save", "role.copy",
  // P3B-15.
  "team.limits.set", "launch.settings.set",
  // К8 (T1575).
  "pipeline.run.create", "pipeline.run.start", "pipeline.run.pause", "pipeline.run.resume", "pipeline.run.stop", "pipeline.run.accept", "pipeline.run.choose",
  "pipeline.run.return", "pipeline.run.repeat", "pipeline.run.update", "pipeline.run.delete", "pipeline.run.delete.selected",
  // К10 (T1575).
  "pipeline.create", "pipeline.save", "pipeline.copy", "pipeline.archive",
];

describe("operation-actions", () => {
  it("таблица покрывает каталог ADR-0006 §3 целиком и без лишних", () => {
    expect(CATALOG).toHaveLength(97);
    expect(Object.keys(OPERATION_ACTIONS).sort()).toEqual([...CATALOG].sort());
  });
  it("каждое действие таблицы есть в закрытом словаре прав", () => {
    for (const [name, action] of Object.entries(OPERATION_ACTIONS)) expect(PERMISSION_ACTIONS, name).toContain(action);
  });
  it("действия операций без одноимённого действия — по решению D10 (литералы)", () => {
    const expected: Record<string, string> = {
      "campaign.resume": "task.resume", "task.transition": "task.update",
      "node.admit_local": "node.admit", "role.create": "profile.edit", "role.resources.set": "profile.edit", "role.save": "profile.edit", "role.copy": "profile.edit", "review.reject": "review.verify", "upstream.decide": "upstream.accept",
      "controller.transfer_commit": "controller.transfer", "node.quarantine_release": "node.admit",
      "mcp.grant": "grant.expand", "mcp.revoke": "mcp.bind", "project.unbind": "project.bind", "project.introduce": "project.bind", "project.scheme.compose": "campaign.create", "profile.create": "profile.edit", "profile.publish": "profile.publish",
      "profile.import": "profile.edit", "view.filter": "task.view", "view.history": "history.view", "view.search": "task.view",
      "pipeline.run.create": "campaign.create", "pipeline.run.start": "campaign.create", "pipeline.run.resume": "campaign.create", "pipeline.run.accept": "campaign.create", "pipeline.run.choose": "campaign.create",
      "pipeline.run.return": "campaign.create", "pipeline.run.repeat": "campaign.create",
      "pipeline.run.update": "campaign.create", "pipeline.run.delete": "request_stop", "pipeline.run.delete.selected": "request_stop",
      "pipeline.run.pause": "campaign.pause", "pipeline.run.stop": "request_stop",
      "pipeline.create": "profile.edit", "pipeline.save": "profile.edit", "pipeline.copy": "profile.edit", "pipeline.archive": "profile.edit",
    };
    for (const [name, action] of Object.entries(expected)) expect(OPERATION_ACTIONS[name], name).toBe(action);
  });
  it("прямые соответствия: ограничивающие и разрешающие различаются действиями", () => {
    expect(OPERATION_ACTIONS["task.pause"]).toBe("task.pause");
    expect(OPERATION_ACTIONS["task.resume"]).toBe("task.resume");
    expect(OPERATION_ACTIONS["campaign.pause"]).toBe("campaign.pause");
    expect(OPERATION_ACTIONS["campaign.finish"]).toBe("campaign.finish");
    expect(OPERATION_ACTIONS["result.report"]).toBe("result.report");
    expect(OPERATION_ACTIONS["context.request"]).toBe("context.request");
  });
  it("T557-07: полный литерал таблицы — подмена действия любой строки краснит тест", () => {
    expect(OPERATION_ACTIONS).toEqual({
      "freeze_new": "freeze_new", "launch.unfreeze": "freeze_new", "request_stop": "request_stop",
      "project.bind": "project.bind", "project.unbind": "project.bind", "project.introduce": "project.bind", "project.scheme.compose": "campaign.create",
      "task.create": "task.create", "task.update": "task.update", "task.transition": "task.update", "task.assign": "task.assign",
      "task.accept": "acceptance.record",
      "task.handoff": "task.handoff", "task.pause": "task.pause", "task.resume": "task.resume", "task.cancel": "task.cancel", "task.archive": "task.archive",
      "reconcile.resolve": "reconcile.resolve", "revoke_authority": "revoke_authority", "campaign.create": "campaign.create",
      "attempt.start": "attempt.start", "effects.release": "effects.release", "check.run": "check.run", "criteria.modify": "criteria.modify",
      "node.admit_local": "node.admit", "role.create": "profile.edit", "role.resources.set": "profile.edit", "role.save": "profile.edit", "role.copy": "profile.edit",
      "team.limits.set": "budget.raise", "launch.settings.set": "grant.expand",
      "pipeline.run.create": "campaign.create", "pipeline.run.start": "campaign.create", "pipeline.run.resume": "campaign.create", "pipeline.run.accept": "campaign.create", "pipeline.run.choose": "campaign.create",
      "pipeline.run.return": "campaign.create", "pipeline.run.repeat": "campaign.create",
      "pipeline.run.update": "campaign.create", "pipeline.run.delete": "request_stop", "pipeline.run.delete.selected": "request_stop",
      "pipeline.run.pause": "campaign.pause", "pipeline.run.stop": "request_stop",
      "pipeline.create": "profile.edit", "pipeline.save": "profile.edit", "pipeline.copy": "profile.edit", "pipeline.archive": "profile.edit",
      "task.dependency_replace": "change.decide", "task.dependency_add": "task.update",
      "task.estimate.set": "task.estimate.set", "task.estimate.get": "task.view",
      "view.filter": "task.view", "view.history": "history.view", "view.search": "task.view", "context.request": "context.request",
      "change.create": "change.create", "change.analyze": "change.create", "change.decide": "change.decide", "question.ask": "question.ask",
      "question.answer": "question.answer", "result.report": "result.report", "review.request": "review.request", "review.verify": "review.verify",
      "review.reject": "review.verify", "campaign.pause": "campaign.pause", "campaign.resume": "task.resume", "campaign.finish": "campaign.finish",
      "backup.run": "backup.run", "backup.verify": "backup.run", "export.run": "export.run",
      "profile.create": "profile.edit", "profile.clone": "profile.edit", "profile.edit": "profile.edit", "profile.validate": "profile.edit",
      "profile.publish": "profile.publish", "profile.archive": "profile.edit", "profile.export": "profile.edit", "profile.import": "profile.edit",
      "profile.trial": "profile.edit", "skill.bind": "skill.bind", "mcp.bind": "mcp.bind", "mcp.grant": "grant.expand", "mcp.revoke": "mcp.bind",
      "mcp.test": "mcp.test", "node.preflight": "node.preflight", "node.request_admission": "node.request_admission", "node.admit": "node.admit",
      "node.drain": "node.drain", "node.revoke": "node.revoke", "node.quarantine_release": "node.admit",
      "controller.transfer_plan": "controller.transfer", "controller.transfer_commit": "controller.transfer",
      "special.assassinorum.propose": "special.assassinorum.authorize", "special.assassinorum.authorize": "special.assassinorum.authorize",
      "special.assassinorum.create": "special.assassinorum.authorize", "upstream.check": "upstream.check", "upstream.decide": "upstream.accept",
    });
  });
  it("actionOf: неизвестная операция — исключение, а не действие по умолчанию", () => {
    expect(actionOf("task.create")).toBe("task.create");
    expect(() => actionOf("task.nonexistent")).toThrow(/task\.nonexistent/);
  });
});
