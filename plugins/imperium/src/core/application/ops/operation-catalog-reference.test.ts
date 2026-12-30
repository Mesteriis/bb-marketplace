// P3B-13 (8): независимый эталон состава «операция — действие». Таблица набрана по каталогу ADR-0006 §3 и карточке; рабочая
// таблица для ожиданий не импортируется: ошибочная привязка отмены к правке не должна пройти вместе с ней.
import { afterEach, describe, expect, it } from "vitest";
import { agent, createOpsKit, OPEN_LAYERS, type Kit } from "../../../../tests/support/ops-kit.ts";
import type { CommandScope } from "../envelope.ts";
import type { RightEntry } from "../permissions/effective.ts";
import { actionSubjects } from "../permissions/vocab.ts";
import { PROTECTED_OPERATIONS } from "../registry.ts";
import { OPERATION_ACTIONS } from "./operation-actions.ts";

/** Действие → операции. */
const REFERENCE: Readonly<Record<string, string>> = {
  "freeze_new": "freeze_new launch.unfreeze", "request_stop": "request_stop pipeline.run.stop pipeline.run.delete pipeline.run.delete.selected",
  "task.create": "task.create", "task.update": "task.update task.transition task.dependency_add", "acceptance.record": "task.accept", "task.cancel": "task.cancel", "task.archive": "task.archive",
  "review.request": "review.request", "task.assign": "task.assign", "task.handoff": "task.handoff", "task.pause": "task.pause",
  "task.resume": "task.resume campaign.resume", "change.decide": "task.dependency_replace change.decide",
  "task.estimate.set": "task.estimate.set", "task.view": "task.estimate.get view.filter view.search", "history.view": "view.history",
  "context.request": "context.request", "change.create": "change.create change.analyze", "question.ask": "question.ask",
  "question.answer": "question.answer", "result.report": "result.report", "review.verify": "review.verify review.reject",
  "campaign.pause": "campaign.pause pipeline.run.pause", "campaign.finish": "campaign.finish",
  "campaign.create": "campaign.create project.scheme.compose pipeline.run.create pipeline.run.start pipeline.run.resume pipeline.run.accept pipeline.run.choose pipeline.run.return pipeline.run.repeat pipeline.run.update",
  "backup.run": "backup.run backup.verify", "export.run": "export.run",
  "profile.edit": "profile.create profile.clone profile.edit profile.validate profile.archive profile.export profile.import profile.trial role.create role.resources.set role.save role.copy pipeline.create pipeline.save pipeline.copy pipeline.archive",
  "profile.publish": "profile.publish", "project.bind": "project.bind project.unbind project.introduce", "skill.bind": "skill.bind",
  "mcp.bind": "mcp.bind mcp.revoke", "mcp.test": "mcp.test", "grant.expand": "mcp.grant launch.settings.set", "budget.raise": "team.limits.set",
  "node.preflight": "node.preflight", "node.request_admission": "node.request_admission",
  "node.admit": "node.admit node.quarantine_release node.admit_local", "node.drain": "node.drain", "node.revoke": "node.revoke",
  "controller.transfer": "controller.transfer_plan controller.transfer_commit",
  "special.assassinorum.authorize": "special.assassinorum.propose special.assassinorum.authorize special.assassinorum.create",
  "upstream.check": "upstream.check", "upstream.accept": "upstream.decide",
  "reconcile.resolve": "reconcile.resolve", "revoke_authority": "revoke_authority", "attempt.start": "attempt.start",
  "effects.release": "effects.release", "check.run": "check.run", "criteria.modify": "criteria.modify",
};

const TABLE = Object.fromEntries(Object.entries(REFERENCE).flatMap(([action, names]) => names.split(" ").map((name) => [name, action])));

describe("эталон состава «операция — действие»", () => {
  it("равен рабочей таблице: 96 имён", () => {
    expect(Object.keys(TABLE)).toHaveLength(97);
    expect(OPERATION_ACTIONS).toStrictEqual(TABLE);
  });

  it("действия операций владельца агенту, автоматизации и узлу не выдаются", () => {
    const owners = [
      "campaign.create", "attempt.start", "effects.release", "criteria.modify", "reconcile.resolve", "revoke_authority",
      "node.admit_local", "role.create", "role.resources.set", "role.save", "role.copy",
    ];
    for (const name of owners) expect([name, actionSubjects(OPERATION_ACTIONS[name]!)]).toEqual([name, ["user"]]);
    // К4: команды проверки запускает и конвейер.
    expect(actionSubjects(OPERATION_ACTIONS["check.run"]!)).toEqual(["user", "automation"]);
  });

  it("защищённые операции — переход и публикация; правка под task.update, сдача требует ещё review.request", () => {
    expect(Object.keys(PROTECTED_OPERATIONS)).toEqual(["task.transition", "profile.publish"]);
    const publication = PROTECTED_OPERATIONS["profile.publish"]!;
    expect(publication.action).toBe("profile.publish");
    const body = { profile_id: "pf1", revision_id: "rv1" };
    for (const [sent, requires] of [[body, []], [{ ...body, grant: { content_hash: "h", widened: [] } }, ["grant.expand"]]] as const) {
      expect(publication.requires(publication.fact(publication.payload.parse(sent)))).toEqual(requires);
    }
    const declaration = PROTECTED_OPERATIONS["task.transition"]!;
    expect(declaration.action).toBe("task.update");
    for (const to of ["inbox", "analysis", "ready", "work", "review", "accepted", "cancelled", "archived"]) {
      const fact = declaration.fact(declaration.payload.parse({ to }));
      expect([to, fact, declaration.requires(fact)]).toEqual([to, to, to === "review" ? ["review.request"] : []]);
    }
    expect(Object.isFrozen(PROTECTED_OPERATIONS)).toBe(true);
    expect(Object.isFrozen(declaration)).toBe(true);
  });
});

describe("эталон поведения: право по факту и свои действия", () => {
  let k: Kit;
  afterEach(() => k.close());

  const AREA: CommandScope = { project: "p1", campaign: "c1", task: "t1" };

  /** Агент своей попытки задачи t1; слой роли выдаёт только названные записи. */
  function setup(...allow: RightEntry[]): void {
    k = createOpsKit({ profile: () => ({ layers: { ...OPEN_LAYERS, role: { allow } }, invariantClass: "ordinary", profileId: "p" }) });
    k.seedCampaign("c1");
    k.seedTask("t1", { phase: "work" });
    k.seedAttempt("t1", "att-d", "running");
  }
  const run = (name: string, payload: unknown, scope: CommandScope = AREA) => k.execute(name, { scope, payload, actor: agent("d") });
  const refusedByRole = { status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted", layer: "role" } } };

  it.each([["task.cancel", {}], ["task.archive", {}], ["task.transition", { to: "review" }]] as const)(
    "%s не открывается правом task.update", (name, payload) => {
      setup({ action: "task.update" });
      expect(run(name, payload)).toMatchObject(refusedByRole);
      expect(k.row("SELECT phase, rev FROM task WHERE id = 't1'")).toEqual({ phase: "work", rev: 1 });
      expect(k.row("SELECT (SELECT COUNT(*) FROM event) AS events, (SELECT COUNT(*) FROM outbox) AS intents")).toEqual({ events: 0, intents: 0 });
    });

  it("сдача проходит с двумя правами; право по факту проверяется на доказанной цели, а не на области команды", () => {
    setup({ action: "task.update" }, { action: "review.request", scope: AREA });
    expect(run("task.transition", { to: "review" }, { task: "t1" }).status).toBe("ok");
    expect(k.row("SELECT phase FROM task WHERE id = 't1'")).toEqual({ phase: "review" });
  });

  it("одного review.request для сдачи мало: отказывает первичное действие", () => {
    setup({ action: "review.request" });
    expect(run("task.transition", { to: "review" })).toMatchObject(refusedByRole);
  });
});
