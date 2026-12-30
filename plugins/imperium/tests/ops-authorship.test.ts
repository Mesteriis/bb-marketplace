// ADR-0006 D122, T638-01. Настоящие execute, guard, журнал, миграции и C-QUALITY-1.
import { vi, afterEach, beforeEach, expect, it } from "vitest";
import { agent as kitAgent, ANON, createOpsKit, OPEN_LAYERS, OWNER, type DescribedApplication, type Kit, REAL_FREEZE, PINNED } from "./support/ops-kit.ts";
import { validEvidenceInput } from "./support/quality-evidence.ts";
import { shownPayload } from "./support/shown-payload.ts";
import { unsealProfileRevision } from "./support/unseal-profile-revision.ts";
import { evidenceComplete, validateEvidence } from "../src/core/quality/index.ts";
import type { CommandActor } from "../src/core/application/envelope.ts";
import { createOperationRegistry } from "../src/core/application/registry.ts";
import { failed, type Result } from "../src/core/application/result.ts";
import type { OperationError } from "../src/core/application/errors.ts";
import { separationDenial } from "../src/core/application/permissions/separation.ts";
import { computeEventHashV2, verifyChain } from "../src/core/storage/hash-chain.ts";
import { effectiveRight } from "../src/core/application/permissions/effective.ts";
import { createPermissionGuard } from "../src/core/application/permissions/guard.ts";
import { PERMISSION_ACTIONS } from "../src/core/application/permissions/vocab.ts";
import { loadFacts, createSnapshotLoader } from "../src/core/application/ops/snapshot.ts";
import { authorizeWithGuard, createTaskCampaignOperations, registerCatalogOperations } from "../src/core/application/ops/register.ts";
import { historySlice } from "../src/core/application/ops/author-history.ts";
import { taskAccept, type TaskOperationDeps } from "../src/core/application/ops/task.ts";
import { recordCommand } from "../src/core/storage/command-log.ts";
import { recordExecutor } from "../src/core/application/ops/authors.ts";
import { appendEvent } from "../src/core/storage/journal.ts";
import { attemptProgress } from "../src/core/orchestration/dispatch/attempt-progress.ts";

/** Агент с постоянным идентификатором (P3B-05b): без признака приёмка агентом недоказуема. */
const agent = (...args: Parameters<typeof kitAgent>): CommandActor => ({ ...kitAgent(...args), id_permanent: true });
let k: Kit, app: DescribedApplication, serial: number;
/** Зависимости операций последней сборки: обработчику `task.accept` напрямую. */
let acceptDeps: TaskOperationDeps;
let reviewed: boolean, proved: boolean, missing: boolean;
const scope = { task: "task-1" };
const cmd = "01930000-0000-7000-9000-0000000000aa";
const next = () => "01930000-0000-7000-8000-" + String(++serial).padStart(12, "0");
const profile = (id: string) => id === "dev" ? "prof-new" : "prof-" + id;

let qualityCalls = 0;
const nested = vi.fn();
function quality() {
  qualityCalls++;
  const record = validateEvidence(validEvidenceInput());
  if (!record.ok) throw Error("Неверное доказательство");
  return { review_complete: reviewed, evidence_complete: evidenceComplete({
    task_id: "task-1", candidate_sha: "abc1234",
    criteria: [{ id: "c", task_id: "task-1", version: 1, text: "Условие", mandatory: true, changed_by: null }],
    evidence: proved ? [{ record: record.value, covers: [{ criterion_id: "c", criterion_version: 1, criterion_text: "Условие" }] }] : [],
  }) };
}

function authorProfile(mode: string, actor: CommandActor) {
  if (mode === "no-author-profile" || actor.kind === "user") return undefined;
  return profile(actor.id);
}

function layers(id: string) {
  if (id === "limited") return { ...OPEN_LAYERS, role: { allow: [{ action: "task.update" as const }] } };
  if (id === "scoped") return { ...OPEN_LAYERS, role: { allow: [{ action: "task.update" as const },
    { action: "acceptance.record" as const, scope: { project: "p1", campaign: "c1", task: "task-1" } }] } };
  if (id === "blocked") return { ...OPEN_LAYERS, role: { allow: "all" as const, deny: [{ action: "acceptance.record" as const, scope: { project: "p1" } }] } };
  if (id === "hidden") return { ...OPEN_LAYERS, role: { allow: [{ action: "task.update" as const, scope }] } };
  return OPEN_LAYERS;
}

function source(mode: string, flags: unknown) {
  if (mode === "disabled") return {};
  return { acceptanceQuality: flags ? () => flags as ReturnType<typeof quality> : mode === "no-quality" ? () => undefined : quality, recordAcceptance: () => ({}) };
}

function application(mode = "normal", flags?: unknown): DescribedApplication {
  const loadSnapshot = createSnapshotLoader({ ...(mode === "no-controller" ? {} : { controllerNodeId: "node-1" }), profileLayers: ({ actor }) => ({
    layers: layers(actor.id),
    invariantClass: "ordinary", ...(missing || actor.kind === "user" ? {} : { profileId: mode === "bad-profile" ? flags as string : actor.id === "twin" ? "prof-coord" : profile(actor.id) }),
  }) });
  const guard = createPermissionGuard({ loadSnapshot,
    ownerConfigured: () => true, ownerProofEnabled: true }).forExecute;
  const registry = createOperationRegistry({ actions: PERMISSION_ACTIONS });
  acceptDeps = { freeze: REAL_FREEZE, attempts: attemptProgress, executorPin: PINNED,
    ...source(mode, mode === "bad-profile" ? undefined : flags),
    authorize: (ctx, action) => {
      nested(action);
      if (mode === "no-permission" && action === "acceptance.record") return { allowed: true };
      return authorizeWithGuard(guard)(ctx, action);
    },
    profileIdOf: ctx => authorProfile(mode, ctx.actor),
  };
  registerCatalogOperations(registry, createTaskCampaignOperations(acceptDeps));
  const deps = { registry, guard, uow: k.uow, originNodeId: "node-1", now: () => 10_000,
    newId: next, reportPersistFailure: () => { throw Error("Не записан отказ"); } };
  const described = k.application(deps);
  return { execute: (raw, actor) => whileActive(actor as CommandActor, () => described.execute(raw, actor)) };
}

/** Ставит строкам значение на время команды; возвращает откат. */
function hold(table: "assignment" | "execution_attempt", column: "state" | "execution_state", value: string, ids: readonly string[]): () => void {
  const before = ids.flatMap((id) => k.rows<{ id: string; value: string }>(`SELECT id, ${column} AS value FROM ${table} WHERE id = ?`, [id]));
  const set = (id: string, next: string) => void k.st.port.run(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, [next, id]);
  for (const row of before) set(row.id, value);
  return () => { for (const row of before) set(row.id, row.value); };
}

/** Делает попытку текущей у задачи; указатель, переставленный самой командой, откат не трогает. */
function point(task: string, attempt: string): () => void {
  const current = k.row<{ id: string | null }>("SELECT current_attempt_id AS id FROM task WHERE id = ?", [task])?.id ?? null;
  k.st.port.run("UPDATE task SET current_attempt_id = ? WHERE id = ?", [attempt, task]);
  return () => void k.st.port.run("UPDATE task SET current_attempt_id = ? WHERE id = ? AND current_attempt_id = ?", [current, task, attempt]);
}

const ids = (sql: string, params: string[]) => k.rows<{ id: string }>(sql, params).map((row) => row.id);

/** Переводит названную субъектом попытку в идущую текущую; возвращает откат всего изменённого. */
function activate(actor: CommandActor): () => void {
  const attempt = actor.attempt_id ?? "";
  const row = k.row<{ task_id: string; assignment_id: string }>("SELECT task_id, assignment_id FROM execution_attempt WHERE id = ?", [attempt]);
  if (row === undefined) return () => {};
  // Живое назначение у задачи одно: на время команды другое уступает ему.
  const others = ids("SELECT id FROM assignment WHERE task_id = ? AND id <> ? AND state IN ('offered', 'accepted', 'active')", [row.task_id, row.assignment_id]);
  // Две идущие попытки одного треда — конфликт оснований: прочие попытки треда на это время не идут.
  const parallel = ids("SELECT id FROM execution_attempt WHERE thread_id = ? AND id <> ?", [actor.thread_ref?.localId ?? "", attempt]);
  const undo = [
    hold("assignment", "state", "completed", others), hold("execution_attempt", "execution_state", "finished", parallel),
    hold("execution_attempt", "execution_state", "running", [attempt]), hold("assignment", "state", "active", [row.assignment_id]),
    point(row.task_id, attempt),
  ];
  return () => { for (const back of undo.reverse()) back(); };
}

/**
 * Основание даёт только идущая текущая попытка (P3B-05d, правило (а)): на время команды попытка субъекта такова,
 * затем состояния, назначения и указатель задачи возвращаются.
 */
function whileActive<T>(actor: CommandActor, act: () => T): T {
  const restore = activate(actor);
  try {
    return act();
  } finally {
    restore();
  }
}

function bind(actor_id: string, attempt_id = "att-dev", assignment_id = "as-old") {
  k.uow.run(tx => appendEvent(tx, {
    id: next(), originNodeId: "node-1", sourceTs: 1, receivedTs: 1, confidence: "observed",
    actor: { kind: "user", id: "dispatcher" }, action: "executor.assigned", result: "ok", correlationId: "corr",
    entityRefs: [{ type: "task", id: "task-1", rev: 2 }],
    payload: { task_id: "task-1", assignment_id, attempt_id, actor_id },
  }));
}

function execute(actor: CommandActor, name: string, payload: unknown, command_id = next()) {
  return app.execute({ command_id, name, payload, scope, issued_at: 1, correlation_id: "corr" }, actor);
}
/** Ревизия и отпечаток показанного, названные командой: повтор того же `command_id` обязан назвать те же. */
const named = new Map<string, { readonly rev: number; readonly payload: ReturnType<typeof shownPayload> }>();
const AREA = { task: "task-1", project: "p1", campaign: "c1" };
const revision = () => k.row<{ rev: number }>("SELECT rev FROM task WHERE id='task-1'")?.rev ?? 1;
/** Приёмка — отдельной операцией в полной области и с ревизией задачи (P7-06b). */
const accept = (actor = agent("qa"), id = next()) => {
  if (!named.has(id)) named.set(id, { rev: revision(), payload: shownPayload(k.st.port, AREA.task) });
  const { rev, payload } = named.get(id)!;
  return app.execute({ command_id: id, name: "task.accept", payload, scope: AREA, expected_rev: rev, issued_at: 1, correlation_id: "corr" }, actor);
};
/** Отказ первичного допуска: прежний `self_acceptance_denied` приходит отсюда (P7-06b, выход (3б)). */
const OWN = { code: "permission_denied", params: { reason: "separation_violation" } };
const state = () => k.row("SELECT phase, rev FROM task WHERE id='task-1'");
const logged = () => k.row("SELECT count(*) n FROM command_log WHERE command_id=?", [cmd]);
const dev = { ...agent("dev", "A1attested", "new-thread"), attempt_id: "att-new" };

beforeEach(() => {
  k = createOpsKit();
  named.clear();
  serial = qualityCalls = 0;
  reviewed = proved = true;
  missing = false;
  app = application();
  k.seedCampaign("c1");
  k.seedTask("task-1", { phase: "work" });
  k.st.port.run("UPDATE task SET rev=2");
  k.seedAttempt("task-1", "att-dev", "finished", { assignment: "as-old" });
  k.st.port.run("UPDATE assignment SET state='completed' WHERE id='as-old'");
  k.seedAttempt("task-1", "att-coord", "finished", { no: 2 });
  k.st.port.run("INSERT INTO agent_profile_revision (id,profile_id,rev_no,state,content_hash,body_json,created_at,updated_at,created_by) VALUES ('rev-1','prof-exec',1,'published','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','{}',1,1,'seed')");
  bind("other", "att-coord", "as-task-1");
});
afterEach(() => k.close());
function review() {
  expect(execute(agent("coord"), "task.transition", { to: "review" })).toMatchObject({ status: "ok", new_rev: 3 });
}

it("T638-01: смена профиля, попытки, треда и исполнителя не стирает автора", () => {
  bind("dev");
  bind("second");
  review();
  expect(accept(dev, cmd)).toMatchObject({ error: { ...OWN, retryable: false } });
  expect(accept(dev, cmd).error).toMatchObject(OWN);
  expect(logged()).toEqual({ n: 1 });
  expect(state()).toEqual({ phase: "review", rev: 3 });
});

it.each([0, 499, 500, 501])("только автор отчёта, после него ещё %i отчётов", count => {
  bind("worker");
  const report = (id: string) => execute({ ...agent(id), attempt_id: "att-dev" }, "result.report", { result: "pass" });
  expect(report("dev").status).toBe("ok");
  for (let i = 0; i < count; i++) expect(report("other").status).toBe("ok");
  review();
  expect(accept(dev).error).toMatchObject(OWN);
  expect(state()).toEqual({ phase: "review", rev: 3 });
});

it.each(["attempt:att-dev", "thread:thr-1"])("D417: связь с производным идентификатором %s — неполное покрытие, приёмки нет", derived => {
  bind(derived);
  review();
  expect(accept(agent("exec-8"), cmd)).toMatchObject({ error: { code: "permission_denied", retryable: true, params: { reason: "snapshot_unavailable" } } });
  expect(state()).toEqual({ phase: "review", rev: 3 });
  expect(logged()).toEqual({ n: 0 });
});

it("D417: та же проба со связью постоянным идентификатором — принято", () => {
  bind("exec-7");
  review();
  expect(accept(agent("exec-8"), cmd)).toMatchObject({ status: "ok", new_rev: 4 });
  expect(state()).toEqual({ phase: "accepted", rev: 4 });
});

it("без связи нет записи, восстановление и повтор дают независимую приёмку", () => {
  review();
  expect(accept(agent("qa"), cmd)).toMatchObject({ error: { retryable: true, params: { reason: "snapshot_unavailable" } } });
  expect(logged()).toEqual({ n: 0 });
  bind("dev");
  expect(accept(agent("qa"), cmd)).toMatchObject({ status: "ok", new_rev: 4 });
  expect(state()).toEqual({ phase: "accepted", rev: 4 });
  const row = k.row<{ payload_json: string }>("SELECT payload_json FROM event WHERE command_id=?", [cmd]);
  expect(JSON.parse(row!.payload_json).acceptance).toMatchObject({
    action: "acceptance.record", class: "govern", env_mode: "P", independence: "advisory",
  });
});

it.each(["foreign", "missing", "conflict", "blank"])("недостоверная история %s", kind => {
  bind(kind === "blank" ? " " : "dev");
  review();
  if (kind === "foreign") k.st.port.run("UPDATE assignment SET task_id='beta' WHERE id='as-old'");
  if (kind === "missing") k.st.port.run("DELETE FROM assignment WHERE id='as-old'");
  if (kind === "conflict") bind("qa", "att-dev", "as-task-1");
  expect(accept(agent("qa"), cmd)).toMatchObject({ error: { retryable: true, params: { reason: "snapshot_unavailable" } } });
  expect(logged()).toEqual({ n: 0 });
  expect(state()).toEqual({ phase: "review", rev: 3 });
});

it("недоступный профиль приёмщика допускает повтор", () => {
  bind("dev");
  review();
  missing = true;
  expect(accept(agent("qa"), cmd)).toMatchObject({ error: { retryable: true, params: { reason: "snapshot_unavailable" } } });
  expect(logged()).toEqual({ n: 0 });
  missing = false;
  expect(accept(agent("qa"), cmd).new_rev).toBe(4);
});

it("границы прав и независимости, включая A2", () => {
  bind("owner");
  review();
  for (const actor of [ANON, agent("qa", "A1claimed"), { kind: "peer_node", via: "federation", id: "n", assurance: "A3" } as const]) {
    expect(accept(actor).error?.code).toBe("permission_denied");
  }
  expect(accept(agent("limited")).error).toMatchObject({ code: "permission_denied", params: { reason: "not_granted" } });
  for (const actor of [OWNER, { ...agent("coord"), attempt_id: "att-new" }, agent("exec")]) {
    expect(accept(actor).error).toMatchObject(OWN);
  }
  // Назвать чужую попытку основание не даёт: совпадение попытки с авторской проверяется самой функцией права.
  direct({ ...agent("qa"), attempt_id: "att-dev" }, "separation_violation");
  expect(state()).toEqual({ phase: "review", rev: 3 });
});

it("нет проверки или доказательств — перехода нет", () => {
  bind("dev");
  review();
  reviewed = false;
  expect(accept().error?.code).toBe("acceptance_not_permitted");
  reviewed = true;
  proved = false;
  expect(accept().error?.code).toBe("acceptance_not_permitted");
  expect(state()).toEqual({ phase: "review", rev: 3 });
});

it("доверенное закрепление исполнителя откатывается вместе с транзакцией", async () => {

  const input = {
    id: next(), originNodeId: "node-1", sourceTs: 1, receivedTs: 1,
    actor: { kind: "user", id: "dispatcher" }, correlationId: "corr",
  };
  const link = { task_id: "task-1", assignment_id: "as-old", attempt_id: "att-dev", actor_id: "dev" };
  expect(() => k.uow.run(tx => {
    recordExecutor(tx, input, link);
    throw Error("Откат");
  })).toThrow("Откат");
  expect(k.row("SELECT id FROM event WHERE id=?", [input.id])).toBeUndefined();
  expect(() => k.uow.run(tx => recordExecutor(tx, input, { ...link, assignment_id: "as-task-1" }))).toThrow();
  k.uow.run(tx => recordExecutor(tx, input, link));
  review();
  expect(accept(dev).error).toMatchObject(OWN);
});

it("отчёт с попыткой вне истории задачи делает снимок недостоверным", () => {
  bind("dev");
  review();
  k.uow.run(tx => appendEvent(tx, {
    id: next(), originNodeId: "node-1", sourceTs: 1, receivedTs: 1, confidence: "reported",
    actor: { kind: "agent", id: "worker" }, action: "result.report", result: "ok", correlationId: "corr",
    entityRefs: [{ type: "task", id: "task-1", rev: 3 }],
    payload: { task_id: "task-1", attempt_id: "gone", author: { actor_id: "worker", attempt_id: "gone" } },
  }));
  expect(accept()).toMatchObject({ error: { retryable: true, params: { reason: "snapshot_unavailable" } } });
});

function direct(actor: CommandActor, reason: string, ...nodes: [controller?: string]) {
  const controller = nodes.length ? nodes[0] : "node-1";
  const loadSnapshot = createSnapshotLoader({ controllerNodeId: controller, profileLayers: () => ({
    layers: OPEN_LAYERS, invariantClass: "ordinary", profileId: actor.id === "twin" ? "prof-coord" : profile(actor.id),
  }) });
  const guard = createPermissionGuard({ loadSnapshot, ownerConfigured: () => true,
    ownerProofEnabled: true }).forExecute;
  for (const action of ["acceptance.record", "review.verify"]) {
    for (const name of ["task.transition", action, "x"]) {
      const request = { name, action, actor, scope, attemptId: actor.attempt_id, now: 1, reader: k.st.port };
      if (reason === "snapshot_unavailable") expect(loadFacts(request, controller)).toBeUndefined();
      expect(guard(request)).toMatchObject(reason === "ok" ? { allowed: true } : { allowed: false, code: reason });
    }
  }
}

/** `code`: история отказывает первичным допуском, источник качества — обработчиком. */
function unavailable(actor = agent("qa"), history = true, code = history ? "permission_denied" : "acceptance_not_permitted") {
  if (history) direct(actor, "snapshot_unavailable");
  const prior = state();
  const events = k.row("SELECT count(*) n FROM event");
  for (let n = 0; n < 2; n++) {
    expect(accept(actor, cmd)).toMatchObject({
      status: "rejected", error: { code, retryable: true, params: { reason: "snapshot_unavailable" } },
    });
    expect(logged()).toEqual({ n: 0 });
    expect(state()).toEqual(prior);
    expect(k.row("SELECT count(*) n FROM event")).toEqual(events);
  }
}

function report(id: string) {
  expect(execute({ ...agent(id), attempt_id: "att-dev" }, "result.report", { result: "pass" }).status).toBe("ok");
}

it("T868-01: сохранён исход утраченного последнего отчёта", () => {
  bind("worker");
  review();
  report("dev");
  denied(dev);
  k.st.port.run("DROP TRIGGER event_no_delete");
  k.st.port.run("DELETE FROM event WHERE action='result.report'");
  unavailable(dev);
  unavailable();
});

it("T867-03: поздний автор после 501 чужого отчёта", () => {
  bind("worker");
  review();
  for (let i = 0; i < 501; i++) report("other");
  report("dev");
  expect(accept(dev).error).toMatchObject(OWN);
});

function redo(sender = OWNER) {
  expect(execute(OWNER, "task.transition", { to: "work" }).status).toBe("ok");
  const id = k.row<{ id: string }>("SELECT current_attempt_id id FROM task")!.id;
  k.st.port.run("UPDATE execution_attempt SET execution_state='finished' WHERE id=?", [id]);
  expect(execute(sender, "task.transition", { to: "review" }).status).toBe("ok");
  return id;
}

it("T867-01: удалённая средняя попытка с двумя ссылками", () => {
  bind("worker");
  review();
  const lost = redo(agent("coord"));
  bind("last", redo(agent("coord")), "as-task-1");
  unavailable();
  k.st.port.run("DELETE FROM execution_attempt WHERE id=?", [lost]);
  expect(state()).toEqual({ phase: "review", rev: 7 });
  unavailable();
});

it("T868-02: предыдущая попытка без закрепления сохранилась только в событии", () => {
  bind("worker");

  k.seedAttempt("task-1", "old", "finished", { no: 3 });
  expect(execute(OWNER, "task.transition", { to: "review" }).status).toBe("ok");
  bind("last", redo(), "as-task-1");
  k.st.port.run("DELETE FROM execution_attempt WHERE id='old'");
  unavailable();
});

it("после доработки первый отправитель остаётся автором", () => {
  bind("worker");
  review();
  bind("last", redo(), "as-task-1");
  expect(accept({ ...agent("coord"), attempt_id: "other" }).error).toMatchObject(OWN);
  expect(accept().new_rev).toBe(6);
});

it.each(["no-controller", "no-quality", "no-permission", "no-author-profile"])("нет данных %s", mode => {
  app = application(mode);
  bind("worker");
  review();
  unavailable(agent("qa"), mode === "no-author-profile", mode === "no-controller" || mode === "no-author-profile" ? "permission_denied" : "acceptance_not_permitted");
});

it.each([
  "UPDATE execution_attempt SET id=NULL WHERE id='att-dev'",
  "UPDATE assignment SET profile_revision_id='absent' WHERE id='as-old'",
  "UPDATE task SET current_attempt_id=NULL",
  "UPDATE task SET current_assignment_id='as-old'",
])("повреждение истории %s", sql => {
  if (!sql.includes("id=NULL WHERE")) bind("worker");
  review();
  k.st.port.run(sql);
  unavailable();
});

it("без источника качества task.accept отказывает временно, а переход в accepted закрыт", () => {
  bind("worker");
  review();
  app = application("disabled");
  expect(accept().error).toMatchObject({ code: "acceptance_not_permitted", retryable: true, params: { reason: "snapshot_unavailable" } });
  expect(execute(agent("qa"), "task.transition", { to: "accepted" }).error?.code).toBe("transition_not_available");
});

it("второй исполнитель тоже не принимает", () => {
  bind("worker");
  bind("second");
  review();
  expect(accept(agent("second")).error).toMatchObject(OWN);
});

function denied(actor: CommandActor) {
  direct(actor, "separation_violation");
  const prior = state();
  const events = k.row("SELECT count(*) n FROM event");
  const id = next();
  const result = accept(actor, id);
  expect(result).toMatchObject({ status: "rejected", event_id: null, error: { ...OWN, retryable: false } });
  expect(accept(actor, id)).toEqual(result);
  expect(k.rows("SELECT command_id FROM command_log WHERE command_id=?", [id])).toHaveLength(1);
  expect(state()).toEqual(prior);
  expect(k.row("SELECT count(*) n FROM event")).toEqual(events);
}

it.each(["", " ", "node-1"])("N02: нет контроллера или закрепления %j", controller => {
  if (controller !== "node-1") bind("worker");
  review();
  direct(OWNER, "snapshot_unavailable", controller);
  direct(agent("qa"), "snapshot_unavailable", controller);
});

const corruptions = ["DELETE FROM command_log", "UPDATE command_log SET name='other'",
    "UPDATE command_log SET command_id='other'", "UPDATE command_log SET actor_json=json_set(actor_json,'$.id','other')",
    "UPDATE command_log SET outcome_json=json_set(outcome_json,'$.result.event_id','other')",
    "UPDATE command_log SET outcome_json=json_set(outcome_json,'$.result.entity_refs[0].rev',42)",
    "UPDATE command_log SET outcome_json=replace(outcome_json,'task-1','xx')"];
for (const name of ["task.transition", "result.report"]) {
  it.each(corruptions)("N04 " + name + " %s", change => {
    bind("worker");
    review();
    report("worker");
    k.st.port.run(change + " WHERE name=?", [name]);
    unavailable();
  });
}

it.each(["DELETE FROM evidence", "UPDATE evidence SET executor='other2'", "UPDATE evidence SET task_id='xx'"])("N04: %s", sql => {
  bind("worker");
  review();
  report("worker");
  k.st.port.run(sql);
  unavailable();
});

it.each(["actor_json", "entity_refs_json", "payload_json", "hash"])("N01 N12: повреждение %s", field => {
  bind("worker");
  review();
  k.st.port.run("DROP TRIGGER event_no_update");
  k.st.port.run("UPDATE event SET " + field + "='?' WHERE action='task.transition'");
  unavailable();
});

it.each([{}, { review_complete: true }, { evidence_complete: true }, { review_complete: 1, evidence_complete: true },
  { review_complete: null, evidence_complete: false }, { review_complete: true, evidence_complete: "true" },
  // «Нет» без названной причины — тоже неполный снимок (D1000).
  { review_complete: false, evidence_complete: true }])("N21: неполный снимок %j", flags => {
  bind("worker");
  review();
  app = application("flags", flags);
  unavailable(agent("qa"), false);
});

it.each([
  [false, true, "acceptance_requires_review"], [true, false, "acceptance_requires_evidence"], [false, false, "acceptance_requires_evidence"],
])("N21: явный отказ %s %s — %s", (review_complete, evidence_complete, code) => {
  bind("worker");
  review();
  app = application("flags", { review_complete, evidence_complete, refusal: { code } });
  const result = accept(agent("qa"), cmd);
  expect(result).toMatchObject({ error: { code, retryable: false } });
  app = application();
  expect(accept(agent("qa"), cmd)).toEqual(result);
  expect(logged()).toEqual({ n: 1 });
  expect(state()).toEqual({ phase: "review", rev: 3 });
});

// Повреждение смысловых связей при корректной хэш-цепочке и парном исходе команды.
function historical(action: string, payload: unknown, actor: Record<string, unknown> & { id: string; kind: string } = { ...OWNER }) {
  const id = next(), commandId = next();
  const entityRefs = [{ type: "task", id: "task-1", rev: 3 }];
  if (action === "result.report") {
    entityRefs.unshift({ type: "evidence", id: "proof", rev: 1 });
    k.st.port.run("INSERT INTO evidence (id,task_id,level,applicability,result,executor,created_at,updated_at,created_by) VALUES ('proof','task-1','claimed','current','pass',?,1,1,'seed')", [actor.id]);
  }
  expect(k.uow.run(tx => {
    appendEvent(tx, { id, originNodeId: "node-1", sourceTs: 1, receivedTs: 1, confidence: "observed", actor,
      action, result: "ok", correlationId: "corr", entityRefs, payload, commandId });
    recordCommand(tx, { commandId, name: action, actor, issuedAt: 1 },
      { result: { status: "ok", event_id: id, entity_refs: entityRefs } });
  }).ok).toBe(true);
}

function extraBinding(payload: unknown, originNodeId = "node-1", type = "task", id = "task-1") {
  expect(k.uow.run(tx => appendEvent(tx, {
    id: next(), originNodeId, sourceTs: 1, receivedTs: 1, confidence: "observed",
    actor: { kind: "user", id: "dispatcher" }, action: "executor.assigned", result: "ok", correlationId: "corr",
    entityRefs: [{ type, id, rev: 2 }], payload,
  })).ok).toBe(true);
}
const oldLink = { task_id: "task-1", assignment_id: "as-old", attempt_id: "att-dev", actor_id: "worker" };

it.each([["peer","task","task-1"],["node-1","campaign","task-1"],["node-1","task","task-11"],
  ["node-1","task","mentions task-1"]])("N05 %s %s %s", (origin, type, id) => {
  extraBinding(oldLink, origin, type, id);
  review();
  unavailable();
});

it("N05: несовместимая привязка второго исполнителя", () => {
  bind("first");
  extraBinding({ ...oldLink, actor_id: "second", task_id: "y" });
  review();
  unavailable();
});

it.each(["DELETE FROM execution_attempt WHERE id='att-dev'", "DELETE FROM execution_attempt WHERE id='att-coord'",
  "UPDATE execution_attempt SET task_id='y' WHERE id='att-coord'", "UPDATE task SET current_assignment_id='absent'",
  "UPDATE assignment SET task_id='y' WHERE id='as-task-1'", "UPDATE execution_attempt SET assignment_id='as-task-1' WHERE id='att-dev'",
  "UPDATE agent_profile_revision SET profile_id=' '", "UPDATE execution_attempt SET id=NULL WHERE id='att-dev'"])("N06 N07 N08 %s", sql => {
  bind("worker");
  review();
  unsealProfileRevision(k.st.port);
  k.st.port.run(sql);
  unavailable();
});
it("N06: нет отправителя", () => {
  bind("worker");
  k.st.port.run("UPDATE task SET phase='review',rev=3");
  unavailable();
});

it("N11: дополнительная попытка без ID", () => {
  bind("worker");
  review();
  k.seedAttempt("task-1", "extra", "finished", { no: 3 });
  k.st.port.run("UPDATE task SET current_attempt_id='att-coord'");
  k.st.port.run("UPDATE execution_attempt SET id=NULL WHERE id='extra'");
  unavailable();
});

for (const field of ["actor_id", "task_id", "assignment_id", "attempt_id"]) {
  it.each([null, "", " ", 42])("N11: закрепление " + field + "=%j", value => {
    bind("worker");
    extraBinding({ ...oldLink, [field]: value });
    review();
    unavailable();
  });
}

it.each([
  { previous_attempt_id: "missing", new_attempt_id: "att-coord" },
  { previous_attempt_id: "att-coord", new_attempt_id: "missing" },
  { previous_attempt_id: "foreign", new_attempt_id: "att-coord" },
  { previous_attempt_id: "att-coord", new_attempt_id: "foreign" },
  { new_attempt_id: "att-coord" }, { previous_attempt_id: "att-dev" },
  { previous_attempt_id: "att-dev", new_attempt_id: null },
  { previous_attempt_id: "att-dev", new_attempt_id: "att-dev" },
  { previous_attempt_id: "third", new_attempt_id: "att-coord" },
  { previous_attempt_id: "att-dev", new_attempt_id: "att-coord" },
])("N10: возврат %j", links => {
  bind("worker");
  review();
  k.seedTask("y");
  k.seedAttempt("y", "foreign", "finished");
  k.seedAttempt("task-1", "third", "finished", { no: 3 });
  bind("worker", "third", "as-task-1");
  historical("task.transition", { from: "review", to: "work", ...links });
  unavailable();
});

const full = { actor_id: "dev", profile_id: "prof-prev", attempt_id: "att-dev" };
for (const action of ["task.transition", "result.report"]) {
  it.each([
    [{ ...full, actor_id: "other" }, { ...agent("dev") }],
    [{ ...full, attempt_id: "att-coord" }, { ...agent("dev") }],
    [{ actor_id: "dev", profile_id: "p" }, { ...agent("dev") }],
    [full, { kind: "agent", id: "dev" }],
    [full, { kind: "unknown", id: "dev", attempt_id: "att-dev" }],
  ] as const)("N12 N14 " + action + " %j %j", (author, actor) => {
    bind("worker");
    review();
    const payload = action === "task.transition" ? { from: "work", to: "review" } : { task_id: "task-1", attempt_id: "att-dev" };
    historical(action, { ...payload, author }, actor);
    unavailable();
  });
}
it.each([{ task_id: "y", attempt_id: "att-dev" }, { task_id: "task-1" }, { task_id: "task-1", attempt_id: "att-coord" }])("N14 отчёт %j", data => {
  bind("worker");
  review();
  historical("result.report", { ...data, author: full }, { ...agent("dev") });
  unavailable();
});

it("N01: прервано чтение", () => {
  bind("worker");
  review();
  const original = k.st.port.all.bind(k.st.port);
  vi.spyOn(k.st.port, "all").mockImplementation((sql, params) => {
    // Прервана история авторства; отпечаток показанного (`max(seq)`) прочитан до неё.
    if (sql.includes("FROM event") && !sql.startsWith("SELECT max(seq)")) throw Error("Нет страницы");
    return original(sql, params);
  });
  unavailable();
});

it.each(["report", "sender"])("N13: пропущен профиль %s только в момент записи", kind => {
  bind("worker");
  if (kind === "report") review();
  app = application("no-author-profile");
  if (kind === "report") report("coord");
  else review();
  app = application();
  unavailable(agent("twin"));
});

it.each(["report", "sender"])("N13 N16 G03: профиль %s известен", kind => {
  bind("worker");
  if (kind === "report") {
    report("coord");
    expect(execute(OWNER, "task.transition", { to: "review" }).status).toBe("ok");
  } else review();
  denied(agent("twin"));
  denied(agent("exec"));
  expect(accept().new_rev).toBe(4);
});

it("N15: неполнота раньше совпадения", () => {
  review();
  unavailable(agent("coord"));
  bind("worker");
  denied(agent("coord"));
});

it("N15: без попытки первичное право acceptance.record не выдано", () => {
  bind("worker");
  review();
  const { attempt_id: _, ...actor } = agent("qa");
  /** Агент без попытки — это тред без основания: уровня у него нет. */
  const unbound = { ...actor, assurance: "A0" } as const;
  for (const action of ["acceptance.record", "review.verify"] as const) {
    const facts = loadFacts({ action, name: action, reader: k.st.port, now: 1, actor, scope, attemptId: undefined }, "node-1");
    expect(facts?.resultAuthors).toBeDefined();
    expect(separationDenial({ ...actor, envMode: "P", invariantClass: "ordinary", profileId: "prof-qa" },
      action, facts)).toBe("identity_not_permanent");
    expect(effectiveRight({ ...actor, envMode: "P", invariantClass: "ordinary", profileId: "prof-qa" },
      action, scope, 1, OPEN_LAYERS, facts)).toEqual({ allowed: false, code: "identity_not_permanent" });
  }
  expect(k.row("SELECT count(*) n FROM command_log")).toEqual({ n: 1 });
  expect(k.row("SELECT count(*) n FROM event")).toEqual({ n: 3 });
  nested.mockClear();
  expect(accept(unbound, cmd)).toMatchObject({ status: "rejected", error: {
    code: "permission_denied", params: { reason: "assurance_too_low" }, retryable: false,
  } });
  expect(logged()).toEqual({ n: 1 });
  expect(k.rows("SELECT id FROM event WHERE command_id=?", [cmd])).toHaveLength(0);
  expect(k.row("SELECT count(*) n FROM command_log")).toEqual({ n: 2 });
  expect(k.row("SELECT count(*) n FROM event")).toEqual({ n: 3 });
  expect(state()).toEqual({ phase: "review", rev: 3 });
  expect(nested).not.toHaveBeenCalled();
});

it("N16 N17: три последовательных исполнителя, смена канала, профиля или попытки", () => {
  bind("dev");
  bind("second");
  bind("owner");
  review();
  for (const actor of [dev, agent("second"), OWNER]) denied(actor);
  direct({ ...agent("qa"), attempt_id: "att-dev" }, "separation_violation");
});

it.each([1, 2])("N18 G06: доработок %i", count => {
  bind("worker");
  review();
  const prior = { ...agent("coord"), attempt_id: "changed" };
  const id = redo({ ...agent("middle"), attempt_id: "att-coord" });
  bind("worker", id, "as-task-1");
  if (count === 1) {
    denied(prior);
    expect(state()).toEqual({ phase: "review", rev: 5 });
    return;
  }
  bind("worker", redo(), "as-task-1");
  denied(prior);
  denied({ ...agent("middle"), attempt_id: "changed" });
  expect(state()).toEqual({ phase: "review", rev: 7 });
  expect(accept().new_rev).toBe(8);
});

it.each([[0,0],[0,499],[0,500],[0,501],[499,0],[500,0],[501,0],[501,501]])("N19: до %i после %i", (before, after) => {
  bind("worker");
  review();
  for (let i = 0; i < before; i++) report("other");
  report("dev");
  for (let i = 0; i < after; i++) report("other");
  denied(dev);
});

it("N20: право выдаётся по выведенным проекту и кампании", () => {
  bind("worker");
  review();
  expect(accept(agent("blocked")).error).toMatchObject({ code: "permission_denied", params: { reason: "explicit_deny" } });
  expect(accept(agent("scoped")).new_rev).toBe(4);
});

it.each(["normal", "disabled"])("N22: закрытая цель и resume %s", mode => {
  app = application(mode);
  const reads = vi.spyOn(k.st.port, "all");
  const check = () => {
    for (const target of [scope, { ...scope, node: "n" }]) {
      const result = app.execute({ command_id: next(), name: "task.transition", payload: { to: "accepted" },
        scope: target, issued_at: 1, correlation_id: "corr" }, agent("hidden"));
      expect(result.error).toMatchObject({ code: "scope_mismatch", params: {} });
    }
  };
  k.seedTask("parent");
  k.st.port.run("UPDATE task SET parent_id='parent' WHERE id='task-1'");
  check();
  k.st.port.run("DELETE FROM task WHERE id='task-1'");
  check();
  for (const name of ["task.resume", "campaign.resume"]) expect(execute(OWNER, name, {}).error?.code).toBe("unknown_operation");
  expect(reads.mock.calls.filter(([sql]) => sql.includes("FROM event"))).toHaveLength(0);
  // `task.accept` читает историю раньше слоёв — оговорка части 1 (acceptance-independence.md §1); цели не раскрывает отказ.
  expect(accept(agent("hidden")).error?.code).toBe("permission_denied");
  expect(qualityCalls).toBe(0);
});

it.each(["blank", "profile", "foreign"])("N23: отказ записи %s", kind => {
  unsealProfileRevision(k.st.port);
  if (kind === "profile") k.st.port.run("DELETE FROM agent_profile_revision");
  if (kind === "foreign") k.st.port.run("UPDATE assignment SET task_id='y' WHERE id='as-old'");
  expect(() => k.uow.run(tx => recordExecutor(tx, {
    id: "bad", originNodeId: "node-1", sourceTs: 1, receivedTs: 1, actor: { ...OWNER }, correlationId: "corr",
  }, { ...oldLink, actor_id: kind === "blank" ? " " : "dev" }))).toThrow();
  expect(k.row("SELECT id FROM event WHERE id='bad'")).toBeUndefined();
});

it("G01 G08: полная история, новый снимок и повтор", () => {
  review();
  unavailable();
  bind("worker");
  direct(agent("qa"), "ok");
  const accepted = accept(agent("qa"), cmd);
  expect(accepted).toMatchObject({ status: "ok", new_rev: 4 });
  expect(accept(agent("qa"), cmd)).toEqual(accepted);
  expect(logged()).toEqual({ n: 1 });
  expect(k.rows("SELECT id FROM event WHERE command_id=?", [cmd])).toHaveLength(1);
});

it("G02: независимый A2 без профиля и попытки", () => {
  bind("worker");
  review();
  expect(accept(OWNER).new_rev).toBe(4);
});
it("G02: отправитель A2 без профиля и попытки", () => {
  bind("worker");
  expect(execute(OWNER, "task.transition", { to: "review" }).status).toBe("ok");
  denied(OWNER);
});
it("G04: текущее назначение однозначно через попытку", () => {
  bind("worker");
  review();
  k.st.port.run("UPDATE task SET current_assignment_id=NULL");
  denied(agent("other"));
  expect(accept().new_rev).toBe(4);
});
it("G05: возврат из одного назначения", () => {
  k.st.port.run("DROP TRIGGER event_no_delete");
  k.st.port.run("DELETE FROM event");
  k.st.port.run("DELETE FROM execution_attempt");
  k.st.port.run("UPDATE task SET current_attempt_id=NULL");
  expect(execute(OWNER, "task.transition", { to: "review" }).new_rev).toBe(3);
  const id = redo();
  expect(k.row("SELECT fence_attempt FROM execution_attempt WHERE id=?", [id])).toEqual({ fence_attempt: 1 });
  bind("worker", id, "as-task-1");
  expect(accept().new_rev).toBe(6);
});

it("G07: посторонние события и постоянный отказ", () => {
  bind("worker");
  review();
  k.seedTask("xx", { phase: "work" });
  k.seedAttempt("xx", "att-qa", "finished");
  expect(app.execute({ command_id: next(), name: "result.report", scope: { task: "xx" }, payload: { result: "pass" },
    issued_at: 1, correlation_id: "corr" }, agent("qa")).status).toBe("ok");
  extraBinding({ ...oldLink, actor_id: "qa" }, "peer");
  denied(agent("worker"));
  expect(accept().new_rev).toBe(4);
});

it("G09: независимые границы и новый отчёт", () => {
  extraBinding({ ...oldLink, actor_id: "qa" }, "peer");
  bind("worker");
  review();
  const cut = { controller: "node-1", origin: 3, local: 4 };
  direct(dev, "ok");
  report("dev");
  expect(historySlice(k.st.port, "task-1", { ...cut, local: 5 })).toHaveLength(3);
  expect(historySlice(k.st.port, "task-1", { ...cut, origin: 4 })).toHaveLength(3);
  denied(dev);
});

it("N14: прежняя попытка отчёта потеряна при сохранённых исходе и evidence", () => {
  bind("worker");
  review();
  historical("result.report", { task_id: "task-1", attempt_id: "lost", author: { ...full, attempt_id: "lost" } },
    { ...agent("dev"), attempt_id: "lost" });
  unavailable();
});

it("N01: нет контрольной границы", () => {
  bind("worker");
  review();
  const original = k.st.port.get.bind(k.st.port);
  vi.spyOn(k.st.port, "get").mockImplementation((sql, params) =>
    sql.includes("MAX(seq)") ? undefined : original(sql, params));
  unavailable();
});

it("N02: отсутствует controllerNodeId на полном наборе", () => {
  bind("worker");
  review();
  direct(OWNER, "snapshot_unavailable", undefined);
  direct(agent("qa"), "snapshot_unavailable", undefined);
});

it.each([null, "", " ", 42])("N15: недостоверный профиль приёмщика %j", id => {
  bind("worker");
  review();
  app = application("bad-profile", id);
  unavailable(agent("qa"), false, "permission_denied");
});

it.each(["review", "work"])("N12: неверный переход в %s не маскирует неизвестного автора", to => {
  bind("worker");
  review();
  historical("task.transition", { to, author: full }, { ...agent("dev") });
  unavailable();
});

it("N08: сохранилось второе закрепление с противоречивой ссылкой", () => {
  bind("worker");
  review();
  extraBinding({ ...oldLink, actor_id: "second" }, "node-1", "task", "y");
  unavailable();
});

it("N10: возврат из чужого назначения при наличии обеих попыток", () => {
  bind("worker");
  review();
  historical("task.transition", { from: "review", to: "work", previous_attempt_id: "att-dev", new_attempt_id: "att-coord" });
  unavailable();
});

for (const field of ["actor_id", "profile_id", "attempt_id"]) {
  it.each([null, "", " ", 42])("N11: автор " + field + "=%j", value => {
    bind("worker");
    review();
    historical("task.transition", { from: "work", to: "review", author: { ...full, [field]: value } }, { ...agent("dev") });
    unavailable();
  });
}

it.each(["foreign","missing","replaced","no-revision","no-profile"])("N07: старая попытка %s", kind => {
  bind("worker");
  review();
  const updates = {
    foreign: "UPDATE assignment SET task_id='y' WHERE id='as-old'",
    missing: "DELETE FROM assignment WHERE id='as-old'",
    replaced: "UPDATE execution_attempt SET assignment_id='as-task-1' WHERE id='att-dev'",
    "no-revision": "DELETE FROM agent_profile_revision WHERE id='rev-1'",
    "no-profile": "UPDATE agent_profile_revision SET profile_id=' '",
  };
  unsealProfileRevision(k.st.port);
  k.st.port.run(updates[kind as keyof typeof updates]);
  unavailable();
});

it("N08: у закрепления другое назначение", () => {
  bind("worker", "att-dev", "as-task-1");
  review();
  unavailable();
});

it("N09: первая незакреплённая попытка без отчётов", () => {
  k.st.port.run("UPDATE task SET current_assignment_id='as-old',current_attempt_id='att-dev'");
  k.st.port.run("UPDATE assignment SET state='completed' WHERE id='as-task-1'");
  k.st.port.run("UPDATE assignment SET state='active' WHERE id='as-old'");
  expect(execute(OWNER, "task.transition", { to: "review" }).status).toBe("ok");
  bind("last", redo(), "as-old");
  k.st.port.run("DELETE FROM execution_attempt WHERE id='att-dev'");
  unavailable();
});

it.each(["?", "null", "[]", "{}", '{"kind":"user"}', '{"id":"dispatcher"}',
  ...[null, "", " ", 42].flatMap(value => [
    JSON.stringify({ kind: "user", id: value }), JSON.stringify({ kind: value, id: "dispatcher" }),
  ]),
])("N12 N11: субъект закрепления %s", json => {
  bind("worker");
  review();
  direct(agent("qa"), "ok");
  k.st.port.run("DROP TRIGGER event_no_update");
  k.st.port.run("UPDATE event SET actor_json=? WHERE action='executor.assigned' AND seq=1", [json]);
  unavailable();
});

const invalidIds = [null, "", " ", 42];
for (const field of ["previous_attempt_id", "new_attempt_id"]) {
  const values = field === "previous_attempt_id" ? ["", " ", 42] : invalidIds;
  it.each(values)("N11: доработка " + field + "=%j", value => {
    bind("worker");
    review();
    k.seedAttempt("task-1", "third", "finished", { no: 3 });
    bind("worker", "third", "as-task-1");
    historical("task.transition", {
      from: "review", to: "work", previous_attempt_id: "att-coord", new_attempt_id: "third", [field]: value,
    });
    unavailable();
  });
}

for (const field of ["task_id", "attempt_id", "author.actor_id", "author.profile_id", "author.attempt_id"]) {
  it.each(invalidIds)("N11: отчёт " + field + "=%j", value => {
    bind("worker");
    review();
    const payload = { task_id: "task-1", attempt_id: "att-dev", author: full };
    const data = field.startsWith("author.")
      ? { ...payload, author: { ...full, [field.slice(7)]: value } }
      : { ...payload, [field]: value };
    historical("result.report", data, { ...agent("dev") });
    unavailable();
  });
}

// Последняя запись — парный отчёт. При порче ссылки пересчитываем только её хэш.
function damageReportRef(type: string, value: unknown) {
  const row = k.row<{ prev_hash: string; id: string; origin_seq: number; entity_refs_json: string; payload_json: string;
    actor_json: string; reason: string | null; permission_json: string | null; command_id: string | null; correlation_id: string;
    causation_id: string | null; result: string; confidence: string; source_ts: number }>(
    "SELECT * FROM event WHERE action='result.report'")!;
  const entities = JSON.parse(row.entity_refs_json);
  entities.find((ref: { type: string }) => ref.type === type).id = value;
  const hash = computeEventHashV2({ prevHash: row.prev_hash, id: row.id, originNodeId: "node-1",
    originSeq: row.origin_seq, action: "result.report", entityRefs: entities, payload: JSON.parse(row.payload_json),
    actor: JSON.parse(row.actor_json), reason: row.reason, permission: row.permission_json === null ? null : JSON.parse(row.permission_json),
    commandId: row.command_id, correlationId: row.correlation_id, causationId: row.causation_id, result: row.result,
    confidence: row.confidence, sourceTs: row.source_ts });
  k.st.port.run("UPDATE event SET entity_refs_json=?, hash=? WHERE id=?", [JSON.stringify(entities), hash, row.id]);
}

for (const type of ["task", "evidence"]) {
  it.each(invalidIds)("N11: ссылка события " + type + "=%j", value => {
    bind("worker");
    review();
    historical("result.report", { task_id: "task-1", attempt_id: "att-dev", author: full }, { ...agent("dev") });
    k.st.port.run("DROP TRIGGER event_no_update");
    damageReportRef(type, value);
    expect(verifyChain(k.st.port, "node-1")).toEqual({ ok: true });
    unavailable();
  });
}

for (const path of ["result.event_id", "result.entity_refs[0].id", "result.entity_refs[1].id"]) {
  it.each(invalidIds)("N11: исход " + path + "=%j", value => {
    bind("worker");
    review();
    historical("result.report", { task_id: "task-1", attempt_id: "att-dev", author: full }, { ...agent("dev") });
    k.st.port.run("UPDATE command_log SET outcome_json=json_set(outcome_json,?,?) WHERE name='result.report'", ["$." + path, value]);
    unavailable();
  });
}

for (const table of ["event", "command_log"]) {
  for (const field of ["id", "attempt_id"]) {
    it.each(invalidIds)("N11: " + table + ".actor_json." + field + "=%j", value => {
      bind("worker");
      review();
      report("dev");
      k.st.port.run("DROP TRIGGER event_no_update");
      const where = table === "event" ? "action" : "name";
      k.st.port.run("UPDATE " + table + " SET actor_json=json_set(actor_json,?,?) WHERE " + where + "='result.report'",
        ["$." + field, value]);
      unavailable();
    });
  }
}

for (const assignment of ["as-task-1", "as-old"]) {
  it.each(["\t", " ", "\n", "\u00a0", " \t", "\ufeff", " \t\ufeff"])(
    "ADR6:N24: " + assignment + " с пробельным ID ревизии %j, повтор после восстановления", blank => {
      bind("worker");
      review();
      const db = k.st.port;
      db.run(`INSERT INTO agent_profile_revision (id,profile_id,rev_no,state,content_hash,body_json,created_at,updated_at,created_by)
              VALUES (' rev-2 ','prof-exec',2,'published','bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb','{}',1,1,'seed')`);
      db.run("UPDATE assignment SET profile_revision_id=' rev-2 ' WHERE id=?", [assignment]);
      direct(agent("qa"), "ok");

      const rename = (from: string, to: string) => {
        db.run("UPDATE agent_profile_revision SET id=? WHERE id=?", [to, from]);
        db.run("UPDATE assignment SET profile_revision_id=? WHERE id=?", [to, assignment]);
      };
      unsealProfileRevision(db);
      rename(" rev-2 ", blank);
      const commands = k.row("SELECT count(*) n FROM command_log");
      unavailable();
      expect(state()).toEqual({ phase: "review", rev: 3 });
      expect(k.row("SELECT count(*) n FROM command_log")).toEqual(commands);

      rename(blank, " rev-2 ");
      expect(accept(agent("qa"), cmd).status).toBe("ok");
      expect(state()).toEqual({ phase: "accepted", rev: 4 });
    },
  );
}

it("ADR6:N24: пробелы по краям значимого ID не устраняют расхождение", () => {
  bind("worker");
  review();
  k.st.port.run("UPDATE assignment SET profile_revision_id=' rev-1 ' WHERE id='as-old'");
  unavailable();
});

/** Обработчик `task.accept` без обёртки права на цель, с настоящей вложенной проверкой; отказ — тем же телом, что у `execute`. */
function acceptDirectly(actor: CommandActor): Result {
  let refused: Result | undefined;
  k.uow.run((tx) => {
    const envelope = { command_id: next(), name: "task.accept", scope: AREA, payload: shownPayload(tx, AREA.task), expected_rev: revision(), issued_at: 1, correlation_id: "corr", actor };
    try {
      taskAccept(acceptDeps)({ tx, envelope, actor, now: 10_000, attemptId: actor.attempt_id, checkRev: () => undefined, newId: next, allowsTarget: () => true } as never);
    } catch (error) {
      refused = failed("rejected", (error as OperationError).body);
    }
  });
  if (refused === undefined) throw new Error("приёмка не отклонена");
  return refused;
}

it("P3B-05b: независимый qa без признака постоянного идентификатора не принимает", () => {
  // Обработчик напрямую, с настоящей проверкой права: субъекта `attested` без постоянного идентификатора граница не выдаёт —
  // по свидетельству он получает claimed и до проверки независимости не доходит (D395). После P3B-05c путь снова достижим.
  bind("dev");
  review();
  expect(acceptDirectly(kitAgent("qa"))).toMatchObject({
    status: "rejected", error: { code: "acceptance_not_permitted", params: { reason: "identity_not_permanent" } },
  });
  expect(state()).toEqual({ phase: "review", rev: 3 });
});
