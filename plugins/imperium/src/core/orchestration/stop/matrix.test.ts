// Приёмка D210: каждая из 21 × 32 = 672 клеток автомата ADR-0005 §1 п.6а проверяется поведением на SQLite — исходный
// снимок строится штатными операциями (bindInTx, task.cancel, outbox, барьер и tick диспетчера), событие прикладывается,
// наблюдается проекция по сырым строкам базы (без производственных помощников) и вызовы портов. Таблица переписана
// дословно из docs/architecture/stop-obligation.md. Клетка, событие которой в источнике невыразимо (нарушена предпосылка
// или маршрут), по §п.«Неприменимый маршрут или нарушенная предпосылка» обязана быть R. Наблюдения — в task.meta.cell
// (`--reporter=json`).
import { afterEach, describe, expect, it } from "vitest";
import { createHarness } from "../../../../tests/support/dispatch-harness.ts";
import { createOpsKit, type Kit } from "../../../../tests/support/ops-kit.ts";
import { transitionAttempt } from "../../domain/attempt-machine.ts";
import type { ExecutionState } from "../../domain/vocab.ts";
import { adapterError } from "../../ports/index.ts";
import { createOutboxRepository, type OutboxRow } from "../../storage/outbox.ts";
import { createUnitOfWork, type Tx } from "../../storage/unit-of-work.ts";
import { bindInTx } from "../dispatch/registry.ts";
import { createDispatcher } from "../dispatcher/dispatcher.ts";
import { acceptResult } from "../fencing/accept-result.ts";
import { sweepStops } from "./cancel.ts";
import { guardStop } from "./issue.ts";
import { acknowledgeStop, requestStop, settleStop } from "./request-stop.ts";

declare module "vitest" { interface TaskMeta { cell?: unknown } }

const TABLE = `
| event | O | N | Z | Ws | Wc | Ps | Pc | Ks | Kc | Is | Ic | Ds | Dc | Us | Uc | Fs | Fc | Xs | Xc | Vs | Vc |
| request_wait | Ws | R | R | Ws | Wc | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
| request_bound | Ps | R | R | R | R | Ps | Pc | Ks | Kc | Is | Ic | Ds | Dc | Us | Uc | Fs | Fc | Xs | Xc | Vs | Vc |
| cancel_empty | N | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
| cancel_wait | Wc | R | R | Wc | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
| cancel_bound | Pc | R | R | R | R | Pc | R | Kc | R | Ic | R | Dc | R | Uc | R | Pc | R | Pc | R | Vc | R |
| repeat | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
| bind | R | R | R | Ps | Pc | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
| replace | R | R | R | R | R | Ps | Pc | Ps | Pc | Ps | Pc | Ps | Pc | Ps | Pc | Ps | Pc | Ps | Pc | Ps | Pc |
| same | R | R | R | R | R | Ps | Pc | Ks | Kc | Is | Ic | Ds | Dc | Us | Uc | Fs | Fc | Xs | Xc | Vs | Vc |
| claim | R | R | R | R | R | Ks | Kc | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
| send | R | R | R | R | R | R | R | Is | Ic | R | R | R | R | R | R | R | R | R | R | R | R |
| done | R | R | R | R | R | R | R | R | R | Ds | Dc | R | R | R | R | R | R | R | R | R | R |
| failed | R | R | R | R | R | R | R | Fs | Fc | Fs | Fc | R | R | R | R | R | R | R | R | R | R |
| uncertain | R | R | R | R | R | R | R | R | R | Us | Uc | R | R | R | R | R | R | R | R | R | R |
| retry | R | R | R | R | R | R | R | R | R | Ps | Pc | R | R | R | R | R | R | R | R | R | R |
| exhausted | R | R | R | R | R | R | R | R | R | Fs | Fc | R | R | R | R | R | R | R | R | R | R |
| cancel_send | R | R | R | R | R | Xs | Xc | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
| proof | R | R | R | R | R | R | R | R | R | Vs | Vc | Vs | Vc | Vs | Vc | R | R | R | R | R | R |
| stopping | R | R | R | R | R | R | R | R | R | Is | Ic | Ds | Dc | Us | Uc | R | R | R | R | R | R |
| stale | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
| null_ack | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
| restart_local | O | N | Z | Ws | Wc | Ps | Pc | Ps | Pc | Ps | Pc | Ds | Dc | R | R | Fs | Fc | Xs | Xc | Vs | Vc |
| restart_remote | O | N | Z | Ws | Wc | Ps | Pc | Us | Uc | Us | Uc | Ds | Dc | Us | Uc | Fs | Fc | Xs | Xc | Vs | Vc |
| sweep | O | N | Z | Ws | Wc | Ps | Pc | Ks | Kc | Is | Ic | Ds | Dc | Us | Uc | Fs | Fc | Xs | Xc | Vs | Vc |
| invalid | R | R | R | Z | Z | Z | Z | Z | Z | Z | Z | Z | Z | Z | Z | Z | Z | Z | Z | Z | Z |
| finish | R | R | R | Z | R | Z | R | Z | R | Z | R | Z | R | Z | R | Z | R | Z | R | Vs | Vc |
| lost | R | R | R | Ws | Wc | Ps | Pc | Ks | Kc | Is | Ic | Ds | Dc | Us | Uc | Fs | Fc | Xs | Xc | R | R |
| reconcile_done | R | R | R | R | R | R | R | R | R | R | R | R | R | Ds | Dc | R | R | R | R | R | R |
| reconcile_failed | R | R | R | R | R | R | R | R | R | R | R | R | R | Fs | Fc | R | R | R | R | R | R |
| reconcile_cancel | R | R | R | R | R | R | R | R | R | R | R | R | R | Xs | Xc | R | R | R | R | R | R |
| reconcile_retry | R | R | R | R | R | R | R | R | R | R | R | R | R | Ps | Pc | R | R | R | R | R | R |
| rollback | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R | R |
`.trim().split("\n").map(line => line.split("|").slice(1, -1).map(cell => cell.trim()));

const COLUMNS = TABLE[0]!.slice(1);
const ROWS = TABLE.slice(1).map(([event, ...cells]) => ({ event: event!, cells }));
type Route = "L" | "Rm";
type Address = "bound" | "unbound" | "noAttempt";
interface Source { column: string; variant: string; address: Address; route: Route }

const TRANSPORT = ["done", "failed", "uncertain", "retry", "exhausted"];
const TERMINAL = ["finished", "failed_infra", "failed_agent", "superseded"];

/** Все построения колонки: «c» — прямая отмена и присоединение к отдельному запросу. */
function sources(column: string, route: Route): Source[] {
  const of = (address: Address, variant = ""): Source => ({ column, route, address, variant });
  if (column === "O") return [of("bound", "bound"), of("unbound", "unbound"), of("noAttempt", "noAttempt")];
  if (column === "N") return [of("noAttempt")];
  if (column === "Z") return [of("bound", "bound"), of("unbound", "unbound")];
  const address: Address = column.startsWith("W") ? "unbound" : "bound";
  if (column === "Vs") return [of(address, "done"), of(address, "call")];
  if (column === "Vc") return [of(address, "done"), of(address, "call"), of(address, "joined")];
  return column.endsWith("c") ? [of(address, "direct"), of(address, "joined")] : [of(address)];
}

type Case = { event: string; phase: string } & Source;
const only = (events: string[], test: (c: Case) => boolean) => (c: Case) => events.includes(c.event) && test(c);
const RECONCILE = ["reconcile_done", "reconcile_failed", "reconcile_cancel", "reconcile_retry"];

/** Почему событие в этом источнике выразить нечем: первое подходящее правило. */
const INEXPRESSIBLE: readonly (readonly [(c: Case) => boolean, string])[] = [
  [c => c.phase === "U" && c.route === "L", "маршрут: unknown не бывает у идемпотентной локальной отправки"],
  [c => c.variant === "noAttempt" && c.event !== "cancel_empty", "предпосылка: вариант без попытки нужен только cancel_empty"],
  [only(["request_wait"], c => c.address === "bound"), "предпосылка: запрос без адреса"],
  [only(["request_bound"], c => c.address === "unbound"), "предпосылка: запрос с адресом"],
  [only(["cancel_empty"], c => c.address !== "noAttempt"), "предпосылка: отмена без попытки"],
  [only(["cancel_wait"], c => c.address !== "unbound"), "предпосылка: отмена без адреса"],
  [only(["cancel_bound"], c => c.address === "unbound"), "предпосылка: отмена с адресом"],
  [only(["repeat"], c => c.column !== "N" && !c.column.endsWith("c")), "предпосылка: нет принятой отмены"],
  [only(["replace", "same"], c => c.address !== "bound"), "предпосылка: есть привязанный тред"],
  [only(["done", "uncertain", "retry", "exhausted"], c => c.phase === "K"), "предпосылка: вызов порта не начат"],
  [only(["uncertain", "restart_remote", ...RECONCILE], c => c.route !== "Rm"), "маршрут: только Rm"],
  [only(["retry", "exhausted", "restart_local"], c => c.route !== "L"), "маршрут: только L"],
  [only(RECONCILE, c => ["K", "I"].includes(c.phase)), "предпосылка: сверка берёт только unknown"],
  [only(["reconcile_cancel"], c => c.phase === "P"), "предпосылка: сверка берёт только unknown"],
];

function inexpressible(event: string, s: Source): string | null {
  const given = { ...s, event, phase: s.column.charAt(0) };
  return INEXPRESSIBLE.find(([holds]) => holds(given))?.[1] ?? null;
}

type Port = "ok" | "definite" | "throw";

class World {
  k: Kit = createOpsKit();
  now = 10_000;
  calls: string[] = [];
  claimed: OutboxRow | undefined;
  /** Выполняется внутри вызова порта: присоединение отмены (Ic) и наблюдение источника I. */
  whileCalling: (() => void) | undefined;
  private n = 0;
  private seq = 0;

  constructor(readonly route: Route) {
    this.k.seedCampaign("c1");
    this.k.seedTask("t", { phase: "work" });
    this.k.seedAttempt("t", "a", "running");
    this.k.st.port.run(`INSERT INTO remote_dispatch(dispatch_id,cluster_id,assignment_id,attempt_id,epoch,fence_epoch,fence_attempt,
      correlation_id,payload_hash,side,state,created_at,updated_at,created_by)
      VALUES('d','cl','as-t','a',0,4,1,'origin','hash','executor','spawning',1,1,'test')`);
    // Производственный запуск всегда оставляет намерение; без него конфликт привязки не открывает раунд сверки (T1324-r1, F2).
    this.k.st.port.run(`INSERT INTO outbox(id,kind,effect_class,payload_json,dedupe_key,correlation_id,state,attempts,created_at,updated_at,created_by)
      VALUES('spawn-d','thread.spawn','mutating','{"projectId":"p"}','dispatch:spawn:d','origin','done',1,1,1,'test')`);
  }

  get deps() {
    return { nodeId: this.route === "L" ? "node-2" : "node-1", clock: { now: () => this.now }, newId: () => `stop-${++this.n}` };
  }

  run<T>(fn: (tx: Tx) => T): T {
    const r = this.k.uow.run(fn);
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.value;
  }

  repo() { return createOutboxRepository(this.k.uow); }

  bind(threadId: string, isRepeat: boolean) {
    const deps = { nodeId: "node-2", uow: this.k.uow, clock: this.deps.clock, createdBy: "test", newId: () => `evt-${++this.seq}` };
    const metadata = { clusterId: "cl", dispatchId: "d", attemptId: "a", assignmentId: "as-t", epoch: 0, fence: 1, payloadHash: "hash" };
    this.run(tx => bindInTx(tx, deps, { dispatchId: "d", threadNodeId: "node-2", threadId, isRepeat, source: "spawn_response",
      threadMetadata: { state: "dispatch", value: metadata } }));
  }

  sweep() { this.run(tx => sweepStops(tx, this.deps)); }
  request() { return this.run(tx => requestStop(tx, this.deps, "a", { kind: "internal", step: "test" })).outcome; }
  cancel() {
    if (this.k.execute("task.cancel", { scope: { task: "t" } }).status === "accepted_pending") this.sweep();
  }
  noAttempt() { this.k.st.port.run("UPDATE task SET current_attempt_id=NULL,current_assignment_id=NULL"); }

  attempt() {
    return this.k.row<{ execution_state: ExecutionState; rev: number; thread_id: string | null; fence_attempt: number }>(
      "SELECT execution_state,rev,thread_id,fence_attempt FROM execution_attempt WHERE id='a'")!;
  }

  private read(id: string): OutboxRow {
    const r = this.k.row<Omit<OutboxRow, "payload"> & { body: string }>(`SELECT id,kind,target_node_id AS targetNodeId,
      effect_class AS effectClass,payload_json AS body,dedupe_key AS dedupeKey,correlation_id AS correlationId,
      causation_id AS causationId,state,attempts,next_at AS nextAt FROM outbox WHERE id=?`, [id])!;
    return { ...r, payload: JSON.parse(r.body) as unknown };
  }

  deliveries() { return this.k.rows<{ id: string }>("SELECT id FROM outbox WHERE kind NOT IN ('request_stop','thread.spawn') ORDER BY rowid").map(r => this.read(r.id)); }

  static threadOf(row: OutboxRow): string | null {
    const body = row.payload as { threadId?: string; envelope?: { payload: string } };
    return body.envelope ? (JSON.parse(body.envelope.payload) as { thread_id: string }).thread_id : body.threadId ?? null;
  }

  /** Последняя доставка на текущий адрес попытки. */
  latest() {
    const thread = this.attempt().thread_id;
    return this.deliveries().filter(row => World.threadOf(row) === thread).at(-1);
  }

  claim() {
    const claimed = this.repo().claim(this.now, 10);
    if (!claimed.ok) throw new Error(claimed.error.code);
    this.claimed = claimed.value.find(row => row.kind !== "request_stop") ?? this.claimed;
  }

  /** Единственный вызов порта по взятой строке: сначала производственный барьер, затем сам вызов. */
  send(row: OutboxRow) {
    let refused = true;
    try { refused = guardStop(this.k.uow, row, this.deps.clock) !== undefined; } catch { /* барьер не пропустил */ }
    if (!refused) this.calls.push(World.threadOf(row)!);
  }

  async tick(port: Port = "ok", maxAttempts = 3) {
    const h = createHarness();
    h.dispatcher.stop();
    const answer = async <V>(thread: string, value: V) => {
      this.calls.push(thread);
      this.whileCalling?.();
      this.whileCalling = undefined;
      if (port === "throw") throw new Error("timeout");
      if (port === "definite") return { ok: false as const, error: adapterError("AdapterRejected", "denied") };
      return { ok: true as const, value };
    };
    const dispatcher = createDispatcher({ recoverStops: () => undefined, ...this.deps, uow: this.k.uow, outbox: this.repo(), isReady: () => true,
      safeMode: () => null, retryPolicy: () => ({ maxAttempts, backoffMs: [1] }),
      threads: { ...h.threads, stopThread: ({ threadId }) => answer(threadId, { status: "idle" }) },
      federation: { sendToNode: (_, envelope) => answer(JSON.parse(envelope.payload).thread_id as string, { delivered: true }) } });
    dispatcher.start();
    try { await dispatcher.tick(); } finally { dispatcher.stop(); h.close(); }
  }

  /** Наблюдение участника по текущей доставке: локальный ответ вызова либо ack узла. */
  proof(outcome: "confirmed" | "stopping" = "confirmed", damage?: "fence" | "thread") {
    const row = this.latest() ?? this.fakeRow();
    const thread = damage === "thread" ? null : World.threadOf(row);
    const fence_epoch = damage === "fence" ? 5 : 4;
    if (this.route === "Rm") {
      return this.run(tx => acknowledgeStop(tx, this.deps, "node-2", { correlation_id: row.id, attempt_id: "a", assignment_id: "as-t",
        epoch: 0, fence_epoch, fence_attempt: 1, thread_id: thread, status: "idle", outcome })).outcome;
    }
    const body = row.payload as { threadId: string; ref: object };
    const payload = damage ? { threadId: thread, ref: { ...body.ref, fence_epoch, thread_id: thread } } : row.payload;
    const value = { status: outcome === "stopping" ? "stopping" : "idle" };
    return this.run(tx => settleStop(tx, this.deps, { ...row, payload }, { status: "done", value })).outcome;
  }

  private fakeRow(): OutboxRow {
    const ref = { attempt_id: "a", assignment_id: "as-t", task_id: "t", epoch: 0, fence_epoch: 4, fence_attempt: 1,
      node_id: "node-2", thread_id: this.attempt().thread_id };
    return { id: "stop-none", kind: "thread.stop", effectClass: "idempotent", targetNodeId: "node-2",
      payload: { threadId: ref.thread_id, ref }, dedupeKey: "attempt.stop:none", correlationId: "stop-none",
      causationId: null, state: "done", attempts: 1, nextAt: null };
  }

  restart() {
    this.k = { ...this.k, uow: createUnitOfWork(this.k.st.port, () => null) };
    expect(this.repo().recoverOnStart(this.now).ok).toBe(true);
    this.sweep();
  }

  finish() {
    return this.run(tx => acceptResult(tx, this.deps, { attempt_id: "a", assignment_id: "as-t", epoch: 0, fence_epoch: 4,
      fence_attempt: 1, outcome: "finished", correlation_id: "finish" }));
  }

  /** Внешняя смена состояния попытки разрешённым ребром автомата; запрещённое ребро не пишется. */
  move(to: ExecutionState) {
    if (!transitionAttempt(this.attempt().execution_state, to).ok) return false;
    this.k.st.port.run("UPDATE execution_attempt SET execution_state=?", [to]);
    return true;
  }

  private issued(row: OutboxRow) {
    return this.k.row("SELECT 1 AS x FROM event WHERE action='stop.issued' AND correlation_id=? AND json_extract(payload_json,'$.attempts')=?",
      [row.id, row.attempts]) !== undefined;
  }

  /** Колонка таблицы по сырым строкам. */
  project(): string {
    const parent = this.k.row<{ last_error: string | null }>("SELECT last_error FROM outbox WHERE kind='request_stop'");
    if (!parent && !this.k.row("SELECT 1 AS x FROM event WHERE action='stop.requested'")) return "O";
    if (parent?.last_error === "no_attempt") return "N";
    const a = this.attempt();
    if (a.fence_attempt !== 1 || TERMINAL.includes(a.execution_state)) return "Z";
    const row = a.thread_id ? this.latest() : undefined;
    return (row ? this.phase(row) : "W") + (parent ? "c" : "s");
  }

  private phase(row: OutboxRow) {
    if (this.k.row("SELECT 1 AS x FROM event WHERE action='thread_status' AND result='confirmed' AND correlation_id=?", [row.id])) return "V";
    if (row.state === "inflight") return this.issued(row) ? "I" : "K";
    return { pending: "P", done: "D", unknown: "U", failed: "F", cancelled: "X" }[row.state];
  }

  snapshot() {
    return { state: this.project(), attempt: this.attempt(),
      proofs: this.k.rows("SELECT id FROM event WHERE action='thread_status'").length,
      deliveries: this.deliveries().length, calls: this.calls.length };
  }

  close() { this.k.close(); }
}

const cancelId = (w: World) => (w.claimed ?? w.latest())?.id ?? "stop-none";

/** Доводит отдельную отправку до нужной фазы. */
async function advance(w: World, phase: string, variant: string) {
  if (phase === "K") w.claim();
  if (phase === "I") { w.claim(); w.send(w.claimed!); }
  if (phase === "D") await w.tick("ok");
  if (phase === "U") await w.tick("throw");
  if (phase === "F") await w.tick("definite");
  if (phase === "X") expect(w.repo().cancel(w.latest()!.id, { now: w.now, error: "withdrawn" }).ok).toBe(true);
  if (phase !== "V") return;
  if (variant === "call") { w.claim(); w.send(w.claimed!); }
  else await w.tick("ok");
  w.proof();
}

/** Отмена после F и X — уже новая выдача (cancel_bound.Fs/Xs → Pc): присоединяем к живой строке и лишь затем исход. */
async function joinBeforeOutcome(w: World, phase: string) {
  await advance(w, phase === "F" ? "K" : "P", "");
  w.cancel();
  const db = w.repo();
  const options = { now: w.now, error: "rejected" };
  expect((phase === "F" ? db.markFailed(w.claimed!.id, options) : db.cancel(w.latest()!.id, options)).ok).toBe(true);
  w.sweep();
}

async function buildAddressed(w: World, s: Source, transport: boolean) {
  const phase = s.column.charAt(0);
  const joined = s.variant === "joined";
  w.bind("A", false);
  if (s.column.endsWith("c") && !joined) w.cancel();
  else w.request();
  // Транспортное событие из I приходит из настоящего tick: строим P, а отмену присоединяем, пока вызов идёт.
  if (phase === "I" && transport) {
    if (joined) w.whileCalling = () => w.cancel();
    return;
  }
  if (joined && ["F", "X"].includes(phase)) return joinBeforeOutcome(w, phase);
  await advance(w, phase, s.variant);
  if (joined) w.cancel();
}

/** O и Z: адрес по варианту; у Z обязательство было и попытка затем выбыла. */
function buildIdle(w: World, s: Source) {
  if (s.address === "bound") w.bind("A", false);
  if (s.address === "noAttempt") w.noAttempt();
  if (s.column !== "Z") return;
  w.request();
  w.finish();
  w.sweep();
}

function buildWaiting(w: World, s: Source) {
  if (s.column === "Ws" || s.variant === "joined") w.request();
  if (s.column === "Wc") w.cancel();
}

async function build(s: Source, event: string) {
  const w = new World(s.route);
  if (s.column === "O" || s.column === "Z") buildIdle(w, s);
  else if (s.column === "N") { w.noAttempt(); w.cancel(); }
  else if (s.column.startsWith("W")) buildWaiting(w, s);
  else await buildAddressed(w, s, TRANSPORT.includes(event));
  w.calls = [];
  return w;
}

const refusedOr = (result: { ok: boolean }) => (result.ok ? "applied" : "refused");

interface Applied { w: World; s: Source; repo: ReturnType<World["repo"]>; now: number; id: string; inCall: boolean }
type Handler = (a: Applied) => unknown;

/** Транспортный исход: из I — настоящий tick с ответом порта, из прочих колонок — тот же переход outbox. */
const transport = (port: Port, direct: (a: Applied) => { ok: boolean }, maxAttempts?: number): Handler =>
  async a => a.inCall ? await a.w.tick(port, maxAttempts) : refusedOr(direct(a));
/** Сверка unknown и следующий разбор. */
const reconcile = (direct: (a: Applied) => { ok: boolean }): Handler => a => { refusedOr(direct(a)); a.w.sweep(); };

/** Отменённая задача: результат — late/task_closed и не меняет проекцию (клетки finish.*c — R, stop-obligation.md). */
function finish({ w, s }: Applied) {
  const accepted = w.finish();
  if (s.column.endsWith("c")) {
    expect(accepted).toEqual({ outcome: "late", reason: "task_closed" });
    expect(w.project()).toBe(s.column);
  }
  w.sweep();
}

function rollback({ w }: Applied) {
  expect(w.k.uow.run(tx => {
    tx.run("UPDATE execution_attempt SET thread_id='C' WHERE thread_id IS NOT NULL");
    sweepStops(tx, w.deps);
    requestStop(tx, w.deps, "a", { kind: "internal", step: "test" });
    tx.run("INSERT INTO task(id) VALUES ('t')");
  }).ok).toBe(false);
}

const request: Handler = ({ w }) => w.request();
const cancel: Handler = ({ w }) => w.cancel();
const restart: Handler = ({ w }) => w.restart();
const bindThen = (thread: (w: World) => string, isRepeat: boolean): Handler => ({ w }) => { w.bind(thread(w), isRepeat); w.sweep(); };

/** Каждое событие таблицы — штатной операцией; значение — наружный ответ, если он есть. */
const EVENTS: Record<string, Handler> = {
  request_wait: request, request_bound: request,
  cancel_empty: cancel, cancel_wait: cancel, cancel_bound: cancel, repeat: cancel,
  bind: bindThen(() => "C", false), replace: bindThen(() => "B", true), same: bindThen(w => w.attempt().thread_id!, false),
  claim: ({ w }) => w.claim(),
  send: async ({ w }) => {
    const row = w.claimed ?? w.latest();
    if (row) w.send(row);
    else await w.tick();
  },
  done: transport("ok", a => a.repo.markDone(a.id, { now: a.now })),
  failed: transport("definite", a => a.repo.markFailed(a.id, { now: a.now, error: "denied" })),
  uncertain: transport("throw", a => a.repo.markUnknown(a.id, { now: a.now, error: "timeout" })),
  retry: transport("throw", a => a.repo.release(a.id, { now: a.now, nextAt: a.now, error: "timeout" })),
  exhausted: transport("throw", a => a.repo.markFailed(a.id, { now: a.now, error: "retries_exhausted: timeout" }), 1),
  cancel_send: a => refusedOr(a.repo.cancel(a.id, { now: a.now, error: "withdrawn" })),
  proof: ({ w }) => w.proof(),
  stopping: ({ w }) => w.proof("stopping"),
  stale: ({ w }) => w.proof("confirmed", "fence"),
  null_ack: ({ w }) => w.proof("confirmed", "thread"),
  restart_local: restart, restart_remote: restart,
  sweep: ({ w }) => { w.sweep(); w.sweep(); },
  invalid: ({ w }) => { w.k.st.port.run("UPDATE execution_attempt SET fence_attempt=2"); w.sweep(); },
  lost: ({ w }) => { w.move("lost"); w.sweep(); },
  finish,
  reconcile_done: reconcile(a => a.repo.markDone(a.id, { now: a.now, reconciliation: "present" })),
  reconcile_failed: reconcile(a => a.repo.markFailed(a.id, { now: a.now, error: "absent", reconciliation: "absent_confirmed" })),
  reconcile_cancel: reconcile(a => a.repo.cancel(a.id, { now: a.now, error: "owner", reconciliation: "owner_decided" })),
  reconcile_retry: reconcile(a => a.repo.release(a.id, { now: a.now, nextAt: a.now, reconciliation: "absent_confirmed" })),
  rollback,
};

async function apply(w: World, event: string, s: Source): Promise<unknown> {
  const inCall = s.column.startsWith("I") && TRANSPORT.includes(event);
  return EVENTS[event]!({ w, s, inCall, repo: w.repo(), now: w.now, id: cancelId(w) });
}

/** Наружный ответ, которого требует клетка (§9 «confirmed — вход в V и чтение V», stopping — только допущенный). */
function answer(event: string, expected: string, state: string) {
  if (event === "proof") return expected === "R" ? "unconfirmed" : "confirmed";
  if (event === "stopping") return expected === "R" ? "unconfirmed" : "stopping";
  if (event === "stale" || event === "null_ack") return "unconfirmed";
  if (event.startsWith("request_")) return state.startsWith("V") ? "confirmed" : "unconfirmed";
  return undefined;
}

interface Cell { id: string; event: string; column: string; expected: string }
const cells: Cell[] = ROWS.flatMap(({ event, cells: row }) =>
  COLUMNS.map((column, i) => ({ id: `${event}.${column}`, event, column, expected: row[i]! })));
const plan = cells.flatMap(cell => (["L", "Rm"] as const).map(route => {
  const all = sources(cell.column, route).map(source => ({ source, reason: inexpressible(cell.event, source) }));
  return { cell, route, runnable: all.filter(x => x.reason === null).map(x => x.source), reason: all[0]!.reason };
}));

it("D210: 21 состояние × 32 события = 672 клетки, ID не повторяются", () => {
  expect(COLUMNS).toHaveLength(21);
  expect(ROWS).toHaveLength(32);
  expect(new Set(cells.map(c => c.id)).size).toBe(672);
});

it("D210: каждая клетка с переходом прикладывается хотя бы на одном маршруте", () => {
  const run = new Set(plan.filter(p => p.runnable.length).map(p => p.cell.id));
  expect(cells.filter(c => c.expected !== "R" && !run.has(c.id)).map(c => c.id)).toEqual([]);
});

describe("D210: поведение клеток", () => {
  let world: World | undefined;
  afterEach(() => { world?.close(); world = undefined; });

  for (const { cell, route, runnable, reason } of plan) {
    if (!runnable.length) {
      it(`${cell.id} ${route}: невыразима — R`, async ({ task }) => {
        // Маршрутная клетка принадлежит другому маршруту; нарушенная предпосылка обязана быть R в таблице.
        if (!reason!.startsWith("маршрут")) expect(cell.expected).toBe("R");
        // unknown у локального маршрута не строится вовсе: снимать нечего.
        const source = cell.column.startsWith("U") && route === "L" ? undefined : sources(cell.column, route)[0]!;
        let state: string | undefined;
        if (source) {
          state = (world = await build(source, "sweep")).project();
          expect(state).toBe(cell.column);
        }
        task.meta.cell = { ...cell, expected: "R", route, source: state ?? "не строится", observed: "R", reason };
      });
      continue;
    }
    it.for(runnable)(`${cell.id} ${route} $variant → ${cell.expected}`, async (source, { task }) => {
      const w = world = await build(source, cell.event);
      const inCall = cell.column.startsWith("I") && TRANSPORT.includes(cell.event);
      let during: string | undefined;
      if (inCall) {
        const join = w.whileCalling;
        w.whileCalling = () => { join?.(); during = w.project(); };
      }
      const before = w.snapshot();
      // Источник построен верно (для события из идущего вызова он ещё pending: в I его переводит сам tick).
      if (!inCall) expect(before.state).toBe(cell.column);
      const outward = await apply(w, cell.event, source);
      const after = w.snapshot();
      if (inCall) expect(during).toBe(cell.column);
      const expected = cell.expected === "R" ? cell.column : cell.expected;
      expect(after.state).toBe(expected);
      expect(after.proofs - before.proofs).toBe(cell.event === "proof" && cell.expected !== "R" ? 1 : 0);
      expect(w.calls.length - before.calls).toBe((inCall || (cell.event === "send" && cell.expected !== "R")) ? 1 : 0);
      // Само событие меняет строку попытки; у O/N/Z это и первая привязка или смена треда без обязательства.
      const external = ["lost", "invalid", "finish"].includes(cell.event) ||
        (["bind", "replace"].includes(cell.event) && ["O", "N", "Z"].includes(cell.column));
      if (cell.expected === "R") {
        expect(after.deliveries).toBe(before.deliveries);
        if (!external) expect(after.attempt).toEqual(before.attempt);
      }
      const required = answer(cell.event, cell.expected, expected);
      if (required !== undefined) expect(outward).toBe(required);
      // Фактическая выдача после события: новый проход и tick зовут только текущий адрес и только из P.
      w.sweep();
      w.calls = [];
      w.now += 1_000_000;
      await w.tick();
      expect(w.calls).toEqual(expected.startsWith("P") ? [w.attempt().thread_id] : []);
      task.meta.cell = { ...cell, route, variant: source.variant, source: inCall ? { ...before, state: cell.column } : before,
        observed: after, outward, callsAfter: w.calls };
    });
  }
});
