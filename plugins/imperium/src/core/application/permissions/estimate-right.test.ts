// P3B-07b: действие словаря `task.estimate.set` (D160, D343). Словарь, шаблоны и операция оценки через execute с настоящим
// guard. Ожидания — литералы из карточки и `agent-profiles/permissions.md` §2, §3.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agent, ANON, createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";
import { runMigrations } from "../../storage/migrate.ts";
import { MIGRATION_DEFS } from "../../storage/migrations/index.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { createEstimateOperations } from "../forecast/estimate-ops.ts";
import { authorizeWithGuard, registerCatalogOperations } from "../ops/register.ts";
import { createSnapshotLoader } from "../ops/snapshot.ts";
import { createOperationRegistry } from "../registry.ts";
import { effectiveRight, type InvariantClass, type PermissionLayer, type PermissionSubject } from "./effective.ts";
import { createPermissionGuard } from "./guard.ts";
import { checkRevisionRights, DEPARTMENT_TEMPLATES, DEPARTMENTS, seedRevisionFromTemplate, type Department } from "./templates.ts";
import { A0_ACTIONS, actionClass, actionSubjects, assuranceDenial, CLAIMED_ACTIONS, PERMISSION_ACTIONS } from "./vocab.ts";

const ACTION = "task.estimate.set" as const;
const WITHOUT: Department[] = ["hq", "administratum", "free_traders", "commissariat", "munitorum", "assassinorum"];

describe("словарь", () => {
  it("70 действий с P3B-13; кроме оценки прежние — те же и в том же порядке", () => {
    expect(PERMISSION_ACTIONS).toHaveLength(70);
    expect(PERMISSION_ACTIONS.filter((a) => a !== ACTION)).toEqual([
      "task.view", "campaign.view", "history.view", "journal.view", "node.view",
      "comment.add", "context.request", "change.create", "question.ask", "question.answer", "result.report",
      "task.create", "task.update", "task.cancel", "task.archive", "review.request", "task.assign", "task.handoff", "task.pause", "task.resume",
      "thread.send", "command.run", "workspace.write", "mcp.call", "campaign.pause", "campaign.finish", "backup.run", "export.run",
      "profile.edit", "profile.publish", "skill.bind", "mcp.bind", "mcp.test", "project.bind", "node.preflight", "node.drain", "upstream.check",
      "freeze_new", "request_stop", "attempt.start", "check.run",
      "change.decide", "requirement.modify", "criteria.modify", "review.verify", "acceptance.record",
      "special.assassinorum.authorize", "upstream.accept", "reconcile.resolve", "campaign.create", "effects.release",
      "release.publish", "node.request_admission", "node.admit", "node.revoke", "controller.transfer", "credential.connect",
      "grant.expand", "budget.raise", "revoke_authority", "secret.read",
      "owner.rotate", "owner.recovery_code.reissue", "owner.recover.cancel", "owner.recover.request", "owner.recover.apply",
      "criteria.weaken", "pause.override", "retry.unbounded",
    ]);
  });

  it("класс operate, субъекты — пользователь и агент; нет в наборах A0 и claimed", () => {
    expect(actionClass(ACTION)).toBe("operate");
    expect(actionSubjects(ACTION)).toEqual(["user", "agent"]);
    expect(A0_ACTIONS.has(ACTION)).toBe(false);
    expect(CLAIMED_ACTIONS.has(ACTION)).toBe(false);
  });

  it.each([
    ["agent", "A1attested", undefined], ["agent", "A1claimed", "claimed_closed_set"], ["agent", "A0", "assurance_too_low"],
    ["user", "A2", undefined], ["user", "A0", "assurance_too_low"],
  ] as const)("%s %s → %s", (kind, assurance, expected) => {
    expect(assuranceDenial(kind, assurance, ACTION)).toBe(expected);
  });
});

/** Снимок шаблонов после карточки: от прежних отличается только двумя добавленными действиями (D343). */
const TEMPLATES = {
  hq: {
    base: [
      "task.view", "task.create", "task.update", "task.cancel", "task.archive", "task.assign", "task.handoff", "task.pause", "task.resume",
      "change.create", "change.decide", "question.ask",
      "campaign.view", "campaign.pause", "campaign.finish", "special.assassinorum.authorize",
    ],
    denied: ["release.publish", "credential.connect", "grant.expand"],
    roleOnly: [],
    invariantClass: "ordinary",
  },
  administratum: {
    base: ["task.view", "task.create", "change.create", "context.request", "campaign.view", "history.view"],
    denied: ["workspace.write", "criteria.modify", "command.run"],
    roleOnly: [],
    invariantClass: "ordinary",
  },
  free_traders: {
    base: ["task.view", "context.request", "comment.add", "history.view", "journal.view"],
    denied: ["workspace.write", "task.assign"],
    roleOnly: [],
    invariantClass: "ordinary",
  },
  mechanicus: {
    base: ["task.view", "workspace.write", "command.run", "thread.send", "task.estimate.set", "result.report", "task.update", "review.request"],
    denied: ["acceptance.record", "criteria.modify"],
    roleOnly: ["review.verify"],
    invariantClass: "ordinary",
  },
  inquisition: {
    base: ["task.view", "history.view", "journal.view", "review.verify", "acceptance.record", "task.estimate.set"],
    denied: ["workspace.write", "change.decide"],
    roleOnly: [],
    invariantClass: "ordinary",
  },
  commissariat: {
    base: ["task.view", "question.ask", "context.request", "comment.add", "change.create"],
    denied: ["criteria.modify", "criteria.weaken", "budget.raise", "pause.override", "retry.unbounded"],
    roleOnly: [],
    invariantClass: "supervision",
  },
  munitorum: {
    base: ["node.view", "campaign.view", "export.run", "backup.run"],
    denied: ["budget.raise", "release.publish"],
    roleOnly: [],
    invariantClass: "ordinary",
  },
  assassinorum: {
    base: [
      "task.view", "campaign.view", "history.view", "comment.add", "context.request", "change.create", "question.ask", "result.report",
      "workspace.write", "command.run",
    ],
    denied: ["secret.read", "criteria.modify", "criteria.weaken", "task.assign", "budget.raise", "pause.override", "retry.unbounded"],
    roleOnly: ["task.update", "review.request"],
    invariantClass: "assassinorum",
  },
};

describe("шаблоны (D343)", () => {
  it("все восемь равны литералу", () => {
    expect(DEPARTMENT_TEMPLATES).toEqual(TEMPLATES);
  });

  it("действие в базовом наборе ровно у двух ведомств", () => {
    expect(DEPARTMENTS.filter((d) => DEPARTMENT_TEMPLATES[d].base.includes(ACTION))).toEqual(["mechanicus", "inquisition"]);
    expect(DEPARTMENTS.filter((d) => DEPARTMENT_TEMPLATES[d].denied.includes(ACTION))).toEqual([]);
  });

  it("ни один шаблон не содержит маски; набор hq — шестнадцать действий", () => {
    for (const d of DEPARTMENTS) {
      for (const a of [...DEPARTMENT_TEMPLATES[d].base, ...DEPARTMENT_TEMPLATES[d].denied]) expect(a, d).not.toContain("*");
    }
    expect(DEPARTMENT_TEMPLATES.hq.base).toHaveLength(16);
    // P3B-13: отмена и архивация — только у Штаба; ответа на вопрос нет ни у кого. P3B-12: сдача на проверку — только у механика.
    for (const action of ["task.cancel", "task.archive"] as const) expect(DEPARTMENTS.filter((d) => DEPARTMENT_TEMPLATES[d].base.includes(action))).toEqual(["hq"]);
    expect(DEPARTMENTS.filter((d) => DEPARTMENT_TEMPLATES[d].base.includes("review.request"))).toEqual(["mechanicus"]);
    expect(DEPARTMENTS.filter((d) => DEPARTMENT_TEMPLATES[d].base.includes("question.answer"))).toEqual([]);
    expect(seedRevisionFromTemplate("hq").allow).not.toContainEqual({ action: ACTION });
  });

  // Маску слои не толкуют: запись `task.*` действия не выдаёт.
  it("запись с маской task.* не выдаёт действие", () => {
    const open: PermissionLayer = { allow: "all" };
    const subject: PermissionSubject = { kind: "agent", id: "a", assurance: "A1attested", invariantClass: "ordinary", profileId: "p", attemptId: "t" };
    const role = { allow: [{ action: "task.*" }] } as unknown as PermissionLayer;
    expect(effectiveRight(subject, ACTION, {}, 1, { organization: open, project: open, role, task: open, platform: open }))
      .toEqual({ allowed: false, code: "not_granted", layer: "role" });
  });

  it.each(WITHOUT)("%s: новая ревизия с действием требует grant.expand", (department) => {
    const previous = seedRevisionFromTemplate(department);
    const next = { allow: [...(previous.allow as { action: typeof ACTION }[]), { action: ACTION }], deny: previous.deny };
    expect(checkRevisionRights(previous, next, { isApproved: () => true })).toEqual({ ok: false, code: "grant_expand_required", actions: [ACTION] });
    expect(checkRevisionRights(previous, next, { id: "d-1", isApproved: (id) => id === "d-1" })).toEqual({ ok: true });
  });
});

describe("оценка через execute", () => {
  let kit: Kit;
  let role: PermissionLayer;
  let invariant: InvariantClass;
  let ids: number;

  const DEV = { ...agent("dev"), thread_ref: { nodeId: "node-1", localId: "th-dev" }, attempt_id: "a" };
  const BODY = { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false };

  beforeEach(() => {
    kit = createOpsKit();
    const defs = MIGRATION_DEFS;
    expect(runMigrations({ holdBreaking: false, port: kit.st.port, host: kit.st.host, defs, now: () => 0 }).ok).toBe(true);
    kit.seedCampaign("c1");
    kit.seedTask("x");
    assignment("active");
    kit.st.port.run(
      "INSERT INTO execution_attempt (id, task_id, assignment_id, attempt_no, node_id, thread_node_id, thread_id, fence_epoch, fence_attempt, execution_state, created_at, updated_at, created_by) VALUES ('a', 'x', 'as-x', 1, 'node-2', 'node-1', 'th-dev', 4, 1, 'running', 1, 1, 'seed')",
    );
    kit.st.port.run("UPDATE task SET current_attempt_id = 'a' WHERE id = 'x'");
    ids = 0;
    invariant = "ordinary";
  });
  afterEach(() => kit.close());

  /** Ревизия профиля из шаблона вместе с классом инварианта этого шаблона. */
  function fromTemplate(department: Department) {
    role = seedRevisionFromTemplate(department);
    invariant = DEPARTMENT_TEMPLATES[department].invariantClass;
  }

  function assignment(state: string) {
    kit.st.port.run(
      "INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, epoch, created_at, updated_at, created_by) VALUES ('as-x', 'x', 'rev-1', 'node-2', '{}', ?, 4, 1, 1, 'seed')",
      [state],
    );
    kit.st.port.run("UPDATE task SET current_assignment_id = 'as-x' WHERE id = 'x'");
  }

  function set(actor: unknown = DEV) {
    const open: PermissionLayer = OPEN_LAYERS.role;
    const guard = createPermissionGuard({
      loadSnapshot: createSnapshotLoader({ profileLayers: ({ actor: who }) => ({
        layers: { ...OPEN_LAYERS, role: who.kind === "agent" ? role : open }, invariantClass: invariant,
      }) }),
      ownerConfigured: () => true, ownerProofEnabled: true,
    }).forExecute;
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registerCatalogOperations(registry, createEstimateOperations({
      originNodeId: "node-1", authorize: authorizeWithGuard(guard),
      executorBinding: () => ({ assignment_id: "as-x", assignment_rev: 1, epoch: 4, task_rev: 1, plan_rev: 0, fence: { epoch: 4, attempt: 1 } }),
    }));
    const newId = () => "01930000-0000-7000-8006-" + String(++ids).padStart(12, "0");
    const app = kit.application({ uow: createUnitOfWork(kit.st.port, () => null), registry, guard, originNodeId: "node-1", now: () => 10, newId, reportPersistFailure: () => undefined });
    return app.execute({ command_id: newId(), name: "task.estimate.set", scope: { task: "x" }, expected_rev: 0, payload: BODY, issued_at: 1, correlation_id: "r" }, actor as never);
  }

  const written = () => [kit.row("SELECT count(*) n FROM task_estimate")!.n, kit.rows("SELECT action FROM event").length];
  const only = (...actions: string[]) => ({ allow: actions.map((action) => ({ action })) }) as PermissionLayer;

  it("действия в профиле достаточно: task.update не нужен", () => {
    role = only(ACTION);
    expect(set()).toMatchObject({ status: "ok", new_rev: 1 });
    expect(kit.rows("SELECT given_by_kind, attempt_id FROM task_estimate")).toEqual([{ given_by_kind: "executor", attempt_id: "a" }]);
  });

  it("task.update без task.estimate.set права не даёт", () => {
    role = only("task.update", "task.view");
    expect(set().error).toMatchObject({ code: "permission_denied", params: { reason: "not_granted" } });
    expect(written()).toEqual([0, 0]);
  });

  it.each(["mechanicus", "inquisition"] as const)("исполнитель с ревизией из шаблона %s — принято", (department) => {
    fromTemplate(department);
    expect(set().status).toBe("ok");
  });

  it.each(WITHOUT)("исполнитель с ревизией из шаблона %s — отказ, 0 оценок и 0 событий", (department) => {
    fromTemplate(department);
    expect(set().error).toMatchObject({ code: "permission_denied", params: { reason: "not_granted" } });
    expect(written()).toEqual([0, 0]);
  });

  // D343: остальным ведомствам действие выдаёт владелец в профиле. Инварианты класса (`supervision` у комиссариата,
  // `assassinorum`) этому не препятствуют.
  it.each(WITHOUT)("владелец выдал действие профилю %s — тот же исполнитель принят", (department) => {
    fromTemplate(department);
    role = { allow: [...(role.allow as { action: typeof ACTION }[]), { action: ACTION }], deny: role.deny };
    expect(set()).toMatchObject({ status: "ok", new_rev: 1 });
    expect(kit.rows("SELECT given_by_kind FROM task_estimate")).toEqual([{ given_by_kind: "executor" }]);
  });

  it("после новой ревизии с действием тот же исполнитель принят", () => {
    const previous = seedRevisionFromTemplate("hq");
    role = previous;
    expect(set().error?.code).toBe("permission_denied");
    role = { allow: [...(previous.allow as { action: typeof ACTION }[]), { action: ACTION }], deny: previous.deny };
    expect(set().status).toBe("ok");
  });

  it.each([
    ["A1 claimed", { ...DEV, assurance: "A1claimed" }, "claimed_closed_set"],
    // Агента на чужом канале транспорт не выдаёт: через CLI из треда исполнителя идёт пользователь без уровня.
    ["CLI", { ...ANON, thread_ref: DEV.thread_ref }, "assurance_too_low"],
    // Агент без основания — тред без попытки.
    ["агент без попытки", { ...DEV, assurance: "A0", attempt_id: undefined, thread_ref: { nodeId: "node-1", localId: "th-free" } }, "assurance_too_low"],
    ["пользователь A0 в CLI", ANON, "assurance_too_low"],
  ])("%s с действием в профиле — отказ", (_name, actor, reason) => {
    role = only(ACTION);
    expect(set(actor).error).toMatchObject({ code: "permission_denied", params: { reason } });
    expect(written()).toEqual([0, 0]);
  });

  it("действие без собственного текущего назначения оценку не открывает", () => {
    role = only(ACTION);
    kit.st.port.run("UPDATE assignment SET state = 'withdrawn'");
    expect(set().error).toMatchObject({ code: "permission_denied", params: { reason: "assurance_too_low" } });
    expect(written()).toEqual([0, 0]);
  });

  it("владелец A2 с OwnerProof проходит", () => {
    role = only();
    expect(set(OWNER).status).toBe("ok");
    expect(kit.rows("SELECT given_by_kind FROM task_estimate")).toEqual([{ given_by_kind: "owner" }]);
  });
});
