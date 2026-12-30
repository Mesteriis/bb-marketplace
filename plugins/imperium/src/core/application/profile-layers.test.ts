// P6A-12: слои прав субъекта по основанию границы. Ожидаемые значения — литералы карточки, не выведены из кода порта.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agent, ANON, createOpsKit, OWNER, type Kit } from "../../../tests/support/ops-kit.ts";
import { createLayersKit, layersPort, publishedRevision, seat, seedProfile, seedRevision, type RevisionRow } from "../../../tests/support/profile-kit.ts";
import type { CommandActor, CommandScope } from "./envelope.ts";
import type { GuardRequest } from "./execute.ts";
import { createResumeFacts } from "./ops/recompute.ts";
import { createSnapshotLoader, type ProfileLayers, type SnapshotDeps } from "./ops/snapshot.ts";
import { evaluateLayers } from "./permissions/effective.ts";
import { createPermissionGuard } from "./permissions/guard.ts";
import { DEPARTMENT_TEMPLATES } from "./permissions/templates.ts";
import { actionSubjects, PERMISSION_ACTIONS, type PermissionAction } from "./permissions/vocab.ts";
import { createProfileLayers } from "./profile-layers.ts";

let k: Kit;
afterEach(() => k?.close());

const FULL = { project: "p1", campaign: "c1" } as const;
const T1 = { ...FULL, task: "t1" };
const T2 = { ...FULL, task: "t2" };
const denial = (layer: string, reason = "not_granted") => ({ status: "rejected", error: { code: "permission_denied", params: { reason, layer } } });
const events = () => k.row<{ n: number }>("SELECT count(*) AS n FROM event")!.n;
const task = (id: string) => k.row("SELECT title, rev, phase FROM task WHERE id = ?", [id]);
const update = (actor: CommandActor, scope: CommandScope, title = "Новый") => k.execute("task.update", { actor, scope, payload: { title } });
const view = (actor: CommandActor, scope: CommandScope) => k.execute("view.filter", { actor, scope, payload: {} });

/** Выдача порта для субъекта с попыткой — без проверки права: «на слоях». */
function portLayers(actor: string, command: Partial<Pick<GuardRequest, "action" | "name" | "scope">> = {}): ProfileLayers {
  const attempt = k.row<{ id: string; task_id: string; profile_revision_id: string }>(
    "SELECT a.id, a.task_id, s.profile_revision_id FROM execution_attempt a JOIN assignment s ON s.id = a.assignment_id WHERE a.id = ?", [`att-${actor}`],
  )!;
  const request = {
    action: "task.view", name: "view.filter", actor: { kind: "agent", id: actor, via: "tool", assurance: "A1attested" }, scope: {}, now: 10_000,
    ...command, reader: k.st.port, attemptId: attempt.id,
    facts: { commandId: "c", requestHash: "h", assurance: "A1attested", ownerProof: undefined, basis: { type: "attempt", id: attempt.id, taskId: attempt.task_id, profileRevisionId: attempt.profile_revision_id } },
  } satisfies GuardRequest;
  return layersPort()(request)!;
}
const on = (profile: ProfileLayers, action: PermissionAction, scope: CommandScope) => {
  const decision = evaluateLayers(profile.layers, action, scope, 10_000);
  return decision.allowed ? "ok" : `${decision.code}:${decision.layer}`;
};

describe("источник — основание", () => {
  it("проба QA T1258: чужая задача отклонена слоем задачи, с областью из одной задачи — слоем проекта; своя правится", () => {
    k = createLayersKit();
    const actor = seat(k, "exec", { task: "t1", actions: ["task.update"] });
    const before = { row: task("t2"), events: events() };
    expect(update(actor, T2)).toMatchObject(denial("task"));
    expect(update(actor, { task: "t2" })).toMatchObject(denial("project"));
    expect({ row: task("t2"), events: events() }).toEqual(before);
    expect(update(actor, { task: "t1" }).status).toBe("ok");
    expect(update(actor, T1, "Ещё").status).toBe("ok");
  });

  it("тред без попытки: чтение — отказ слоя роли, правка — по уровню раньше слоёв", () => {
    k = createLayersKit();
    const actor: CommandActor = { kind: "agent", id: "lone", via: "tool", assurance: "A0", thread_ref: { nodeId: "node-1", localId: "th-lone" } };
    expect(view(actor, FULL)).toMatchObject(denial("role"));
    expect(update(actor, T1)).toMatchObject({ error: { params: { reason: "assurance_too_low" } } });
  });

  it("две активные попытки треда: basis_conflict, порт не вызван", () => {
    const calls = vi.fn(() => undefined);
    k = createLayersKit({ layers: calls });
    const actor = seat(k, "exec", { task: "t1", actions: ["task.update"] });
    seat(k, "other", { task: "t2", actions: ["task.update"] });
    k.subjects.bindThread("att-other", "th-exec");
    for (const result of [view(actor, FULL), update(actor, T1)]) {
      expect(result).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "basis_conflict" } } });
    }
    expect(calls).toHaveBeenCalledTimes(0);
  });

  const UNUSABLE: readonly (readonly [string, RevisionRow | "absent" | "noProfile" | "tampered"])[] = [
    ["строки ревизии нет", "absent"], ["черновик", { state: "draft" }], ["проверенная", { state: "validated" }], ["архивная", { state: "archived" }],
    ["тело не сходится с хэшем", "tampered"], ["столбец профиля иной", { profileColumn: "prof-other" }], ["строки профиля нет", "noProfile"],
  ];
  const revisionCase = (row: RevisionRow | "absent" | "noProfile" | "tampered" | "ok") => {
    k = createLayersKit();
    seedProfile(k.st.port, "prof-other");
    const revision = publishedRevision("rev-x", "prof-x", ["task.update", "task.view"]);
    if (row !== "noProfile") seedProfile(k.st.port, "prof-x");
    // Тело проходит схему, а с хэшем столбца не сходится: в нём другое действие.
    const tampered = { body: JSON.stringify({ ...revision, authority: { ...revision.authority, permissions: [{ action: "task.update" }] } }) };
    if (row !== "absent") seedRevision(k.st.port, revision, row === "tampered" ? tampered : typeof row === "string" ? {} : row);
    k.st.port.run("INSERT INTO assignment (id, task_id, profile_revision_id, assignee_node_id, authority_json, state, created_at, updated_at, created_by) VALUES ('as-x', 't1', 'rev-x', 'node-2', '{}', 'active', 1, 1, 'seed')");
    k.seedAttempt("t1", "att-x", "running", { assignment: "as-x" });
    const actor: CommandActor = { kind: "agent", id: "x", via: "tool", assurance: "A1attested", attempt_id: "att-x", thread_ref: { nodeId: "node-1", localId: "th-x" }, env_mode: "P" };
    return { update: update(actor, T1), view: view(actor, FULL) };
  };

  it.each(UNUSABLE)("ревизия назначения: %s — ни правки, ни чтения", (_name, row) => {
    expect(revisionCase(row)).toMatchObject({ update: denial("role"), view: denial("role") });
  });

  it("контроль: та же строка, целая и опубликованная, даёт права", () => {
    expect(revisionCase("ok")).toMatchObject({ update: { status: "ok" }, view: { status: "ok" } });
  });

  it("функция проверенного чтения не подана — прав нет", () => {
    k = createLayersKit({ layers: createProfileLayers({}) });
    const actor = seat(k, "exec", { task: "t1", actions: ["task.update"] });
    expect(update(actor, T1)).toMatchObject(denial("role"));
    expect(view(actor, FULL)).toMatchObject(denial("role"));
  });

  it("архивация ревизии отнимает права со следующей команды", () => {
    k = createLayersKit();
    const actor = seat(k, "exec", { task: "t1", actions: ["task.update"] });
    expect(update(actor, T1).status).toBe("ok");
    k.st.port.run("UPDATE agent_profile_revision SET state = 'archived' WHERE id = 'rev-exec'");
    const before = { row: task("t1"), events: events() };
    expect(update(actor, T1, "Третий")).toMatchObject(denial("role"));
    expect({ row: task("t1"), events: events() }).toEqual(before);
  });

  it("ревизия берётся только из назначения попытки: названная в теле команды права не даёт", () => {
    k = createLayersKit();
    const actor = seat(k, "exec", { task: "t1", actions: ["task.assign"] });
    seedProfile(k.st.port, "prof-r2");
    seedRevision(k.st.port, publishedRevision("r2", "prof-r2", ["task.create"]));
    expect(k.execute("task.assign", { actor, scope: T2, payload: { profile_revision_id: "r2", assignee_node_id: "node-2" } }).status).toBe("ok");
    expect(k.row("SELECT profile_revision_id FROM assignment WHERE task_id = 't2'")).toEqual({ profile_revision_id: "r2" });
    expect(k.execute("task.create", { actor, scope: FULL, payload: { title: "Нет" } })).toMatchObject(denial("role"));
  });

  it("порт даёт одному субъекту равные слои при разных действиях и областях и ничего не пишет", () => {
    k = createLayersKit();
    seat(k, "exec", { task: "t1", actions: ["task.update"] });
    const before = k.row("SELECT total_changes() AS n");
    expect(portLayers("exec", { action: "task.create", name: "task.create", scope: { project: "p1", campaign: "c1" } }))
      .toEqual(portLayers("exec", { action: "task.update", name: "task.update", scope: { task: "t2" } }));
    expect(k.row("SELECT total_changes() AS n")).toEqual(before);
  });
});

describe("слои роли, проекта и класс", () => {
  it("роль — только действия словаря, без области; действие вне словаря не выдаётся", () => {
    k = createLayersKit();
    seat(k, "exec", { task: "t1", actions: ["task.update"] });
    const port = createProfileLayers({ readAuthority: () => ({ profileId: "p", kind: "specialist", actions: ["task.update", "root", "task.peek"] }) });
    const request = {
      action: "task.view", name: "view.filter", actor: { kind: "agent", id: "exec", via: "tool", assurance: "A1attested" }, scope: {}, now: 1,
      reader: k.st.port, attemptId: "att-exec",
      facts: { commandId: "c", requestHash: "h", assurance: "A1attested", ownerProof: undefined, basis: { type: "attempt", id: "att-exec", taskId: "t1", profileRevisionId: "rev-exec" } },
    } satisfies GuardRequest;
    expect(port(request)!.layers.role).toEqual({ allow: [{ action: "task.update" }] });
  });

  it.each([
    ["commissar", "supervision"], ["assassin_specialist", "assassinorum"], ["specialist", "ordinary"], ["coordinator", "ordinary"], ["reviewer", "ordinary"],
  ])("вид профиля %s — класс %s; профиль субъекта — из ревизии", (kind, invariantClass) => {
    k = createLayersKit();
    seat(k, "exec", { task: "t1", actions: ["task.view"], kind });
    expect(portLayers("exec")).toMatchObject({ invariantClass, profileId: "prof-exec" });
  });

  it("проект по всем действиям словаря: действие вне профиля отклоняет роль, а не проект; организация и платформа открыты", () => {
    k = createLayersKit();
    seat(k, "exec", { task: "t1", actions: ["task.view"] });
    const profile = portLayers("exec");
    expect(on(profile, "task.create", FULL)).toBe("not_granted:role");
    expect(profile.layers.organization).toEqual({ allow: "all" });
    expect(profile.layers.platform).toEqual({ allow: "all" });
  });

  it("слои заморожены", () => {
    k = createLayersKit();
    seat(k, "exec", { task: "t1", actions: ["task.view"] });
    const { layers } = portLayers("exec");
    expect([layers, layers.task, layers.task.allow, layers.role, layers.project.allow].every((value) => Object.isFrozen(value))).toBe(true);
  });

  it("другая кампания своего проекта — отказ, слой проекта", () => {
    k = createLayersKit();
    k.seedCampaign("c3");
    k.seedTask("t7", { campaign_id: "c3" });
    const actor = seat(k, "exec", { task: "t1", actions: ["task.view", "task.pause"] });
    expect(view(actor, { project: "p1", campaign: "c3" })).toMatchObject(denial("project"));
    expect(k.execute("task.pause", { actor, scope: { project: "p1", campaign: "c3", task: "t7" }, payload: {} })).toMatchObject(denial("project"));
    expect(k.row("SELECT availability FROM task WHERE id = 't7'")).toEqual({ availability: "runnable" });
  });

  it("область команды: проект и кампания или своя задача; без проекта и чужой проект — слой проекта", () => {
    k = createLayersKit();
    k.seedCampaign("shared", { project_id: null });
    k.seedTask("mine", { campaign_id: "shared" });
    k.seedTask("theirs", { campaign_id: "shared", project_id: "p2" });
    const actor = seat(k, "exec", { task: "mine", actions: ["task.view", "task.update"] });
    expect(view(actor, { project: "p1", campaign: "shared" }).status).toBe("ok");
    expect(view(actor, { task: "mine" }).status).toBe("ok");
    expect(view(actor, { campaign: "shared" })).toMatchObject(denial("project"));
    expect(view(actor, { project: "p2" })).toMatchObject(denial("project"));
    expect(update(actor, { project: "p2", campaign: "shared", task: "theirs" })).toMatchObject(denial("project"));
  });
});

/** Строки таблицы карточки: своя задача, без области, задачи поручения, записи нет. Переписаны из карточки. */
const TABLE: Readonly<Record<string, "own" | "any" | "review" | "none">> = {
  "task.update": "own", "review.request": "own", "result.report": "own", "task.estimate.set": "own", "task.handoff": "own", "question.ask": "own",
  "thread.send": "own", "command.run": "own", "workspace.write": "own", "mcp.call": "own",
  "task.cancel": "none", "task.archive": "none",
  "task.view": "any", "campaign.view": "any", "history.view": "any", "journal.view": "any", "node.view": "any", "comment.add": "any",
  "context.request": "any", "change.create": "any",
  "task.pause": "any", "campaign.pause": "any", "freeze_new": "any", "request_stop": "any",
  "review.verify": "review", "acceptance.record": "review",
  "task.create": "any", "task.assign": "any", "task.resume": "any",
  "campaign.finish": "any",
  "change.decide": "any", "requirement.modify": "any", "special.assassinorum.authorize": "any",
  "backup.run": "any", "export.run": "any",
  "question.answer": "any",
};
const AGENT_ACTIONS = PERMISSION_ACTIONS.filter((action) => actionSubjects(action).includes("agent"));

describe("таблица слоя задачи", () => {
  it("полнота: у каждого действия, выдаваемого агентам, есть строка", () => {
    expect(AGENT_ACTIONS.filter((action) => !Object.hasOwn(TABLE, action))).toEqual([]);
    expect(Object.keys(TABLE).filter((action) => !AGENT_ACTIONS.includes(action as PermissionAction))).toEqual([]);
  });

  const holder = () => {
    k = createLayersKit();
    k.seedTask("t0");
    seat(k, "all", { task: "t1", actions: [...AGENT_ACTIONS] });
    return portLayers("all");
  };

  it.each(AGENT_ACTIONS)("%s: своя и чужая задача того же проекта", (action) => {
    const profile = holder();
    const [own, foreign] = {
      own: ["ok", "not_granted:task"], any: ["ok", "ok"], review: ["not_granted:task", "not_granted:task"], none: ["not_granted:task", "not_granted:task"],
    }[TABLE[action]!];
    expect([on(profile, action, T1), on(profile, action, T2)]).toEqual([own, foreign]);
  });

  it.each(AGENT_ACTIONS)("%s: чужой проект — слой проекта, кроме установки", (action) => {
    const other = { project: "p2", campaign: "c2" };
    const installation = action === "backup.run" || action === "export.run";
    expect(on(holder(), action, other)).toBe(installation ? "ok" : "not_granted:project");
  });

  it("установка: пустая область проходит; без действия в ревизии — слой роли", () => {
    expect(on(holder(), "backup.run", {})).toBe("ok");
    k.close();
    k = createLayersKit();
    seat(k, "mech", { task: "t1", actions: ["task.view"] });
    expect(on(portLayers("mech"), "backup.run", {})).toBe("not_granted:role");
  });

  it("действия, которых агенту не дано таблицей, слой задачи не разрешает ни в одной области", () => {
    const profile = holder();
    expect(profile.layers.task.allow).not.toBe("all");
    for (const action of PERMISSION_ACTIONS.filter((a) => !AGENT_ACTIONS.includes(a))) {
      expect([action, evaluateLayers({ ...profile.layers, role: { allow: "all" }, project: { allow: "all" } }, action, T1, 1)]).toEqual([action, { allowed: false, code: "not_granted", layer: "task" }]);
    }
  });

  it("отмена и архивация своей задачи исполнителем с действием в профиле — слой задачи, фаза прежняя", () => {
    k = createLayersKit();
    const actor = seat(k, "exec", { task: "t1", actions: ["task.cancel", "task.archive"] });
    for (const name of ["task.cancel", "task.archive"]) {
      expect(k.execute(name, { actor, scope: { task: "t1" }, payload: {} })).toMatchObject(denial("task"));
    }
    expect(task("t1")).toMatchObject({ phase: "ready" });
  });

  it("пауза: чужая задача своего проекта — принята, задача чужого проекта — слой проекта", () => {
    k = createLayersKit();
    k.seedCampaign("c2", { project_id: "p2" });
    k.seedTask("u1", { campaign_id: "c2", project_id: "p2" });
    const actor = seat(k, "exec", { task: "t1", actions: ["task.pause", "task.create"] });
    expect(k.execute("task.pause", { actor, scope: T2, payload: {} }).status).toBe("ok");
    expect(k.execute("task.pause", { actor, scope: { project: "p2", campaign: "c2", task: "u1" }, payload: {} })).toMatchObject(denial("project"));
    expect(k.row("SELECT availability FROM task WHERE id = 'u1'")).toEqual({ availability: "runnable" });
    expect(k.execute("task.create", { actor, scope: FULL, payload: { title: "Да" } }).status).toBe("ok");
    expect(k.execute("task.create", { actor, scope: { project: "p2", campaign: "c2" }, payload: { title: "Нет" } })).toMatchObject(denial("project"));
  });

  it("действие, добавленное в словарь без строки таблицы, слой задачи отклоняет и при действии в роли", async () => {
    vi.resetModules();
    vi.doMock("./permissions/vocab.ts", async (actual) => {
      const real = await actual<typeof import("./permissions/vocab.ts")>();
      return { ...real, PERMISSION_ACTIONS: [...real.PERMISSION_ACTIONS, "task.peek"], isPermissionAction: (name: unknown) => name === "task.peek" || real.isPermissionAction(name) };
    });
    try {
      const { createProfileLayers: fresh } = await import("./profile-layers.ts");
      const { evaluateLayers: evaluate } = await import("./permissions/effective.ts");
      k = createLayersKit();
      seat(k, "exec", { task: "t1", actions: ["task.view"] });
      const port = fresh({ readAuthority: () => ({ profileId: "p", kind: "specialist", actions: ["task.peek"] }) });
      const { layers } = port({
        action: "task.view", name: "view.filter", actor: { kind: "agent", id: "exec", via: "tool", assurance: "A1attested" }, scope: {}, now: 1,
        reader: k.st.port, attemptId: "att-exec",
        facts: { commandId: "c", requestHash: "h", assurance: "A1attested", ownerProof: undefined, basis: { type: "attempt", id: "att-exec", taskId: "t1", profileRevisionId: "rev-exec" } },
      })!;
      expect(evaluate(layers, "task.peek" as PermissionAction, T1, 1)).toEqual({ allowed: false, code: "not_granted", layer: "task" });
    } finally {
      vi.doUnmock("./permissions/vocab.ts");
      vi.resetModules();
    }
  });
});

describe("подзадача (решение B)", () => {
  const child = (deny = false) => {
    const base = layersPort();
    const layers: SnapshotDeps["profileLayers"] = !deny ? base : (request) => {
      const profile = base(request)!;
      return { ...profile, layers: { ...profile.layers, task: { allow: profile.layers.task.allow, deny: [{ action: "task.update", scope: { task: "t0" } }] } } };
    };
    k = createLayersKit({ layers });
    k.seedTask("t0");
    k.st.port.run("UPDATE task SET parent_id = 't0' WHERE id = 't1'");
    return seat(k, "exec", { task: "t1", actions: ["task.update", "history.view"] });
  };

  it("исполнитель подзадачи правит её и читает историю; родителя не правит", () => {
    const actor = child();
    expect(update(actor, T1).status).toBe("ok");
    expect(k.execute("view.history", { actor, scope: T1, payload: {} }).status).toBe("ok");
    expect(update(actor, { ...FULL, task: "t0" })).toMatchObject(denial("task"));
    expect(task("t0")).toMatchObject({ title: "Задача t0" });
  });

  it("явный запрет на родителя в слое задачи закрывает подзадачу", () => {
    const actor = child(true);
    expect(update(actor, T1)).toMatchObject({ status: "rejected" });
    expect(task("t1")).toMatchObject({ title: "Задача t1" });
  });

  it("связь не становится целью: второй проверкой родитель разрешён, первой на том же снимке — нет, в обоих порядках", () => {
    child();
    k.uow.run((tx) => {
      const loader = createSnapshotLoader({ profileLayers: layersPort() });
      const request = {
        action: "task.update", name: "task.update", actor: { kind: "agent", id: "exec", via: "tool", assurance: "A1attested" }, scope: { ...FULL, task: "t0" }, now: 1,
        reader: tx, attemptId: "att-exec",
        facts: { commandId: "c", requestHash: "h", assurance: "A1attested", ownerProof: undefined, basis: { type: "attempt", id: "att-exec", taskId: "t1", profileRevisionId: "rev-exec" } },
      } satisfies GuardRequest;
      const decide = (linked: boolean) => {
        const guard = createPermissionGuard({ loadSnapshot: loader, ownerConfigured: () => true, ownerProofEnabled: true });
        return guard.forExecute({ ...request, ...(linked ? { linked: true } : {}) }) as { allowed: boolean; params?: { layer?: string } };
      };
      const first = loader(request)!;
      const before = structuredClone(first.layers);
      expect([decide(true).allowed, decide(false), decide(true).allowed, decide(false).allowed]).toEqual([true, expect.objectContaining({ allowed: false, params: { layer: "task" } }), true, false]);
      expect(loader(request)!.layers).toEqual(before);
      expect(Object.isFrozen(first.layers.task)).toBe(true);
    });
  });
});

describe("пользователь, автоматизация, узел", () => {
  it("владелец с доказательством действует в любом проекте; без доказательства — чтение есть, правки нет", () => {
    k = createLayersKit();
    k.seedCampaign("c9", { project_id: "p9" });
    const created = k.execute("task.create", { actor: OWNER, scope: { project: "p9", campaign: "c9" }, payload: { title: "Чужой проект" } });
    expect(created.status).toBe("ok");
    const id = created.entity_refs![0]!.id;
    expect(k.execute("task.assign", { actor: OWNER, scope: { project: "p9", campaign: "c9", task: id }, payload: { profile_revision_id: "any", assignee_node_id: "node-2" } }).status).toBe("ok");
    const unsigned: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A0" };
    expect(view(unsigned, FULL).status).toBe("ok");
    expect(update(unsigned, T1)).toMatchObject({ error: { params: { reason: "assurance_too_low" } } });
    expect(update(ANON, T1)).toMatchObject({ error: { params: { reason: "assurance_too_low" } } });
  });

  const automation = (id: "commissar" | "scheduler"): CommandActor => ({ kind: "automation", id, via: "scheduler", assurance: "internal" });

  it("политика автоматизации — слой по имени: комиссар ставит паузу, снять подписанную не может; у планировщика действия нет", () => {
    k = createLayersKit({ resumeFacts: createResumeFacts(() => { throw new Error("до фактов не доходит"); }) });
    // Происхождение паузы читается из событий своего узла.
    k.st.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('node_id', 'node-1', 1, 1, 'seed')");
    expect(k.execute("task.pause", { actor: automation("commissar"), scope: T1, payload: {} }).status).toBe("ok");
    expect(k.execute("campaign.pause", { actor: OWNER, scope: { campaign: "c1" }, payload: {} }).status).toBe("ok");
    expect(k.execute("campaign.resume", { actor: automation("commissar"), scope: { campaign: "c1" }, payload: {} }))
      .toMatchObject({ error: { params: { reason: "separation_violation" } } });
    expect(k.execute("campaign.resume", { actor: automation("scheduler"), scope: { campaign: "c1" }, payload: {} }))
      .toMatchObject({ error: { params: { reason: "not_granted" } } });
    expect(k.execute("task.assign", { actor: automation("commissar"), scope: T2, payload: { profile_revision_id: "r", assignee_node_id: "node-2" } }))
      .toMatchObject(denial("role"));
  });

  it.each([
    ["task.update", "unknown_action_for_subject"], ["task.view", "unknown_action_for_subject"],
    ["thread.send", "not_granted"], ["node.preflight", "not_granted"],
  ] as const)("узел: %s — %s", (action, code) => {
    k = createOpsKit({ layers: layersPort() });
    const guard = createPermissionGuard({ loadSnapshot: createSnapshotLoader({ profileLayers: layersPort() }), ownerConfigured: () => true, ownerProofEnabled: true });
    const answer = guard.forExecute({ action, name: action, actor: { kind: "peer_node", id: "n2", via: "federation", assurance: "A3" }, scope: {}, now: 1, reader: k.st.port, attemptId: undefined });
    expect(answer).toMatchObject({ allowed: false, code, ...(code === "not_granted" ? { params: { layer: "role" } } : {}) });
  });

  it("уровень и слои раздельно: Штаб на попытке — решение об изменении разрешено слоями, но не уровнем; чужую задачу не правит", () => {
    k = createLayersKit();
    const actor = seat(k, "hq", { task: "t1", actions: ["change.decide", "task.update"], kind: "coordinator" });
    expect(on(portLayers("hq"), "change.decide", FULL)).toBe("ok");
    const guard = createPermissionGuard({ loadSnapshot: createSnapshotLoader({ profileLayers: layersPort() }), ownerConfigured: () => true, ownerProofEnabled: true });
    expect(guard.forExecute({
      action: "change.decide", name: "change.decide", actor, scope: FULL, now: 1, reader: k.st.port, attemptId: "att-hq",
      facts: { commandId: "c", requestHash: "h", assurance: "A1attested", ownerProof: undefined, basis: { type: "attempt", id: "att-hq", taskId: "t1", profileRevisionId: "rev-hq" } },
    })).toMatchObject({ allowed: false, code: "assurance_too_low" });
    expect(update(actor, T2)).toMatchObject(denial("task"));
  });
});

describe("шаблон Механикус на настоящем порте слоёв (P3B-12)", () => {
  const template = () => DEPARTMENT_TEMPLATES.mechanicus.base;
  const phase = (id: string, value: string) => void k.st.port.run("UPDATE task SET phase = ? WHERE id = ?", [value, id]);
  /** Исполнитель задачи `t1` с ревизией из шаблона и добавленными вручную действиями. */
  const mechanic = (extra: readonly string[] = []) => {
    k = createLayersKit();
    phase("t1", "work");
    phase("t2", "work");
    return seat(k, "mech", { task: "t1", actions: [...template(), ...extra] });
  };
  const report = (actor: CommandActor, id: string) => k.execute("result.report", { actor, scope: { ...FULL, task: id }, payload: { result: "pass" } });
  const transition = (actor: CommandActor, id: string, to: string) => k.execute("task.transition", { actor, scope: { ...FULL, task: id }, payload: { to } });
  const act = (actor: CommandActor, name: "task.cancel" | "task.archive") => k.execute(name, { actor, scope: T1, payload: {} });
  const state = (id: string) => ({
    task: k.row("SELECT title, phase, rev FROM task WHERE id = ?", [id]), events: events(),
    reports: k.row<{ n: number }>("SELECT count(*) AS n FROM evidence")!.n, outbox: k.row<{ n: number }>("SELECT count(*) AS n FROM outbox")!.n,
  });

  it("(2) своя задача: отчёт, правка и сдача на проверку приняты; в событии автор с попыткой", () => {
    const actor = mechanic();
    expect(report(actor, "t1").status).toBe("ok");
    expect(state("t1").reports).toBe(1);
    expect(update(actor, T1).status).toBe("ok");
    const sent = transition(actor, "t1", "review");
    expect(sent.status).toBe("ok");
    expect(task("t1")).toMatchObject({ title: "Новый", phase: "review" });
    const event = k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE id = ?", [sent.event_id!])!;
    expect(JSON.parse(event.payload_json)).toMatchObject({ author: { attempt_id: "att-mech" } });
  });

  it("(3) отмена и архивация своей задачи по шаблону закрыты слоем роли", () => {
    const actor = mechanic();
    for (const [name, from] of [["task.cancel", "work"], ["task.archive", "accepted"]] as const) {
      phase("t1", from);
      const before = state("t1");
      expect(act(actor, name)).toMatchObject(denial("role"));
      expect(state("t1")).toEqual(before);
    }
  });

  it("(4) ручная выдача отмены и архивации не открывает: слой задачи", () => {
    const actor = mechanic(["task.cancel", "task.archive"]);
    for (const [name, from] of [["task.cancel", "work"], ["task.archive", "accepted"]] as const) {
      phase("t1", from);
      const before = state("t1");
      expect(act(actor, name)).toMatchObject(denial("task"));
      expect(state("t1")).toEqual(before);
    }
  });

  it("(4) то же приёмщику с поручением на эту задачу", () => {
    mechanic();
    k.seedTask("t9");
    seedProfile(k.st.port, "prof-acc", "reviewer");
    seedRevision(k.st.port, publishedRevision("rev-acc", "prof-acc", [...DEPARTMENT_TEMPLATES.inquisition.base, "task.cancel", "task.archive"]));
    const granted = k.execute("task.assign", {
      actor: OWNER, scope: { ...FULL, task: "t9" }, payload: { profile_revision_id: "rev-acc", assignee_node_id: "node-2", authority: { review_tasks: ["t1"] } },
    });
    const assignment = granted.entity_refs![1]!.id;
    k.st.port.run("UPDATE assignment SET state = 'active' WHERE id = ?", [assignment]);
    k.seedAttempt("t9", "att-acc", "running", { assignment });
    const acceptor = agent("acc");
    k.seat(acceptor);
    for (const [name, from] of [["task.cancel", "work"], ["task.archive", "accepted"]] as const) {
      phase("t1", from);
      const before = state("t1");
      expect(act(acceptor, name)).toMatchObject(denial("task"));
      expect(state("t1")).toEqual(before);
    }
  });

  it.each([
    ["отчёт", (actor: CommandActor) => report(actor, "t2")],
    ["правка", (actor: CommandActor) => update(actor, T2)],
    ["сдача на проверку", (actor: CommandActor) => transition(actor, "t2", "review")],
  ])("(5) чужая задача: %s — отказ слоя задачи, задача и записи прежние", (_name, run) => {
    const actor = mechanic();
    const before = state("t2");
    expect(run(actor)).toMatchObject(denial("task"));
    expect(state("t2")).toEqual(before);
  });

  it("(6) принять своё нельзя: перевод в accepted отклонён, фаза прежняя", () => {
    const actor = mechanic();
    phase("t1", "review");
    expect(transition(actor, "t1", "accepted")).toMatchObject({ status: "rejected", error: { code: "transition_not_available" } });
    expect(task("t1")).toMatchObject({ phase: "review" });
    expect(template()).not.toContain("acceptance.record");
    expect(DEPARTMENT_TEMPLATES.mechanicus.denied).toContain("acceptance.record");
  });

  it("(7) уровень claimed: отчёт принят, правка и сдача — claimed_closed_set", () => {
    const actor: CommandActor = { ...mechanic(), assurance: "A1claimed" };
    k.seat(actor);
    const closed = { status: "rejected", error: { params: { reason: "claimed_closed_set" } } };
    expect(update(actor, T1)).toMatchObject(closed);
    expect(transition(actor, "t1", "review")).toMatchObject(closed);
    expect(report(actor, "t1").status).toBe("ok");
  });

  it("(7) тред без основания — отказ всего трёх действий", () => {
    mechanic();
    const lone: CommandActor = { kind: "agent", id: "lone", via: "tool", assurance: "A0", thread_ref: { nodeId: "node-1", localId: "th-lone" } };
    for (const result of [report(lone, "t1"), update(lone, T1), transition(lone, "t1", "review")]) {
      expect(result).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "assurance_too_low" } } });
    }
    expect(state("t1").reports).toBe(0);
  });
});
