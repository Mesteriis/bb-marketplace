import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import { createHarness } from "../../../../tests/support/dispatch-harness.ts";
import { originOf } from "../../storage/intent-origin.ts";
import { createOutboxRepository } from "../../storage/outbox.ts";
import type { Tx } from "../../storage/unit-of-work.ts";
import { createDispatcher, type DispatcherDeps } from "../dispatcher/dispatcher.ts";
import { acceptResult } from "../fencing/accept-result.ts";
import { canReassign } from "../fencing/reassign-guard.ts";
import { freezeNew, assign } from "./freeze.ts";
import { requestStop, settleStop, acknowledgeStop } from "./request-stop.ts";
import { cancelTask, dispatchCancellation, sweepStops } from "./cancel.ts";
import { revokeAuthority, authorityRevoked, withAuthority } from "./revoke.ts";

let k: Kit;
let n = 0;
const deps = { nodeId: "node-2", clock: { now: () => 10000 }, newId: () => `stop-${++n}` };
function run<T>(fn: (tx: Tx) => T): T {
  const r = k.uow.run(fn);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.value;
}
beforeEach(() => {
  n = 0;
  k = createOpsKit();
  k.seedCampaign("c1");
  k.seedTask("t", { phase: "work" });
  k.seedAttempt("t", "a", "running");
  k.st.port.run("UPDATE execution_attempt SET thread_node_id='node-2', thread_id='th'");
});
afterEach(() => k.close());
const state = () => k.row("SELECT execution_state FROM execution_attempt")?.execution_state;
const scope = { task: "t" };

async function tick(overrides: (threads: DispatcherDeps["threads"]) => Pick<DispatcherDeps, "threads" | "federation" | "onOutcome">) {
  const h = createHarness();
  h.dispatcher.stop();
  const dispatcher = createDispatcher({ recoverStops: () => undefined,
    ...deps, uow: k.uow, outbox: createOutboxRepository(k.uow), isReady: () => true, safeMode: () => null,
    ...overrides(h.threads),
  });
  try {
    dispatcher.start();
    expect((await dispatcher.tick()).errors).toEqual([]);
  } finally { dispatcher.stop(); h.close(); }
}

it.each([["project","p1"], ["campaign","c1"], ["node","node-2"]] as const)("P3D-05: freeze %s", (kind,id) => {
  k.seedTask("new");
  const submit = () => k.execute("task.assign", { scope: { task: "new" }, payload: { profile_revision_id: "r", assignee_node_id: "node-2" } });
  run(tx => freezeNew(tx, { kind, id }, 10));
  expect(run(tx => assign(tx, "new", "node-2", submit))).toEqual({ status: "rejected", code: "frozen" });
  expect(k.rows("SELECT id FROM assignment WHERE task_id='new'")).toEqual([]);
  k.seedCampaign("c2", { project_id: "p2" });
  k.seedTask("near", { campaign_id: "c2", project_id: "p2" });
  expect(run(tx => assign(tx, "near", "node-3", () => "allowed"))).toBe("allowed");
});

it.each([
  ["idle", "confirmed", "stopped", "orchestration.stop.confirmed"],
  ["stopping", "stopping", "stop_requested", "orchestration.stop.stopping"],
  ["timeout", "unconfirmed", "stop_requested", "orchestration.stop.unconfirmed"],
  ["unknown", "unconfirmed", "stop_requested", "orchestration.stop.unconfirmed"],
] as const)("T050: %s", async (status, outcome, expected, key) => {
  const stop = vi.fn(async () => {
    if (status === "timeout") throw new Error("timeout");
    return { ok: true as const, value: { status } };
  });
  const results: unknown[] = [];
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  expect(state()).toBe("stop_requested");
  await tick(threads => ({
    threads: { ...threads, stopThread: stop }, federation: { sendToNode: vi.fn() },
    onOutcome(row, result) { results.push(run(tx => settleStop(tx, deps, row, result))); },
  }));
  expect(stop).toHaveBeenCalledWith({ threadId: "th" }, expect.anything());
  expect(results).toEqual([{ outcome, i18n_key: key }]);
  expect(state()).toBe(expected);
  if (expected === "stop_requested") {
    expect(k.rows("SELECT id FROM event WHERE action='thread_status'")).toEqual([]);
    expect(canReassign({ id: "t", sideEffecting: true, reassignOnTimeout: true },
      { oldAttemptId: "a", oldAttemptState: String(state()), stopConfirmations: [], isolation: null })).toMatchObject({ outcome: "denied" });
  }
});

it("A20: отмена не подтверждает остановку, результат остаётся в истории", async () => {
  const remote = { ...deps, nodeId: "node-1" };
  const result = cancelTask(k.uow, remote, "t", () => k.execute("task.cancel", { scope }));
  expect(result).toMatchObject({ outcome: "unconfirmed" });
  expect(state()).toBe("stop_requested");
  expect(k.row("SELECT target_node_id, json_extract(payload_json,'$.envelope.kind') AS kind FROM outbox WHERE state='pending'"))
    .toEqual({ target_node_id: "node-2", kind: "attempt.stop" });
  const send = vi.fn(async () => { throw new Error("unreachable"); });
  await tick(threads => ({ threads, federation: { sendToNode: send } }));
  expect(send).toHaveBeenCalledWith("node-2", expect.objectContaining({ kind: "attempt.stop" }), expect.anything());
  expect(state()).toBe("stop_requested");
  expect(run(tx => acceptResult(tx, remote, { attempt_id: "a", assignment_id: "as-t", epoch: 0, fence_epoch: 4,
    fence_attempt: 1, outcome: "finished", correlation_id: "late" }))).toEqual({ outcome: "late", reason: "task_closed" });
  expect(k.row("SELECT phase FROM task")?.phase).toBe("cancelled");
  expect(k.rows("SELECT action FROM event WHERE action='fencing.result_late'")).toHaveLength(1);
});

it("A77: недоступный узел не задерживает локальный отзыв", () => {
  k.st.port.run("INSERT INTO permission_grant(id,subject,permission,granted_by,created_at,updated_at,created_by) VALUES ('g','s','task.assign','x',1,1,'x')");
  k.st.port.run("INSERT INTO permission_grant(id,subject,permission,granted_by,created_at,updated_at,created_by) VALUES ('g2','other','task.assign','x',1,1,'x')");
  const result = run(tx => revokeAuthority(tx, "s", 77, "node-2"));
  run(tx => revokeAuthority(tx, "s", 88, "node-2"));
  expect(k.rows("SELECT subject,rev,revoked_at FROM permission_grant ORDER BY id")).toEqual([
    { subject: "s", rev: 2, revoked_at: 77 }, { subject: "other", rev: 1, revoked_at: null },
  ]);
  expect(result).toMatchObject({ nodeId: "node-2", i18n_key: "orchestration.revocation_unconfirmed" });
  expect(authorityRevoked(k.st.port, "s")).toBe(true);
  expect(authorityRevoked(k.st.port, "other")).toBe(false);
  expect(k.row("SELECT revoked_at FROM permission_grant")?.revoked_at).toBe(77);
  expect(result.outcome).toBe("revocation_unconfirmed");
});

it("A19: прямая пауза без намерений провайдера", async () => {
  expect(k.execute("task.pause", { scope }).status).toBe("ok");
  expect(k.row("SELECT availability FROM task")?.availability).toBe("paused");
  expect(k.rows("SELECT id FROM outbox")).toEqual([]);
  const provider = vi.fn();
  await tick(threads => ({ threads: { ...threads, spawnThread: provider, sendToThread: provider }, federation: { sendToNode: provider } }));
  expect(provider).not.toHaveBeenCalled();
});

it("A77: ранее выданные полномочия не проходят gateway и backend", () => {
  const credential = () => withAuthority(k.st.port, "subject", () => "credential");
  const lease = () => withAuthority(k.st.port, "subject", () => "lease");
  expect(credential()).toBe("credential");
  expect(lease()).toBe("lease");
  expect(run(tx => revokeAuthority(tx, "subject", 8))).toEqual({ outcome: "confirmed" });
  expect(credential()).toEqual({ status: "rejected", code: "revoked" });
  expect(lease()).toEqual({ status: "rejected", code: "revoked" });
});

it("A20: подтверждение участника сверяется с текущим fence и адресатом", async () => {
  const remote = { ...deps, nodeId: "node-1" };
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  expect((await issue()).kind).toBe("node.send");
  const ack = { correlation_id: "stop-1", thread_id: "th", attempt_id: "a", assignment_id: "as-t", epoch: 0, fence_epoch: 4, fence_attempt: 1,
    outcome: "confirmed", status: "idle" } as const;
  expect(run(tx => acknowledgeStop(tx, remote, "other", ack)).outcome).toBe("unconfirmed");
  k.st.port.run("UPDATE execution_attempt SET fence_attempt=2");
  expect(run(tx => acknowledgeStop(tx, remote, "node-2", ack)).outcome).toBe("unconfirmed");
  expect(state()).toBe("stop_requested");
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  expect((await issue()).kind).toBe("node.send");
  expect(run(tx => acknowledgeStop(tx, remote, "node-2", { ...ack, correlation_id: "stop-2", fence_attempt: 2 })).outcome).toBe("confirmed");
  expect(state()).toBe("stopped");
  expect(k.row("SELECT confidence FROM event WHERE action='thread_status'")?.confidence).toBe("reported");
});

it("A19: отказ отмены закрытой задачи без внешнего эффекта", () => {
  k.st.port.run("UPDATE task SET phase='accepted'");
  expect(cancelTask(k.uow, deps, "t", () => k.execute("task.cancel", { scope })).command.status).toBe("rejected");
  expect(state()).toBe("running");
  expect(k.rows("SELECT id FROM outbox")).toEqual([]);
});

it("T050: двойной запрос не удваивает эффект", () => {
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  expect(k.rows("SELECT kind FROM outbox")).toEqual([{ kind: "thread.stop" }]);
  expect(k.row("SELECT rev FROM execution_attempt")?.rev).toBe(2);
});

const remote = { ...deps, nodeId: "node-1" };
const ack = { attempt_id: "a", assignment_id: "as-t", epoch: 0, fence_epoch: 4, fence_attempt: 1,
  thread_id: "th", correlation_id: "stop-1", status: "idle", outcome: "confirmed" } as const;
const proof = () => k.rows("SELECT correlation_id FROM event WHERE action='thread_status'");
const recover = () => run(tx => dispatchCancellation(tx, deps, "t"));
const cancel = (context = deps) => cancelTask(k.uow, context, "t", () => k.execute("task.cancel", { scope }));
function claim() {
  const claimed = createOutboxRepository(k.uow).claim(10000, 1);
  if (!claimed.ok || !claimed.value[0]) throw new Error("нет отправки");
  return claimed.value[0];
}

it("T942-01: поздняя привязка, до неё обязательство открыто, после неё один эффект", () => {
  k.st.port.run("UPDATE execution_attempt SET execution_state='dispatching',thread_id=NULL,thread_node_id=NULL");
  expect(cancel().outcome).toBe("unconfirmed");
  recover();
  expect(k.rows("SELECT kind,state FROM outbox")).toEqual([{ kind: "request_stop", state: "pending" }]);
  k.st.port.run("UPDATE execution_attempt SET thread_id='late',thread_node_id='node-2'");
  recover();
  recover();
  expect(k.rows("SELECT kind,json_extract(payload_json,'$.threadId') AS th FROM outbox WHERE state='pending'"))
    .toEqual([{ kind: "thread.stop", th: "late" }]);
});

it("T941-03: восстановление после unknown_kind не повторяет эффект", async () => {
  expect(k.execute("task.cancel", { scope }).status).toBe("accepted_pending");
  await tick(threads => ({ threads, federation: { sendToNode: vi.fn() } }));
  // P3D-05b: родитель не выдаётся. Строка, отказанная `unknown_kind` до этой карточки, восстанавливается по-прежнему.
  expect(k.row("SELECT state,last_error FROM outbox")).toEqual({ state: "pending", last_error: null });
  k.st.port.run("UPDATE outbox SET state='failed', last_error='unknown_kind'");
  recover();
  recover();
  expect(state()).toBe("stop_requested");
  expect(k.rows("SELECT kind FROM outbox WHERE state='pending'")).toEqual([{ kind: "thread.stop" }]);
});

it("T942-02: старый ack не подтверждает новую привязку той же попытки", async () => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  const first = (await issue());
  k.st.port.run("UPDATE execution_attempt SET thread_id='th2'");
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  const second = (await issue());
  expect(run(tx => acknowledgeStop(tx, remote, "node-2", ack)).outcome).toBe("unconfirmed");
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
  expect([first.correlationId, second.correlationId]).toEqual(["stop-1", "stop-2"]);
  expect(JSON.parse((second.payload as { envelope: { payload: string } }).envelope.payload))
    .toMatchObject({ correlation_id: "stop-2", thread_id: "th2" });
  expect(run(tx => acknowledgeStop(tx, remote, "node-2", { ...ack, thread_id: "th2", correlation_id: "stop-2" })).outcome).toBe("confirmed");
  expect(proof()).toEqual([{ correlation_id: "stop-2" }]);
});

it.each([{ epoch: 1 }, { assignment_id: "other" }, { fence_epoch: 5 }, { fence_attempt: 2 }, { attempt_id: "other" },
  { correlation_id: "stop-2" }, { thread_id: "other" }, { status: "active" }, { outcome: "unconfirmed" as const }])
("T941-05: не доказательство %j", async patch => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  (await issue());
  expect(run(tx => acknowledgeStop(tx, remote, "node-2", { ...ack, ...patch })).outcome).toBe("unconfirmed");
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
});

it("T941-05: pending не доказывает отправку", () => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  expect(run(tx => acknowledgeStop(tx, remote, "node-2", ack)).outcome).toBe("unconfirmed");
});

it.each(["unknown","lost"])("T941-04: отмена в %s без незаконного перехода", async prior => {
  k.st.port.run("UPDATE execution_attempt SET execution_state=?", [prior]);
  expect(cancel(remote).outcome).toBe("unconfirmed");
  expect(state()).toBe(prior);
  expect((await issue()).kind).toBe("node.send");
  expect(run(tx => acknowledgeStop(tx, remote, "node-2", ack)).outcome).toBe("confirmed");
  expect(state()).toBe("stopped");
});

it.each(["unknown","lost"])("T942-03: потеря связи после отправки, %s", async prior => {
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  const row = (await issue());
  k.st.port.run("UPDATE execution_attempt SET execution_state=?", [prior]);
  expect(run(tx => settleStop(tx, deps, row, { status: "retry", reason: "timeout" })).outcome).toBe("unconfirmed");
  expect(state()).toBe(prior);
  expect(run(tx => settleStop(tx, deps, row, { status: "done", value: { status: "idle" } })).outcome).toBe("confirmed");
  expect(state()).toBe("stopped");
});

it("I13: чужая попытка не создаёт остановку", () => {
  k.seedTask("other");
  k.seedAttempt("other", "other-a", "running");
  k.st.port.run("UPDATE task SET current_attempt_id='other-a' WHERE id='t'");
  expect(cancel().command).toMatchObject({ status: "rejected", error: { code: "scope_mismatch" } });
  expect(k.rows("SELECT kind FROM outbox")).toEqual([]);
});

it("T942-01: нет попытки — ждать привязку не требуется", () => {
  k.st.port.run("UPDATE task SET current_attempt_id=NULL,current_assignment_id=NULL");
  expect(cancel().outcome).toBe("unconfirmed");
  expect(k.rows("SELECT kind,state,last_error FROM outbox")).toEqual([{ kind: "request_stop", state: "cancelled", last_error: "no_attempt" }]);
});

it.each(["phase='work'", "current_attempt_id=NULL", "current_assignment_id=NULL"])("T941-05: после отмены изменилось %s", change => {
  expect(k.execute("task.cancel", { scope }).status).toBe("accepted_pending");
  k.st.port.run("UPDATE task SET " + change);
  recover();
  expect(k.rows("SELECT kind,state FROM outbox")).toEqual([{ kind: "request_stop", state: "pending" }]);
  expect(state()).toBe("running");
});

it("T941-05: отклонённая команда не обрабатывает ранее оставленное намерение", () => {
  expect(k.execute("task.cancel", { scope }).status).toBe("accepted_pending");
  expect(cancel().command.status).toBe("rejected");
  expect(state()).toBe("running");
});

it("T941-05: несовместимый узел привязки", () => {
  k.st.port.run("UPDATE execution_attempt SET thread_node_id='other'");
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  expect(k.rows("SELECT kind FROM outbox")).toEqual([]);
});

it("T941-05: локальный ответ не переносится на новый fence или чужой тред", async () => {
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  const row = (await issue());
  const idle = { status: "done", value: { status: "idle" } } as const;
  const other = { ...row, payload: { ...row.payload as object, threadId: "other" } };
  expect(run(tx => settleStop(tx, deps, other, idle)).outcome).toBe("unconfirmed");
  k.st.port.run("UPDATE execution_attempt SET fence_epoch=5");
  expect(run(tx => settleStop(tx, deps, row, idle)).outcome).toBe("unconfirmed");
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
});

it.each(["idle", "finished"])("A20: первым пришёл %s", async first => {
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  const row = (await issue());
  const idle = () => run(tx => settleStop(tx, deps, row, { status: "done", value: { status: "idle" } }));
  const finish = () => run(tx => acceptResult(tx, deps, { attempt_id: "a", assignment_id: "as-t", epoch: 0, fence_epoch: 4,
    fence_attempt: 1, outcome: "finished", correlation_id: "finish" }));
  if (first === "idle") {
    expect(idle().outcome).toBe("confirmed");
    expect(finish()).toEqual({ outcome: "late", reason: "attempt_terminal" });
    expect(state()).toBe("stopped");
  } else {
    expect(finish().outcome).toBe("accepted");
    expect(idle().outcome).toBe("unconfirmed");
    expect(state()).toBe("finished");
    expect(proof()).toEqual([]);
  }
});

it("T941-05: повреждённый адресат outbox не даёт другому участнику право подтверждения", async () => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  (await issue());
  k.st.port.run("UPDATE outbox SET target_node_id='other'");
  expect(run(tx => acknowledgeStop(tx, remote, "other", ack)).outcome).toBe("unconfirmed");
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
});

it("T941-05: stopping без отправки не подтверждает начало остановки", () => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  expect(run(tx => acknowledgeStop(tx, remote, "node-2", { ...ack, outcome: "stopping" })).outcome).toBe("unconfirmed");
});

it("T941-05: отмена не даёт права остановить уже заменённую попытку", () => {
  expect(k.execute("task.cancel", { scope }).status).toBe("accepted_pending");
  k.st.port.run("UPDATE task SET current_attempt_id=NULL");
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  expect(state()).toBe("running");
  expect(k.rows("SELECT kind FROM outbox")).toEqual([{ kind: "request_stop" }]);
});

it("T941-05: ошибочный исход диспетчера сильнее вложенного статуса", async () => {
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  const row = (await issue());
  const response = { status: "failed", reason: "timeout", value: { status: "idle" } } as const;
  expect(run(tx => settleStop(tx, deps, row, response)).outcome).toBe("unconfirmed");
  expect(proof()).toEqual([]);
});

it("T942-02: ack без корреляции не подтверждает остановку", async () => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  (await issue());
  const old = { ...ack };
  Reflect.deleteProperty(old, "correlation_id");
  expect(run(tx => acknowledgeStop(tx, remote, "node-2", old)).outcome).toBe("unconfirmed");
  expect(state()).toBe("stop_requested");
});

const db = () => createOutboxRepository(k.uow);
const pending = () => k.rows("SELECT kind FROM outbox WHERE state='pending' ORDER BY kind");
const restore = (context = remote) => run(tx => dispatchCancellation(tx, context, "t"));
const unbind = () => k.st.port.run("UPDATE execution_attempt SET execution_state='dispatching',thread_id=NULL,thread_node_id=NULL");
const bind = () => k.st.port.run("UPDATE execution_attempt SET thread_id='late',thread_node_id='node-2',rev=rev+1");
const reply = (correlation_id: string, thread_id: string | null) =>
  run(tx => acknowledgeStop(tx, remote, "node-2", { ...ack, correlation_id, thread_id })).outcome;

it.each([["local", deps, "thread.stop"], ["remote", remote, "node.send"]] as const)
("O1: %s — отсутствие адреса, повтор отмены, рестарт, привязка", (_, context, kind) => {
  unbind();
  expect(cancel(context).outcome).toBe("unconfirmed");
  expect(cancel(context).command.status).toBe("rejected");
  expect(pending()).toEqual([{ kind: "request_stop" }]);
  // P3D-05b: родителя выдача не берёт.
  expect(db().claim(10000, 1)).toEqual({ ok: true, value: [] });
  expect(db().recoverOnStart(10000).ok).toBe(true);
  restore(context);
  expect(pending()).toEqual([{ kind: "request_stop" }]);
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
  bind();
  restore(context);
  restore(context);
  expect(pending()).toEqual([{ kind }]);
  expect(claim().correlationId).toBe("stop-1");
});

// Снимок прежнего протокола 1d84319cf: безадресный сигнал уже погасил request_stop.
function legacySignal() {
  unbind();
  expect(k.execute("task.cancel", { scope }).status).toBe("accepted_pending");
  k.st.port.run("UPDATE execution_attempt SET execution_state='stop_requested'");
  k.st.port.run("UPDATE outbox SET state='cancelled',last_error='expanded_request_stop',completed_at=10000");
  const key = 'attempt.stop:{"attempt_id":"a","assignment_id":"as-t","task_id":"t","epoch":0,"fence_epoch":4,"fence_attempt":1,"node_id":"node-2","thread_id":null}';
  const payload = { envelope: { kind: "attempt.stop", payload: '{"attempt_id":"a","thread_id":null,"correlation_id":"old"}' } };
  k.st.port.run(`INSERT INTO outbox(id,kind,target_node_id,effect_class,payload_json,dedupe_key,correlation_id,state,created_at,updated_at,created_by)
     VALUES ('old','node.send','node-2','mutating',?,?,'old','pending',1,1,'seed')`, [JSON.stringify(payload), key]);
  expect(claim().id).toBe("old");
}

it.each(["done", "unknown"])("O2: старый сигнал %s, обе очередности ack и привязки", async delivery => {
  legacySignal();
  if (delivery === "done") expect(db().markDone("old", { now: 10000 }).ok).toBe(true);
  expect(db().recoverOnStart(10000).ok).toBe(true);
  expect(k.row("SELECT state FROM outbox WHERE id='old'")?.state).toBe(delivery);
  expect(reply("old", null)).toBe("unconfirmed");
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
  bind();
  expect(reply("old", null)).toBe("unconfirmed");
  expect(reply("old", "late")).toBe("unconfirmed");
  restore();
  restore();
  expect(pending()).toEqual([{ kind: "node.send" }]);
  const next = (await issue());
  expect(next.id).toBe("stop-1");
  expect(JSON.parse((next.payload as { envelope: { payload: string } }).envelope.payload))
    .toMatchObject({ thread_id: "late", correlation_id: "stop-1" });
  expect(reply("old", "late")).toBe("unconfirmed");
  expect(reply("stop-1", null)).toBe("unconfirmed");
  expect(reply("stop-1", "late")).toBe("confirmed");
  restore();
  expect(reply("stop-1", "late")).toBe("unconfirmed");
  expect(state()).toBe("stopped");
  expect(proof()).toEqual([{ correlation_id: "stop-1" }]);
  expect(pending()).toEqual([]);
});

it.each([["local", deps], ["remote", remote]] as const)("O3: %s — отказ, новая отмена, восстановление", async (_, context) => {
  run(tx => requestStop(tx, context, "a", { kind: "internal", step: "test" }));
  const old = claim();
  expect(db().markFailed(old.id, { now: 10000, error: "AdapterRejected" }).ok).toBe(true);
  expect(cancel(context).outcome).toBe("unconfirmed");
  restore(context);
  restore(context);
  expect(pending()).toHaveLength(1);
  const next = (await issue());
  expect(next.correlationId).toBe("stop-2");
  expect(pending()).toEqual([]);
  if (context === remote) {
    expect(reply("stop-1", "th")).toBe("unconfirmed");
    expect(reply("stop-2", "th")).toBe("confirmed");
  } else {
    const idle = { status: "done", value: { status: "idle" } } as const;
    expect(run(tx => settleStop(tx, deps, old, idle)).outcome).toBe("unconfirmed");
    expect(run(tx => settleStop(tx, deps, next, idle)).outcome).toBe("confirmed");
  }
  expect(proof()).toEqual([{ correlation_id: "stop-2" }]);
});

it.each(["done", "unknown"])("O4: доставка %s адресной команды не равна остановке", async delivery => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  await issue(delivery === "unknown");
  expect(db().recoverOnStart(10000).ok).toBe(true);
  expect(cancel(remote).outcome).toBe("unconfirmed");
  restore();
  expect(pending()).toEqual([{ kind: "request_stop" }]);
  expect(proof()).toEqual([]);
  expect(reply("stop-1", "th")).toBe("confirmed");
  restore();
  expect(pending()).toEqual([]);
  expect(state()).toBe("stopped");
});

it("O5: повтор после отказа по самой отмене не запускает бесконечные повторы", () => {
  cancel(remote);
  claim();
  expect(db().markFailed("stop-1", { now: 10000, error: "AdapterRejected" }).ok).toBe(true);
  restore();
  restore();
  expect(pending()).toEqual([]);
  expect(reply("stop-1", "th")).toBe("unconfirmed");
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
});

it.each(["pending","inflight"])("O6: отмена присоединяется к живой отправке %s", prior => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  if (prior === "inflight") claim();
  cancel(remote);
  restore();
  expect(k.rows("SELECT id,state FROM outbox WHERE kind='node.send'")).toEqual([{ id: "stop-1", state: prior }]);
  expect(k.row("SELECT state FROM outbox WHERE kind='request_stop'")?.state).toBe("cancelled");
});

it.each(["done", "unknown"])("O7: смена адреса после %s требует отдельной доставки", async delivery => {
  cancel(remote);
  expect(claim().id).toBe("stop-1");
  if (delivery === "done") expect(db().markDone("stop-1", { now: 10000 }).ok).toBe(true);
  expect(db().recoverOnStart(10000).ok).toBe(true);
  restore();
  expect(pending()).toEqual([]);
  bind();
  restore();
  restore();
  expect(pending()).toEqual([{ kind: "node.send" }]);
  expect((await issue()).id).toBe("stop-2");
  expect(reply("stop-1", "th")).toBe("unconfirmed");
  expect(reply("stop-1", "late")).toBe("unconfirmed");
  expect(reply("stop-2", "late")).toBe("confirmed");
  expect(proof()).toEqual([{ correlation_id: "stop-2" }]);
});

it.each(["", "  "])("O8: пустой адрес %j не допускает выдачу", thread => {
  k.st.port.run("UPDATE execution_attempt SET thread_id=?", [thread]);
  expect(cancel(remote).outcome).toBe("unconfirmed");
  expect(pending()).toEqual([{ kind: "request_stop" }]);
  expect(proof()).toEqual([]);
});

it("O9: stopped без доказательства по текущей привязке не закрывает отмену", async () => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  (await issue());
  expect(reply("stop-1", "th")).toBe("confirmed");
  bind();
  expect(cancel(remote).outcome).toBe("unconfirmed");
  expect(pending()).toEqual([{ kind: "node.send" }]);
});

it("O10: отмена после подтверждения того же адреса не дублирует остановку", async () => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  (await issue());
  expect(reply("stop-1", "th")).toBe("confirmed");
  expect(cancel(remote).outcome).toBe("confirmed");
  expect(pending()).toEqual([]);
  expect(proof()).toEqual([{ correlation_id: "stop-1" }]);
});

it("O11: отказ после присоединения отмены не даёт разрешения на новую выдачу", () => {
  run(tx => requestStop(tx, remote, "a", { kind: "internal", step: "test" }));
  claim();
  cancel(remote);
  expect(db().markFailed("stop-1", { now: 10000, error: "AdapterRejected" }).ok).toBe(true);
  restore();
  restore();
  expect(pending()).toEqual([]);
  expect(reply("stop-1", "th")).toBe("unconfirmed");
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
});

async function issue(uncertain = false) {
  const rows: import("../../storage/outbox.ts").OutboxRow[] = [];
  await tick(threads => ({
    threads: { ...threads, async stopThread() { return { ok:true, value:{status:"idle"} }; } },
    federation: { async sendToNode() {
      if (uncertain) throw new Error("timeout");
      return {ok:true,value:{delivered:true}};
    } },
    onOutcome(row) { rows.push(row); },
  }));
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

it("B6: голый claim не даёт права подтверждения", () => {
  run(tx => requestStop(tx,remote,"a",{ kind: "internal", step: "test" }));
  claim();
  expect(reply("stop-1","th")).toBe("unconfirmed");
  db().recoverOnStart(10000);
  expect(reply("stop-1","th")).toBe("unconfirmed");
});

it.each(["failed","cancelled"])("B5: после присоединения к U сверка дала %s", async end => {
  run(tx=>requestStop(tx,remote,"a",{ kind: "internal", step: "test" }));
  await issue(true);
  cancel(remote);
  const options = {now:10000,error:"absent",reconciliation:"absent_confirmed"};
  const r = end === "failed" ? db().markFailed("stop-1",options) : db().cancel("stop-1",options);
  expect(r.ok).toBe(true);
  restore(); restore();
  expect(k.rows("SELECT id FROM outbox WHERE kind='node.send'")).toEqual([{id:"stop-1"}]);
  expect(proof()).toEqual([]);
});

it.each([{task_id:"x"},{node_id:"x"},{thread_node_id:"x"}])("B6: подмена поля ack %j",async patch=>{
  run(tx=>requestStop(tx,remote,"a",{ kind: "internal", step: "test" }));
  await issue();
  expect(run(tx=>acknowledgeStop(tx,remote,"node-2",{...ack,...patch})).outcome).toBe("unconfirmed");
  expect(proof()).toEqual([]);
});

it("B4: прежняя самостоятельная доставка без stop.requested", async () => {
  k.st.port.run("UPDATE execution_attempt SET execution_state='stop_requested'");
  const ref = {attempt_id:"a",assignment_id:"as-t",task_id:"t",epoch:0,fence_epoch:4,fence_attempt:1,node_id:"node-2",thread_id:"th"};
  k.st.port.run(`INSERT INTO outbox(id,kind,target_node_id,effect_class,payload_json,dedupe_key,correlation_id,state,created_at,updated_at,created_by)
     VALUES ('old','thread.stop','node-2','idempotent',?,?,'old','pending',1,1,'orchestration')`,
    [JSON.stringify({threadId:"th",ref}),"attempt.stop:"+JSON.stringify(ref)]);
  bind();
  run(tx=>sweepStops(tx,deps));
  expect(k.rows("SELECT id,state FROM outbox ORDER BY rowid")).toEqual([{id:"old",state:"cancelled"},{id:"stop-1",state:"pending"}]);
  expect((await issue()).payload).toMatchObject({threadId:"late"});
});

it("B5: старый развёрнутый родитель после F не первый cancel_bound", () => {
  run(tx=>requestStop(tx,remote,"a",{ kind: "internal", step: "test" }));
  expect(k.execute("task.cancel",{scope}).status).toBe("accepted_pending");
  k.st.port.run("UPDATE outbox SET state='cancelled',last_error='expanded_request_stop' WHERE kind='request_stop'");
  claim();
  db().markFailed("stop-1",{now:10000,error:"denied"});
  restore(); restore();
  expect(pending()).toEqual([]);
});

// Проверки карточки P3D-05: соседние области, положительный контроль настоящей командой, охрана по журналу.
const assignment = (task: string, node: string) => () =>
  k.execute("task.assign", { scope: { task }, payload: { profile_revision_id: "r", assignee_node_id: node } });
const assignments = (task: string) => k.rows("SELECT id FROM assignment WHERE task_id=?", [task]).length;

it.each([
  ["campaign", "c1", { campaign_id: "c3", project_id: "p1" }, "node-2"],
  ["project", "p1", { campaign_id: "c2", project_id: "p2" }, "node-2"],
  ["node", "node-2", { campaign_id: "c1", project_id: "p1" }, "node-3"],
] as const)("P3D-05 (1): заморозка %s действует сразу и не задевает соседнюю область", (kind, id, neighbour, node) => {
  k.seedCampaign("c2", { project_id: "p2" });
  k.seedCampaign("c3", { project_id: "p1" });
  k.seedTask("frozen");
  k.seedTask("near", neighbour);
  expect(run(tx => freezeNew(tx, { kind, id }, 10))).toEqual({ outcome: "confirmed" });
  expect(k.rows("SELECT id FROM outbox")).toEqual([]);
  expect(run(tx => assign(tx, "frozen", "node-2", () => "submitted"))).toEqual({ status: "rejected", code: "frozen" });
  const allowed = assign(k.st.port, "near", node, assignment("near", node));
  expect(allowed.status).toBe("ok");
  expect(assignments("near")).toBe(1);
  expect(assignments("frozen")).toBe(0);
});

it("P3D-05 (1): заморозка проекта накрывает все его кампании, повтор не снимает запрет", () => {
  k.seedCampaign("c3", { project_id: "p1" });
  k.seedTask("other-campaign", { campaign_id: "c3" });
  run(tx => freezeNew(tx, { kind: "project", id: "p1" }, 10));
  run(tx => freezeNew(tx, { kind: "project", id: "p1" }, 20));
  expect(run(tx => assign(tx, "other-campaign", "node-7", () => "submitted"))).toEqual({ status: "rejected", code: "frozen" });
});

/** Доказательства охраны переназначения — только записи журнала этой попытки. */
const journalEvidence = () => k.rows<{ confidence: string; payload_json: string }>(
  "SELECT confidence,payload_json FROM event WHERE action='thread_status' AND result='confirmed'")
  .map(row => ({ kind: "thread_status" as const, confidence: row.confidence, status: (JSON.parse(row.payload_json) as { status: string }).status }));
const reassign = () => canReassign({ id: "t", sideEffecting: true, reassignOnTimeout: true },
  { oldAttemptId: "a", oldAttemptState: String(state()), stopConfirmations: journalEvidence(), isolation: null });
const refusal = { outcome: "denied", code: "reassign_denied", reason: "no_stop_proof" };

it.each([
  ["idle", "stopped", { outcome: "allowed", via: "stop_proven" }],
  ["stopping", "stop_requested", refusal],
  ["timeout", "stop_requested", refusal],
] as const)("§0a.7: ответ %s — попытка %s, охрана переназначения по журналу", async (status, expected, decision) => {
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  await tick(threads => ({
    threads: { ...threads, async stopThread() {
      if (status === "timeout") throw new Error("timeout");
      return { ok: true, value: { status } };
    } },
    federation: { sendToNode: vi.fn() },
    onOutcome(row, result) { run(tx => settleStop(tx, deps, row, result)); },
  }));
  expect(state()).toBe(expected);
  expect(reassign()).toEqual(decision);
});

it.each([
  ["узел недоступен", async () => { throw new Error("unreachable"); }, "unknown"],
  ["квитанция доставки получена", async () => ({ ok: true as const, value: { delivered: true as const } }), "done"],
])("P3D-05 (2) и негатив: удалённая отмена, %s — не confirmed", async (_, sendToNode, delivery) => {
  const results: unknown[] = [];
  const asked = cancelTask(k.uow, remote, "t", () => k.execute("task.cancel", { scope }));
  await tick(threads => ({
    threads, federation: { sendToNode },
    onOutcome(row, result) { results.push(run(tx => settleStop(tx, remote, row, result))); },
  }));
  const unconfirmed = { outcome: "unconfirmed", i18n_key: "orchestration.stop.unconfirmed" };
  expect(asked).toMatchObject(unconfirmed);
  expect(results).toEqual([unconfirmed]);
  expect(k.row("SELECT state FROM outbox WHERE kind='node.send'")?.state).toBe(delivery);
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
  expect(reassign()).toEqual(refusal);
});

it("R13-01: отказ записи остановки виден вызывающему, отмена и обязательство сохранены", () => {
  k.st.port.run("CREATE TRIGGER reject_stop BEFORE INSERT ON outbox WHEN NEW.kind='thread.stop' BEGIN SELECT RAISE(ABORT,'reject'); END");
  const asked = cancelTask(k.uow, deps, "t", () => k.execute("task.cancel", { scope }));
  expect(asked).toMatchObject({ command: { status: "accepted_pending" }, outcome: "unconfirmed", error: expect.anything() });
  expect(k.row("SELECT phase FROM task")?.phase).toBe("cancelled");
  expect(pending()).toEqual([{ kind: "request_stop" }]);
  expect(state()).toBe("running");
});

it("P3D-05 (4): отзыв действует в той же единице работы; удалённый узел — не подтверждён, локальный запрет уже есть", () => {
  const seen = run(tx => {
    const before = withAuthority(tx, "s", () => "used");
    const local = revokeAuthority(tx, "local-subject", 5);
    const remoteResult = revokeAuthority(tx, "s", 5, "node-9");
    return { before, local, remoteResult, after: withAuthority(tx, "s", () => "used") };
  });
  expect(seen).toEqual({ before: "used", local: { outcome: "confirmed" },
    remoteResult: { outcome: "revocation_unconfirmed", nodeId: "node-9", i18n_key: "orchestration.revocation_unconfirmed" },
    after: { status: "rejected", code: "revoked" } });
});

it.each(["active", "error", "pending", "starting", "unknown"])
("§0a.7: локальный успешный ответ со статусом %s не доказывает остановку", async status => {
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  const row = await issue();
  expect(run(tx => settleStop(tx, deps, row, { status: "done", value: { status } })))
    .toEqual({ outcome: "unconfirmed", i18n_key: "orchestration.stop.unconfirmed" });
  expect(state()).toBe("stop_requested");
  expect(proof()).toEqual([]);
});

const deliveries = () => k.rows("SELECT o.id, o.kind, g.origin_kind, g.parent_outbox_id, g.node_id FROM outbox o JOIN outbox_origin g ON g.outbox_id = o.id WHERE o.kind <> 'request_stop'");
const readOrigin = (id: string) => k.uow.read((rd) => originOf(rd, id));

it("P3D-05c: остановка по команде без родителя несёт субъект command", () => {
  run(tx => requestStop(tx, deps, "a", { kind: "command", subjectKind: "user", subjectId: "owner", commandId: "c9" }));
  expect(deliveries()).toMatchObject([{ kind: "thread.stop", origin_kind: "command", node_id: "node-2" }]);
  expect(readOrigin(String(deliveries()[0]!.id))).toEqual({ subject_kind: "user", subject_id: "owner", command_id: "c9" });
});

it("P3D-05c: восстановление без команды — internal со своим шагом", () => {
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "recovery" }));
  expect(readOrigin(String(deliveries()[0]!.id))).toEqual({ step: "recovery" });
});

it.each([[deps, "thread.stop", "node-2"], [remote, "node.send", "node-1"]] as const)("P3D-05c: развёртывание request_stop (%#) — derived от родителя, читается субъектом команды", (context, kind, node) => {
  const cancel = k.execute("task.cancel", { scope, command_id: "01930000-0000-7000-8000-0000000000c1" });
  expect(cancel.status).toBe("accepted_pending");
  const parent = String(k.row("SELECT id FROM outbox WHERE kind = 'request_stop'")!.id);
  run(tx => dispatchCancellation(tx, context, "t"));
  expect(deliveries()).toMatchObject([{ kind, origin_kind: "derived", parent_outbox_id: parent, node_id: node }]);
  expect(readOrigin(String(deliveries()[0]!.id))).toMatchObject({ command_id: "01930000-0000-7000-8000-0000000000c1" });
});

it("P3D-05c: новая доставка из прохода восстановления — internal, шаг recovery", () => {
  run(tx => requestStop(tx, deps, "a", { kind: "internal", step: "test" }));
  k.st.port.run("UPDATE execution_attempt SET thread_id='th2'");
  run(tx => sweepStops(tx, deps));
  expect(deliveries().map(row => readOrigin(String(row.id)))).toEqual(expect.arrayContaining([{ step: "test" }, { step: "recovery" }]));
  expect(deliveries()).toHaveLength(2);
});
