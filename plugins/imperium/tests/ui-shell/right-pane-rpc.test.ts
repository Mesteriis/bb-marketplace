// P4-06b: порт правой панели поверх RPC панели. Ответы сервера и ожидания — литералы: формы `view.task` и `view.journal`
// (P4-13), `view.attention` (P4-14).
import { afterEach, describe, expect, it, vi } from "vitest";
import { RPC_TIMEOUT_MS, type PanelRpc } from "../../src/ui/rpc/panel-rpc.ts";
import { rightPanePort } from "../../src/ui/rpc/right-pane.ts";
import { createSharedRpc } from "../../src/ui/rpc/shared-rpc.ts";

type Calls = [string, unknown][];

/** Отвечает по имени метода; имени нет в перечне — отказ вызова, как у незарегистрированного метода. */
const rpcOf = (replies: Record<string, unknown>, calls: Calls = []): PanelRpc => ({
  call: async (method, input) => {
    calls.push([method, input]);
    if (!Object.hasOwn(replies, method)) throw new Error("unknown method");
    return replies[method];
  },
});

const ok = (value: unknown) => ({ ok: true, value });

const journalRow = (no: number, over: object = {}) => ({
  no, id: `e${no}`, action: "task.create", result: "ok", reason: null, actor: { kind: "owner", id: "owner-1" }, commandId: "c1",
  originNodeId: "n1", sourceTs: 1000, receivedTs: 2000, confidence: "observed", taskIds: ["t1"], attemptId: null, corrupt: false, ...over,
});

const attempt = (no: number, over: object = {}) => ({
  attemptId: `a${no}`, attemptNo: no, executionState: "running", nodeId: "n1", hostId: "h1", threadRef: null,
  providerId: "claude-code", model: "m", late: false, current: false, ...over,
});

const shown = { total: 0, truncated: false };

const DETAILS = {
  task: { id: "t1", title: "Собрать отчёт", rev: 7, phase: "review", availability: "active", blockReason: null, projectId: "p1", campaignId: "k1" },
  assignment: { id: "as1", state: "accepted", profileRevisionId: "pr1", profileId: "ag1", profileName: "Писарь", nodeId: "n1", hostId: "h1" },
  attempts: [attempt(2, { current: true, threadRef: { nodeId: null, threadId: "thr-2" } }), attempt(1, { executionState: "failed_infra" })],
  criteria: [],
  requirements: [
    { id: "r1", code: "R-1", text: "Выгрузка не теряет строк", status: "active" },
    { id: "r2", code: "R-2", text: "Старое", status: "withdrawn" },
  ],
  reports: [
    { evidenceId: "ev1", result: "pass", summary: "Сделано", command: null, executor: "ag1", threadRef: null, at: 3000, corrupt: false },
    { evidenceId: "ev2", result: "pass", summary: null, command: null, executor: null, threadRef: null, at: 4000, corrupt: true },
  ],
  checks: [{ evidenceId: "ck1", level: "verified_by_run", applicability: "current", result: "pass", command: "npm test", executor: "node", startedAt: 1, finishedAt: 2 }],
  acceptance: [],
  events: { rows: [journalRow(1), journalRow(2, { actor: null, corrupt: true })], nextBefore: null, corruptRows: 1 },
  totals: { attempts: shown, criteria: { ...shown, mandatory: 0 }, reports: shown, checks: shown },
  currentAttempt: null, currentCheck: null, criteriaState: null,
};

const round = (id: string, blockedTaskIds: string[]) => ({
  id, dedupeKey: `reconcile:n1:${id}`, rev: 41, kind: "reconcile", text: "", options: [], recommendedOptionId: null,
  blockedTaskIds, dangerous: true, source: "reconcile",
  reconcile: { intentId: id, intentKind: "spawn", openedSeq: 41, candidates: [], advisory: true },
});

const ATTENTION = { items: [round("i1", ["t1"]), round("i2", ["t9"]), round("i3", [])], total: 3, truncated: false };

afterEach(() => vi.useRealTimers());

describe("порт правой панели: задача", () => {
  it("сохраняет наблюдение и самоотчёт прежней попытки при разборе ответа", async () => {
    const observation = {
      delivery: "sent", recommendations: [{ index: 1, kind: "skill", name: "lint" }],
      requested: { providerId: "claude-code", model: "m" }, observed: null, catalog: null,
      reported: [{ index: 1, status: "skipped" }], reportedAt: 3000,
    };
    const details = { ...DETAILS, attempts: [DETAILS.attempts[0], attempt(1, { roleObservation: observation })] };
    const task = await rightPanePort(rpcOf({ "view.task": ok(details), "view.attention": ok(ATTENTION) })).task("t1");
    expect(task.attempts[1]?.roleObservation).toEqual(observation);
  });
  it("спрашивает view.task с задачей и view.attention с её проектом", async () => {
    const calls: Calls = [];
    await rightPanePort(rpcOf({ "view.task": ok(DETAILS), "view.attention": ok(ATTENTION) }, calls)).task("t1");
    // У попытки есть тред: кнопке нужен свой узел (D1193).
    expect(calls).toEqual([["view.task", { taskId: "t1" }], ["view.diagnostics", {}], ["view.attention", { projectId: "p1" }]]);
  });

  it("строки разделов — словами; имя исполнителя только у текущей попытки", async () => {
    const task = await rightPanePort(rpcOf({ "view.task": ok(DETAILS), "view.attention": ok(ATTENTION) })).task("t1");
    expect(task).toMatchObject({ taskId: "t1", rev: 7, title: "Собрать отчёт", context: null, artifacts: null, truncated: false });
    expect(task.attempts).toEqual([
      { attemptId: "a2", attemptNo: 2, executionState: "running", assignee: { profileId: "ag1", name: "Писарь" }, nodeId: "n1", hostId: "h1", replaced: false, threadRef: { nodeId: "n1", threadId: "thr-2" } },
      { attemptId: "a1", attemptNo: 1, executionState: "failed_infra", assignee: "unknown", nodeId: "n1", hostId: "h1", replaced: false, threadRef: null },
    ]);
    expect(task.requirements).toEqual([
      { id: "r1", title: "R-1 — Выгрузка не теряет строк", note: null },
      { id: "r2", title: "R-2 — Старое", note: "Снято" },
    ]);
    expect(task.checks).toEqual([
      { id: "ck1", title: "Пройдено — Проверено запуском", note: "Действует · Команда: npm test · Исполнитель: node" },
    ]);
    expect(task.reports).toEqual([
      { id: "ev1", summary: "Сделано", result: "pass", executor: "ag1", at: 3000, corrupt: false },
      { id: "ev2", summary: null, result: "pass", executor: null, at: 4000, corrupt: true },
    ]);
  });

  it("назначение, которое ещё не принято, имя текущей попытке не даёт", async () => {
    const details = { ...DETAILS, assignment: { ...DETAILS.assignment, state: "offered" } };
    const task = await rightPanePort(rpcOf({ "view.task": ok(details), "view.attention": ok(ATTENTION) })).task("t1");
    expect(task.attempts.map((a) => a.assignee)).toEqual(["unknown", "unknown"]);
  });

  it("история — события задачи; порченые строки и отчёты сосчитаны", async () => {
    const task = await rightPanePort(rpcOf({ "view.task": ok(DETAILS), "view.attention": ok(ATTENTION) })).task("t1");
    expect(task.history).toEqual({
      rows: [
        { seq: 1, originNodeId: "n1", clustered: false, actor: { kind: "owner", id: "owner-1" }, action: "task.create", reason: null, sourceTs: 1000, receivedTs: 2000, confidence: "observed" },
        { seq: 2, originNodeId: "n1", clustered: false, actor: { kind: "unknown", id: "" }, action: "task.create", reason: null, sourceTs: 1000, receivedTs: 2000, confidence: "observed" },
      ],
      corrupt: 2,
      more: false,
    });
    // Один отчёт с неразобранным текстом и две строки журнала (одна в выборке, одна вне её).
    expect(task.corrupt).toBe(3);
  });

  it("обрезанный список отмечен", async () => {
    const details = { ...DETAILS, totals: { ...DETAILS.totals, reports: { total: 51, truncated: true } } };
    expect((await rightPanePort(rpcOf({ "view.task": ok(details), "view.attention": ok(ATTENTION) })).task("t1")).truncated).toBe(true);
  });

  it("вопросы — только этой задачи", async () => {
    const task = await rightPanePort(rpcOf({ "view.task": ok(DETAILS), "view.attention": ok(ATTENTION) })).task("t1");
    expect(task.questions?.map((q) => q.id)).toEqual(["i1"]);
  });

  it("очередь не читается — задача показана, вопросы «нет данных»", async () => {
    const task = await rightPanePort(rpcOf({ "view.task": ok(DETAILS) })).task("t1");
    expect(task.title).toBe("Собрать отчёт");
    expect(task.questions).toBeNull();
  });
});

describe("порт правой панели: очередь и события", () => {
  it("очередь — все записи проекта, чьей бы задачи они ни были; решений и обзора у порта нет", async () => {
    const calls: Calls = [];
    const port = rightPanePort(rpcOf({ "view.attention": ok(ATTENTION) }, calls));
    const page = await port.attention("p1");
    expect(page.items.map((i) => i.id)).toEqual(["i1", "i2", "i3"]);
    expect(page.more).toBe(false);
    expect(calls).toEqual([["view.attention", { projectId: "p1" }]]);
    expect([port.answer, port.resolve, port.overview]).toEqual([undefined, undefined, undefined]);
  });

  it("очередь обрезана сервером — отмечено", async () => {
    const port = rightPanePort(rpcOf({ "view.attention": ok({ ...ATTENTION, total: 60, truncated: true }) }));
    expect((await port.attention("p1")).more).toBe(true);
  });

  it("события — view.journal проекта; есть более ранние — отмечено", async () => {
    const calls: Calls = [];
    const port = rightPanePort(rpcOf({ "view.journal": ok({ rows: [journalRow(9)], nextBefore: 9, corruptRows: 0 }) }, calls));
    const page = await port.events("p1");
    expect(calls).toEqual([["view.journal", { projectId: "p1" }]]);
    expect(page).toMatchObject({ corrupt: 0, more: true });
    expect(page.rows.map((r) => r.seq)).toEqual([9]);
  });

  it.each([
    ["события без проекта", "no_project", (port: ReturnType<typeof rightPanePort>) => port.events(null)],
    ["очередь без проекта", "no_project", (port: ReturnType<typeof rightPanePort>) => port.attention(null)],
  ])("%s → отказ %s, сервер не спрошен", async (_name, code, read) => {
    const calls: Calls = [];
    await expect(read(rightPanePort(rpcOf({}, calls)))).rejects.toMatchObject({ code });
    expect(calls).toEqual([]);
  });
});

describe("порт правой панели: отказы", () => {
  it.each(["not_found", "invalid_input", "projection_invalid", "storage_unavailable"])("отказ сервера %s доходит кодом", async (code) => {
    await expect(rightPanePort(rpcOf({ "view.journal": { ok: false, code } })).events("p1")).rejects.toMatchObject({ code });
  });

  it.each([
    ["вызов отклонён", {}],
    ["ответ чужой формы", { "view.journal": "plugin restarting" }],
  ])("%s → no_reply", async (_name, replies) => {
    await expect(rightPanePort(rpcOf(replies)).events("p1")).rejects.toMatchObject({ code: "no_reply" });
  });

  it.each([
    ["view.journal", (port: ReturnType<typeof rightPanePort>) => port.events("p1")],
    ["view.task", (port: ReturnType<typeof rightPanePort>) => port.task("t1")],
    ["view.attention", (port: ReturnType<typeof rightPanePort>) => port.attention("p1")],
  ])("%s: значение не той формы → bad_reply, без чужого текста ошибки", async (method, read) => {
    await expect(read(rightPanePort(rpcOf({ [method]: ok({ rows: "x" }) })))).rejects.toMatchObject({ code: "bad_reply", message: "bad_reply" });
  });

  it("зависший вызов (плагин перезапускается) кончается no_reply по тайм-ауту", async () => {
    vi.useFakeTimers();
    const refused = expect(rightPanePort({ call: () => new Promise(() => undefined) }).events("p1")).rejects.toMatchObject({ code: "no_reply" });
    await vi.advanceTimersByTimeAsync(RPC_TIMEOUT_MS);
    await refused;
  });
});

// Ревью T1521-rev, находка 1: чужая форма — отказ чтения, а не пустота, неполные данные или бросок в рендере.
describe("порт правой панели: чужая форма ответа — bad_reply", () => {
  type Port = ReturnType<typeof rightPanePort>;
  const task = (port: Port) => port.task("t1");
  const events = (port: Port) => port.events("p1");
  const queue = (port: Port) => port.attention("p1");
  const PAGE = { rows: [journalRow(1)], nextBefore: null, corruptRows: 0 };
  const item = round("i1", ["t1"]);

  it.each<[string, string, unknown, (port: Port) => Promise<unknown>]>([
    ["очередь без truncated", "view.attention", { items: [], total: 0 }, queue],
    ["очередь пуста, а total 7", "view.attention", { items: [], total: 7, truncated: false }, queue],
    ["blockedTaskIds строкой", "view.attention", { items: [{ ...item, blockedTaskIds: "t1" }], total: 1, truncated: false }, queue],
    ["текст вопроса объектом", "view.attention", { items: [{ ...item, text: {} }], total: 1, truncated: false }, queue],
    ["candidates не списком", "view.attention", { items: [{ ...item, reconcile: { ...item.reconcile, candidates: {} } }], total: 1, truncated: false }, queue],
    ["журнал без corruptRows", "view.journal", { rows: [], nextBefore: null }, events],
    ["причина события объектом", "view.journal", { ...PAGE, rows: [journalRow(1, { reason: {} })] }, events],
    ["totals без truncated", "view.task", { ...DETAILS, totals: { ...DETAILS.totals, checks: { total: 1 } } }, task],
    ["задача с чужим id", "view.task", { ...DETAILS, task: { ...DETAILS.task, id: "t9" } }, task],
    ["время отчёта вне диапазона дат", "view.task", { ...DETAILS, reports: [{ ...DETAILS.reports[0], at: 1e20 }] }, task],
    ["отчёт без времени", "view.task", { ...DETAILS, reports: [{ ...DETAILS.reports[0], at: undefined }] }, task],
    ["незнакомое состояние попытки", "view.task", { ...DETAILS, attempts: [attempt(1, { executionState: "dreaming" })] }, task],
    ["название не строкой", "view.task", { ...DETAILS, task: { ...DETAILS.task, title: 5 } }, task],
  ])("%s", async (_name, method, value, read) => {
    const replies = { "view.task": ok(DETAILS), "view.attention": ok(ATTENTION), [method]: ok(value) };
    await expect(read(rightPanePort(rpcOf(replies)))).rejects.toMatchObject({ code: "bad_reply" });
  });

  it("лишнее поле ответа чтению не мешает", async () => {
    const port = rightPanePort(rpcOf({ "view.journal": ok({ ...PAGE, later: true, rows: [journalRow(1, { later: 1 })] }) }));
    expect((await port.events("p1")).rows).toHaveLength(1);
  });
});

describe("порт правой панели: обрезки", () => {
  it.each(["attempts", "criteria", "reports", "checks"])("обрезанный список %s отмечен у задачи", async (list) => {
    const details = { ...DETAILS, totals: { ...DETAILS.totals, [list]: { total: 201, truncated: true } } };
    expect((await rightPanePort(rpcOf({ "view.task": ok(details), "view.attention": ok(ATTENTION) })).task("t1")).truncated).toBe(true);
  });

  it.each([[true, 51], [false, 3]])("очередь обрезана: %s — так и сказано у вопросов задачи", async (truncated, total) => {
    const queue = { ...ATTENTION, total, truncated };
    expect((await rightPanePort(rpcOf({ "view.task": ok(DETAILS), "view.attention": ok(queue) })).task("t1")).questionsCut).toBe(truncated);
  });
});

describe("общий клиент плагина", () => {
  it("вызывает последний переданный клиент", async () => {
    const shared = createSharedRpc();
    shared.use({ call: async () => "первый" });
    const rpc = shared.rpc;
    shared.use({ call: async () => "второй" });
    expect(await rpc.call("m")).toBe("второй");
    expect(shared.rpc).toBe(rpc);
  });

  it("клиента ещё нет — отказ вызова, а не зависание", async () => {
    await expect(createSharedRpc().rpc.call("m")).rejects.toThrow("no_client");
  });
});
