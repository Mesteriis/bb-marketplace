// P4-03b, P4-05b, монтаж P5-09: порты команд поверх RPC панели. Отправитель — двойник: подпись и повторы ключом проверены в
// tests/ui-shell/owner-commands.test.tsx, здесь — что уходит и чем кончается для формы.
import { describe, expect, it } from "vitest";
import { operationError } from "../../core/application/errors.ts";
import { failed, type Result } from "../../core/application/result.ts";
import type { CampaignInput } from "../campaigns/campaign-form.tsx";
import { NotSent } from "../not-sent.ts";
import type { CommandSender, PanelCommand, Sent, SubmitOptions } from "../owner/command-sender.ts";
import type { BoardCommand } from "../ports.ts";
import { boardActionsPort } from "./board-actions-port.ts";
import { createBoardShared, type BoardShared } from "./board-port.ts";
import { campaignPort } from "./campaign-port.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { projectsPort } from "./projects-port.ts";

const OK: Result = { status: "ok", entity_refs: [{ type: "campaign", id: "c9", rev: 4 }], event_id: "e1" };
const LOST: Result = { status: "unknown", entity_refs: [], event_id: null, error: { code: "no_reply", i18n_key: "owner.error.no_reply", params: {}, retryable: true } };
const REFUSED = failed("rejected", operationError("campaign_completed", { id: "c1" }));
const CONFLICT = failed("conflict", operationError("rev_conflict", { expected: 1, actual: 2 }, { retryable: true }));

function sender(...outcomes: (Result | { notSent: "cancelled" | "changed" })[]) {
  const sent: [PanelCommand, SubmitOptions][] = [];
  const commands: CommandSender = {
    submit: async (command, options): Promise<Sent> => {
      sent.push([command, options]);
      const next = outcomes.shift() ?? OK;
      return "notSent" in next ? { kind: "not_sent", reason: next.notSent } : { kind: "answer", result: next };
    },
  };
  return { commands, sent };
}

function server(replies: Record<string, unknown>) {
  const calls: [string, unknown][] = [];
  const rpc: PanelRpc = {
    call: async (method, input) => {
      calls.push([method, input]);
      const reply = replies[method];
      if (reply === undefined) throw new Error("offline");
      return { ok: true, value: typeof reply === "function" ? reply() : reply };
    },
  };
  return { rpc, calls };
}

/** Всё, что порт доделывает после ответа формы. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const counter = () => {
  const told = { changed: 0 };
  return { told, changed: () => void (told.changed += 1) };
};

const withTask = (shared: BoardShared, rev: number) =>
  shared.remember({ tasks: [{ taskId: "t1", rev }], projects: [] } as never);

const ASSIGN: BoardCommand = {
  commandId: "cmd-1", name: "task.assign", scope: { task: "t1" }, expectedRev: 4,
  payload: { profile_revision_id: "r1", assignee_node_id: "n1", assignee_host_id: "h1" },
};

describe("порт действий доски", () => {
  const stand = (outcomes: Parameters<typeof sender>, replies: Record<string, unknown> = {}) => {
    const s = sender(...outcomes);
    const api = server(replies);
    const shared = createBoardShared();
    const c = counter();
    return { ...s, ...api, shared, told: c.told, port: boardActionsPort(api.rpc, s.commands, shared, c.changed) };
  };

  it("команда уходит как есть; текущая ревизия — из последнего снимка, а не из самой команды", async () => {
    const t = stand([OK], { "view.task": { assignment: { hostId: "h1" } } });
    withTask(t.shared, 4);
    expect(await t.port.submit(ASSIGN)).toEqual(OK);
    expect(t.sent[0]![0]).toEqual({ commandId: "cmd-1", name: "task.assign", scope: { task: "t1" }, payload: ASSIGN.payload, expectedRev: 4 });
    const { current, reload } = t.sent[0]![1];
    expect(current()).toBe(4);
    withTask(t.shared, 5);
    expect(current()).toBe(5);
    t.shared.remember({ tasks: [], projects: [] } as never);
    expect(current()).toBeUndefined();
    reload();
    expect(t.told.changed).toBe(2);
  });

  it("названия для окна фразы: задача и кампания из снимка доски, исполнитель из списка назначения", async () => {
    const t = stand([], { "view.assign_options": { options: [{ profileRevisionId: "r1", profileName: "Механик-1", nodeId: "n1", hostId: "h1" }], corrupt: 0, total: { total: 1 } } });
    t.shared.remember({ tasks: [{ taskId: "t1", rev: 4, title: "Добавить платформу", campaign: { id: "c1", title: "Выпуск" } }], projects: [],
      nodes: [{ nodeId: "n1", name: "мастерская" }, { nodeId: "n2", name: null }] } as never);
    await t.port.assignOptions("t1");
    expect(["t1", "c1", "r1", "n1", "n2"].map(t.shared.nameOf)).toEqual(["Добавить платформу", "Выпуск", "Механик-1", "мастерская", undefined]);
  });

  it("создание: ревизии нет ни в команде, ни в снимке", async () => {
    const t = stand([OK]);
    await t.port.submit({ commandId: "c", name: "task.create", scope: { project: "p1", campaign: "c1" }, payload: { title: "Разбор", project_id: "p1" } });
    expect([t.sent[0]![0].expectedRev, t.sent[0]![1].current()]).toEqual([undefined, undefined]);
    expect([t.told.changed, t.calls]).toEqual([1, []]);
  });

  it.each([["cancelled"], ["changed"]] as const)("не отправлено (%s) — отклонение NotSent, а не ответ", async (notSent) => {
    const t = stand([{ notSent }]);
    await expect(t.port.submit(ASSIGN)).rejects.toBeInstanceOf(NotSent);
    expect([t.told.changed, t.calls]).toEqual([0, []]);
  });

  it.each([["отказ", REFUSED], ["конфликт", CONFLICT], ["исход неизвестен", LOST]])("%s — ответ отдаётся как есть, перечитывать и сверять нечего", async (_n, result) => {
    const t = stand([result]);
    expect(await t.port.submit(ASSIGN)).toEqual(result);
    expect([t.told.changed, t.calls]).toEqual([0, []]);
  });

  it.each([
    ["другой host", { hostId: "h2" }, true],
    ["host не записан", { hostId: null }, true],
    ["назначения нет", null, true],
    ["тот же host", { hostId: "h1" }, false],
  ])("после назначения %s — потеря host: %s", async (_name, assignment, lost) => {
    const t = stand([OK], { "view.task": { assignment } });
    t.shared.setHostLost("t1", !lost);
    await t.port.submit(ASSIGN);
    await flush();
    expect(t.calls).toEqual([["view.task", { taskId: "t1" }]]);
    expect(t.shared.hostLost("t1")).toBe(lost);
    // Отметка сменилась — доска перечитана ещё раз: сверка пришла после первого перечитывания.
    expect(t.told.changed).toBe(2);
  });

  it("зависшая сверка host не держит ответ: перечитывание идёт сразу, отметка — когда сверка пришла", async () => {
    let answer!: (value: unknown) => void;
    const s = sender(OK);
    const shared = createBoardShared();
    const c = counter();
    const rpc: PanelRpc = { call: () => new Promise((resolve) => { answer = resolve; }) };
    const port = boardActionsPort(rpc, s.commands, shared, c.changed);
    expect(await port.submit(ASSIGN)).toEqual(OK);
    expect([c.told.changed, shared.hostLost("t1")]).toEqual([1, false]);
    answer({ ok: true, value: { assignment: { hostId: "h2" } } });
    await flush();
    expect([c.told.changed, shared.hostLost("t1")]).toEqual([2, true]);
  });

  it("поздняя сверка прежнего назначения не закрывает запуск", async () => {
    const answers: ((value: unknown) => void)[] = [];
    const rpc: PanelRpc = { call: () => new Promise((resolve) => answers.push(resolve)) };
    const shared = createBoardShared();
    const { commands } = sender(OK, OK);
    const port = boardActionsPort(rpc, commands, shared, counter().changed);
    await port.submit(ASSIGN);
    await port.submit({ ...ASSIGN, commandId: "c2", payload: { assignee_host_id: "h2" } });
    answers[1]!({ ok: true, value: { assignment: { hostId: "h2" } } });
    answers[0]!({ ok: true, value: { assignment: { hostId: "h2" } } });
    await flush();
    expect(shared.hostLost("t1")).toBe(false);
  });

  it("сверка подтвердила прежнее состояние — второго перечитывания нет", async () => {
    const t = stand([OK], { "view.task": { assignment: { hostId: "h1" } } });
    await t.port.submit(ASSIGN);
    await flush();
    expect(t.told.changed).toBe(1);
  });

  it("сверка не прочиталась — ничего не утверждается, ответ команды на месте", async () => {
    const t = stand([OK]);
    expect(await t.port.submit(ASSIGN)).toEqual(OK);
    expect([t.shared.hostLost("t1"), t.told.changed]).toEqual([false, 1]);
  });

  it("создать, назначить, править и ежедневные действия можно; перетаскивание и меню перемещения закрыты", async () => {
    expect(await stand([]).port.allowed()).toEqual({ create: true, update: true, transition: false, assign: true, manage: true });
  });

  it("кампании и пары берутся из чтений; порча и обрезка пар доходят числами", async () => {
    const target = { projectId: "p1", projectName: "web", campaignId: "c1", campaignTitle: "Запуск" };
    const option = { profileRevisionId: "r1", profileName: "М", nodeId: "n1", hostId: "h1" };
    const t = stand([], {
      "view.create_targets": { targets: [target], total: { total: 1, truncated: false } },
      "view.assign_options": { options: [option], total: { total: 501, truncated: true }, corrupt: 2 },
    });
    expect(await t.port.createTargets()).toEqual([target]);
    const list = await t.port.assignOptions("t1");
    expect([[...list], list.corrupt, list.total]).toEqual([[option], 2, 501]);
    expect(t.calls).toEqual([["view.create_targets", {}], ["view.assign_options", { taskId: "t1" }]]);
  });
});

const LISTED = [{
  id: "p1", name: "web", rev: 3,
  bindings: [
    { id: "b1", rev: 5, state: "active", refState: "ok", nodeId: "n1", bbProjectId: "bb-1", admission: "admitted", sourceRef: "git@x:web" },
    { id: "b2", rev: 1, state: "unbound", refState: "ok", nodeId: "n2", bbProjectId: "bb-2", admission: null, sourceRef: null },
  ],
}];
const BOARD = { tasks: [], projects: [], localNode: { nodeId: "n1", admission: "admitted", linkState: "up", confirmedAt: 100 } };
const READS = {
  "projects.list": LISTED, "view.board": BOARD,
  "projects.candidates": [{ id: "bb-new", name: "clone" }, { id: "bb-old", name: "old", previous: { bindingId: "b9", projectId: "p1", rev: 4 } }],
  "view.workspace": { bindings: [{ id: "b1", baseCommit: "abc" }, { id: "b2", baseCommit: null }], campaigns: [{ id: "c1", title: "Прогон", state: "active", frozen: false }] },
};

describe("порт проектов", () => {
  const stand = (outcomes: Parameters<typeof sender>, replies: Record<string, unknown> = READS) => {
    const s = sender(...outcomes);
    const api = server(replies);
    const c = counter();
    return { ...s, ...api, told: c.told, port: projectsPort(api.rpc, s.commands, createBoardShared(), c.changed) };
  };

  it("снимок: свой узел из view.board, прочие — из привязок", async () => {
    const t = stand([]);
    expect(await t.port.list()).toEqual({
      nodes: [
        { nodeId: "n1", name: null, local: true, admission: "admitted", linkState: "up", confirmedAt: new Date(100) },
        { nodeId: "n2", name: "n2", local: false, admission: "pending", linkState: "unknown", confirmedAt: null },
      ],
      projects: [{
        projectId: "p1", name: "web", rev: 3, bindings: [
          { bindingId: "b1", rev: 5, nodeId: "n1", bbProjectId: "bb-1", state: "active", refState: "ok", repository: "git@x:web" },
          { bindingId: "b2", rev: 1, nodeId: "n2", bbProjectId: "bb-2", state: "unbound", refState: "ok", repository: null },
        ],
      }],
    });
  });

  it("читает паспорт владельца и отправляет только изменённые поля своего проекта", async () => {
    const t = stand([], {
      "view.project.passport": { check: { command: "make check", source: "Makefile: check", by: "code" }, run: null, checkOff: false },
      "project.passport.set": { check: null, run: null, checkOff: false },
    });
    expect(t.port.passport).toBeDefined();
    expect(await t.port.passport!.read("p1")).toEqual({
      passport: { check: { command: "make check", source: "Makefile: check", by: "code" }, run: null, checkOff: false }, editable: true,
    });
    await t.port.passport!.save("p1", { check: null });
    expect(t.calls).toEqual([
      ["view.project.passport", { projectId: "p1" }],
      ["project.passport.set", { projectId: "p1", check: null }],
    ]);
  });

  it("отвязка: область — проект привязки, ревизия — привязки; исход отдаётся строке", async () => {
    const t = stand([OK, REFUSED, LOST]);
    await t.port.list();
    expect(await t.port.unbind!("b1", 5)).toEqual({ ok: true });
    expect(t.sent[0]![0]).toMatchObject({ name: "project.unbind", scope: { project: "p1" }, payload: { binding_id: "b1" }, expectedRev: 5 });
    expect(t.sent[0]![1].current()).toBe(5);
    expect(t.told.changed).toBe(1);
    expect(await t.port.unbind!("b1", 5)).toMatchObject({ ok: false, error: { i18n_key: "error.campaign_completed" } });
    await expect(t.port.unbind!("b1", 5)).rejects.toThrow();
    // Незнакомая привязка: проект не назвать — ничего не уходит.
    await expect(t.port.unbind!("нет", 1)).rejects.toThrow();
    expect(t.sent).toHaveLength(3);
  });

  it("свой узел неизвестен — в узлах его нет, и кандидатов не предложено", async () => {
    const t = stand([], { ...READS, "view.board": { ...BOARD, localNode: null } });
    expect((await t.port.list()).nodes.map((n) => n.local)).toEqual([false, false]);
    expect(await t.port.candidates()).toEqual([]);
  });

  it("кандидаты — с идентификатором своего узла; коммиты привязок — из view.workspace своего проекта", async () => {
    const t = stand([]);
    expect(await t.port.candidates()).toEqual([
      { nodeId: "n1", bbProjectId: "bb-new", name: "clone" },
      { nodeId: "n1", bbProjectId: "bb-old", name: "old", previous: { bindingId: "b9", projectId: "p1", rev: 4 } },
    ]);
    expect(await t.port.baseCommits!("p1")).toEqual(new Map([["b1", "abc"], ["b2", null]]));
    expect(t.calls.at(-1)).toEqual(["view.workspace", { projectId: "p1" }]);
    expect(await t.port.campaigns!("p1")).toEqual([{ campaignId: "c1", title: "Прогон", state: "active" }]);
    expect(t.calls.at(-1)).toEqual(["view.workspace", { projectId: "p1" }]);
  });

  const NEW = { nodeId: "n1", bbProjectId: "bb-new", newProjectName: "clone", expectedRev: 0 } as const;
  const EXISTING = { nodeId: "n1", bbProjectId: "bb-new", projectId: "p1", expectedRev: 3 } as const;
  const DETACHED = { nodeId: "n1", bbProjectId: "bb-old", projectId: "p1", expectedRev: 4 } as const;

  it("названия для окна фразы: проект из списка и проект BB из кандидатов", async () => {
    const s = sender();
    const api = server(READS);
    const shared = createBoardShared();
    const port = projectsPort(api.rpc, s.commands, shared, counter().changed);
    await port.list();
    await port.candidates();
    expect(["p1", "bb-new"].map(shared.nameOf)).toEqual(["web", "clone"]);
  });

  it("новый проект — без области; существующий — его область и ревизия", async () => {
    const t = stand([OK, OK]);
    expect([await t.port.bind(NEW), await t.port.bind(EXISTING)]).toEqual([{ ok: true }, { ok: true }]);
    expect(t.sent.map(([c]) => [c.name, c.scope, c.payload, c.expectedRev])).toEqual([
      ["project.bind", {}, { new_project_name: "clone", node_id: "n1", bb_project_id: "bb-new" }, 0],
      ["project.bind", { project: "p1" }, { project_id: "p1", node_id: "n1", bb_project_id: "bb-new" }, 3],
    ]);
    expect(t.told.changed).toBe(2);
  });

  it("текущая ревизия — из последних чтений: проекта, а у снятой пары — её привязки", async () => {
    let listed = LISTED;
    const t = stand([OK, OK, OK], { ...READS, "projects.list": () => listed });
    await t.port.list();
    await t.port.candidates();
    await t.port.bind(EXISTING);
    await t.port.bind(DETACHED);
    await t.port.bind(NEW);
    expect(t.sent.map(([, o]) => o.current())).toEqual([3, 4, 0]);
    listed = [{ ...LISTED[0]!, rev: 9 }];
    await t.port.list();
    expect(t.sent[0]![1].current()).toBe(9);
  });

  it("потерянный ответ — отклонение; повтор тех же значений идёт с тем же command_id, после ответа — с новым", async () => {
    const t = stand([LOST, { notSent: "cancelled" }, OK, OK]);
    await expect(t.port.bind(NEW)).rejects.toThrow();
    await expect(t.port.bind(NEW)).rejects.toBeInstanceOf(NotSent);
    await t.port.bind(NEW);
    await t.port.bind(NEW);
    const ids = t.sent.map(([c]) => c.commandId);
    expect([ids[1], ids[2], ids[3] === ids[2]]).toEqual([ids[0], ids[0], false]);
    expect(t.told.changed).toBe(2);
  });

  it("отказ и конфликт — причина ключом; окончательный отказ тратит id, повторяемый конфликт — нет", async () => {
    const t = stand([REFUSED, CONFLICT, OK]);
    expect(await t.port.bind(NEW)).toEqual({ ok: false, error: { i18n_key: "error.campaign_completed", params: { id: "c1" } } });
    expect(await t.port.bind(NEW)).toEqual({ ok: false, error: { i18n_key: "error.rev_conflict", params: { expected: 1, actual: 2 } } });
    await t.port.bind(NEW);
    const ids = t.sent.map(([c]) => c.commandId);
    expect([ids[1] === ids[0], ids[2] === ids[1]]).toEqual([false, true]);
  });
});

const INPUT: CampaignInput = {
  projectId: "p1", title: "Пульт", goal: "Проход", basis: "Старт",
  contract: { purpose: "П", scenarios: ["с"], configurations: [], delivery: "Ф", authority: "В", exclusions: [], acceptance: ["п"] },
  requirement: { code: "R01", text: "т" },
};

describe("порт формы кампании", () => {
  const stand = (...outcomes: Parameters<typeof sender>) => {
    const s = sender(...outcomes);
    const c = counter();
    return { ...s, told: c.told, port: campaignPort(s.commands, c.changed) };
  };

  it("область — проект, тело без него; кампания — первая ссылка ответа", async () => {
    const t = stand(OK);
    expect(await t.port.create(INPUT, "cmd-7")).toEqual({ ok: true, campaignId: "c9" });
    const { projectId: _p, ...body } = INPUT;
    expect(t.sent[0]![0]).toEqual({ commandId: "cmd-7", name: "campaign.create", scope: { project: "p1" }, payload: body });
    expect([t.sent[0]![1].current(), t.told.changed]).toEqual([undefined, 1]);
  });

  it("отказ — код, статус и повторяемость", async () => {
    expect(await stand(REFUSED).port.create(INPUT, "c")).toEqual({ ok: false, code: "campaign_completed", status: "rejected", retryable: false });
  });

  const failing = (port: ReturnType<typeof stand>["port"], input: CampaignInput, commandId: string) =>
    port.create(input, commandId).then(() => undefined, () => undefined);

  it("id тех же значений держит порт: форму закрыли, она предложила новый — уходит прежний; изменённые значения — новый", async () => {
    const t = stand(LOST, { notSent: "cancelled" }, LOST, OK, OK);
    const changed = { ...INPUT, title: "Пульт-2" };
    await failing(t.port, INPUT, "a");
    await failing(t.port, { ...INPUT }, "b");
    await failing(t.port, changed, "c");
    await t.port.create(INPUT, "d");
    await t.port.create(INPUT, "e");
    expect(t.sent.map(([c]) => c.commandId)).toEqual(["a", "a", "c", "a", "e"]);
  });

  it("окончательный отказ тратит id, повторяемый — нет", async () => {
    const t = stand(CONFLICT, REFUSED, OK);
    for (const id of ["a", "b", "c"]) await t.port.create(INPUT, id);
    expect(t.sent.map(([c]) => c.commandId)).toEqual(["a", "a", "c"]);
  });

  it("не отправлено — NotSent; потерянный ответ — тоже отклонение, но не NotSent", async () => {
    await expect(stand({ notSent: "cancelled" }).port.create(INPUT, "c")).rejects.toBeInstanceOf(NotSent);
    const lost = await stand(LOST).port.create(INPUT, "c").then(() => undefined, (error: unknown) => error);
    expect([lost instanceof Error, lost instanceof NotSent]).toEqual([true, false]);
  });
});
