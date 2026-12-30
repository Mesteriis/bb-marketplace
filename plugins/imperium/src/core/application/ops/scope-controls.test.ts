import { createSnapshotLoader } from "./snapshot.ts";
import { afterEach, expect, it, vi } from "vitest";
import { agent, createOpsKit, OPEN_LAYERS, OWNER, type Kit } from "../../../../tests/support/ops-kit.ts";
import type { CommandActor, CommandScope } from "../envelope.ts";
import type { Result } from "../result.ts";
import type { PermissionLayers } from "../permissions/effective.ts";
import type { PermissionAction } from "../permissions/vocab.ts";
import type { OperationHandler } from "../registry.ts";
import { OperationError } from "../errors.ts";
import { taskResume } from "./pause.ts";
import { taskCreate } from "./task.ts";
import { viewHistory } from "./view.ts";

// Случаи D148 гоняют автоматизацию по любым сочетаниям области, в том числе вне видов любой политики, чтобы проверить разбор
// целей операциями. Сверка видов области (P3B-05c) стоит раньше права и проверяется отдельно (`subject.test.ts`); здесь она снята.
vi.mock("../automation-policies.ts", async () => ({
  ...(await vi.importActual<typeof import("../automation-policies.ts")>("../automation-policies.ts")), policyCoversScope: () => true,
}));

let k: Kit;
afterEach(() => k.close());
const scope = { task: "x" };
const actor = agent("d");
const project = { project: "p1" };
function setup(action?: PermissionAction, area = project as CommandScope, shared = false) {
  const role: PermissionLayers["role"] = action ? { allow: [{ action, scope: area }] } : { allow: "all" };
  k = createOpsKit({ profile: () => ({ layers: { ...OPEN_LAYERS, role }, invariantClass: "ordinary" }) });
  k.seedCampaign("c1", { project_id: shared ? null : "p1" });
}
const channels = ["ui", "cli", "tool", "scheduler", "federation"] as const;
type Via = (typeof channels)[number];
/** Кого выдаёт транспорт канала (P3B-05d, T1401 (а)): агента — только `tool`, владельца с подписью — панель. */
const SUBJECT: Record<Via, CommandActor> = {
  ui: OWNER, cli: { kind: "user", id: "cli-unverified", via: "cli", assurance: "A0", thread_ref: { nodeId: "node-1", localId: "th-d" } },
  tool: agent("d"), scheduler: { kind: "automation", id: "scheduler", via: "scheduler", assurance: "internal" },
  federation: { kind: "peer_node", id: "node-2", via: "federation", assurance: "A3" },
};
/** Каналы, субъекту которых действие семейства не выдано, — литералом по таблице архитектора. */
const REFUSED: Record<"G01" | "G02" | "G03" | "G04" | "G05" | "G06" | "G07 result.report" | "G07 task.transition" | "G08", readonly Via[]> = {
  G01: ["federation"], G02: ["cli", "federation"], G03: ["cli", "scheduler", "federation"], G04: ["cli", "scheduler", "federation"],
  G05: ["scheduler", "federation"], G06: ["federation"], "G07 result.report": ["ui", "cli", "scheduler", "federation"],
  "G07 task.transition": ["cli", "scheduler", "federation"], G08: ["cli", "scheduler", "federation"],
};
/** Случаи оси по имени теста: канал и то, что стало с ожиданием. Отказ права и правило владельца отмечает сам случай. */
type Outcome = "прежнее" | "отказ" | "правило владельца";
const axis = new Map<string, { via: Via; outcome: Outcome }>();
const current = () => expect.getState().currentTestName!;
const counts = (via: Via) => void axis.set(current(), { via, outcome: "прежнее" });
const became = (outcome: Outcome) => void (axis.get(current())!.outcome = outcome);
const tables = () => ["task", "campaign", "assignment", "execution_attempt", "evidence", "event", "outbox"].map(t => k.rows("SELECT * FROM " + t));
/** Отказ права: причина по отсутствию буквы субъекта, ни событий, ни изменений цели. */
function expectRefused(via: Via, act: () => Result) {
  became("отказ");
  if (via === "tool") k.seat(SUBJECT.tool);
  const before = tables();
  expect(act()).toMatchObject({ status: "rejected", event_id: null, error: {
    code: "permission_denied", retryable: false, params: { reason: via === "cli" ? "assurance_too_low" : "unknown_action_for_subject" },
  } });
  expect(tables()).toEqual(before);
}
function parent() {
  k.seedTask("y");
  k.st.port.run("UPDATE task SET parent_id='y' WHERE id='x'");
}

for (const via of channels) {
  const actor = SUBJECT[via];
  it.each([0, 3, 11])("G01 история при %i чужих событиях " + via, count => {
    counts(via);
    setup();
    const read = (limit: number) => k.execute("view.history", { actor, scope, payload: { limit } });
    if (REFUSED.G01.includes(via)) {
      expectRefused(via, () => read(1));
      k.seedTask("x");
      return expectRefused(via, () => read(10));
    }
    expect(read(1).error?.code).toBe("task_not_found");
    k.seedTask("x");
    k.seedTask("y");
    const write = (task: string) => k.execute("task.update", { scope: { task }, payload: { title: "Z" } });
    expect(write("x").status).toBe("ok");
    for (let i = 0; i < count; i++) expect(write("y").status).toBe("ok");
    expect(write("x").status).toBe("ok");
    expect(read(10).entity_refs.map(r => r.rev)).toEqual([2, 1]);
    expect(read(1).entity_refs.map(r => r.rev)).toEqual([2]);
  });

  if (via !== "cli") {
    it("G02 узкое право на узел " + via, () => {
      counts(via);
      setup("task.assign", { node: "n" });
      k.seedTask("x");
      const payload = { assignee_node_id: "n", profile_revision_id: "r" };
      if (REFUSED.G02.includes(via)) return expectRefused(via, () => k.execute("task.assign", { actor, scope: { ...scope, node: "n" }, payload }));
      expect(k.execute("task.assign", { actor, scope, payload }).error?.code).toBe("permission_denied");
      expect(k.execute("task.assign", { actor, scope: { ...scope, node: "n" }, payload }).status).toBe("ok");
      // На канале `tool` есть и назначение служебной задачи самого исполнителя.
      const service = via === "tool" ? [{ assignee_node_id: "node-2" }] : [];
      expect(k.rows("SELECT assignee_node_id FROM assignment")).toEqual([...service, { assignee_node_id: "n" }]);
    });

    it("G03 разрешённый родитель, ревизия и закрытие " + via, () => {
      counts(via);
      setup("task.update");
      k.seedTask("x");
      parent();
      const write = (expected_rev: number) => k.execute("task.update", {
        scope: { ...scope, ...project }, actor, payload: { title: "Z" }, expected_rev,
      });
      if (REFUSED.G03.includes(via)) return expectRefused(via, () => write(1));
      expect(write(9)).toMatchObject({ status: "conflict", error: { code: "rev_conflict" } });
      expect(write(1)).toMatchObject({ status: "ok", new_rev: 2 });
      k.st.port.run("UPDATE task SET phase='archived' WHERE id='x'");
      expect(write(2).error?.code).toBe("task_closed");
    });

    it("G04 общая кампания " + via, () => {
      counts(via);
      setup("task.create", project, true);
      k.seedTask("y");
      const create = () => k.execute("task.create", { scope: { campaign: "c1", ...project }, actor,
        payload: { title: "Z", project_id: "p1", parent_id: "y" } });
      if (REFUSED.G04.includes(via)) return expectRefused(via, create);
      const r = create();
      expect(r.status).toBe("ok");
      expect(k.rows("SELECT rev FROM task WHERE parent_id='y'")).toEqual([{ rev: 1 }]);
    });

  }

  it("G05 открытая кампания " + via, () => {
    counts(via);
    setup();
    const pause = (campaign: string) => k.execute("campaign.pause", { scope: { campaign }, actor });
    if (REFUSED.G05.includes(via)) {
      expectRefused(via, () => pause("absent"));
      return expectRefused(via, () => pause("c1"));
    }
    expect(pause("absent").error?.code).toBe("campaign_not_found");
    expect(pause("c1").status).toBe("ok");
    k.seedCampaign("closed", { state: "completed" });
    expect(pause("closed").error?.code).toBe("campaign_state_invalid");
  });

  it("G06 отбор до лимита " + via, () => {
    counts(via);
    setup("task.view");
    k.seedTask("x");
    parent();
    k.seedTask("z", { project_id: "p2" });
    k.seedTask("a", { title: "x", priority: 10 });
    k.st.port.run("UPDATE task SET parent_id='z' WHERE id='a'");
    for (const [name, payload] of [["view.filter", { limit: 1 }], ["view.search", { query: "x", limit: 1 }]] as const) {
      const view = () => k.execute(name, { actor, scope: project, payload });
      if (REFUSED.G06.includes(via)) {
        expectRefused(via, view);
        continue;
      }
      expect(view()).toMatchObject({
        status: "ok", entity_refs: [{ type: "task", id: "x", rev: 1 }],
      });
    }
  });

  if (via !== "cli") {
    for (const [name, payload] of [["result.report", { result: "pass" }], ["task.transition", { to: "review" }]] as const) {
      it("G07 " + name + " " + via, () => {
        counts(via);
        setup();
        k.seedTask("x", { phase: "work" });
        k.seedTask("y");
        k.seedAttempt("y", "foreign", "running");
        k.seedAttempt("x", "att-d", "finished");
        k.st.port.run("UPDATE assignment SET state='withdrawn' WHERE id='as-x'");
        k.seedAttempt("x", "new", "running", { assignment: "next", no: 2 });
        if (REFUSED[`G07 ${name}`].includes(via)) return expectRefused(via, () => k.execute(name, { actor, scope, payload }));
        if (via === "ui") {
          // У владельца попытки нет, и `authorOf` её не сверяет: шаги с перестановкой назначений на этом канале снимаются.
          became("правило владельца");
          expect(k.execute(name, { actor, scope, payload }).status).toBe("ok");
          expect(k.row("SELECT phase FROM task WHERE id='x'")).toEqual({ phase: "review" });
          const { author } = JSON.parse(k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE action='task.transition'")!.payload_json);
          expect(author).toMatchObject({ actor_id: "owner" });
          expect(author).not.toHaveProperty("attempt_id");
          return;
        }
        // Основание даёт только идущая текущая попытка треда: чужая — на другой задаче, своя — `new` задачи `x`.
        for (const attempt of ["foreign", "new"]) k.subjects.permanent(attempt, "d");
        const send = () => k.execute(name, { evidence: k.subjects.tool("th-d"), scope, payload });
        k.subjects.bindThread("foreign", "th-d");
        expect(send().error?.code).toBe("attempt_mismatch");
        expect(k.rows("SELECT * FROM evidence")).toEqual([]);
        expect(k.row("SELECT rev FROM task WHERE id='x'")).toEqual({ rev: 1 });
        k.subjects.bindThread("foreign", "th-y");
        k.subjects.bindThread("new", "th-d");
        expect(send().status).toBe("ok");
        if (name === "result.report") expect(k.rows("SELECT task_id FROM evidence")).toEqual([{ task_id: "x" }]);
      });
    }

    it.each([["attempt", 8], ["assignment", 1], ["none", null]] as const)("G08 доработка %s " + via, (source, fence) => {
      counts(via);
      setup();
      k.seedTask("x", { phase: "review" });
      if (source !== "none") k.seedAttempt("x", "a", "finished", { fenceAttempt: 7 });
      if (source === "assignment") k.st.port.run("UPDATE task SET current_attempt_id=NULL");
      const rework = () => k.execute("task.transition", { actor, scope, payload: { to: "work" } });
      if (REFUSED.G08.includes(via)) return expectRefused(via, rework);
      const r = rework();
      if (fence === null) expect(r.error?.code).toBe("attempt_not_creatable");
      else expect(r.status).toBe("ok");
      expect(k.rows("SELECT fence_attempt FROM execution_attempt WHERE execution_state='queued'")).toEqual(
        fence === null ? [] : [{ fence_attempt: fence }]);
    });

    it("G08 отмена и повтор " + via, () => {
      counts(via);
      setup();
      k.seedTask("x", { phase: "work" });
      const cancel = () => k.execute("task.cancel", { actor, scope, command_id: "01930000-0000-7000-9000-000000000001" });
      if (REFUSED.G08.includes(via)) return expectRefused(via, cancel);
      expect(cancel().status).toBe("accepted_pending");
      expect(cancel().status).toBe("accepted_pending");
      expect(k.rows("SELECT kind FROM outbox")).toEqual([{ kind: "request_stop" }]);
    });

  }
}

for (const [id, name, payload] of [
  ["G02", "task.assign", { profile_revision_id: "r", assignee_node_id: "n" }],
  ["G03", "task.update", { title: "Z" }],
  ["G04", "task.create", { title: "Z", project_id: "p1", parent_id: "y" }],
  ["G07", "result.report", { result: "pass" }],
  ["G07", "task.transition", { to: "review" }],
  ["G08", "task.transition", { to: "work" }],
  ["G08", "task.cancel", {}],
] as const) it(id + " cli " + name + JSON.stringify(payload), () => {
  counts("cli");
  setup();
  k.seedTask("x");
  parent();
  const r = k.execute(name, { actor: SUBJECT.cli, scope: name === "task.create" ? { campaign: "c1" } : scope, payload });
  expect(r.error?.code).toBe("permission_denied");
  expect(k.rows("SELECT * FROM event")).toEqual([]);
});

function direct(handler: OperationHandler, name: string, area: CommandScope, payload: Record<string, string>) {
  const allowsTarget = vi.fn((target: CommandScope) => target.task !== "y");
  const result = k.uow.run(tx => {
    const ctx = { tx, actor: OWNER, now: 1, checkRev() {}, newId: () => "new", attemptId: undefined, allowsTarget,
      envelope: { name, scope: area, payload, actor: OWNER, issued_at: 1, command_id: "c", correlation_id: "r" } };
    try { handler(ctx); } catch (error) {
      if (error instanceof OperationError) return error.body;
      throw error;
    }
  });
  expect(result.ok).toBe(true);
  return { allowsTarget, error: result.ok ? result.value : undefined };
}

/** После всех случаев оси: числа из таблицы архитектора (D743) литералом — потерянный случай краснит набор. */
it("случаи оси — 68; на чужом канале агента 54: прежнее 29, отказ 24, правило владельца 1", () => {
  setup();
  const tally = (cases: readonly { outcome: Outcome }[]) => ["прежнее", "отказ", "правило владельца"].map(o => cases.filter(c => c.outcome === o).length);
  const all = [...axis.values()];
  expect(all).toHaveLength(68);
  expect(tally(all.filter(c => c.via !== "tool"))).toStrictEqual([29, 24, 1]);
  expect(Object.fromEntries(channels.map(via => [via, tally(all.filter(c => c.via === via))]))).toStrictEqual({
    ui: [12, 1, 1], cli: [12, 0, 0], tool: [14, 0, 0], scheduler: [5, 9, 0], federation: [0, 14, 0],
  });
});

it("M05 недоступные факты при прямом вызове", () => {
  setup();
  k.seedTask("x");
  expect(k.execute("task.pause", { scope }).status).toBe("ok");
  k.st.port.run("UPDATE task SET current_attempt_id='ghost'");
  const before = k.rows("SELECT * FROM task");
  const { error } = direct(taskResume({}), "task.resume", scope, {});
  expect(error).toMatchObject({ code: "pause_origin_missing", params: { id: "x", reason: "facts_unavailable" } });
  expect(k.rows("SELECT * FROM task")).toEqual(before);
});

it("M21 запрет только родителя", () => {
  setup();
  k.seedTask("y");
  const { error, allowsTarget } = direct(taskCreate(), "task.create", { campaign: "c1" }, { title: "Z", parent_id: "y" });
  expect(allowsTarget).toHaveBeenCalledWith({ task: "y", campaign: "c1", project: "p1" });
  expect(error?.code).toBe("scope_mismatch");
  expect(error?.params).toEqual({});
  expect(k.rows("SELECT id FROM task")).toEqual([{ id: "y" }]);
});

it("M25 проверка родителя даже при неверной догадке", () => {
  setup();
  k.seedTask("x");
  parent();
  const { error, allowsTarget } = direct(viewHistory(), "view.history", { ...scope, campaign: "c2" }, {});
  expect(allowsTarget).toHaveBeenCalledWith({ task: "y", campaign: "c1", project: "p1" });
  expect(error?.params).toEqual({});
});

it("M29 совпавший узел и запрещённый родитель", () => {
  k = createOpsKit({ profile: () => ({ invariantClass: "ordinary", layers: { ...OPEN_LAYERS, role: {
    allow: [{ action: "task.assign", scope: { node: "n" } }], deny: [{ action: "task.assign", scope: { task: "y" } }],
  } } }) });
  k.seedCampaign("c1");
  k.seedTask("x");
  parent();
  // Строки основания и свидетельство — до наблюдения за портом.
  const evidence = k.evidence(actor, { command_id: "", name: "task.assign", scope, payload: {} });
  const get = vi.spyOn(k.st.port, "get");
  const r = k.execute("task.assign", { evidence, scope: { ...scope, node: "n" }, payload: { profile_revision_id: "r", assignee_node_id: "n" } });
  expect(r.error?.code).toBe("scope_mismatch");
  expect(r.error?.params).toEqual({});
  expect(get).toHaveBeenCalledTimes(2);
});

it("D148 производная область использует исходный снимок, повтор не читает права", () => {
  let reads = 0;
  k = createOpsKit({ profile: () => {
    reads++;
    const role: PermissionLayers["role"] = { allow: [{ action: "task.update", scope }] };
    return { invariantClass: "ordinary", layers: reads === 1 ? { ...OPEN_LAYERS, role } : OPEN_LAYERS };
  } });
  k.seedCampaign("c1");
  k.seedTask("x");
  parent();
  const send = (command_id: string) => k.execute("task.update", { actor, command_id, scope, payload: { title: "Z" } });
  const first = send("01930000-0000-7000-9000-000000000001");
  expect(first.error?.code).toBe("scope_mismatch");
  expect(send("01930000-0000-7000-9000-000000000001")).toEqual(first);
  expect(reads).toBe(1);
  expect(k.rows("SELECT * FROM command_log")).toHaveLength(1);
  expect(k.rows("SELECT * FROM event")).toEqual([]);
  expect(send("01930000-0000-7000-9000-000000000002").status).toBe("ok");
  expect(reads).toBe(2);
});

it("D148 общий порт вне Tx не переносит право между проверками", () => {
  setup();
  let open = true;
  const load = createSnapshotLoader({ profileLayers: () => open ? { layers: OPEN_LAYERS, invariantClass: "ordinary" } : undefined });
  const request = { name: "task.update", action: "task.update", scope, actor, now: 1, attemptId: "att-d", reader: k.st.port };
  expect(load(request)?.layers.role.allow).toBe("all");
  open = false;
  expect(load(request)?.layers.role.allow).toEqual([]);
});

it("D148 проект тела противоречит запросу до чтения кампании", () => {
  setup();
  const evidence = k.evidence(actor, { command_id: "", name: "task.create", scope: project, payload: {} });
  const get = vi.spyOn(k.st.port, "get");
  const r = k.execute("task.create", {
    scope: { campaign: "c1", ...project }, evidence, payload: { title: "Z", project_id: "p2" },
  });
  expect(r.error?.code).toBe("scope_mismatch");
  expect(r.error?.params).toEqual({});
  expect(get).toHaveBeenCalledTimes(1);
});

it("D148 отсутствующий проект общей кампании при узком праве", () => {
  setup("task.create", { campaign: "c1" }, true);
  const r = k.execute("task.create", { actor, scope: { campaign: "c1" }, payload: { title: "Z" } });
  expect(r.error?.code).toBe("scope_mismatch");
  expect(r.error?.params).toEqual({});
});

for (const [name, payload] of [["view.history", {}], ["view.search", { query: "x" }], ["view.filter", {}]] as const) {
  it("T760 " + name + " приоритет формы и повтор после отзыва права", () => {
    let open = true;
    k = createOpsKit({ profile: () => open ? { layers: OPEN_LAYERS, invariantClass: "ordinary" } : undefined });
    const input = { actor, payload, expected_rev: 1 };
    expect(k.execute(name, { ...input, scope: {} }).error?.code).toBe("scope_required");
    expect(k.execute(name, { ...input, scope: { node: "n" }, payload: { typo: true } }).error?.code).toBe("invalid_payload");
    const send = () => k.execute(name, { ...input, scope, command_id: "01930000-0000-7000-9000-000000000088" });
    expect(send().error?.code).toBe("rev_unchecked");
    open = false;
    expect(send().error?.code).toBe("permission_denied");
    expect(k.rows("SELECT * FROM event")).toEqual([]);
  });
}
