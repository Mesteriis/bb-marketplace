// P3B-05d (05d-1): свидетельство канала и установление субъекта и основания в транзакции команды.
// Ожидания — литералы из карточки (выходы (1)–(4), проверки (6), (7), (15)) и ADR-0006 §2.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agent, ANON, createOpsKit, literalAgent, OPEN_LAYERS, type Kit, type KitOptions } from "../../../tests/support/ops-kit.ts";
import type { SqlPort } from "../storage/sql-port.ts";
import { putMeta } from "../storage/meta.ts";
import { policyLayer } from "./automation-policies.ts";
import type { ChannelEvidence, CommandScope } from "./envelope.ts";
import { createApplication } from "./execute.ts";
import { createPermissionGuard } from "./permissions/guard.ts";
import { PERMISSION_ACTIONS } from "./permissions/vocab.ts";
import { createOperationRegistry } from "./registry.ts";
import { createSubjectBoundary, type SubjectBoundary } from "./transports/actor-resolution.ts";

let k: Kit;
afterEach(() => k.close());

function setup(options: KitOptions = {}): void {
  k = createOpsKit(options);
  k.seedCampaign("c1");
  k.seedTask("t1", { phase: "work" });
  k.seedTask("t2", { phase: "work" });
}
/** Активная текущая попытка задачи с тредом; назначение — `as-<задача>`, действующее. */
function attempt(task: string, id: string, thread: string): void {
  k.seedAttempt(task, id, "running");
  k.subjects.bindThread(id, thread);
}

const view = (evidence: ChannelEvidence, command_id?: string) =>
  k.execute("view.filter", { evidence, scope: { project: "p1" }, ...(command_id === undefined ? {} : { command_id }) });
const update = (evidence: ChannelEvidence) => k.execute("task.update", { evidence, scope: { task: "t1" }, payload: { title: "Новый" } });
const pause = (evidence: ChannelEvidence) => k.execute("task.pause", { evidence, scope: { task: "t1" } });
const actors = (): unknown[] =>
  k.rows<{ actor_json: string }>("SELECT actor_json FROM event ORDER BY seq").map((r) => JSON.parse(r.actor_json) as unknown);
const written = () => [k.row<{ n: number }>("SELECT count(*) n FROM command_log")!.n, k.row<{ n: number }>("SELECT count(*) n FROM event")!.n];
const task = () => k.row("SELECT title, availability FROM task WHERE id = 't1'");
const THREAD = (localId: string) => ({ nodeId: "node-1", localId });
const denied = (reason: string, retryable: boolean) => ({ status: "rejected", error: { code: "permission_denied", retryable, params: { reason } } });

describe("свидетельство канала (выход (1))", () => {
  it("несёт только канал и то, что подал хост: ни уровня, ни субъекта, ни попытки; объект заморожен", () => {
    setup();
    const all = [k.subjects.tool("th-1", "codex"), k.subjects.cli("th-2"), k.subjects.cli(), k.subjects.rpc(), k.subjects.automation("scheduler"), k.subjects.peer("n2")];
    expect(all.map((e) => ({ ...e }))).toEqual([
      { channel: "tool", nodeId: "node-1", threadId: "th-1", provider: "codex" },
      { channel: "cli", threadId: "th-2" },
      { channel: "cli" },
      { channel: "rpc" },
      { channel: "automation", policy: "scheduler" },
      { channel: "peer", nodeId: "n2" },
    ]);
    expect(all.every(Object.isFrozen)).toBe(true);
  });

  it.each([
    ["tool без треда", "tool", { provider: "codex" }, "actor.thread_ref"],
    ["tool без провайдера", "tool", { threadId: "th" }, "actor.provider"],
    ["cli с пробелом в треде", "cli", { env: { BB_THREAD_ID: "th 1" } }, "actor.thread_ref"],
    ["внутренний канал через внешнюю функцию", "scheduler", {}, "transport"],
  ])("%s → отказ invalid_envelope", (_name, transport, context, field) => {
    setup();
    const issue = k.subjects.boundary.evidence(transport as "tool", context as never);
    expect(issue).toMatchObject({ ok: false, error: { code: "invalid_envelope", params: { field } } });
  });

  it.each(["worker", "s", "a", "Commissar", "commissar ", "toString"])("автоматизация с именем «%s» → invalid_envelope", (policy) => {
    setup();
    expect(k.subjects.boundary.automation(policy)).toMatchObject({ ok: false, error: { code: "invalid_envelope", params: { field: "actor.id" } } });
  });
});

describe("установленный субъект (выходы (2), (4))", () => {
  it.each([
    ["cli с заявленным тредом", () => k.subjects.cli("th-2"), { kind: "user", id: "cli-unverified", via: "cli", assurance: "A0", thread_ref: THREAD("th-2") }],
    ["cli без треда", () => k.subjects.cli(), { kind: "user", id: "cli-unverified", via: "cli", assurance: "A0" }],
    ["панель без доказательства", () => k.subjects.rpc(), { kind: "user", id: "rpc-unverified", via: "ui", assurance: "A0" }],
    ["автоматизация", () => k.subjects.automation("commissar"), { kind: "automation", id: "commissar", via: "scheduler", assurance: "internal" }],
    ["тред без попыток", () => k.subjects.tool("th-9"), { kind: "agent", id: "thread:node-1:th-9", via: "tool", assurance: "A0", thread_ref: THREAD("th-9") }],
  ] as const)("%s", (_name, evidence, actor) => {
    setup();
    expect(view(evidence()).status).toBe("ok");
    expect(actors()).toStrictEqual([actor]);
  });

  it("узел: идентификатор узла, канал federation, A3", () => {
    setup();
    const found = k.uow.read((reader) => k.subjects.boundary.establish(reader, k.subjects.peer("n2")));
    expect(found).toMatchObject({ ok: true, subject: { actor: { kind: "peer_node", id: "n2", via: "federation", assurance: "A3" } } });
  });

  const claimed = { kind: "agent", via: "tool", attempt_id: "att-1", env_mode: "P", thread_ref: THREAD("th-1") };

  it.each([["claude-code", "A1attested"], ["codex", "A1claimed"]])(
    "одна активная попытка без постоянного идентификатора, провайдер %s: производный id, %s, без id_permanent", (provider, assurance) => {
      setup();
      attempt("t1", "att-1", "th-1");
      expect(view(k.subjects.tool("th-1", provider)).status).toBe("ok");
      expect(actors()).toStrictEqual([{ ...claimed, id: "attempt:att-1", assurance }]);
    });

  it.each([["claude-code", "A1attested"], ["codex", "A1claimed"]])("постоянный идентификатор, провайдер %s → %s", (provider, assurance) => {
    setup();
    attempt("t1", "att-1", "th-1");
    k.subjects.permanent("att-1", "exec-7");
    expect(view(k.subjects.tool("th-1", provider)).status).toBe("ok");
    expect(actors()).toStrictEqual([{ ...claimed, id: "exec-7", assurance, id_permanent: true }]);
  });

  it("порт назвал занятое имя → invalid_envelope, записей 0", () => {
    setup();
    attempt("t1", "att-1", "th-1");
    k.subjects.permanent("att-1", "cli-unverified");
    expect(view(k.subjects.tool("th-1"))).toMatchObject({ status: "rejected", error: { code: "invalid_envelope", params: { field: "actor.id" } } });
    expect(written()).toEqual([0, 0]);
  });

  it.each(["finished", "stopped", "lost"])("попытка в состоянии %s основанием не служит", (state) => {
    setup();
    attempt("t1", "att-1", "th-1");
    k.st.port.run("UPDATE execution_attempt SET execution_state = ? WHERE id = 'att-1'", [state]);
    expect(view(k.subjects.tool("th-1")).status).toBe("ok");
    expect(actors()).toMatchObject([{ id: "thread:node-1:th-1", assurance: "A0" }]);
  });
});

describe("что проверяет вид «попытка» (выход (3))", () => {
  it.each([
    ["попытка не текущая у задачи", "UPDATE task SET current_attempt_id = NULL WHERE id = 't1'"],
    ["назначение не действующее", "UPDATE assignment SET state = 'offered' WHERE id = 'as-t1'"],
    ["тред другого узла", "UPDATE execution_attempt SET thread_node_id = 'node-2' WHERE id = 'att-1'"],
  ])("%s → основания нет", (_name, sql) => {
    setup();
    attempt("t1", "att-1", "th-1");
    k.st.port.run(sql);
    expect(view(k.subjects.tool("th-1")).status).toBe("ok");
    expect(actors()).toMatchObject([{ id: "thread:node-1:th-1", assurance: "A0" }]);
  });
});

describe("вид «попытка»: какие состояния считаются основанием", () => {
  it.each([
    ["попытка queued", "UPDATE execution_attempt SET execution_state = 'queued' WHERE id = 'att-1'"],
    ["попытка dispatching", "UPDATE execution_attempt SET execution_state = 'dispatching' WHERE id = 'att-1'"],
    ["попытка awaiting_input", "UPDATE execution_attempt SET execution_state = 'awaiting_input' WHERE id = 'att-1'"],
    ["назначение accepted", "UPDATE assignment SET state = 'accepted' WHERE id = 'as-t1'"],
  ])("%s → основание есть", (_name, sql) => {
    setup();
    attempt("t1", "att-1", "th-1");
    k.st.port.run(sql);
    expect(view(k.subjects.tool("th-1")).status).toBe("ok");
    expect(actors()).toMatchObject([{ attempt_id: "att-1" }]);
  });

  it("назначение другой задачи → основания нет", () => {
    setup();
    attempt("t1", "att-1", "th-1");
    k.st.port.run("UPDATE assignment SET task_id = 't2' WHERE id = 'as-t1'");
    expect(view(k.subjects.tool("th-1")).status).toBe("ok");
    expect(actors()).toMatchObject([{ id: "thread:node-1:th-1", assurance: "A0" }]);
  });

  it.each(["", "n 2", "rpc-unverified", "attempt:1"])("узел с идентификатором «%s» → invalid_envelope", (nodeId) => {
    setup();
    expect(k.subjects.boundary.peer(k.subjects.credential(nodeId))).toMatchObject({ ok: false, error: { code: "invalid_envelope", params: { field: "actor.id" } } });
  });
});

describe("основание читается в транзакции команды (проверка 6)", () => {
  function claimedByExecutor(): ChannelEvidence {
    setup();
    attempt("t1", "att-1", "th-1");
    k.subjects.permanent("att-1", "exec-7");
    return k.subjects.tool("th-1");
  }

  it("пока назначение действует, правка проходит", () => {
    expect(update(claimedByExecutor()).status).toBe("ok");
    expect(task()).toMatchObject({ title: "Новый" });
  });

  it("назначение отозвано после свидетельства, до команды → отказ, заголовок прежний, событий +0", () => {
    const evidence = claimedByExecutor();
    k.st.port.run("UPDATE assignment SET state = 'withdrawn' WHERE id = 'as-t1'");
    expect(update(evidence)).toMatchObject(denied("assurance_too_low", false));
    expect(task()).toMatchObject({ title: "Задача t1" });
    expect(written()[1]).toBe(0);
  });

  it("назначение снято при входе в транзакцию команды → отказ: чтения до неё нет (QA-04)", () => {
    let armed = false;
    const withdrawing = (port: SqlPort): SqlPort => ({
      ...port,
      transaction: (fn: Parameters<SqlPort["transaction"]>[0], options?: Parameters<SqlPort["transaction"]>[1]) =>
        port.transaction((immediate) => {
          if (armed) port.run("UPDATE assignment SET state = 'withdrawn' WHERE id = 'as-t1'");
          return fn(immediate);
        }, options),
    } as SqlPort);
    setup({ port: withdrawing });
    attempt("t1", "att-1", "th-1");
    k.subjects.permanent("att-1", "exec-7");
    const evidence = k.subjects.tool("th-1");
    armed = true;
    expect(update(evidence)).toMatchObject(denied("assurance_too_low", false));
    expect(task()).toMatchObject({ title: "Задача t1" });
  });

  it("попытка появилась после свидетельства — команда её видит", () => {
    setup();
    const evidence = k.subjects.tool("th-1");
    attempt("t1", "att-1", "th-1");
    expect(view(evidence).status).toBe("ok");
    expect(actors()).toMatchObject([{ attempt_id: "att-1" }]);
  });
});

describe("ноль, одна, две, ошибка (проверка 7)", () => {
  const finish = (id: string) => k.st.port.run("UPDATE execution_attempt SET execution_state = 'finished' WHERE id = ?", [id]);

  it("без попыток A0 вправе ставить паузу и читать — на этих слоях это разрешено", () => {
    setup();
    expect([view(k.subjects.tool("th-1")).status, pause(k.subjects.tool("th-1")).status]).toEqual(["ok", "ok"]);
    expect(task()).toMatchObject({ availability: "paused" });
  });

  it.each([["task.update", update], ["ограничивающая task.pause", pause], ["читающая view.filter", (e: ChannelEvidence) => view(e)]])(
    "две активные попытки треда: %s → basis_conflict, повторяемый и не сохраняемый", (_name, send) => {
      setup();
      attempt("t1", "att-1", "th-1");
      attempt("t2", "att-2", "th-1");
      expect(send(k.subjects.tool("th-1"))).toMatchObject(denied("basis_conflict", true));
      expect(written()).toEqual([0, 0]);
      expect(task()).toEqual({ title: "Задача t1", availability: "runnable" });
    });

  it("после завершения одной из попыток та же команда исполняется", () => {
    setup();
    attempt("t1", "att-1", "th-1");
    attempt("t2", "att-2", "th-1");
    const command = "01930000-0000-7000-9000-0000000000c1";
    expect(view(k.subjects.tool("th-1"), command)).toMatchObject(denied("basis_conflict", true));
    finish("att-2");
    expect(view(k.subjects.tool("th-1"), command).status).toBe("ok");
    expect(actors()).toMatchObject([{ attempt_id: "att-1" }]);
  });

  /** Порт, у которого чтение попыток бросает. */
  const broken = (port: SqlPort): SqlPort => {
    const guard = (sql: string) => {
      if (sql.includes("execution_attempt a")) throw new Error("диск");
    };
    return {
      ...port,
      get: (sql, params) => (guard(sql), port.get(sql, params)),
      all: (sql, params) => (guard(sql), port.all(sql, params)),
    } as SqlPort;
  };

  it.each<[string, KitOptions]>([
    ["чтение попытки", { port: broken }],
    ["порт постоянного идентификатора", { boundary: { actorIdOf: () => { throw new Error("порт"); } } }],
  ])("отказ: %s бросает → snapshot_unavailable, повторяемый, записей 0", (_name, options) => {
    setup(options);
    attempt("t1", "att-1", "th-1");
    expect(view(k.subjects.tool("th-1"))).toMatchObject(denied("snapshot_unavailable", true));
    expect(written()).toEqual([0, 0]);
  });
});

describe("принадлежность экземпляру (выход (8))", () => {
  const unknownActor = { status: "rejected", error: { code: "invalid_envelope", params: { field: "actor" } } };

  it("расширение, копия, литерал с приведением и сериализация → invalid_envelope, записей 0", () => {
    setup();
    for (const [name, forged] of k.subjects.forged(k.subjects.cli("th-3"))) {
      expect(view(forged), name).toMatchObject(unknownActor);
    }
    expect(written()).toEqual([0, 0]);
  });

  it("свидетельство другого экземпляра, даже с верным доказательством владельца → invalid_envelope, записей 0", () => {
    setup();
    const other = createSubjectBoundary({ nodeId: "node-1", ownerId: "owner" });
    const envelope = { command_id: "01930000-0000-7000-9000-0000000000c2", name: "view.filter", scope: { project: "p1" }, payload: {} };
    const issued = other.evidence("rpc", { proof: k.subjects.proof(envelope) });
    if (!issued.ok) throw new Error(issued.error.code);
    expect(view(issued.evidence, envelope.command_id)).toMatchObject(unknownActor);
    expect(written()).toEqual([0, 0]);
    expect(k.row("SELECT count(*) n FROM approval")).toEqual({ n: 0 });
  });
});

describe("идентификатор владельца экземпляра границы", () => {
  it.each(["rpc-unverified", "attempt:1"])("«%s»: запрос с доказательством → invalid_envelope, записей 0", (ownerId) => {
    setup({ boundary: { ownerId } });
    const envelope = { command_id: "01930000-0000-7000-9000-0000000000c3", name: "view.filter", scope: { project: "p1" }, payload: {} };
    expect(view(k.subjects.rpc(k.subjects.proof(envelope)), envelope.command_id))
      .toMatchObject({ status: "rejected", error: { code: "invalid_envelope", params: { field: "actor.id" } } });
    expect(written()).toEqual([0, 0]);
  });
});

describe("обвязка тестов: свидетельство по описанию субъекта", () => {
  it("берёт свидетельство того транспорта, который такого субъекта выдаёт", () => {
    setup();
    expect(k.execute("task.pause", { scope: { task: "t1" } }).status).toBe("ok");
    expect(k.execute("view.filter", { actor: ANON, scope: { project: "p1" } }).status).toBe("ok");
    expect(k.execute("view.filter", { actor: agent("dev"), scope: { project: "p1" } }).status).toBe("ok");
    expect(actors()).toMatchObject([
      { kind: "user", id: "owner", assurance: "A2", env_mode: "P" },
      { kind: "user", id: "cli-unverified", via: "cli" },
      { kind: "agent", id: "dev", assurance: "A1attested", attempt_id: "att-dev", thread_ref: THREAD("th-dev") },
    ]);
    expect(k.row("SELECT block_reason FROM task WHERE id = 't1'")).toEqual({ block_reason: "paused_by_owner" });
  });
});

describe("агент на чужом канале непредставим (T1401)", () => {
  /** Тред `th-d`: идущая текущая попытка `att-d` с постоянным идентификатором. */
  function executor(): void {
    setup();
    attempt("t1", "att-d", "th-d");
    k.subjects.permanent("att-d", "d");
  }
  const established = (evidence: ChannelEvidence) => k.uow.read((reader) => k.subjects.boundary.establish(reader, evidence));

  it.each([
    ["cli", () => k.subjects.cli("th-d"), "user"], ["rpc", () => k.subjects.rpc(), "user"],
    ["automation", () => k.subjects.automation("scheduler"), "automation"], ["peer", () => k.subjects.peer("node-2"), "peer_node"],
  ] as const)("канал %s: без попытки и основания, основание не читается", (_channel, issue, kind) => {
    executor();
    const evidence = issue();
    const reads = vi.spyOn(k.st.port, "all");
    const found = established(evidence);
    expect(found).toMatchObject({ ok: true, subject: { actor: { kind }, basis: undefined } });
    expect(found.ok && found.subject.actor.attempt_id).toBeUndefined();
    expect(reads).not.toHaveBeenCalled();
    // Контроль наблюдения: тот же тред через `tool` основание читает один раз.
    established(k.subjects.tool("th-d"));
    expect(reads).toHaveBeenCalledTimes(1);
  });

  it("свидетельству панели тред и провайдер передать нельзя", () => {
    executor();
    // @ts-expect-error — канал панели принимает только доказательство
    const issued = k.subjects.boundary.evidence("rpc", { threadId: "th-d", provider: "claude-code" });
    expect(issued.ok && issued.evidence).not.toHaveProperty("threadId");
    expect(issued.ok && issued.evidence).not.toHaveProperty("provider");
  });

  it("свидетельству автоматизации тред и провайдер передать нельзя", () => {
    executor();
    // @ts-expect-error — способность принимает только имя политики
    const issued = k.subjects.boundary.automation("scheduler", { threadId: "th-d", provider: "claude-code" });
    expect(issued.ok && issued.evidence).not.toHaveProperty("threadId");
    expect(issued.ok && issued.evidence).not.toHaveProperty("provider");
  });

  it("свидетельству узла тред и провайдер передать нельзя", () => {
    executor();
    // @ts-expect-error — способность принимает только идентификатор узла
    const issued = k.subjects.boundary.peer(k.subjects.credential("node-2"), { threadId: "th-d", provider: "claude-code" });
    expect(issued.ok && issued.evidence).not.toHaveProperty("threadId");
    expect(issued.ok && issued.evidence).not.toHaveProperty("provider");
  });

  it.each(["rpc", "cli", "automation", "peer"] as const)("копия свидетельства `tool` с каналом %s → invalid_envelope, записей 0", (channel) => {
    executor();
    expect(view(k.subjects.rechannel(k.subjects.tool("th-d"), channel))).toMatchObject({ status: "rejected", error: { code: "invalid_envelope" } });
    expect(written()).toEqual([0, 0]);
  });

  it.each(["ui", "cli", "scheduler", "federation"] as const)("субъект-литерал агента через %s вместо свидетельства → invalid_envelope, записей 0", (via) => {
    executor();
    expect(view(literalAgent(via, "att-d"))).toMatchObject({ status: "rejected", error: { code: "invalid_envelope", params: { field: "actor" } } });
    expect(written()).toEqual([0, 0]);
  });
});

describe("виды области автоматизации — до проверки права (P3B-05c, проверка (4а))", () => {
  let looked = 0;
  /** Приложение с операциями заморозки и чтения; слой роли — слой политики, как подключит P6A-12. */
  function policyApp() {
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registry.registerOperation("test.freeze", (ctx) => {
      // Запись в форме заморозки (`orchestration/stop/freeze.ts`): сам модуль ядру приложения не виден.
      const [kind, id] = Object.entries(ctx.envelope.scope)[0] as [string, string];
      putMeta(ctx.tx, `freeze_new:${kind}:${id}`, "1", { now: ctx.now, createdBy: "test" });
      return { entityRefs: [] };
    }, "freeze_new");
    registry.registerOperation("test.look", () => ((looked += 1), { entityRefs: [] }), "task.view");
    const guard = createPermissionGuard({
      loadSnapshot: (request) => ({ layers: { ...OPEN_LAYERS, role: policyLayer(request.actor.id) }, invariantClass: "ordinary" }),
    }).forExecute;
    let id = 0;
    const app = createApplication({
      uow: k.uow, registry, guard, originNodeId: "node-1", now: () => k.clock.now, reportPersistFailure: () => undefined,
      newId: () => `01930000-0000-7000-8007-${String(++id).padStart(12, "0")}`, boundary: k.subjects.boundary,
    });
    let command = 0;
    return (policy: string, name: string, scope: CommandScope, command_id = `01930000-0000-7000-8008-${String(++command).padStart(12, "0")}`) =>
      app.execute({ command_id, name, scope, payload: {}, issued_at: 1, correlation_id: "corr" }, k.subjects.automation(policy));
  }
  const frozen = () => k.rows<{ key: string }>("SELECT key FROM meta WHERE key LIKE 'freeze_new:%' ORDER BY key").map((row) => row.key);
  const refusal = denied("not_granted", false);

  it.each<[string, CommandScope, string]>([
    ["commissar", { campaign: "c1" }, "freeze_new:campaign:c1"],
    ["commissar", { project: "p1" }, "freeze_new:project:p1"],
    ["reconcile", { node: "n2" }, "freeze_new:node:n2"],
  ])("%s замораживает область %j", (policy, scope, key) => {
    setup();
    expect(policyApp()(policy, "test.freeze", scope).status).toBe("ok");
    expect(frozen()).toEqual([key]);
  });

  it.each<[string, string, CommandScope]>([
    ["commissar", "test.freeze", { node: "n2" }],
    ["commissar", "test.freeze", { campaign: "c1", node: "n2" }],
    ["reconcile", "test.freeze", { project: "p1" }],
    ["scheduler", "test.look", {}],
    ["scheduler", "test.look", { project: "p1" }],
  ])("%s, %s, область %j → not_granted: событий и изменений 0, строка команды одна", (policy, name, scope) => {
    setup();
    const run = policyApp();
    const first = run(policy, name, scope, "01930000-0000-7000-8008-0000000000aa");
    expect(first).toMatchObject(refusal);
    expect(written()).toEqual([1, 0]);
    expect(frozen()).toEqual([]);
    // Отказ постоянный и сохранён: повтор отдаёт его же, записей не прибавляется.
    expect(run(policy, name, scope, "01930000-0000-7000-8008-0000000000aa")).toStrictEqual(first);
    expect(written()).toEqual([1, 0]);
  });

  // Действие `task.view` есть у всех трёх политик: отклонить команду здесь может только сверка вида (D826).
  it.each(["scheduler", "commissar", "reconcile"])("%s, область «узел + проект» → not_granted, обработчик не вызван, событий 0", (policy) => {
    setup();
    looked = 0;
    const run = policyApp();
    expect(run(policy, "test.look", { task: "t1" }).status).toBe("ok");
    expect(looked).toBe(1);
    expect(run(policy, "test.look", { node: "n2", project: "p1" })).toMatchObject(refusal);
    expect(looked).toBe(1);
    expect(written()).toEqual([2, 1]);
  });

  it("установление без области команды автоматизации не пропускает", () => {
    setup();
    const found = k.uow.read((reader) => k.subjects.boundary.establish(reader, k.subjects.automation("scheduler")));
    expect(found).toMatchObject({ ok: true, subject: { denied: "not_granted" } });
  });

  it("у прочих субъектов вида области нет: пустая область проходит", () => {
    setup();
    const found = k.uow.read((reader) => k.subjects.boundary.establish(reader, k.subjects.cli(), {}));
    expect(found).toMatchObject({ ok: true });
    expect(found).not.toHaveProperty("subject.denied");
  });
});

describe("отложенный отказ по виду области идёт после поиска повтора (P3B-05c, D824)", () => {
  const ID = "01930000-0000-7000-8009-0000000000aa";
  function app(boundary: SubjectBoundary = k.subjects.boundary) {
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    registry.registerOperation("test.look", () => ({ entityRefs: [] }), "task.view");
    const guard = createPermissionGuard({ loadSnapshot: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary" }) }).forExecute;
    let id = 0;
    const composed = createApplication({
      uow: k.uow, registry, guard, originNodeId: "node-1", now: () => k.clock.now, reportPersistFailure: () => undefined,
      newId: () => `01930000-0000-7000-800a-${String(++id).padStart(12, "0")}`, boundary,
    });
    return (scope: CommandScope) =>
      composed.execute({ command_id: ID, name: "test.look", scope, payload: {}, issued_at: 1, correlation_id: "corr" }, k.subjects.automation("scheduler"));
  }
  /** Политика «до сужения»: та же граница, но установление всегда получает область из видов политики. */
  const wider = (): SubjectBoundary => ({
    ...k.subjects.boundary, establish: (reader, evidence) => k.subjects.boundary.establish(reader, evidence, { task: "t1" }),
  });

  it("повтор исполненной команды после сужения политики отдаёт прежний ok", () => {
    setup();
    const first = app(wider())({ project: "p1" });
    expect(first.status).toBe("ok");
    expect(app()({ project: "p1" })).toStrictEqual(first);
    expect(written()).toEqual([1, 1]);
  });

  it("повтор отказа — тот же ответ, строка команды одна", () => {
    setup();
    const run = app();
    const first = run({ project: "p1" });
    expect(first).toMatchObject(denied("not_granted", false));
    expect(run({ project: "p1" })).toStrictEqual(first);
    expect(written()).toEqual([1, 0]);
  });

  it("тот же command_id с другой областью → command_id_reused, а не отказ по виду", () => {
    setup();
    const run = app();
    expect(run({ node: "n2" }).status).toBe("ok");
    expect(run({ project: "p1" })).toMatchObject({ status: "rejected", error: { code: "command_id_reused" } });
    expect(written()).toEqual([1, 1]);
  });

  it("отказ по виду области идёт до проверки права: причина not_granted и при закрытых слоях", () => {
    setup();
    const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
    let asked = 0;
    registry.registerOperation("test.look", () => ({ entityRefs: [] }), "task.view");
    const composed = createApplication({
      uow: k.uow, registry, guard: () => ((asked += 1), { allowed: false, code: "explicit_deny" }), originNodeId: "node-1", now: () => k.clock.now,
      reportPersistFailure: () => undefined, newId: () => ID, boundary: k.subjects.boundary,
    });
    const run = composed.execute({ command_id: ID, name: "test.look", scope: { project: "p1" }, payload: {}, issued_at: 1, correlation_id: "corr" }, k.subjects.automation("scheduler"));
    expect(run).toMatchObject(denied("not_granted", false));
    expect(asked).toBe(0);
  });
});
