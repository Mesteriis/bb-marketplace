// D322 (в), тест ревью T1182 `zz-eq`: защиты остановки (`address`, `issue`, `request-stop`, `cancel`) удержаны случаями M02–M15.
// От исходного отличается связыванием диспетчера, разнесением обвязки по функциям и посылкой случая M03.
import { expect, it, describe } from "vitest";
import { createOpsKit } from "../../../../tests/support/ops-kit.ts";
import { createHarness } from "../../../../tests/support/dispatch-harness.ts";
import { appendEvent } from "../../storage/journal.ts";
import { createOutboxRepository, type OutboxRow } from "../../storage/outbox.ts";
import { createUnitOfWork, type Tx } from "../../storage/unit-of-work.ts";
import { bindInTx } from "../dispatch/registry.ts";
import { createDispatcher } from "../dispatcher/dispatcher.ts";
import { acceptResult } from "../fencing/accept-result.ts";
import { dispatchCancellation, sweepStops } from "./cancel.ts";
import { guardStop } from "./issue.ts";
import { requestStop, settleStop, acknowledgeStop } from "./request-stop.ts";

/** Причина, когда остановку ставит не команда (D810). */
const CAUSE = { kind: "internal", step: "recovery" } as const;

interface Seen {
  attempt(): Record<string, string | number | null>;
  winner(): Record<string, string | number | null> | undefined;
  readonly violations: string[];
  readonly calls: { thread: string; id: string }[];
}

function onCall(w: Seen, thread: string, id: string) {
  const a = w.attempt(), win = w.winner();
  if (a.thread_id !== thread) w.violations.push(`вызов ${thread} при треде попытки ${a.thread_id}`);
  if (win && (win.state !== "bound" || win.thread_id !== thread)) w.violations.push(`вызов ${thread} при победителе ${win.state}/${win.thread_id}`);
  if (!["stop_requested", "lost", "unknown", "stopped"].includes(String(a.execution_state))) w.violations.push(`вызов в ${a.execution_state}`);
  w.calls.push({ thread, id });
}

interface Ticking {
  readonly w: { onCall(thread: string, id: string): void; run<T>(fn: (tx: Tx) => T): T };
  readonly k: ReturnType<typeof createOpsKit>;
  readonly h: ReturnType<typeof createHarness>;
  readonly deps: { nodeId: string; clock: { now(): number }; newId(): string };
  readonly route: "L" | "Rm";
  readonly answered: { id: string; thread: string; row: OutboxRow }[];
}

async function tickOnce({ w, k, h, deps, route, answered }: Ticking, mode: string, mid?: () => void, breakDone = false) {
  let taken: OutboxRow | undefined;
  const db = createOutboxRepository(k.uow);
  const outbox = { ...db, claim(at: number, l: number) { const r = db.claim(at, l); if (r.ok && r.value[0]) taken = r.value[0]; return r; },
    ...(breakDone ? { markDone: () => ({ ok: false as const, error: { code: "conflict", message: "x" } }) } : {}) } as typeof db;
  const answer = async (thread: string, value: unknown) => {
    w.onCall(thread, taken!.id); answered.push({ id: taken!.id, thread, row: taken! }); mid?.();
    if (mode === "throw") throw new Error("timeout");
    if (mode === "reject") return { ok: false, error: { code: "AdapterRejected", message: "denied" } };
    return { ok: true, value };
  };
  const d = createDispatcher({ ...deps, recoverStops: () => undefined, uow: k.uow, outbox, isReady: () => true, safeMode: () => null, retryPolicy: () => ({ maxAttempts: 3, backoffMs: [1] }),
    threads: { ...h.threads, stopThread: ({ threadId }: { threadId: string }) => answer(threadId, { status: mode === "stopping" ? "stopping" : "idle" }) },
    federation: { sendToNode: (_: string, e: { payload: string }) => answer(JSON.parse(e.payload).thread_id, { delivered: true }) },
    onOutcome(row: OutboxRow, o: never) { if (route === "L" && mode !== "silent") w.run(tx => settleStop(tx, deps, row, o)); } } as never);
  d.start(); try { return await d.tick(); } finally { d.stop(); }
}

interface Checked extends Seen {
  readonly k: ReturnType<typeof createOpsKit>;
  proofs(): { correlation_id: string; th: string; attempt: string }[];
}

function checkWorld(w: Checked, where: string) {
  const proofs = w.proofs();
  for (const p of proofs) if (!w.calls.some(c => c.id === p.correlation_id && c.thread === p.th)) w.violations.push(`${where}: доказательство ${p.th}/${p.correlation_id} без вызова`);
  if (new Set(proofs.map(p => p.correlation_id)).size !== proofs.length) w.violations.push(`${where}: дубль доказательства`);
  if (w.attempt().execution_state === "stopped" && proofs.length === 0) w.violations.push(`${where}: stopped без доказательства`);
  if (where === "конец" && w.k.rows("SELECT id FROM outbox WHERE state='pending' AND kind!='request_stop'").length > 0) w.violations.push(`${where}: две pending`);
}

function world(route: "L" | "Rm", seedTask: Record<string, string | null> = {}) {
  let k = createOpsKit(); let n = 0, seq = 0; let now = 10_000;
  const h = createHarness(); h.dispatcher.stop();
  const deps = { nodeId: route === "L" ? "node-2" : "node-1", clock: { now: () => now }, newId: () => "stop-" + ++n };
  const calls: { thread: string; id: string }[] = [];
  const answered: { id: string; thread: string; row: OutboxRow }[] = [];
  const violations: string[] = [];
  k.seedCampaign("c1"); k.seedTask("t", { phase: "work", ...seedTask }); k.seedAttempt("t", "a", "running");
  k.st.port.run(`INSERT INTO remote_dispatch(dispatch_id,cluster_id,assignment_id,attempt_id,epoch,fence_epoch,fence_attempt,
    correlation_id,payload_hash,side,state,created_at,updated_at,created_by) VALUES('d','cl','as-t','a',0,4,1,'origin','hash','executor','spawning',1,1,'test')`);
  const run = <T>(fn: (tx: Tx) => T): T => { const r = k.uow.run(fn); if (!r.ok) throw new Error(JSON.stringify(r)); return r.value; };
  const attempt = () => k.row<Record<string, string | number | null>>("SELECT * FROM execution_attempt WHERE id='a'")!;
  const winner = () => k.row<Record<string, string | number | null>>("SELECT * FROM remote_dispatch WHERE side='executor'");
  const w = {
    get k() { return k; }, deps, calls, answered, violations, run, attempt, winner,
    repo: () => createOutboxRepository(k.uow),
    advance: (d = 1_000_000) => { now += d; },
    bind(thread: string, isRepeat: boolean) {
      return k.uow.run(tx => bindInTx(tx, { nodeId: "node-2", uow: k.uow, clock: deps.clock, createdBy: "test", newId: () => "evt-" + ++seq } as never,
        { dispatchId: "d", threadNodeId: "node-2", threadId: thread, isRepeat, source: "spawn_response", threadMetadata: { state: "dispatch",
          value: { clusterId: "cl", dispatchId: "d", attemptId: "a", assignmentId: "as-t", epoch: 0, fence: 1, payloadHash: "hash" } } } as never));
    },
    onCall: (thread: string, id: string) => onCall(w, thread, id),
    tick: (mode: string, mid?: () => void, breakDone = false) => tickOnce({ w, k, h, deps, route, answered }, mode, mid, breakDone),
    ack(id: string, thread: string | null, over: object = {}) {
      return run(tx => acknowledgeStop(tx, deps, "node-2", { correlation_id: id, attempt_id: "a", assignment_id: "as-t", epoch: 0, fence_epoch: 4, fence_attempt: 1,
        thread_id: thread, status: "idle", outcome: "confirmed", ...over } as never)).outcome;
    },
    restart() { k = { ...k, uow: createUnitOfWork(k.st.port, () => null) }; const r = createOutboxRepository(k.uow).recoverOnStart(now); if (!r.ok) throw new Error("recover"); w.sweep(); },
    sweep() { run(tx => sweepStops(tx, deps)); },
    cancel() { const c = k.execute("task.cancel", { scope: { task: "t" } }); if (c.status === "accepted_pending") run(tx => dispatchCancellation(tx, deps, "t")); return c.status; },
    finish() { return run(tx => acceptResult(tx, deps as never, { attempt_id: "a", assignment_id: "as-t", epoch: 0, fence_epoch: 4, fence_attempt: 1, outcome: "finished", correlation_id: "f" + ++seq } as never)); },
    proofs: () => k.rows<{ correlation_id: string; th: string; attempt: string }>("SELECT correlation_id,json_extract(payload_json,'$.thread_id') AS th,json_extract(payload_json,'$.attempt_id') AS attempt FROM event WHERE action='thread_status' AND result='confirmed'"),
    check: (where: string) => checkWorld(w, where),
    close() { h.close(); k.close(); },
  };
  return w;
}


const R = ["L", "Rm"] as const;
describe.each(R)("%s", route => {
  it("M02 назначение снято (superseded): выдачи нет", async () => {
    const w = world(route); w.bind("A", false); w.run(tx => requestStop(tx, w.deps, "a", CAUSE));
    w.k.st.port.run("UPDATE assignment SET state='superseded'"); await w.tick("silent"); expect(w.calls).toEqual([]); w.close(); });
  it("M03 история говорит о другом треде: выдачи нет", async () => {
    // Повторная привязка больше не пишет `dispatch.bound` (T1174), поэтому «история о другом треде» задана записью прямо.
    const w = world(route); w.bind("A", false);
    w.run(tx => appendEvent(tx, { id: "h-B", originNodeId: "node-2", sourceTs: 1, receivedTs: 1, confidence: "observed",
      actor: { kind: "system", id: "test" }, action: "dispatch.bound", correlationId: "origin", result: "ok",
      entityRefs: [{ type: "remote_dispatch", id: "d", rev: 1 }, { type: "thread", id: "node-2:B", rev: 0 }] }));
    w.run(tx => requestStop(tx, w.deps, "a", CAUSE)); await w.tick("silent"); expect(w.calls).toEqual([]); w.close(); });
  it("M05 A→B→A без истории: прежняя корреляция A не воскресает", async () => {
    const w = world(route); w.bind("A", false); w.k.st.port.run("DELETE FROM remote_dispatch");
    const set = (t: string) => w.k.st.port.run("UPDATE execution_attempt SET thread_id=?", [t]);
    w.run(tx => requestStop(tx, w.deps, "a", CAUSE)); await w.tick("silent"); const first = w.answered[0]!;
    set("B"); w.sweep(); set("A"); w.sweep();
    const out = route === "Rm" ? w.ack(first.id, "A") : w.run(tx => settleStop(tx, w.deps, first.row, { status: "done", value: { status: "idle" } })).outcome;
    expect([out, w.proofs().length]).toEqual(["unconfirmed", 0]); w.close(); });
  it("M07 доказанная строка вернулась в pending, sweep пропущен: выдачи нет", async () => {
    const w = world(route); w.bind("A", false); w.run(tx => requestStop(tx, w.deps, "a", CAUSE)); await w.tick("silent");
    const first = w.answered[0]!; if (route === "Rm") w.ack(first.id, "A"); else w.run(tx => settleStop(tx, w.deps, first.row, { status: "done", value: { status: "idle" } }));
    expect(w.proofs().length).toBe(1); w.k.st.port.run("UPDATE outbox SET state='pending',next_at=NULL,completed_at=NULL"); w.advance(); await w.tick("silent"); expect(w.calls.length).toBe(1); w.close(); });
  it("M08 чужое взятие: старая копия строки не допускается", () => {
    const w = world(route); w.bind("A", false); w.run(tx => requestStop(tx, w.deps, "a", CAUSE));
    const c = w.repo().claim(20_000, 1); const row = c.ok ? c.value[0]! : undefined!; w.k.st.port.run("UPDATE outbox SET attempts=attempts+1");
    let allowed = false; try { allowed = guardStop(w.k.uow, row, w.deps.clock) === undefined; } catch { /* отказ */ } expect(allowed).toBe(false); w.close(); });
  it("M09 попытка stopped без доказательства: выдачи нет", async () => {
    const w = world(route); w.bind("A", false); w.run(tx => requestStop(tx, w.deps, "a", CAUSE)); w.k.st.port.run("UPDATE execution_attempt SET execution_state='stopped'");
    await w.tick("silent"); expect(w.calls).toEqual([]); w.close(); });
  it("M12 обязательство чужого узла-источника не ведётся", () => {
    const w = world(route); w.bind("A", false); w.run(tx => requestStop(tx, w.deps, "a", CAUSE)); w.k.st.port.run("DELETE FROM outbox");
    w.run(tx => requestStop(tx, { ...w.deps, nodeId: "node-7" }, "a", CAUSE)); expect(w.k.rows("SELECT id FROM outbox")).toEqual([]); w.close(); });
  it("M15 попытка закончилась сама: sweep снимает pending", () => {
    const w = world(route); w.bind("A", false); w.run(tx => requestStop(tx, w.deps, "a", CAUSE)); w.finish(); w.sweep();
    expect(w.k.rows("SELECT state FROM outbox")).toEqual([{ state: "cancelled" }]); w.close(); });
});
it("M11 ответ на прежнее взятие после нового не подтверждает", async () => {
  const w = world("L"); w.bind("A", false); w.run(tx => requestStop(tx, w.deps, "a", CAUSE)); await w.tick("throw"); const first = w.answered[0]!; w.advance(); await w.tick("silent");
  expect(w.calls.length).toBe(2); expect(w.run(tx => settleStop(tx, w.deps, first.row, { status: "done", value: { status: "idle" } })).outcome).toBe("unconfirmed"); w.close(); });
it("M10 участник не подтверждает сам себя через ack", async () => {
  const w = world("L"); w.bind("A", false); w.run(tx => requestStop(tx, w.deps, "a", CAUSE)); await w.tick("silent"); expect(w.ack("stop-1", "A")).toBe("unconfirmed"); w.close(); });
