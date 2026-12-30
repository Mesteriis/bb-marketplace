// T1528: порт кнопки шага поверх RPC панели. Отправитель — двойник: подпись и повторы ключом проверены в
// tests/ui-shell/owner-commands.test.tsx, здесь — что уходит на сервер и что получает кнопка.
import { describe, expect, it } from "vitest";
import { operationError } from "../../core/application/errors.ts";
import { failed, type Result } from "../../core/application/result.ts";
import type { CommandSender, PanelCommand, Sent, SubmitOptions } from "../owner/command-sender.ts";
import type { StepCommand } from "../ports.ts";
import { createBoardShared } from "./board-port.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { stepPort } from "./step-port.ts";

const OK: Result = { status: "ok", entity_refs: [], event_id: "e1" };
const PENDING: Result = { status: "accepted_pending", entity_refs: [], event_id: "e1" };
const REFUSED: Result = failed("rejected", operationError("task_not_ready", { phase: "review" }));
const NODE = { nodeId: "n1", name: "mini", local: false, admission: "admitted", linkState: "up", confirmedAt: 5 };
const BOARD = { tasks: [], nodes: [NODE], projects: [], localNode: { nodeId: "n1", admission: "admitted", linkState: "up", confirmedAt: null } };

function setup(replies: Record<string, unknown> = {}, outcome: Sent = { kind: "answer", result: OK }) {
  const sent: [PanelCommand, SubmitOptions][] = [];
  const commands: CommandSender = {
    submit: async (command, options) => {
      sent.push([command, options]);
      return outcome;
    },
  };
  const calls: [string, unknown][] = [];
  const all: Record<string, unknown> = { "view.board": BOARD, ...replies };
  const rpc: PanelRpc = {
    call: async (method, input) => {
      calls.push([method, input]);
      return all[method] !== undefined ? { ok: true, value: all[method] } : { ok: false, code: "not_found" };
    },
  };
  const shared = createBoardShared();
  const told = { changed: 0, reloaded: 0 };
  const port = stepPort(rpc, commands, shared, () => void (told.changed += 1));
  const options: SubmitOptions = { current: () => 7, reload: () => void (told.reloaded += 1) };
  return { port, sent, calls, told, shared, options };
}

const command = (over: Partial<StepCommand> = {}): StepCommand => ({
  commandId: "cmd-1", name: "check.run", scope: { task: "t1" }, expectedRev: 7, payload: {}, ...over,
});

describe("порт кнопки шага: чтения", () => {
  it("задача читается view.task, значение отдаётся без изменения", async () => {
    const t = setup({ "view.task": { task: { id: "t1" }, extra: 1 } });
    expect(await t.port.task("t1")).toStrictEqual({ task: { id: "t1" }, extra: 1 });
    expect(t.calls).toStrictEqual([["view.task", { taskId: "t1" }]]);
  });

  it("диагностика — своего узла, его называет сервер (D1092)", async () => {
    const t = setup({ "view.diagnostics": { owner: { state: "configured" } } });
    expect(await t.port.diagnostics()).toStrictEqual({ owner: { state: "configured" } });
    expect(t.calls).toStrictEqual([["view.diagnostics", {}]]);
  });

  it("допуск пуска — view.launch_gate, форма {allowed, reason}", async () => {
    const t = setup({ "view.launch_gate": { allowed: false, reason: "attempt_exists" } });
    expect(await t.port.launchGate("t1")).toStrictEqual({ allowed: false, reason: "attempt_exists" });
    expect(t.calls).toStrictEqual([["view.launch_gate", { taskId: "t1" }]]);
  });

  it("отказ чтения — отклонённое обещание, а не «источник не подключён»", async () => {
    await expect(setup().port.launchGate("t1")).rejects.toThrow("not_found");
    await expect(setup().port.task("t1")).rejects.toThrow("not_found");
  });

  it("пары назначения — с числом порченых и общим числом", async () => {
    const option = { profileRevisionId: "r1", profileName: "Механикус", nodeId: "n1", hostId: "h1" };
    const t = setup({ "view.assign_options": { options: [option], corrupt: 2, total: { total: 9, truncated: true } } });
    const list = await t.port.assignOptions("t1");
    expect([[...list], list.corrupt, list.total]).toStrictEqual([[option], 2, 9]);
    // Узел пары называют по снимку доски, а не идентификатором.
    expect(list.nodes).toStrictEqual([{ ...NODE, confirmedAt: new Date(5) }]);
    expect(t.calls).toStrictEqual([["view.assign_options", { taskId: "t1" }], ["view.board", {}]]);
  });

  it("доска не прочитана — пары всё равно отданы, узлы названы идентификаторами", async () => {
    const t = setup({ "view.board": undefined, "view.assign_options": { options: [], corrupt: 0, total: { total: 0, truncated: false } } });
    expect((await t.port.assignOptions("t1")).nodes).toStrictEqual([]);
  });
});

describe("порт кнопки шага: команды", () => {
  it("команда уходит отправителю как есть; принятая перечитывает окно", async () => {
    for (const result of [OK, PENDING]) {
      const t = setup({}, { kind: "answer", result });
      const body = command({ name: "task.accept", scope: { task: "t1", project: "p1", campaign: "c1" } });
      expect(await t.port.submit(body, t.options)).toStrictEqual({ kind: "answer", result });
      expect(t.sent.map(([sent]) => sent)).toStrictEqual([body]);
      expect(t.told.changed).toBe(1);
    }
  });

  it("отказ сервера и неотправленная команда отдаются кнопке и окно не перечитывают", async () => {
    for (const outcome of [{ kind: "answer", result: REFUSED }, { kind: "not_sent", reason: "cancelled" }] as const) {
      const t = setup({}, outcome);
      expect(await t.port.submit(command(), t.options)).toStrictEqual(outcome);
      expect(t.told.changed).toBe(0);
    }
  });

  it("ревизия перед отправкой — та, что видела кнопка; «перечитать» читает и шаг, и окно", async () => {
    const t = setup();
    await t.port.submit(command(), t.options);
    const given = t.sent[0]![1];
    expect(given.current()).toBe(7);
    given.reload();
    expect([t.told.reloaded, t.told.changed]).toStrictEqual([1, 2]);
  });

  it("принятое назначение без того же host отмечает задачу на доске", async () => {
    const t = setup({ "view.task": { assignment: { hostId: null } } });
    await t.port.submit(command({ name: "task.assign", payload: { assignee_host_id: "h1" } }), t.options);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(t.shared.hostLost("t1")).toBe(true);
  });
});
