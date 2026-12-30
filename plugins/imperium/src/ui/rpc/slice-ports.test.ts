// T1524: порты шапки и раздела «Агенты» поверх RPC панели. Отправитель — двойник: подпись и повторы ключом проверены в
// tests/ui-shell/owner-commands.test.tsx, здесь — что уходит на сервер и чем кончается для экрана. Тела переписаны из
// rpc-schemas.ts руками.
import { describe, expect, it } from "vitest";
import { operationError } from "../../core/application/errors.ts";
import { failed, type Result } from "../../core/application/result.ts";
import { NotSent } from "../not-sent.ts";
import type { CommandSender, PanelCommand, Sent, SubmitOptions } from "../owner/command-sender.ts";
import type { PanelRpc } from "./panel-rpc.ts";
import { rosterPort } from "./roster-port.ts";
import { s1Port } from "./s1-port.ts";
import { safetyPort } from "./safety-port.ts";

const ok = (id: string, rev: number): Result => ({ status: "ok", entity_refs: [{ type: "profile", id, rev }], event_id: "e1" });
const LOST: Result = { status: "unknown", entity_refs: [], event_id: null, error: { code: "no_reply", i18n_key: "owner.error.no_reply", params: {}, retryable: true } };

function sender(...outcomes: (Result | { notSent: "cancelled" | "changed" })[]) {
  const sent: [PanelCommand, SubmitOptions][] = [];
  const commands: CommandSender = {
    submit: async (command, options): Promise<Sent> => {
      sent.push([command, options]);
      const next = outcomes.shift() ?? ok("x", 1);
      return "notSent" in next ? { kind: "not_sent", reason: next.notSent } : { kind: "answer", result: next };
    },
  };
  return { commands, sent };
}

/** `replies[method]` — the value of `{ ok: true, value }`; absent: the call fails. */
function server(replies: Record<string, unknown>) {
  const calls: [string, unknown][] = [];
  const rpc: PanelRpc = {
    call: async (method, input) => {
      calls.push([method, input]);
      if (!(method in replies)) throw new Error("offline");
      return { ok: true, value: replies[method] };
    },
  };
  return { rpc, calls };
}

const BOARD = { tasks: [], projects: [], localNode: { nodeId: "n1", admission: "admitted", linkState: "up", confirmedAt: null } };
const TEAM = {
  executors: { limit: 1, live: 0 }, reviewers: { limit: 1, live: null },
  launch: { permissionMode: "accept-edits", allowedProjects: ["p1"], attestedProviders: [] }, invalid: [],
};

function header(replies: Record<string, unknown> = {}, ...outcomes: Parameters<typeof sender>) {
  const s = sender(...outcomes);
  const api = server({ "view.board": BOARD, ...replies });
  const told = { changed: 0 };
  return { ...s, ...api, told, port: s1Port(api.rpc, s.commands, () => void (told.changed += 1)) };
}

describe("порт шапки", () => {
  it("состав читается как есть", async () => {
    const t = header({ "view.team": TEAM });
    expect(await t.port.team()).toEqual(TEAM);
    expect(t.calls).toEqual([["view.team", {}]]);
  });

  it.each([
    ["без настройки пуска", { executors: TEAM.executors, reviewers: TEAM.reviewers, invalid: [] }],
    ["предел не число", { ...TEAM, executors: { limit: "1", live: 0 } }],
    ["проекты не списком", { ...TEAM, launch: { ...TEAM.launch, allowedProjects: null } }],
    ["не объект", null],
  ])("состав чужой формы (%s) — отказ чтения, а не показ", async (_name, value) => {
    await expect(header({ "view.team": value }).port.team()).rejects.toThrow();
  });

  it("состав и настройки пуска уходят командами без области и без ревизии; ответ сервера отдаётся как есть", async () => {
    const t = header({}, ok("meta", 1), LOST);
    const limits = { executors: 2, reviewers: 1, expected: { executors: 1, reviewers: 1 } };
    expect(await t.port.setTeam(limits, "cmd-1")).toEqual(ok("meta", 1));
    const launch = {
      permissionMode: "accept-edits", allowedProjects: ["p1"], attestedProviders: ["codex"],
      expected: { permissionMode: "", allowedProjects: [], attestedProviders: [] },
    };
    expect(await t.port.setLaunch(launch, "cmd-2")).toEqual(LOST);
    expect(t.sent.map(([command]) => command)).toStrictEqual([
      { commandId: "cmd-1", name: "team.limits.set", scope: {}, payload: limits },
      { commandId: "cmd-2", name: "launch.settings.set", scope: {}, payload: launch },
    ]);
    expect(t.sent[0]![1].current()).toBeUndefined();
    t.sent[0]![1].reload();
    expect(t.told.changed).toBe(1);
  });

  it("неотправленная команда — не ответ: обещание отклоняется NotSent с причиной", async () => {
    const t = header({}, { notSent: "cancelled" });
    const failure = await t.port.setTeam({ executors: 2, reviewers: 1, expected: { executors: 1, reviewers: 1 } }, "cmd-1").catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(NotSent);
    expect((failure as NotSent).reason).toBe("cancelled");
  });

  // D1092: до допуска узла доска своего узла не называет — узел берёт сам сервер.
  it("диагностика своего узла читается без идентификатора и без доски", async () => {
    const t = header({ "view.board": { ...BOARD, localNode: null }, "view.diagnostics": { start: { mode: "normal" } } });
    expect(await t.port.diagnostics()).toEqual({ start: { mode: "normal" } });
    expect(await t.port.diagnostics()).toEqual({ start: { mode: "normal" } });
    expect(t.calls).toEqual([["view.diagnostics", {}], ["view.diagnostics", {}]]);
  });

  it("допуск запуска — из view.launch_gate; расход — из чтения проекта", async () => {
    const t = header({ "view.launch_gate": { allowed: true, reason: null }, "view.workspace": { spend: null, campaigns: [] } });
    expect(await t.port.launchGate("t1")).toEqual({ allowed: true, reason: null });
    expect(await t.port.workspace("p1")).toEqual({ spend: null });
    expect(t.calls).toEqual([["view.launch_gate", { taskId: "t1" }], ["view.workspace", { projectId: "p1" }]]);
  });
});

function agents(replies: Record<string, unknown> = {}, ...outcomes: Parameters<typeof sender>) {
  const s = sender(...outcomes);
  const api = server(Object.assign(replies, { "view.board": replies["view.board"] ?? BOARD }));
  const told = { changed: 0 };
  return { ...s, ...api, told, port: rosterPort(api.rpc, s.commands, () => void (told.changed += 1), () => undefined) };
}

const MODEL = { providerId: "claude-code", modelId: "claude-sonnet-5-6" };
const WIRE_MODEL = { provider_id: "claude-code", model_id: "claude-sonnet-5-6" };

describe("порт раздела «Агенты»: чтения", () => {
  it("четыре чтения отдаются как есть", async () => {
    const t = agents({ "view.roster_options": { departments: [] }, "view.roles": [{ roleId: "r1" }], "view.agents": [], "view.models": null });
    expect(await t.port.options()).toEqual({ departments: [] });
    expect(await t.port.roles()).toEqual([{ roleId: "r1" }]);
    expect(await t.port.agents()).toEqual([]);
    expect(await t.port.models()).toBeNull();
    expect(t.calls).toEqual([["view.roster_options", {}], ["view.roles", {}], ["view.agents", {}], ["view.models", {}]]);
  });

  it("хосты — только с текущей записью среды, без повторов", async () => {
    const environment = [
      { hostId: "h1", current: true }, { hostId: "h2", current: false }, { hostId: "h3", current: true }, { hostId: "h1", current: true },
      { hostId: "h4", current: "true" }, { current: true },
    ];
    const t = agents({ "view.diagnostics": { environment } });
    expect(await t.port.hosts()).toEqual(["h1", "h3"]);
    expect(t.calls).toEqual([["view.diagnostics", {}]]);
  });

  it.each([
    ["чтение не прошло", {}],
    ["раздела среды нет", { "view.diagnostics": { start: {} } }],
  ])("хосты не прочитаны (%s) — null, а не пустой перечень", async (_case, replies) => {
    expect(await agents(replies as Record<string, unknown>).port.hosts()).toBeNull();
  });
});

describe("порт раздела «Агенты»: команды", () => {
  it("роль и агент: имя команды, пустая область, поля тела сервера", async () => {
    const t = agents({}, ok("r9", 1), ok("a9", 1), ok("a10", 1));
    expect(await t.port.createRole({ name: "Писец", department: "administratum", permissions: ["task.view"] }, "c-1")).toEqual({ ok: true, id: "r9", rev: 1 });
    await t.port.createAgent({ name: "Ада", roleId: "r9", model: MODEL, tools: ["result.report"], hostId: "h1" }, "c-2");
    await t.port.createAgent({ name: "Без хоста", roleId: "r9", model: MODEL, tools: [] }, "c-3");
    expect(t.sent.map(([command]) => command)).toStrictEqual([
      { commandId: "c-1", name: "role.create", scope: {}, payload: { name: "Писец", department: "administratum", permissions: ["task.view"] } },
      { commandId: "c-2", name: "profile.create", scope: {}, payload: { name: "Ада", role_id: "r9", model: WIRE_MODEL, tools: ["result.report"], host_id: "h1" } },
      { commandId: "c-3", name: "profile.create", scope: {}, payload: { name: "Без хоста", role_id: "r9", model: WIRE_MODEL, tools: [] } },
    ]);
    expect(t.told.changed).toBe(3);
  });

  it("правка черновика несёт только изменённое и виденную ревизию", async () => {
    const t = agents({}, ok("a1", 3), ok("a1", 4));
    await t.port.saveDraft({ profileId: "a1", tools: ["result.report"] }, 2, "c-1");
    await t.port.saveDraft({ profileId: "a1", roleId: "r2", model: MODEL, hostId: "h2" }, 3, "c-2");
    expect(t.sent.map(([command]) => command)).toStrictEqual([
      { commandId: "c-1", name: "profile.edit", scope: {}, payload: { profile_id: "a1", tools: ["result.report"] }, expectedRev: 2 },
      { commandId: "c-2", name: "profile.edit", scope: {}, payload: { profile_id: "a1", role_id: "r2", model: WIRE_MODEL, host_id: "h2" }, expectedRev: 3 },
    ]);
  });

  it("архив и возврат отправляют явное состояние и виденную ревизию", async () => {
    const t = agents({}, ok("a1", 3), ok("a1", 4));
    await t.port.setArchived({ profileId: "a1", archived: true, expectedRev: 2 }, "c-1");
    await t.port.setArchived({ profileId: "a1", archived: false, expectedRev: 3 }, "c-2");
    expect(t.sent.map(([command]) => command)).toStrictEqual([
      { commandId: "c-1", name: "profile.archive", scope: {}, payload: { profile_id: "a1", archived: true }, expectedRev: 2 },
      { commandId: "c-2", name: "profile.archive", scope: {}, payload: { profile_id: "a1", archived: false }, expectedRev: 3 },
    ]);
    expect(t.told.changed).toBe(2);
  });

  it("публикация: без расширения — без grant и сессией; с расширением — grant сервера и основной ключ", async () => {
    const t = agents({}, ok("a1", 3), ok("a1", 4));
    await t.port.publish({ profileId: "a1", revisionId: "rv1", expectedRev: 2 }, "c-1");
    await t.port.publish({ profileId: "a1", revisionId: "rv1", expectedRev: 2, grant: { contentHash: "h".repeat(64), widened: ["node:n1"] }, byOwnerKey: true }, "c-2");
    expect(t.sent.map(([command]) => command)).toStrictEqual([
      { commandId: "c-1", name: "profile.publish", scope: {}, payload: { profile_id: "a1", revision_id: "rv1" }, expectedRev: 2 },
      {
        commandId: "c-2", name: "profile.publish", scope: {},
        payload: { profile_id: "a1", revision_id: "rv1", grant: { content_hash: "h".repeat(64), widened: ["node:n1"] } },
        expectedRev: 2, byOwnerKey: true,
      },
    ]);
  });

  it("перед отправкой сверяется ревизия агента из последнего чтения; без чтения — та, что в команде", async () => {
    const replies: Record<string, unknown> = { "view.agents": [{ profileId: "a1", profileRev: 2 }] };
    const t = agents(replies, ok("a1", 3));
    await t.port.publish({ profileId: "a1", revisionId: "rv1", expectedRev: 2 }, "c-1");
    const { current, reload } = t.sent[0]![1];
    expect(current()).toBe(2);
    replies["view.agents"] = [{ profileId: "a1", profileRev: 5 }];
    await t.port.agents();
    expect(current()).toBe(5);
    reload();
    expect(t.told.changed).toBe(2);
  });

  const SAY = (result: Result | { notSent: "cancelled" | "changed" }) => agents({}, result).port.createRole({ name: "n", department: "hq", permissions: [] }, "c-1");

  it("отказ и конфликт отдаются кодом, параметрами и пометкой о повторе, как пришли", async () => {
    expect(await SAY(failed("rejected", operationError("role_name_taken", { name: "n" })))).toEqual({ ok: false, code: "role_name_taken", params: { name: "n" }, retryable: false });
    expect(await SAY(failed("conflict", operationError("rev_conflict", { expected: 1, actual: 2 }, { retryable: true }))))
      .toEqual({ ok: false, code: "rev_conflict", params: { expected: 1, actual: 2 }, retryable: true });
  });

  it("неизвестный исход и принятое без итога — код unknown; неотправленное — cancelled, повтор с тем же id", async () => {
    expect(await SAY(LOST)).toEqual({ ok: false, code: "unknown", retryable: true });
    expect(await SAY({ ...ok("a1", 1), status: "accepted_pending" })).toEqual({ ok: false, code: "unknown", retryable: true });
    expect(await SAY({ status: "ok", entity_refs: [], event_id: "e1" })).toEqual({ ok: false, code: "unknown", retryable: true });
    expect(await SAY({ notSent: "cancelled" })).toEqual({ ok: false, code: "cancelled", retryable: true });
  });
});

describe("порт защитных кнопок", () => {
  function safety(replies: Record<string, unknown> = {}, ...outcomes: Parameters<typeof sender>) {
    const s = sender(...outcomes);
    const api = server({ "view.diagnostics": { node: { nodeId: "n1" } }, ...replies });
    const told = { changed: 0 };
    return { ...s, ...api, told, port: safetyPort(api.rpc, s.commands, () => void (told.changed += 1)) };
  }

  it("кампании — из чтения проекта: незакрытые, с пометкой заморозки", async () => {
    const campaigns = [
      { id: "c1", title: "Первый", state: "active", frozen: false }, { id: "c2", title: "Второй", state: "paused", frozen: true },
      { id: "c3", title: "Закрыт", state: "completed", frozen: false }, { id: "c4", title: "Отменён", state: "cancelled", frozen: false },
    ];
    const t = safety({ "view.workspace": { spend: null, campaigns } });
    expect(await t.port.campaigns("p1")).toEqual([{ campaignId: "c1", title: "Первый", frozen: false }, { campaignId: "c2", title: "Второй", frozen: true }]);
    expect(t.calls).toEqual([["view.workspace", { projectId: "p1" }]]);
  });

  it("конвейер появляется только для снятия старой заморозки; проект и узел снимаются в своей области", async () => {
    const campaigns = [
      { id: "run", title: "Заявка", state: "active", frozen: true, ownFreeze: false, pipeline: true },
      { id: "old", title: "Старая заявка", state: "active", frozen: true, ownFreeze: true, pipeline: true },
      { id: "plain", title: "Кампания", state: "active", frozen: true, ownFreeze: false, pipeline: false },
    ];
    const t = safety({ "view.workspace": { project: { name: "Проект" }, frozenScopes: { project: true, node: "n1" }, campaigns } });
    expect(await t.port.campaigns("p1")).toEqual([
      { campaignId: "old", title: "Старая заявка", frozen: true },
      { campaignId: "plain", title: "Кампания", frozen: true, inherited: true },
      { scope: { project: "p1" }, title: "Проект", frozen: true },
      { scope: { node: "n1" }, title: "n1", frozen: true },
    ]);
    await t.port.thaw({ node: "n1" }, "cmd-1");
    await t.port.thaw({ project: "p1" }, "cmd-2");
    expect(t.sent.map(([command]) => command)).toEqual([
      { commandId: "cmd-1", name: "launch.unfreeze", scope: { node: "n1" }, payload: {} },
      { commandId: "cmd-2", name: "launch.unfreeze", scope: { project: "p1" }, payload: {} },
    ]);
  });

  it("заморозка — область кампании и пустое тело; снятие — свой узел, запуск и отпечаток", async () => {
    const t = safety();
    await t.port.freeze("c1", "cmd-1");
    await t.port.release({ bootId: "b1", pendingHash: "h".repeat(64) }, "cmd-2");
    expect(t.sent.map(([command]) => command)).toStrictEqual([
      { commandId: "cmd-1", name: "freeze_new", scope: { campaign: "c1" }, payload: {} },
      { commandId: "cmd-2", name: "effects.release", scope: { node: "n1" }, payload: { boot_id: "b1", pending_hash: "h".repeat(64) } },
    ]);
    expect(t.told.changed).toBe(2);
  });

  it.each([
    ["раздела узла нет", { "view.diagnostics": { node: null } }],
    ["диагностика не читается", { "view.diagnostics": undefined }],
  ])("свой узел не прочитан (%s) — команда снятия не уходила: NotSent", async (_name, replies) => {
    const t = safety(replies);
    await expect(t.port.release({ bootId: "b1", pendingHash: "h".repeat(64) }, "cmd-1")).rejects.toBeInstanceOf(NotSent);
    expect(t.sent).toEqual([]);
    expect(t.told.changed).toBe(0);
  });

  it("неотправленная — NotSent, данные не объявляются изменёнными", async () => {
    const t = safety({}, { notSent: "cancelled" });
    await expect(t.port.freeze("c1", "cmd-1")).rejects.toBeInstanceOf(NotSent);
    expect(t.told.changed).toBe(0);
  });
});

describe("названия ростера для окна фразы", () => {
  it("роли и агенты записываются по идентификаторам", async () => {
    const api = server({ "view.roles": [{ roleId: "role-1", name: "Механик" }], "view.agents": [{ profileId: "agent-1", profileRev: 1, name: "Механик-1" }] });
    const named = new Map<string, string>();
    const port = rosterPort(api.rpc, sender().commands, () => undefined, (id, name) => void named.set(id, name));
    await port.roles();
    await port.agents();
    expect([...named]).toEqual([["role-1", "Механик"], ["agent-1", "Механик-1"]]);
  });
});
