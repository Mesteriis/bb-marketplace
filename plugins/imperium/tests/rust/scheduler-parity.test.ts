import { beforeAll, describe, expect, it } from "vitest";
import { createRustCore } from "../../src/adapters/bb/rust-core.ts";
import type { RustCoreTickDecision, RustCoreTickInput, RustCoreTickTask } from "../../src/core/ports/rust-core.ts";
import { buildCoreWasm } from "../support/rust-artifact.ts";

// PR-05b (8): тик через TypeScript → ABI → Rust. Ожидания — литералы карточки и её формы входа (D377).
let core: ReturnType<typeof createRustCore>;
beforeAll(async () => {
  const wasm = buildCoreWasm();
  core = createRustCore({ artifactPath: wasm.path });
  await core.start();
}, 120_000);

const ok = { node_id: "n1", host_id: "h1", state: "ok" } as const;

function task(over: Partial<RustCoreTickTask> = {}): RustCoreTickTask {
  return {
    id: "t1",
    rev: 7,
    phase: "ready",
    availability: "runnable",
    block_reason: null,
    has_live_assignment: false,
    priority: 0,
    created: "0",
    campaign_id: "c",
    inputs_current: true,
    depends_on: [],
    executors: [ok],
    ...over,
  };
}

const fresh = { last_campaign: null, run: 0, slot_seq: 0, waiting: [] };
/** Состояние справедливости после выдач: кампания последней, серия, счёт выдач и ждущие. */
const state = (last_campaign: string, run: number, slot_seq: number, waiting: readonly (readonly [string, number])[] = []) =>
  ({ last_campaign, run, slot_seq, waiting: waiting.map(([campaign_id, since]) => ({ campaign_id, since })) });

type Over = Partial<RustCoreTickInput["snapshot"]> & { readonly fair?: number };

function input(tasks: RustCoreTickTask[], over: Over = {}): RustCoreTickInput {
  const { fair = 2, ...snapshot } = over;
  const campaigns = [...new Set(tasks.map((t) => t.campaign_id))].map((id) => ({ id, pause: null }));
  return {
    snapshot: { tasks, campaigns, limits: { parallel_capacity: 5, parallel_used: 0 }, fairness: fresh, ...snapshot },
    signal: { kind: "tick" },
    policy: { fair_run_limit: fair },
    now: "1000",
  };
}

const call = (payload: unknown): RustCoreTickDecision => core.call("decide", payload as never) as unknown as RustCoreTickDecision;
const tick = (tasks: RustCoreTickTask[], over: Over = {}) => call(input(tasks, over));

const act = (task_id: string, intent: string, reason: string) => ({ task_id, intent, reason });
const chosen = (id: string, reason = "selected") => [act(id, "reserve_slot", reason), act(id, "create_assignment", reason)];
const waits = (id: string, reason: string) => act(id, "wait_until", reason);
const pre = (id: string, rev: number) => ({ entity: "task", id, rev });
const pair = (task_id: string, node_id = "n1", host_id = "h1") => ({ task_id, node_id, host_id });
const limits = (parallel_capacity: number) => ({ limits: { parallel_capacity, parallel_used: 0 } });

it("(9) сквозной литерал карточки (D406): вход и выход буквально", () => {
  const output = core.call("decide", {
    snapshot: {
      tasks: [{ id: "t1", rev: 3, phase: "ready", availability: "runnable", block_reason: null, has_live_assignment: false, priority: 0, created: "1000", campaign_id: "c1", inputs_current: true, depends_on: [{ task_id: "t0", closed: true }], executors: [{ node_id: "n1", host_id: "h1", state: "ok" }, { node_id: "n2", host_id: "h1", state: "busy" }] }],
      campaigns: [{ id: "c1", pause: null }],
      limits: { parallel_capacity: 2, parallel_used: 0 },
      fairness: { last_campaign: null, run: 0, slot_seq: 0, waiting: [] },
    },
    signal: { kind: "tick" },
    policy: { fair_run_limit: 2 },
    now: "5000",
  });
  expect(output).toStrictEqual({
    actions: [{ task_id: "t1", intent: "reserve_slot", reason: "selected" }, { task_id: "t1", intent: "create_assignment", reason: "selected" }],
    wakeAt: null,
    preconditions: [{ entity: "task", id: "t1", rev: 3 }],
    placements: [{ task_id: "t1", node_id: "n1", host_id: "h1" }],
    fairness: { last_campaign: "c1", run: 1, slot_seq: 1, waiting: [] },
  });
});

it("действия и размещения идут в порядке очереди, а не по id", () => {
  const decision = tick([task({ id: "a" }), task({ id: "z", priority: 5 })]);
  expect(decision.actions).toEqual([...chosen("z"), ...chosen("a")]);
  expect(decision.placements).toEqual([pair("z"), pair("a")]);
});

it("(12) inputs_current=false и только busy — context_missing; свежие входы — limit_reached", () => {
  const busy = [{ ...ok, state: "busy" as const }];
  expect(tick([task({ executors: busy, inputs_current: false })]).actions).toEqual([waits("t1", "context_missing")]);
  expect(tick([task({ executors: busy })]).actions).toEqual([waits("t1", "limit_reached")]);
});

it("(1) открытая зависимость — dependency_open; закрытая — create_assignment и reserve_slot", () => {
  const blocked = (closed: boolean) => tick([task({ id: "B", depends_on: [{ task_id: "A", closed }] })]);
  expect(blocked(false)).toEqual({ actions: [waits("B", "dependency_open")], wakeAt: null, preconditions: [pre("B", 7)], placements: [], fairness: fresh });
  expect(blocked(true)).toEqual({ actions: chosen("B"), wakeAt: null, preconditions: [pre("B", 7)], placements: [pair("B")], fairness: state("c", 1, 1) });
});

it("(2) пауза владельца — paused_by_owner при любом лимите; пауза кампании несёт свой вид", () => {
  const paused = task({ availability: "paused", block_reason: "paused_by_owner" });
  for (const capacity of [0, 1, 1000]) {
    expect(tick([paused], limits(capacity)).actions).toEqual([waits("t1", "paused_by_owner")]);
  }
  for (const pause of ["paused_by_owner", "paused_unverified"] as const) {
    expect(tick([task()], { campaigns: [{ id: "c", pause }] }).actions).toEqual([waits("t1", pause)]);
  }
});

it("(3) лимит 2 при трёх готовых: две пары selected и limit_reached, wakeAt null", () => {
  expect(tick([task({ id: "t1" }), task({ id: "t2" }), task({ id: "t3" })], limits(2))).toEqual({
    actions: [...chosen("t1"), ...chosen("t2"), waits("t3", "limit_reached")],
    wakeAt: null,
    preconditions: [pre("t1", 7), pre("t2", 7), pre("t3", 7)],
    placements: [pair("t1"), pair("t2")],
    fairness: state("c", 2, 2, [["c", 2]]),
  });
  const used = tick([task()], { limits: { parallel_capacity: 2, parallel_used: 2 } });
  expect(used.actions).toEqual([waits("t1", "limit_reached")]);
});

it("(4) равные приоритеты — порядок по (создана, id) при любой перестановке; больший priority раньше", () => {
  const tasks = [task({ id: "b", created: "5" }), task({ id: "c", created: "3" }), task({ id: "a", created: "3" })];
  const first = (list: RustCoreTickTask[]) => tick(list, limits(1)).actions.filter((a) => a.intent === "create_assignment").map((a) => a.task_id);
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    expect(first(order.map((i) => tasks[i]!))).toEqual(["a"]);
  }
  expect(first([...tasks, task({ id: "z", created: "99", priority: 1 })])).toEqual(["z"]);
});

it.each([
  ["node_unreachable", "node_unreachable"],
  ["node_incompatible", "node_incompatible"],
] as const)("(5) все кандидаты %s — причина %s", (state, reason) => {
  expect(tick([task({ executors: [{ ...ok, state }] })]).actions).toEqual([waits("t1", reason)]);
});

it("(5) подходящей пары нет — no_executor", () => {
  expect(tick([task({ executors: [] })]).actions).toEqual([waits("t1", "no_executor")]);
  const mixed = [{ ...ok, state: "node_unreachable" as const }, { ...ok, host_id: "h2", state: "node_incompatible" as const }];
  expect(tick([task({ executors: mixed })]).actions).toEqual([waits("t1", "no_executor")]);
});

it("(6) предусловие несёт ревизию из снимка", () => {
  expect(tick([task({ rev: 12 })]).preconditions).toEqual([pre("t1", 12)]);
});

it("placements: три задачи на двух парах — n1, n2, n1 в порядке очереди при любой перестановке (T1284)", () => {
  const executors = [{ ...ok, node_id: "n2" }, ok];
  const tasks = ["t1", "t2", "t3"].map((id) => task({ id, executors }));
  const expected = [pair("t1"), pair("t2", "n2"), pair("t3")];
  expect(tick(tasks, limits(3)).placements).toEqual(expected);
  const permuted = [...tasks].reverse().map((t) => ({ ...t, executors: [...t.executors].reverse() }));
  expect(tick(permuted, limits(3)).placements).toEqual(expected);
});

it("busy: все заняты или заняты и недоступны — limit_reached; годный рядом с занятым выбирается", () => {
  const busy = { ...ok, state: "busy" as const };
  const gone = { ...ok, host_id: "h2", state: "node_unreachable" as const };
  for (const executors of [[busy], [busy, gone]]) {
    // Претендент без кандидата: кампания начинает ждать (D427).
    const waiting = [{ campaign_id: "c", since: 0 }];
    expect(tick([task({ executors })])).toEqual({ actions: [waits("t1", "limit_reached")], wakeAt: null, preconditions: [pre("t1", 7)], placements: [], fairness: { ...fresh, waiting } });
  }
  expect(tick([task({ executors: [busy, { ...ok, node_id: "n9" }] })]).placements).toEqual([pair("t1", "n9")]);
});

it.each([
  ["blocked", "dependency_open"],
  ["needs_context", "context_missing"],
  ["blocked", "no_executor"],
] as const)("своя записанная причина %s/%s пересчитывается по фактам", (availability, block_reason) => {
  expect(tick([task({ availability, block_reason })]).actions).toEqual(chosen("t1"));
});

it("чужая записанная причина возвращается как есть", () => {
  expect(tick([task({ availability: "waiting_decision", block_reason: "decision_pending" })]).actions).toEqual([waits("t1", "decision_pending")]);
  expect(tick([task({ availability: "paused", block_reason: "paused_unverified" })]).actions).toEqual([waits("t1", "paused_unverified")]);
});

const campaignsOf = (...ids: string[]) => ids.map((id) => ({ id, pause: null }));
const inCampaign = (id: string, campaign_id: string, created: string) => task({ id, campaign_id, created });

it("(13) справедливость в одном тике: a1, a2 — selected, b1 — selected_fair, a3 ждёт; состояние в ответе", () => {
  const tasks = [inCampaign("a1", "c1", "1"), inCampaign("a2", "c1", "2"), inCampaign("a3", "c1", "3"), inCampaign("b1", "c2", "4")];
  const decision = tick(tasks, limits(3));
  expect(decision.actions).toEqual([...chosen("a1"), ...chosen("a2"), waits("a3", "limit_reached"), ...chosen("b1", "selected_fair")]);
  expect(decision.fairness).toEqual(state("c2", 1, 3, [["c1", 2]]));
  expect(tick(tasks.slice(0, 3), limits(3)).actions).toEqual([...chosen("a1"), ...chosen("a2"), ...chosen("a3")]);
});

it("состояние из входа читается: перезревшая кампания идёт раньше очереди", () => {
  const tasks = [inCampaign("a1", "c1", "1"), inCampaign("b1", "c2", "2"), inCampaign("d1", "c3", "3")];
  const over = { campaigns: campaignsOf("c1", "c2", "c3"), ...limits(1) };
  const overdue = tick(tasks, { ...over, fairness: state("c1", 1, 10, [["c1", 10], ["c2", 8], ["c3", 4]]) });
  expect(overdue.actions).toEqual([waits("a1", "limit_reached"), waits("b1", "limit_reached"), ...chosen("d1", "selected_fair")]);
  expect(overdue.fairness).toEqual(state("c3", 1, 11, [["c1", 10], ["c2", 8]]));
  const early = tick(tasks, { ...over, fairness: state("c1", 1, 10, [["c1", 10], ["c2", 8], ["c3", 5]]) });
  expect(early.actions.filter((a) => a.intent === "create_assignment").map((a) => a.task_id)).toEqual(["a1"]);
});

it("(13б) занятый узел стаж не отнимает: кампания без кандидата остаётся в waiting с прежним since", () => {
  const busy = { node_id: "n1", host_id: "h1", state: "busy" } as const;
  const tasks = [inCampaign("a1", "c1", "1"), task({ id: "b1", campaign_id: "c2", created: "2", executors: [busy] })];
  const decision = tick(tasks, { ...limits(1), fairness: state("c1", 1, 9, [["c2", 3]]) });
  expect(decision.actions).toEqual([...chosen("a1"), waits("b1", "limit_reached")]);
  expect(decision.fairness).toEqual(state("c1", 2, 10, [["c2", 3]]));
});

it("(13в) завершённая кампания в состоянии: три тика подряд приняты, записей о ней в ответе нет", () => {
  const stored = state("cX", 2, 9, [["cX", 3], ["c1", 5]]);
  const over = { fairness: stored, ...limits(0) };
  for (const _ of [1, 2, 3]) {
    const decision = tick([inCampaign("a1", "c1", "1")], over);
    expect(decision.fairness).toEqual({ last_campaign: null, run: 0, slot_seq: 9, waiting: [{ campaign_id: "c1", since: 5 }] });
  }
});

it("(13г) счёт выдач за пределом точных целых — invalid_request с именем поля", () => {
  const over = { ...limits(1), fairness: { ...fresh, slot_seq: 9007199254740991 } };
  expect(() => tick([task()], over)).toThrow(expect.objectContaining({ code: "invalid_request", params: { field: "fairness.slot_seq" } }));
  const last = tick([task()], { ...limits(1), fairness: { ...fresh, slot_seq: 9007199254740990 } });
  expect(last.fairness.slot_seq).toBe(9007199254740991);
});

it("(15) задача с живым назначением действий не получает и слота не занимает", () => {
  const tasks = [task({ id: "A", created: "1", has_live_assignment: true }), task({ id: "B", created: "2" })];
  const decision = tick(tasks, { limits: { parallel_capacity: 2, parallel_used: 1 } });
  expect(decision.actions).toEqual(chosen("B"));
  expect(decision.preconditions).toEqual([pre("B", 7)]);
  expect(decision.placements).toEqual([pair("B")]);
});

describe("разбор входа тика: отказ всего вызова", () => {
  const base = input([task()]);
  const withTask = (patch: object) => ({ ...base, snapshot: { ...base.snapshot, tasks: [{ ...task(), ...patch }] } });
  const withFairness = (fairness: object) => ({ ...base, snapshot: { ...base.snapshot, fairness } });
  const without = (object: object, key: string) => Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));
  const refused = (payload: unknown, code: string) => expect(() => call(payload)).toThrow(expect.objectContaining({ code }));

  it.each([
    "id", "rev", "phase", "availability", "block_reason", "has_live_assignment", "priority", "created", "campaign_id", "inputs_current", "depends_on", "executors",
  ])("пропуск поля задачи %s", (key) => {
    refused({ ...base, snapshot: { ...base.snapshot, tasks: [without(task(), key)] } }, "invalid_request");
  });

  it.each(["tasks", "campaigns", "limits", "fairness"])("пропуск поля снимка %s", (key) => {
    refused({ ...base, snapshot: without(base.snapshot, key) }, "invalid_request");
  });

  it.each(["snapshot", "policy", "now"])("пропуск поля вызова %s", (key) => {
    refused(without(base, key), "invalid_request");
  });

  it.each([
    ["лишнее поле вызова", { ...base, extra: 1 }],
    ["лишнее поле сигнала", { ...base, signal: { kind: "tick", at: "1" } }],
    ["лишнее поле снимка", { ...base, snapshot: { ...base.snapshot, extra: [] } }],
    ["лишнее поле задачи", withTask({ extra: true })],
    ["лишнее поле зависимости", withTask({ depends_on: [{ task_id: "a", closed: true, kind: "blocks" }] })],
    ["лишнее поле кандидата", withTask({ executors: [{ ...ok, load: 1 }] })],
    ["лишнее поле кампании", { ...base, snapshot: { ...base.snapshot, campaigns: [{ id: "c", pause: null, weight: 1 }] } }],
    ["прежнее поле paused", { ...base, snapshot: { ...base.snapshot, campaigns: [{ id: "c", paused: false }] } }],
    ["снятое поле selected_in_row", { ...base, snapshot: { ...base.snapshot, campaigns: [{ id: "c", pause: null, selected_in_row: 0 }] } }],
    ["campaign_id null", withTask({ campaign_id: null })],
    ["лишнее поле лимитов", { ...base, snapshot: { ...base.snapshot, limits: { parallel_capacity: 1, parallel_used: 0, depth: 2 } } }],
    ["лишнее поле политики", { ...base, policy: { fair_run_limit: 2, t_ms: "1" } }],
    ["время числом", withTask({ created: 5 })],
    ["отрицательный лимит", { ...base, snapshot: { ...base.snapshot, limits: { parallel_capacity: -1, parallel_used: 0 } } }],
    ["предел справедливости 0", { ...base, policy: { fair_run_limit: 0 } }],
    ["пустой id", withTask({ id: "" })],
    ["paused с причиной не паузы", withTask({ availability: "paused", block_reason: "dependency_open" })],
    ["причина паузы у blocked", withTask({ availability: "blocked", block_reason: "paused_by_owner" })],
    ["пара дважды", withTask({ executors: [ok, { ...ok, state: "busy" }] })],
    ["fairness: чужая кампания дважды в waiting", withFairness(state("c", 1, 5, [["other", 1], ["other", 2]]))],
    ["fairness: since чужой кампании больше slot_seq", withFairness(state("c", 1, 5, [["other", 6]]))],
    ["fairness: кампания дважды в waiting", withFairness(state("c", 1, 5, [["c", 1], ["c", 2]]))],
    ["fairness: since больше slot_seq", withFairness(state("c", 1, 5, [["c", 6]]))],
    ["fairness: run без last_campaign", withFairness({ ...fresh, run: 1 })],
    ["fairness: отрицательный счёт", withFairness({ ...fresh, slot_seq: -1 })],
    ["fairness: лишнее поле", withFairness({ ...fresh, age: 1 })],
    ["fairness: пропуск поля", withFairness({ last_campaign: null, run: 0, slot_seq: 0 })],
    ["fairness: лишнее поле ждущей", withFairness({ ...fresh, waiting: [{ campaign_id: "c", since: 0, age: 1 }] })],
    ["пустой node_id", withTask({ executors: [{ ...ok, node_id: "" }] })],
    ["пустой host_id", withTask({ executors: [{ ...ok, host_id: "" }] })],
    ["повтор id", { ...base, snapshot: { ...base.snapshot, tasks: [task(), task()] } }],
    ["кампания вне перечня", withTask({ campaign_id: "other" })],
    ["причина у runnable", withTask({ block_reason: "dependency_open" })],
    ["blocked без причины", withTask({ availability: "blocked" })],
  ])("%s — invalid_request", (_name, payload) => {
    refused(payload, "invalid_request");
  });

  it.each([
    ["фаза", withTask({ phase: "done" })],
    ["доступность", withTask({ availability: "idle" })],
    ["причина блокировки", withTask({ availability: "blocked", block_reason: "nope" })],
    ["состояние кандидата", withTask({ executors: [{ ...ok, state: "draining" }] })],
    ["вид паузы кампании", { ...base, snapshot: { ...base.snapshot, campaigns: [{ id: "c", pause: "paused" }] } }],
  ])("незнакомое значение: %s — unsupported_value", (_name, payload) => {
    refused(payload, "unsupported_value");
  });
});

it("сигнал tick с политикой надзора — прежний разбор evaluate: unsupported_value (литерал PR-05a)", () => {
  const policy = { t_ms: "1000", t_settle_ms: "500", same_failure_limit: 2, max_continuations: 3, max_nudges: 2, max_status_requests: 1, no_executor_window_ms: "3600000" };
  expect(() => call({ snapshot: { tasks: [] }, signal: { kind: "tick" }, policy, now: "1" })).toThrow(expect.objectContaining({ code: "unsupported_value" }));
});

it("одинаковый вход — одинаковый ответ; сигнал evaluate по-прежнему принимается", () => {
  const request = input([task(), task({ id: "t2" })], limits(1));
  expect(JSON.stringify(call(request))).toBe(JSON.stringify(call(request)));
  const policy = { t_ms: "1000", t_settle_ms: "500", same_failure_limit: 2, max_continuations: 3, max_nudges: 2, max_status_requests: 1, no_executor_window_ms: "3600000" };
  const evaluated = call({ snapshot: { tasks: [] }, signal: { kind: "evaluate" }, policy, now: "1" });
  expect(Object.keys(evaluated).sort()).toEqual(["actions", "preconditions", "wakeAt"]);
});
