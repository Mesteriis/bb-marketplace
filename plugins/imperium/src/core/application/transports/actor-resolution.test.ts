// P3B-05, P3B-05d: субъект и уровень доверия по свидетельству канала (ADR-0006 §2, ADR-0011 §1а). Ожидания — литералы из
// карточки; хранилище, guard и execute настоящие, порты границы подставные.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOpsKit, fakePeerCredentials, OPEN_LAYERS, type Kit, REAL_FREEZE, PINNED, REAL_ATTEMPTS } from "../../../../tests/support/ops-kit.ts";
import type { OwnerProof } from "../assurance/owner-proof.ts";
import type { ChannelEvidence, CommandActor } from "../envelope.ts";
import { operationError } from "../errors.ts";
import { createApplication } from "../execute.ts";
import type { ResultError } from "../result.ts";
import { createEstimateOperations } from "../forecast/estimate-ops.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "../ops/register.ts";
import { createSnapshotLoader } from "../ops/snapshot.ts";
import { createPermissionGuard } from "../permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../permissions/vocab.ts";
import { createOperationRegistry } from "../registry.ts";
import { createUnitOfWork } from "../../storage/unit-of-work.ts";
import { checkedId, createSubjectBoundary, type EvidenceContexts, type Issue, type PeerCredentials, type SubjectBoundary, type SubjectBoundaryDeps } from "./actor-resolution.ts";

let kit: Kit;
beforeEach(() => {
  kit = createOpsKit();
  kit.seedCampaign("c1");
  kit.seedTask("x", { phase: "work" });
});
afterEach(() => kit.close());

/** Попытка `att-1` задачи `x` в треде `th-1` своего узла. */
function bind(state = "running", over: { task?: string; attempt?: string; thread?: string; node?: string } = {}) {
  const { task = "x", attempt = "att-1", thread = "th-1", node = "node-1" } = over;
  kit.seedAttempt(task, attempt, state);
  kit.st.port.run("UPDATE execution_attempt SET thread_node_id = ?, thread_id = ? WHERE id = ?", [node, thread, attempt]);
}

const deps = (over: Partial<SubjectBoundaryDeps> = {}): SubjectBoundaryDeps => ({
  nodeId: "node-1", ownerId: "owner-1", attestedProviders: () => ["claude-code"], actorIdOf: () => "exec-7", ...over,
});

/** Исход пары «свидетельство → установление»; `claimed_thread` — тред, заявленный CLI. */
type Resolution =
  | { readonly ok: true; readonly actor: CommandActor; readonly assurance: CommandActor["assurance"]; readonly claimed_thread?: string }
  | { readonly ok: false; readonly error: ResultError };

function through<T extends keyof EvidenceContexts>(boundary: SubjectBoundary, transport: T, ctx: EvidenceContexts[T]): Resolution {
  const issued = boundary.evidence(transport, ctx);
  if (!issued.ok) return issued;
  const found = boundary.establish(kit.st.port, issued.evidence);
  if (!found.ok) return { ok: false, error: operationError(found.code, found.params, { retryable: found.retryable }) };
  const { actor } = found.subject;
  const claimed = transport === "cli" ? actor.thread_ref?.localId : undefined;
  return { ok: true, actor, assurance: actor.assurance, ...(claimed === undefined ? {} : { claimed_thread: claimed }) };
}
const resolve = <T extends keyof EvidenceContexts>(transport: T, ctx: EvidenceContexts[T], over: Partial<SubjectBoundaryDeps> = {}) =>
  through(createSubjectBoundary(deps(over)), transport, ctx);
const tool = (ctx: { threadId?: unknown; provider?: unknown } = {}, over: Partial<SubjectBoundaryDeps> = {}) =>
  resolve("tool", { threadId: "th-1", provider: "claude-code", ...ctx }, over);
const actorOf = (resolution: Resolution): CommandActor => {
  if (!resolution.ok) throw new Error(`отказ: ${resolution.error.code}`);
  return resolution.actor;
};
const THREAD = { nodeId: "node-1", localId: "th-1" };
const UNBOUND = { kind: "agent", id: "thread:node-1:th-1", via: "tool", assurance: "A0", thread_ref: THREAD };

describe("CLI всегда A0 (проверка 2, ADR11:ASR-T1)", () => {
  it("BB_THREAD_ID даёт только claimed_thread: прав попытки нет даже при активной попытке в этом треде", () => {
    bind("running", { thread: "thr_x" });
    expect(resolve("cli", { env: { BB_THREAD_ID: "thr_x" } })).toStrictEqual({
      ok: true, assurance: "A0", claimed_thread: "thr_x",
      actor: { kind: "user", id: "cli-unverified", via: "cli", assurance: "A0", thread_ref: { nodeId: "node-1", localId: "thr_x" } },
    });
  });

  it.each([[{}], [{ BB_THREAD_ID: "" }], [{ BB_ATTEMPT_ID: "att-1", BB_ASSURANCE: "A2" }]])("без треда %o — субъект без ссылок", (env) => {
    expect(resolve("cli", { env })).toStrictEqual({
      ok: true, assurance: "A0", actor: { kind: "user", id: "cli-unverified", via: "cli", assurance: "A0" },
    });
  });

  it.each(["th 1", "th-1\u200b", "th\n"])("BB_THREAD_ID %j — отказ invalid_envelope", (BB_THREAD_ID) => {
    expect(resolve("cli", { env: { BB_THREAD_ID } })).toMatchObject({
      ok: false, error: { code: "invalid_envelope", params: { field: "actor.thread_ref" }, retryable: false },
    });
  });
});

describe("RPC: A2 только по проверенному на сервере OwnerProof (T203 F-01)", () => {
  const UNVERIFIED = { ok: true, assurance: "A0", actor: { kind: "user", id: "rpc-unverified", via: "ui", assurance: "A0" } };
  /** Установление подпись не проверяет: ему важно, что доказательство подано. */
  const proof = {} as OwnerProof;
  const pause = { command_id: "01930000-0000-7000-9fff-000000000002", name: "task.pause", scope: { task: "x" }, payload: {} };
  const paused = (evidence: ChannelEvidence, envMode: "P" | "G" = "P") => {
    const registry = createOperationRegistry();
    registry.registerOperation("task.pause", () => ({ entityRefs: [] }), "task.pause");
    const app = createApplication({
      uow: kit.uow, registry, guard: () => ({ allowed: true }), originNodeId: "node-1", now: () => 10_000, newId: () => "rpc-1",
      reportPersistFailure: () => undefined, boundary: kit.subjects.boundary, ownerProof: { ...kit.subjects.ownerProof, envMode: () => envMode },
    });
    return app.execute({ ...pause, issued_at: 1, correlation_id: "r" }, evidence);
  };

  it("без доказательства — A0, заявленные в вызове субъект и уровень не читаются", () => {
    const forged = { operation: "task.create", assurance: "A2", actor: { id: "owner-1", assurance: "A2" }, ownerProof: {} };
    expect(resolve("rpc", forged as object)).toStrictEqual(UNVERIFIED);
  });

  it("доказательство этой команды — A2 владельца со средой из проверки", () => {
    expect(resolve("rpc", { proof })).toStrictEqual({ ok: true, assurance: "A2", actor: { kind: "user", id: "owner-1", via: "ui", assurance: "A2" } });
    expect(paused(kit.subjects.rpc(kit.subjects.proof(pause)), "G").status).toBe("ok");
    expect(JSON.parse(kit.row("SELECT actor_json FROM event")!.actor_json as string)).toStrictEqual({
      kind: "user", id: "owner", via: "ui", assurance: "A2", env_mode: "G",
    });
  });

  it.each([["другой операции", "task.create"], ["без названной операции", ""]])("доказательство %s — отказ, записей 0", (_case, name) => {
    const evidence = kit.subjects.rpc(kit.subjects.proof({ ...pause, name }));
    expect(paused(evidence)).toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "bad_signature" } } });
    expect(kit.row("SELECT COUNT(*) AS n FROM event WHERE action = 'task.pause'")).toStrictEqual({ n: 0 });
    expect(kit.row("SELECT COUNT(*) AS n FROM command_log")).toStrictEqual({ n: 0 });
  });

  it.each(["attempt:att-1", "thread:node-1:th-1", "rpc-unverified", "cli-unverified", "o 1"])(
    "владелец с занятым или негодным идентификатором %j — отказ", (ownerId) => {
      expect(resolve("rpc", { proof }, { ownerId }))
        .toMatchObject({ ok: false, error: { code: "invalid_envelope", params: { field: "actor.id" } } });
    });

  it.each(["", "o\u200b1", "a".repeat(129)])("владелец с идентификатором негодной формы %j — отказ", (ownerId) => {
    expect(resolve("rpc", { proof }, { ownerId }))
      .toMatchObject({ ok: false, error: { code: "invalid_envelope", params: { field: "actor.id" } } });
  });
});

describe("tool: привязка только по треду от хоста (проверка 3)", () => {
  it("активная попытка и провайдер из списка attested — A1 attested этой попытки", () => {
    bind();
    expect(tool()).toStrictEqual({
      ok: true, assurance: "A1attested",
      actor: { kind: "agent", id: "exec-7", via: "tool", assurance: "A1attested", attempt_id: "att-1", thread_ref: THREAD, id_permanent: true },
    });
  });

  it("признак постоянного идентификатора ставится только значению от порта (P3B-05b, выход (7))", () => {
    bind();
    expect(actorOf(tool()).id_permanent).toBe(true);
    expect(actorOf(tool({}, { actorIdOf: () => undefined }))).not.toHaveProperty("id_permanent");
    expect(actorOf(tool({ threadId: "th-9" }))).not.toHaveProperty("id_permanent");
  });

  it.each(["queued", "dispatching", "running", "awaiting_input"])("состояние %s — попытка активна", (state) => {
    bind(state);
    expect(actorOf(tool()).attempt_id).toBe("att-1");
  });

  it.each(["none", "stop_requested", "stopped", "finished", "failed_agent", "failed_infra", "lost", "unknown", "superseded"])(
    "состояние %s — минимальные права без попытки", (state) => {
      bind(state);
      expect(tool()).toStrictEqual({ ok: true, assurance: "A0", actor: UNBOUND });
    });

  it.each(["offered", "completed", "withdrawn", "superseded"])("назначение в состоянии %s — минимальные права", (state) => {
    bind();
    kit.st.port.run("UPDATE assignment SET state = ?", [state]);
    expect(actorOf(tool())).toStrictEqual(UNBOUND);
  });

  it("назначение другой задачи под тем же номером прав не даёт", () => {
    bind();
    kit.st.port.run("UPDATE assignment SET task_id = 'y'");
    expect(actorOf(tool())).toStrictEqual(UNBOUND);
  });

  it("принятое, ещё не начатое назначение — попытка действует", () => {
    bind();
    kit.st.port.run("UPDATE assignment SET state = 'accepted'");
    expect(actorOf(tool()).attempt_id).toBe("att-1");
  });

  it("тред без записи попытки — минимальные права", () => {
    expect(actorOf(tool())).toStrictEqual(UNBOUND);
  });

  it("чужой тред не получает попытку", () => {
    bind("running", { thread: "th-other" });
    expect(actorOf(tool())).toStrictEqual(UNBOUND);
  });

  it("тред того же номера на другом узле — не тот же тред", () => {
    bind("running", { node: "node-2" });
    expect(actorOf(tool())).toStrictEqual(UNBOUND);
  });

  it("попытка, переставшая быть текущей у задачи, прав не даёт", () => {
    bind();
    kit.st.port.run("UPDATE task SET current_attempt_id = 'att-9'");
    expect(actorOf(tool())).toStrictEqual(UNBOUND);
  });

  it("две активные попытки в одном треде — ни одна не выбирается", () => {
    kit.seedTask("y", { phase: "work" });
    bind();
    bind("running", { task: "y", attempt: "att-2" });
    expect(tool()).toMatchObject({ ok: false, error: { code: "permission_denied", params: { reason: "basis_conflict" }, retryable: true } });
  });

  it.each(["acp-gemini", "codex", "pi", "mystery", "Claude-Code"])("провайдер %s вне разрешённого перечня — claimed", (provider) => {
    bind();
    expect(actorOf(tool({ provider }))).toMatchObject({ assurance: "A1claimed", attempt_id: "att-1" });
  });

  it.each(["acp-gemini", "acp-codex-acp", "pi", "mystery", "Claude-Code"])(
    "значение %j в перечне не повышает уровень неподтверждаемого поставщика", (value) => {
      bind();
      const boundary = createSubjectBoundary(deps({ attestedProviders: () => [value] }));
      expect(actorOf(through(boundary, "tool", { threadId: "th-1", provider: value })).assurance).toBe("A1claimed");
    });

  it.each([[() => [] as string[]], [undefined], [() => { throw new Error("read"); }]])("claude-code при перечне %o — claimed: ASR-T9 не пройден", (attestedProviders) => {
    bind();
    expect(actorOf(tool({}, { attestedProviders })).assurance).toBe("A1claimed");
  });

  // Понижение снято (P3B-05c, D395): уровень задаёт только ADR-0006 §2; идентификатор остаётся производным и непостоянным.
  it.each([[undefined], [() => undefined]])("attested-провайдер в списке, постоянного id нет (%o) — attested без id_permanent", (actorIdOf) => {
    bind();
    expect(actorOf(tool({}, { actorIdOf }))).toStrictEqual({
      kind: "agent", id: "attempt:att-1", via: "tool", assurance: "A1attested", attempt_id: "att-1", thread_ref: THREAD,
    });
  });

  // `attested` даёт только непустой перечень; своего умолчания у границы нет (D820, D824).
  it.each([[() => [] as string[]], [undefined]])("постоянного id нет и перечень %o — claimed", (attestedProviders) => {
    bind();
    expect(actorOf(tool({}, { actorIdOf: undefined, attestedProviders })).assurance).toBe("A1claimed");
  });

  it("порт постоянного идентификатора подключён — attested", () => {
    bind();
    expect(actorOf(tool({}, { actorIdOf: () => "exec-7" }))).toMatchObject({ id: "exec-7", assurance: "A1attested" });
  });

  // (4) Приставки и имена анонимных субъектов принадлежат разрешателю, порт их не выдаёт.
  it.each(["attempt:att-2", "thread:node-1:th-9", "rpc-unverified", "cli-unverified"])(
    "порт вернул занятый идентификатор %j — отказ", (taken) => {
      bind();
      expect(tool({}, { actorIdOf: () => taken })).toMatchObject({ ok: false, error: { code: "invalid_envelope", params: { field: "actor.id" } } });
    });

  it("смена перечня действует со следующей команды: граница читает его каждый раз (D820)", () => {
    bind();
    let listed: readonly string[] = [];
    const boundary = createSubjectBoundary(deps({ attestedProviders: () => listed }));
    const level = () => actorOf(through(boundary, "tool", { threadId: "th-1", provider: "claude-code" })).assurance;
    expect(level()).toBe("A1claimed");
    listed = ["claude-code"];
    expect(level()).toBe("A1attested");
    listed = [];
    expect(level()).toBe("A1claimed");
  });

  it("actor_id спрашивается по найденной попытке, а не по данным вызова", () => {
    bind();
    const asked: string[] = [];
    tool({ attempt_id: "att-9" } as object, { actorIdOf: (_reader, attempt) => (asked.push(attempt), "exec-7") });
    expect(asked).toStrictEqual(["att-1"]);
  });

  it("среда берётся из порта композиции", () => {
    bind();
    expect(actorOf(tool({}, { envMode: () => "G" })).env_mode).toBe("G");
  });

  it("сохраняет модель с пробелами и длиной больше 128 знаков", () => {
    const model = "Open model with a long deployment label for the independent review seat in the test catalogue, including an explicit revision and provider region";
    expect(createSubjectBoundary(deps()).evidence("tool", { threadId: "th-1", provider: "claude-code", model }))
      .toMatchObject({ ok: true, evidence: { model: "Open model with a long deployment label for the independent review seat in the test catalogue, including an explicit revision and provider region" } });
  });

  it.each([[undefined], [""], ["th 1"], ["th-1\u200b"], [7]])("threadId %j — отказ invalid_envelope", (threadId) => {
    expect(tool({ threadId })).toMatchObject({ ok: false, error: { code: "invalid_envelope", params: { field: "actor.thread_ref" } } });
  });

  it.each([[undefined], [""], ["claude-code "], [7]])("provider %j — отказ invalid_envelope", (provider) => {
    expect(tool({ provider })).toMatchObject({ ok: false, error: { code: "invalid_envelope", params: { field: "actor.provider" } } });
  });

  it.each(["exec 7", "p1\u200b", ""])("actor_id %j из порта — отказ invalid_envelope", (bad) => {
    bind();
    expect(tool({}, { actorIdOf: () => bad })).toMatchObject({ ok: false, error: { code: "invalid_envelope", params: { field: "actor.id" } } });
  });
});

describe("форма идентификатора (T257 R-19, N-04; T1252 п.2: значение не меняется)", () => {
  it.each([
    "p1", "thr_abc123", "0000000000ZZZZZZZZZZZZZZZZ", "01930000-0000-7000-8000-00000000ABCD", "a".repeat(128),
  ])("%s принимается без изменения", (value) => {
    expect(checkedId(value)).toBe(value);
  });

  it.each([
    "", " ", " p1", "p1 ", "p 1", "p1\t", "p1\n", "p1\u00a0", "p1\u200b", "p1\u200d", "\ufeffp1", "p1\u2060", "p1\u00ad",
    "p1\u3164", "p1\u034f", "p1\u0000", "a".repeat(129),
  ])("%j отклоняется", (value) => {
    expect(checkedId(value)).toBeUndefined();
  });

  it.each([[undefined], [null], [7], [{ toString: () => "p1" }]])("не строка %o отклоняется", (value) => {
    expect(checkedId(value)).toBeUndefined();
  });
});

/** Отказ не оставляет ни записей, ни событий (команда в `command_log` — не запись домена). */
function untouched() {
  expect(kit.row("SELECT COUNT(*) AS n FROM event")).toStrictEqual({ n: 0 });
  expect(kit.row("SELECT COUNT(*) AS n FROM evidence")).toStrictEqual({ n: 0 });
  expect(kit.row("SELECT COUNT(*) AS n FROM task")).toStrictEqual({ n: 1 });
  expect(kit.row("SELECT rev, availability FROM task")).toStrictEqual({ rev: 1, availability: "runnable" });
}

/** Тело клиента выдаёт себя за владельца с доказательством и за исполнителя попытки. */
const FORGED = { kind: "agent", id: "exec-7", via: "tool", assurance: "A2", attempt_id: "att-1", thread_ref: THREAD };
/** Субъект разрешателя как описание: в `execute` уходит свидетельство того же транспорта. */
const send = (actor: CommandActor, name: string, payload: unknown) => {
  const envelope = { command_id: "01930000-0000-7000-9fff-000000000001", name, scope: { task: "x" }, payload, issued_at: 1, correlation_id: "r", actor: FORGED };
  return kit.app.execute(envelope, kit.evidence(actor, envelope));
};
const report = (actor: CommandActor) => send(actor, "result.report", { result: "pass" });

describe("разрешённый субъект в execute: подмена в теле ничего не даёт", () => {
  it("исполнитель своей активной попытки отчитывается (положительный контроль)", () => {
    bind();
    expect(report(actorOf(tool())).status).toBe("ok");
    expect(kit.row("SELECT COUNT(*) AS n FROM evidence")).toStrictEqual({ n: 1 });
  });

  it("чужой тред — отказ, 0 записей и 0 событий", () => {
    bind("running", { thread: "th-other" });
    expect(report(actorOf(tool()))).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    untouched();
  });

  it("завершённая попытка — отказ, 0 записей и 0 событий", () => {
    bind("finished");
    expect(report(actorOf(tool()))).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    untouched();
  });

  it("claimed вне закрытого набора — отказ, 0 записей и 0 событий", () => {
    bind();
    expect(send(actorOf(tool({ provider: "codex" })), "task.update", { title: "чужое" }))
      .toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "claimed_closed_set" } } });
    untouched();
  });

  it("CLI из треда активной попытки — отказ, 0 записей и 0 событий", () => {
    bind();
    expect(report(actorOf(resolve("cli", { env: { BB_THREAD_ID: "th-1" } }))))
      .toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    untouched();
  });

  it("RPC с assurance A2 в теле без OwnerProof — до execute доходит A0", () => {
    const actor = actorOf(resolve("rpc", {}));
    expect(send(actor, "task.update", { title: "чужое" })).toMatchObject({ status: "rejected", error: { code: "permission_denied" } });
    untouched();
    expect(kit.execute("task.pause", { scope: { task: "x" }, actor }).status).toBe("ok");
    expect(JSON.parse(kit.row("SELECT actor_json FROM event")!.actor_json as string)).toStrictEqual({
      kind: "user", id: "rpc-unverified", via: "ui", assurance: "A0",
    });
  });
});

/** Приёмка, оценка и отчёт исполнителя: настоящий guard, загрузчик фактов и обработчики. */
function workApp() {
  const guard = createPermissionGuard({
    loadSnapshot: createSnapshotLoader({ profileLayers: () => ({ layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: "prof-1" }) }),
    ownerConfigured: () => true, ownerProofEnabled: true,
  }).forExecute;
  const authorize = authorizeWithGuard(guard);
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  registerCatalogOperations(registry, [
    ...createTaskCampaignOperations({ freeze: REAL_FREEZE, attempts: REAL_ATTEMPTS, executorPin: PINNED,
      authorize, acceptanceQuality: () => ({ review_complete: true, evidence_complete: true }),
    }),
    ...createEstimateOperations({
      originNodeId: "node-1", authorize,
      executorBinding: (_reader, actor, taskId) => (actor.id === "exec-7" && taskId === "x"
        ? { assignment_id: "as-x", assignment_rev: 1, epoch: 4, task_rev: 1, plan_rev: 0, fence: { epoch: 4, attempt: 1 } }
        : undefined),
    }),
  ]);
  let id = 0;
  const newId = () => `01930000-0000-7000-8004-${String(++id).padStart(12, "0")}`;
  const app = kit.application({
    uow: createUnitOfWork(kit.st.port, () => null), registry, guard, originNodeId: "node-1", now: () => 10, newId,
    reportPersistFailure: () => undefined,
  });
  return (name: string, task: string, payload: unknown, actor: CommandActor, expected_rev?: number, area: object = {}) => app.execute(
    { command_id: newId(), name, scope: { task, ...area }, payload, issued_at: 1, correlation_id: "r", ...(expected_rev === undefined ? {} : { expected_rev }) },
    actor,
  );
}

describe("что может исполнитель с постоянным идентификатором и без него", () => {
  const ESTIMATE = { plan_rev: 0, min_s: 60, likely_s: 120, max_s: 300, hard_bounds: false };
  const ACCEPT_AREA = { project: "p1", campaign: "c1" };
  const agent = (actorIdOf: SubjectBoundaryDeps["actorIdOf"]) => actorOf(tool({}, { actorIdOf, envMode: () => "P" }));
  const inReview = () => {
    bind();
    kit.st.port.run("UPDATE task SET phase = 'review'");
  };
  const nothingAccepted = () => {
    expect(kit.row("SELECT phase, rev FROM task")).toStrictEqual({ phase: "review", rev: 1 });
    expect(kit.row("SELECT COUNT(*) AS n FROM event")).toStrictEqual({ n: 0 });
  };
  const bindBoth = () => {
    bind();
    kit.seedTask("y", { phase: "work" });
    bind("running", { task: "y", attempt: "att-2", thread: "th-2" });
    kit.st.port.run("UPDATE assignment SET epoch = 4");
  };

  it("без него: приёмка отклонена правилом независимости — идентификатор не постоянный (P3B-05b)", () => {
    inReview();
    expect(workApp()("task.accept", "x", {}, agent(undefined), 1, ACCEPT_AREA)).toMatchObject({
      status: "rejected", error: { code: "permission_denied", params: { reason: "identity_not_permanent" } },
    });
    nothingAccepted();
  });

  it("с ним, но без записанных связей исполнителей: приёмка отклонена — доказательства независимости нет", () => {
    inReview();
    expect(workApp()("task.accept", "x", {}, agent(() => "exec-7"), 1, ACCEPT_AREA)).toMatchObject({
      status: "rejected", error: { code: "permission_denied", params: { reason: "snapshot_unavailable" } },
    });
    nothingAccepted();
  });

  it("с ним своя задача оценивается, чужая — отказ без записи и события", () => {
    bindBoth();
    const run = workApp();
    expect(run("task.estimate.set", "x", ESTIMATE, agent(() => "exec-7"), 0).status).toBe("ok");
    expect(run("task.estimate.set", "y", ESTIMATE, agent(() => "exec-7"), 0))
      .toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted" } } });
    expect(kit.rows("SELECT task_id FROM task_estimate")).toStrictEqual([{ task_id: "x" }]);
    expect(kit.row("SELECT COUNT(*) AS n FROM event WHERE action = 'task.estimated'")).toStrictEqual({ n: 1 });
  });

  it("без него оценка отклонена: привязки к назначению у производного идентификатора нет", () => {
    bind();
    expect(workApp()("task.estimate.set", "x", ESTIMATE, agent(undefined), 0))
      .toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "not_granted" } } });
    expect(kit.row("SELECT COUNT(*) AS n FROM event")).toStrictEqual({ n: 0 });
  });

  it("без него сообщение о результате принято", () => {
    bind();
    expect(workApp()("result.report", "x", { result: "pass" }, agent(undefined)).status).toBe("ok");
    expect(kit.row("SELECT COUNT(*) AS n FROM evidence")).toStrictEqual({ n: 1 });
  });
});

describe("выданного свидетельства не подделать (T217 R2-05, T1251-r1)", () => {
  const boundary = () => createSubjectBoundary(deps());
  const take = (issue: ReturnType<SubjectBoundary["evidence"]>): ChannelEvidence => {
    if (!issue.ok) throw new Error(issue.error.code);
    return issue.evidence;
  };
  const issued = (from: SubjectBoundary) => take(from.evidence("tool", { threadId: "th-1", provider: "claude-code" }));

  it("выданные всеми тремя транспортами опознаются", () => {
    const own = boundary();
    for (const evidence of [issued(own), take(own.evidence("cli", { env: {} })), take(own.evidence("rpc", {}))]) expect(own.owns(evidence)).toBe(true);
  });

  it.each<[string, (evidence: ChannelEvidence) => unknown]>([
    ["копия расширением с каналом панели", (evidence) => ({ ...evidence, channel: "rpc" })],
    ["копия без изменений", (evidence) => ({ ...evidence })],
    ["Object.assign в новый объект", (evidence) => Object.assign({}, evidence, { channel: "rpc" })],
    ["наследник через прототип", (evidence) => Object.create(evidence, { channel: { value: "rpc" } })],
    ["обёртка Proxy", (evidence) => new Proxy(evidence, {})],
    ["structuredClone", (evidence) => structuredClone(evidence)],
    ["через JSON", (evidence) => JSON.parse(JSON.stringify(evidence))],
    ["литерал", () => ({ channel: "rpc" })],
    ["не объект", () => "exec-7"],
    ["null", () => null],
  ])("%s — не выданное свидетельство", (_name, forge) => {
    const own = boundary();
    expect(own.owns(forge(issued(own)))).toBe(false);
  });

  it.each<[string, (evidence: Record<string, any>) => void]>([
    ["канал", (evidence) => { evidence.channel = "rpc"; }],
    ["узел", (evidence) => { evidence.nodeId = "node-2"; }],
    ["провайдера", (evidence) => { evidence.provider = "codex"; }],
    ["тред", (evidence) => { evidence.threadId = "th-9"; }],
    ["новое поле", (evidence) => { evidence.proof = {}; }],
  ])("выданный объект заморожен: изменить %s нельзя", (_name, change) => {
    const evidence = issued(boundary());
    expect(() => change(evidence)).toThrow(TypeError);
  });

  it("тип: копия расширением не присваивается ChannelEvidence", () => {
    const own = boundary();
    // @ts-expect-error — расширение теряет закрытый член типа
    const copy: ChannelEvidence = { ...issued(own), threadId: "th-9" };
    expect(own.owns(copy)).toBe(false);
  });
});

describe("тип ChannelEvidence (T217 R2-05: часть в пределах карточки)", () => {
  it("объект-литерал субъекта не присваивается ChannelEvidence", () => {
    const literal: CommandActor = { kind: "user", id: "owner", via: "ui", assurance: "A2" };
    // @ts-expect-error — брендированный тип строится только границей
    const branded: ChannelEvidence = literal;
    expect(branded).toBe(literal);
  });
});

describe("внутренние способности (P3B-05c, проверки (1), (2), (5), (6), (8))", () => {
  const established = (boundary: SubjectBoundary, issued: Issue) => {
    if (!issued.ok) return { ok: false as const, error: issued.error };
    return boundary.establish(kit.st.port, issued.evidence, { task: "x" });
  };
  const badId = { ok: false, error: { code: "invalid_envelope", params: { field: "actor.id" } } };
  const POLICIES = ["scheduler", "commissar", "reconcile"] as const;

  it.each(POLICIES)("способность «автоматизация» с политикой %s: идентификатор — имя без изменения, internal", (policy) => {
    const boundary = createSubjectBoundary(deps());
    expect(established(boundary, boundary.automation(policy))).toStrictEqual({
      ok: true, subject: { actor: { kind: "automation", id: policy, via: "scheduler", assurance: "internal" }, basis: undefined, proof: undefined },
    });
  });

  it.each(["worker", "s", "Commissar", "commissar "])("имя вне литерала «%s» → invalid_envelope", (policy) => {
    expect(createSubjectBoundary(deps()).automation(policy)).toMatchObject(badId);
  });

  it.each(["scheduler", "federation"])("внешняя функция свидетельств с транспортом %s → отказ и при приведении типа", (transport) => {
    const boundary = createSubjectBoundary(deps());
    const refusedTransport = { ok: false, error: { code: "invalid_envelope", params: { field: "transport" } } };
    // @ts-expect-error — внутренний канал внешней функции не называется
    expect(boundary.evidence(transport === "scheduler" ? "scheduler" : "federation", {})).toMatchObject(refusedTransport);
  });

  it("способность «узел» с удостоверением из реестра порта → peer_node n2, federation, A3", () => {
    const credentials = fakePeerCredentials();
    const boundary = createSubjectBoundary(deps({ peerCredentials: credentials.port }));
    expect(established(boundary, boundary.peer(credentials.issue("n2")))).toStrictEqual({
      ok: true, subject: { actor: { kind: "peer_node", id: "n2", via: "federation", assurance: "A3" }, basis: undefined, proof: undefined },
    });
  });

  it("удостоверение-литерал, копия настоящего и вызов без порта → отказ", () => {
    const credentials = fakePeerCredentials();
    const genuine = credentials.issue("n2");
    const boundary = createSubjectBoundary(deps({ peerCredentials: credentials.port }));
    expect(boundary.peer({ nodeId: "n2" })).toMatchObject(badId);
    expect(boundary.peer({ ...genuine })).toMatchObject(badId);
    expect(createSubjectBoundary(deps()).peer(genuine)).toMatchObject(badId);
  });

  it("порт берётся при создании: дописанный позже не действует, подменённый — тоже", () => {
    const credentials = fakePeerCredentials();
    const late = deps() as { peerCredentials?: PeerCredentials } & SubjectBoundaryDeps;
    const without = createSubjectBoundary(late);
    late.peerCredentials = credentials.port;
    expect(without.peer(credentials.issue("n2"))).toMatchObject(badId);
    const other = fakePeerCredentials();
    const bound = deps({ peerCredentials: credentials.port }) as { peerCredentials?: PeerCredentials } & SubjectBoundaryDeps;
    const boundary = createSubjectBoundary(bound);
    bound.peerCredentials = other.port;
    expect(boundary.peer(other.issue("n3"))).toMatchObject(badId);
    expect(boundary.peer(credentials.issue("n2"))).toMatchObject({ ok: true });
  });

  it("сбой порта удостоверений — отказ, а не исключение", () => {
    const boundary = createSubjectBoundary(deps({ peerCredentials: { nodeOf: () => { throw new Error("реестр недоступен"); } } }));
    expect(boundary.peer({})).toMatchObject(badId);
  });

  it("узел n2 с task.update → unknown_action_for_subject", () => {
    expect(kit.execute("task.update", { evidence: kit.subjects.peer("n2"), scope: { task: "x" }, payload: { title: "Новый" } }))
      .toMatchObject({ status: "rejected", error: { code: "permission_denied", params: { reason: "unknown_action_for_subject" } } });
  });

  it.each(POLICIES)("имя политики %s занято: исполнитель, владелец и узел его не получают", (name) => {
    bind();
    expect(tool({}, { actorIdOf: () => name })).toMatchObject(badId);
    const credentials = fakePeerCredentials();
    const boundary = createSubjectBoundary(deps({ ownerId: name, peerCredentials: credentials.port }));
    const panel = boundary.evidence("rpc", { proof: {} as OwnerProof });
    expect(established(boundary, panel)).toMatchObject({ ok: false, code: "invalid_envelope", params: { field: "actor.id" } });
    expect(boundary.panelOwner(panel.ok ? panel.evidence : undefined)).toBeUndefined();
    expect(boundary.peer(credentials.issue(name))).toMatchObject(badId);
  });
});
