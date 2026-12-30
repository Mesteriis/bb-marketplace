// P4-04b, монтаж: порт доски поверх RPC панели. Подставной клиент; ответы — литералы формы `readBoard`.
import { describe, expect, it } from "vitest";
import { boardPort, createBoardShared } from "./board-port.ts";
import type { PanelRpc } from "./panel-rpc.ts";

const AT = Date.parse("2026-12-24T10:00:00Z");
const TASK = {
  taskId: "t1", rev: 3, title: "Разбор", priority: 1, project: { id: "p1", name: "web" }, campaign: { id: "c1", title: "Запуск" }, phase: "work",
  stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null, reviewComplete: false, evidenceComplete: false,
  lastEvent: { action: "task.assign", at: AT }, requirementCodes: [],
};
const NODE = { nodeId: "n2", name: "n2", local: false, admission: "draining", linkState: "down", confirmedAt: AT };
const view = (over: object = {}) => ({
  ok: true,
  value: {
    nodes: [NODE], tasks: [TASK], projects: [{ projectId: "p1", inWork: 1, blocked: false }], totals: { tasks: { total: 1, truncated: false } },
    corrupt: { tasks: 0, events: 0 }, localNode: null, ...over,
  },
});

function fake(answers: unknown[]) {
  const calls: [string, unknown][] = [];
  const rpc: PanelRpc = {
    call: async (method, input) => {
      calls.push([method, input]);
      const next = answers.shift();
      if (next instanceof Error) throw next;
      return next;
    },
  };
  return { rpc, calls };
}

describe("boardPort.load", () => {
  it("один запрос view.board без тела; моменты — Date", async () => {
    const { rpc, calls } = fake([view()]);
    const snapshot = await boardPort(rpc, createBoardShared()).load();
    expect(calls).toEqual([["view.board", {}]]);
    expect(snapshot.tasks).toEqual([{ ...TASK, lastEvent: { action: "task.assign", at: new Date(AT) } }]);
    expect(snapshot.nodes).toEqual([{ ...NODE, confirmedAt: new Date(AT) }]);
    expect(snapshot.notice).toEqual({ corruptTasks: 0, corruptEvents: 0, totalTasks: null });
  });

  it("свой узел есть в перечне и без попыток на нём — окнам есть чем его назвать; повтором не заводится", async () => {
    const localNode = { nodeId: "n1", admission: "admitted", linkState: "up", confirmedAt: AT };
    const own = { ...localNode, name: null, local: true };
    const { rpc } = fake([view({ localNode }), view({ localNode, nodes: [own, NODE] })]);
    const port = boardPort(rpc, createBoardShared());
    const ids = async () => (await port.load()).nodes.map(({ nodeId, name, local, confirmedAt }) => [nodeId, name, local, confirmedAt?.getTime()]);
    expect(await ids()).toEqual([["n2", "n2", false, AT], ["n1", null, true, AT]]);
    expect(await ids()).toEqual([["n1", null, true, AT], ["n2", "n2", false, AT]]);
  });

  it("порча и обрезка доходят числами", async () => {
    const { rpc } = fake([view({ corrupt: { tasks: 2, events: 3 }, totals: { tasks: { total: 5001, truncated: true } } })]);
    const snapshot = await boardPort(rpc, createBoardShared()).load();
    expect(snapshot.notice).toEqual({ corruptTasks: 2, corruptEvents: 3, totalTasks: 5001 });
  });

  it("null моментов и событий остаётся null", async () => {
    const { rpc } = fake([view({ tasks: [{ ...TASK, lastEvent: null }], nodes: [{ ...NODE, confirmedAt: null }] })]);
    const snapshot = await boardPort(rpc, createBoardShared()).load();
    expect([snapshot.tasks[0]!.lastEvent, snapshot.nodes[0]!.confirmedAt]).toEqual([null, null]);
  });

  it.each([
    ["потерянный ответ", new Error("ECONNRESET"), "no_reply"],
    ["отказ", { ok: false, code: "not_found" }, "not_found"],
  ])("%s — обещание отклонено", async (_name, answer, reason) => {
    const { rpc } = fake([answer]);
    await expect(boardPort(rpc, createBoardShared()).load()).rejects.toThrow(reason);
  });

  it("счётчики проектов отдаются подписчикам после чтения, ревизии задач запоминаются", async () => {
    const shared = createBoardShared();
    const { rpc } = fake([view(), new Error("x")]);
    const port = boardPort(rpc, shared);
    let told = 0;
    const off = port.work!.subscribe(() => { told += 1; });
    expect(port.work!.get()).toBeUndefined();
    await port.load();
    expect([port.work!.get(), told, shared.revOf("t1"), shared.revOf("нет")]).toEqual([[{ projectId: "p1", inWork: 1, blocked: false }], 1, 3, undefined]);
    await expect(port.load()).rejects.toThrow();
    expect(port.work!.get()).toEqual([{ projectId: "p1", inWork: 1, blocked: false }]);
    off();
  });

  it("одновременные чтения — один запрос; после команды начатое раньше не годится; сбой не запоминается", async () => {
    const shared = createBoardShared();
    const { rpc, calls } = fake([view(), view(), new Error("x"), view()]);
    const port = boardPort(rpc, shared);
    await Promise.all([port.load(), port.load(), shared.view(rpc)]);
    expect(calls).toHaveLength(1);
    const early = port.load();
    shared.stale();
    await expect(port.load()).rejects.toThrow();
    await early;
    await port.load();
    expect(calls).toHaveLength(4);
  });

  describe("опоздавшее чтение", () => {
    const answer = (rev: number, inWork: number) => view({ tasks: [{ ...TASK, rev }], projects: [{ projectId: "p1", inWork, blocked: false }] });
    const gate = () => {
      let open!: (value: unknown) => void;
      return { reply: new Promise((resolve) => { open = resolve; }), open };
    };

    it("начатое до команды и пришедшее после нового не откатывает ревизии и счётчики", async () => {
      const shared = createBoardShared();
      const old = gate();
      const { rpc } = fake([old.reply, answer(5, 7)]);
      const port = boardPort(rpc, shared);
      let told = 0;
      port.work!.subscribe(() => { told += 1; });
      const early = port.load();
      shared.stale();
      await port.load();
      old.open(answer(4, 1));
      await early;
      expect([shared.revOf("t1"), port.work!.get()![0]!.inWork, told]).toEqual([5, 7, 1]);
    });

    it("начатое до команды и пришедшее раньше нового тоже не запоминается", async () => {
      const shared = createBoardShared();
      const old = gate();
      const { rpc } = fake([old.reply]);
      const port = boardPort(rpc, shared);
      const early = port.load();
      shared.stale();
      old.open(answer(4, 1));
      await early;
      expect([shared.revOf("t1"), port.work!.get()]).toEqual([undefined, undefined]);
    });
  });

  it("отмеченная потеря host показана на задаче и снимается", async () => {
    const shared = createBoardShared();
    const { rpc } = fake([view(), view()]);
    const port = boardPort(rpc, shared);
    shared.setHostLost("t1", true);
    expect((await port.load()).tasks[0]!.hostLost).toBe(true);
    shared.setHostLost("t1", false);
    expect((await port.load()).tasks[0]!.hostLost).toBeUndefined();
  });
});
