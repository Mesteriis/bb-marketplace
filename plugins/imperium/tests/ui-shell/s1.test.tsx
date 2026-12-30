// @vitest-environment jsdom
// P4-14, первая часть: шапка S1 на двойнике порта. Литералы — из карточки.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Result, ResultError } from "../../src/core/application/result.ts";
import { ATTESTABLE_PROVIDERS } from "../../src/core/domain/executor-providers.ts";
import { MAX_LIMIT, PERMISSION_MODES } from "../../src/core/application/team/team-limits.ts";
import { NotSent } from "../../src/ui/not-sent.ts";
import type { LaunchInput, LimitsInput, ProjectsPort, S1Port, TeamView } from "../../src/ui/ports.ts";
import { HeaderStatus } from "../../src/ui/s1/header-status.tsx";
import { MODES } from "../../src/ui/s1/launch-values.ts";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const team = (over: Partial<TeamView> = {}, launch: Partial<TeamView["launch"]> = {}): TeamView => ({
  executors: { limit: 1, live: 0 }, reviewers: { limit: 1, live: null }, invalid: [], ...over,
  launch: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: [], ...launch },
});
const START = { outcome: "ready", reason: null, journal: "ok", reconciled: true, mode: "normal", modeReason: null, storageSafeMode: null, bootId: "b1" };
const HOLD = { held: false, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0 };

const ok: Result = { status: "ok", entity_refs: [], event_id: "e1" };
const no = (code: string, extra: Partial<ResultError> = {}, status: "rejected" | "conflict" | "unknown" = "rejected"): Result =>
  ({ status, entity_refs: [], event_id: null, error: { code, i18n_key: `error.${code}`, params: {}, retryable: false, ...extra } });

const PROJECTS: Pick<ProjectsPort, "list"> = {
  list: async () => ({
    nodes: [],
    projects: [{
      projectId: "p1", name: "web", rev: 1,
      bindings: [
        { bindingId: "b1", rev: 1, nodeId: "n1", bbProjectId: "bbp1", state: "active", refState: "ok", repository: null },
        { bindingId: "b2", rev: 1, nodeId: "n1", bbProjectId: "gone", state: "unbound", refState: "ok", repository: null },
      ],
    }],
  }),
};

function portDouble() {
  const now = { team: team() as TeamView | Error, diagnostics: { start: START, hold: HOLD } as unknown, gate: null as { allowed: boolean; reason: string | null } | null | Error, spend: null as number | null };
  const sent: { name: "team" | "launch"; input: LimitsInput | LaunchInput; commandId: string }[] = [];
  const waiting: { resolve: (result: Result) => void; reject: (error: Error) => void }[] = [];
  let reads = 0;
  const command = (name: "team" | "launch") => (input: LimitsInput | LaunchInput, commandId: string) => {
    sent.push({ name, input, commandId });
    return new Promise<Result>((resolve, reject) => waiting.push({ resolve, reject }));
  };
  const port: S1Port = {
    team: async () => {
      reads += 1;
      if (now.team instanceof Error) throw now.team;
      return now.team;
    },
    setTeam: command("team"),
    setLaunch: command("launch"),
    diagnostics: async () => {
      if (now.diagnostics instanceof Error) throw now.diagnostics;
      return now.diagnostics;
    },
    launchGate: async () => {
      if (now.gate instanceof Error) throw now.gate;
      return now.gate;
    },
    workspace: async () => ({ spend: now.spend }),
  };
  return { port, now, sent, waiting, reads: () => reads };
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

function mount(element: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  act(() => root.render(element));
  const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
  const click = (target: HTMLElement) => act(() => target.click());
  const button = (name: string) => all("button").find((b) => b.textContent === name || b.getAttribute("aria-label") === name)!;
  const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
  const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
  /** The control whose label text is `name`. */
  const field = (name: string) => all("label").find((label) => label.textContent === name)!.querySelector("input")!;
  return { host, all, click, button, text, dialog, field };
}

async function show(double = portDouble(), options: { store?: UiStore; without?: boolean; projects?: Pick<ProjectsPort, "list"> } = {}) {
  const store = options.store ?? createUiStore();
  const view = mount(<HeaderStatus store={store} port={options.without === true ? undefined : double.port} projects={options.projects ?? PROJECTS} />);
  await settle();
  const reply = async (result: Result) => {
    act(() => double.waiting.at(-1)!.resolve(result));
    await settle();
  };
  const drop = async () => {
    act(() => double.waiting.at(-1)!.reject(new Error("ECONNRESET")));
    await settle();
  };
  const revise = async () => {
    act(() => store.setRevision((store.get().revision ?? 1) + 1, false));
    await settle();
  };
  /** «+» of a role, then «Подтвердить». */
  const add = async (name = "Добавить исполнителя") => {
    view.click(view.button(name));
    view.click(view.button("Подтвердить"));
    await settle();
  };
  return { ...view, ...double, store, reply, drop, revise, add };
}

const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("(2) состав", () => {
  it("порт не подставлен — подпись без кнопок", async () => {
    const view = await show(portDouble(), { without: true });
    expect(view.text()).toContain("1 исполнитель · 1 проверяющий");
    expect(view.all("button")).toHaveLength(0);
  });
  it("пределы и занятые: «нет данных», а не ноль; кто проверяет", async () => {
    const view = await show();
    for (const part of ["Исполнителей одновременно", "Сейчас работают 0 из 1", "Проверяющих одновременно", "Результат принимаете вы"]) expect(view.text()).toContain(part);
    expect(view.button("Убавить исполнителей").getAttribute("aria-disabled")).toBe("true");
    expect(view.button("Добавить исполнителя").getAttribute("aria-disabled")).toBe("false");
  });
  it("«+» у значения 8 недоступен", async () => {
    const double = portDouble();
    double.now.team = team({ executors: { limit: 8, live: 8 }, reviewers: { limit: 2, live: null } });
    const view = await show(double);
    expect(view.button("Добавить исполнителя").getAttribute("aria-disabled")).toBe("true");
    expect(view.button("Убавить исполнителей").getAttribute("aria-disabled")).toBe("false");
  });
  it("«+» и подтверждение — одна команда с тем, что показано; фокус окна на «Отмена»", async () => {
    const view = await show();
    view.click(view.button("Добавить исполнителя"));
    expect(view.dialog()!.textContent).toContain("Исполнителей: 1 → 2");
    expect(document.activeElement).toBe(view.button("Отмена"));
    expect(view.sent).toEqual([]);
    view.click(view.button("Подтвердить"));
    await settle();
    expect(view.sent).toHaveLength(1);
    expect(view.sent[0]!.input).toStrictEqual({ executors: 2, reviewers: 1, expected: { executors: 1, reviewers: 1 } });
    expect(view.sent[0]!.commandId).toMatch(UUID7);
    expect(view.text()).toContain("Отправляется…");
    expect(view.button("Добавить исполнителя").getAttribute("aria-disabled")).toBe("true");
    expect(view.all('[data-part="role"] > b')[0]?.textContent).toBe("1");
  });
  it("отмена подтверждения — команд 0", async () => {
    const view = await show();
    view.click(view.button("Добавить проверяющего"));
    view.click(view.button("Отмена"));
    expect(view.dialog()).toBeNull();
    expect(view.sent).toEqual([]);
    expect(document.activeElement).toBe(view.button("Добавить проверяющего"));
  });
  it("успех — после ответа: «Сохранено» и новое чтение", async () => {
    const view = await show();
    await view.add();
    expect(view.text()).not.toContain("Сохранено");
    view.now.team = team({ executors: { limit: 2, live: 0 } });
    const reads = view.reads();
    await view.reply(ok);
    expect(view.text()).toContain("Сохранено");
    expect(view.all('[data-part="role"] > b')[0]?.textContent).toBe("2");
    expect(view.reads()).toBeGreaterThan(reads);
  });
  it("team_limits_conflict — значения сервера, повторной команды нет", async () => {
    const view = await show();
    await view.add();
    view.now.team = team({ executors: { limit: 3, live: 0 } });
    await view.reply(no("team_limits_conflict", { params: { executors: 3, reviewers: 1 } }, "conflict"));
    expect(view.all('[data-part="role"] > b')[0]?.textContent).toBe("3");
    expect(view.text()).toContain("Состав изменён в другой вкладке");
    expect(view.sent).toHaveLength(1);
  });
  it.each([
    ["ответа нет", null, true],
    ["временный отказ", no("storage_busy", { retryable: true }), true],
    ["окончательный отказ", no("launch_project_unbound"), false],
  ])("%s: та же правка повторно — тот же command_id: %s", async (_name, result, same) => {
    const view = await show();
    await view.add();
    if (result === null) await view.drop();
    else await view.reply(result);
    await view.add();
    expect(view.sent).toHaveLength(2);
    expect(view.sent[1]!.commandId === view.sent[0]!.commandId).toBe(same);
  });
  it("ответ не по контракту — «не подтверждено», не успех; кнопки снова доступны", async () => {
    const view = await show();
    await view.add();
    await view.reply({ ok: true } as never);
    expect(view.text()).toContain("Результат не подтверждён");
    expect(view.text()).not.toContain("Сохранено");
    expect(view.button("Добавить исполнителя").getAttribute("aria-disabled")).toBe("false");
  });
  it("негодное сохранённое значение видно как негодное; задать можно 1 с expected null", async () => {
    const double = portDouble();
    double.now.team = team({ executors: { limit: null, live: null }, invalid: ["executors"] });
    const view = await show(double);
    expect(view.text()).toContain("Исполнителей: негодное значение");
    expect(view.button("Добавить исполнителя")).toBeUndefined();
    view.click(view.button("Задать 1"));
    expect(view.dialog()!.textContent).toContain("Исполнителей: негодное значение → 1");
    view.click(view.button("Подтвердить"));
    await settle();
    expect(view.sent[0]!.input).toStrictEqual({ executors: 1, reviewers: 1, expected: { executors: null, reviewers: 1 } });
  });
  it("оба предела негодны — задаются вместе", async () => {
    const double = portDouble();
    double.now.team = team({ executors: { limit: null, live: null }, reviewers: { limit: null, live: null }, invalid: ["executors", "reviewers"] });
    const view = await show(double);
    view.click(view.all("button").filter((b) => b.textContent === "Задать 1")[0]!);
    view.click(view.button("Подтвердить"));
    expect(view.sent[0]!.input).toStrictEqual({ executors: 1, reviewers: 1, expected: { executors: null, reviewers: null } });
  });
  it("состав не прочитан — сказано и есть «Повторить»; сбой обновления оставляет прежнее", async () => {
    const double = portDouble();
    double.now.team = new Error("boom");
    const view = await show(double);
    expect(view.text()).toContain("Состав не прочитан");
    double.now.team = team();
    view.click(view.button("Повторить"));
    await settle();
    expect(view.all('[data-part="role"] > b')[0]?.textContent).toBe("1");
    double.now.team = new Error("boom");
    await view.revise();
    expect(view.all('[data-part="role"] > b')[0]?.textContent).toBe("1");
  });
  it("значения из конфликта показаны, пока новое чтение не пришло, и не заслоняют более позднее", async () => {
    const view = await show();
    await view.add();
    view.now.team = new Error("boom");
    await view.reply(no("team_limits_conflict", { params: { executors: 3, reviewers: 1 } }, "conflict"));
    expect(view.all('[data-part="role"] > b')[0]?.textContent).toBe("3");
    view.now.team = team({ executors: { limit: 4, live: 0 } });
    await view.revise();
    expect(view.all('[data-part="role"] > b')[0]?.textContent).toBe("4");
  });
  it("«+» у одной роли не меняет другую", async () => {
    const double = portDouble();
    double.now.team = team({ reviewers: { limit: 3, live: null } });
    const view = await show(double);
    await view.add();
    expect(view.sent[0]!.input).toStrictEqual({ executors: 2, reviewers: 3, expected: { executors: 1, reviewers: 3 } });
  });
  it("окно, открытое до отправки из другого монтирования шапки, вторую команду не даёт", async () => {
    const double = portDouble();
    const first = await show(double);
    const second = await show(double);
    first.click(first.button("Добавить исполнителя"));
    await second.add("Добавить проверяющего");
    first.click(first.button("Подтвердить"));
    await settle();
    expect(double.sent).toHaveLength(1);
  });
  it("позднее старое чтение новое не заслоняет", async () => {
    const reads: ((value: TeamView) => void)[] = [];
    const double = portDouble();
    const port = { ...double.port, team: () => new Promise<TeamView>((resolve) => reads.push(resolve)) };
    const view = await show({ ...double, port });
    await view.revise();
    act(() => reads[1]!(team({ executors: { limit: 2, live: 0 } })));
    await settle();
    act(() => reads[0]!(team({ executors: { limit: 7, live: 0 } })));
    await settle();
    expect(view.all('[data-part="role"] > b')[0]?.textContent).toBe("2");
  });
  it("открытие команд не отправляет", async () => {
    const view = await show();
    expect(view.sent).toEqual([]);
  });
});

describe("перечни интерфейса равны серверным", () => {
  it("режимы, провайдер и верхний предел", () => {
    expect([...MODES]).toEqual([...PERMISSION_MODES]);
    expect([...ATTESTABLE_PROVIDERS]).toEqual(["claude-code", "codex"]);
    expect(MAX_LIMIT).toBe(8);
  });
});

describe("(2) режим и настройка пуска", () => {
  const LAUNCH = { permissionMode: "accept-edits", allowedProjects: [] as string[], attestedProviders: [] as string[] };
  const open = async (view: Awaited<ReturnType<typeof show>>) => {
    expect(view.all('[data-part="launch-form"]')).toHaveLength(1);
    await settle();
  };

  it("режим по умолчанию: правки без вопроса, ни одного проекта, исполнитель не подтверждён", async () => {
    const view = await show();
    for (const part of ["Режим: правки без вопроса", "Запуск не разрешён ни в одном проекте", "Исполнитель не подтверждён — запуск закрыт"]) expect(view.text()).toContain(part);
  });
  it.each([
    ["auto", "Режим: авто"], ["full", "Режим: полный доступ"], ["bypass", "Режим: недопустимое значение, запуск закрыт"],
  ])("режим %s", async (permissionMode, said) => {
    const double = portDouble();
    double.now.team = team({ invalid: permissionMode === "bypass" ? ["permissionMode"] : [] }, { permissionMode, allowedProjects: ["bbp1"], attestedProviders: ["claude-code"] });
    const view = await show(double);
    expect(view.text()).toContain(said);
    expect(view.text()).toContain("Проектов для запуска: 1");
    expect(view.text()).toContain("Разрешённые исполнители: Claude Code");
  });
  it("негодные списки названы", async () => {
    const double = portDouble();
    double.now.team = team({ invalid: ["allowedProjects", "attestedProviders"] });
    const view = await show(double);
    expect(view.text()).toContain("Список проектов для запуска: негодное значение");
    expect(view.text()).toContain("Перечень исполнителей: негодное значение");
  });
  it("full и флажок проекта с привязкой: подтверждение и одна команда", async () => {
    const view = await show();
    await open(view);
    view.click(view.field("полный доступ"));
    view.click(view.field("web"));
    expect(view.text()).not.toContain("gone");
    view.click(view.button("Проверить изменения"));
    expect(view.dialog()!.textContent).toContain("Режим: правки без вопроса → полный доступ");
    expect(view.dialog()!.textContent).toContain("Проекты для запуска: нет → web");
    expect(view.sent).toEqual([]);
    view.click(view.button("Подтвердить"));
    await settle();
    expect(view.sent).toHaveLength(1);
    expect(view.sent[0]!.name).toBe("launch");
    expect(view.sent[0]!.input).toStrictEqual({ permissionMode: "full", allowedProjects: ["bbp1"], attestedProviders: [], expected: LAUNCH });
  });
  it("отмена на любом шаге — команд 0", async () => {
    const view = await show();
    await open(view);
    view.click(view.field("полный доступ"));
    view.click(view.button("Отмена"));
    await open(view);
    view.click(view.field("полный доступ"));
    view.click(view.button("Проверить изменения"));
    view.click(view.button("Отмена"));
    expect(view.sent).toEqual([]);
  });
  it("без изменений «Проверить изменения» недоступна", async () => {
    const view = await show();
    await open(view);
    expect(view.button("Проверить изменения").getAttribute("aria-disabled")).toBe("true");
    view.click(view.button("Проверить изменения"));
    expect(view.dialog()).toBeNull();
  });
  it.each([
    [[], "Claude Code считается подтверждённым исполнителем"],
    [["claude-code"], "Claude Code больше не считается подтверждённым исполнителем: идущая попытка не сможет передать работу на проверку"],
  ])("флажок исполнителя из %j: в подтверждении отдельная строка", async (attested, line) => {
    const double = portDouble();
    double.now.team = team({}, { attestedProviders: attested });
    const view = await show(double);
    await open(view);
    expect(view.text()).toContain("Сначала проверьте исполнителя.");
    view.click(view.field("Claude Code может сдавать работу на проверку"));
    view.click(view.button("Проверить изменения"));
    expect(view.dialog()!.textContent).toContain(line);
    view.click(view.button("Подтвердить"));
    expect((view.sent[0]!.input as LaunchInput).attestedProviders).toEqual(attested.length === 0 ? ["claude-code"] : []);
  });
  it("флажки поставщиков независимы, при правке режима остаётся один Codex", async () => {
    const double = portDouble();
    double.now.team = team({}, { attestedProviders: ["codex"] });
    const view = await show(double);
    await open(view);
    expect(view.field("Claude Code может сдавать работу на проверку").checked).toBe(false);
    expect(view.field("Codex может сдавать работу на проверку").checked).toBe(true);
    view.click(view.field("авто"));
    view.click(view.button("Проверить изменения"));
    view.click(view.button("Подтвердить"));
    expect(view.sent[0]!.input).toStrictEqual({
      permissionMode: "auto", allowedProjects: [], attestedProviders: ["codex"],
      expected: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: ["codex"] },
    });
  });
  it("негодный режим: ничего не выбрано заранее, expected несёт его как есть", async () => {
    const double = portDouble();
    double.now.team = team({ invalid: ["permissionMode"] }, { permissionMode: "bypass" });
    const view = await show(double);
    await open(view);
    expect(view.all('input[type="radio"]').some((input) => (input as HTMLInputElement).checked)).toBe(false);
    expect(view.button("Проверить изменения").getAttribute("aria-disabled")).toBe("true");
    view.click(view.field("авто"));
    view.click(view.button("Проверить изменения"));
    view.click(view.button("Подтвердить"));
    expect((view.sent[0]!.input as LaunchInput).expected.permissionMode).toBe("bypass");
  });
  it("разрешённый проект без привязки виден отмеченным, и его можно снять", async () => {
    const double = portDouble();
    double.now.team = team({}, { allowedProjects: ["lost"] });
    const view = await show(double);
    await open(view);
    const box = view.field("lost · привязки нет");
    expect(box.checked).toBe(true);
    view.click(box);
    view.click(view.button("Проверить изменения"));
    view.click(view.button("Подтвердить"));
    expect((view.sent[0]!.input as LaunchInput).allowedProjects).toEqual([]);
  });
  it("список проектов не прочитан — сказано, отмеченные не теряются", async () => {
    const double = portDouble();
    double.now.team = team({}, { allowedProjects: ["bbp1"] });
    const view = await show(double, { projects: { list: async () => { throw new Error("boom"); } } });
    await open(view);
    expect(view.text()).toContain("Список проектов не прочитан");
    view.click(view.field("полный доступ"));
    view.click(view.button("Проверить изменения"));
    view.click(view.button("Подтвердить"));
    expect((view.sent[0]!.input as LaunchInput).allowedProjects).toEqual(["bbp1"]);
  });
  it("launch_settings_conflict: значения сервера, сообщение, повторной команды нет", async () => {
    const view = await show();
    await open(view);
    view.click(view.field("полный доступ"));
    view.click(view.button("Проверить изменения"));
    view.click(view.button("Подтвердить"));
    view.now.team = team({}, { permissionMode: "auto" });
    await view.reply(no("launch_settings_conflict", {}, "conflict"));
    expect(view.text()).toContain("Настройки пуска изменены в другой вкладке");
    expect(view.text()).toContain("Режим: авто");
    expect(view.sent).toHaveLength(1);
  });
  it("отказ сервера — причиной по ключу, значения прежние", async () => {
    const view = await show();
    await open(view);
    view.click(view.field("полный доступ"));
    view.click(view.button("Проверить изменения"));
    view.click(view.button("Подтвердить"));
    await view.reply(no("launch_project_unbound", { params: { bb_project_id: "bbp1" } }));
    expect(view.text()).toContain("Команда отклонена: проект BB не привязан ни к одному проекту Империума");
    expect(view.text()).toContain("Режим: правки без вопроса");
  });
});

const selected = () => {
  const store = createUiStore();
  store.selectTask("t1");
  return store;
};
/** Все условия, которые проверяет шапка, выполнены. */
const fine = () => {
  const double = portDouble();
  double.now.team = team({ executors: { limit: 2, live: 1 } }, { allowedProjects: ["bbp1"], attestedProviders: ["claude-code"] });
  double.now.gate = { allowed: true, reason: null };
  return double;
};
const verdict = (view: { all: (selector: string) => HTMLElement[] }) =>
  view.all('[data-part="verdict"]').map((part) => (part.textContent ?? "").replace(/\u00a0/g, " "));

describe("(2) расход, запуск и состояния", () => {
  it("расход показан только при известном значении", async () => {
    expect((await show()).text()).not.toContain("Расход:");
    const store = createUiStore();
    store.selectProject("p1");
    const double = portDouble();
    double.now.spend = 17;
    expect((await show(double, { store })).text()).toContain("Расход: 17");
  });
  it.each([
    [null, "Запуск: источник не подключён"],
    [{ allowed: true, reason: null }, "Запуск доступен"],
    [{ allowed: false, reason: "executor_not_attested", provider: "claude-code" }, "Запуск закрыт: подтвердите Claude Code в настройках запуска задач"],
    [{ allowed: false, reason: "safe_mode" }, "Запуск закрыт: запись отключена: включён безопасный режим"],
    [{ allowed: false, reason: "what_is_this" }, "Запуск закрыт: причина не названа"],
  ])("launchGate %j", async (gate, said) => {
    const double = fine();
    double.now.gate = gate;
    const view = await show(double, { store: selected() });
    expect(verdict(view)).toEqual([said]);
    expect(view.text()).not.toContain("what_is_this");
  });
  it.each([
    [{ start: { ...START, reconciled: false, mode: "safe", modeReason: "blocked.capability_unknown" }, hold: HOLD }, "Сверка этого запуска не прошла: запуск закрыт"],
    [{ start: { ...START, journal: "down" }, hold: HOLD }, "Журнал не прошёл проверку"],
    [{ start: { ...START, storageSafeMode: "backup_required" }, hold: HOLD }, "Безопасный режим: запуск закрыт"],
    [{ start: START, hold: { ...HOLD, held: true, heldCount: 4 } }, "Удержано намерений: 4"],
    [{ start: { ...START, mode: "read_only", modeReason: "blocked.threads_read_missing" }, hold: HOLD }, "Сверка с BB невозможна"],
    [{ start: null, hold: null }, "Состояние запуска: источник не подключён"],
  ])("диагностика %j", async (diagnostics, said) => {
    const double = portDouble();
    double.now.diagnostics = diagnostics;
    expect((await show(double)).text()).toContain(said);
  });
  it("диагностика не получена — состояние неизвестно; новое чтение по ревизии исправляет", async () => {
    const double = portDouble();
    const port = { ...double.port, diagnostics: async () => { if (double.now.diagnostics === null) throw new Error("boom"); return double.now.diagnostics; } };
    double.now.diagnostics = null;
    const view = await show({ ...double, port });
    expect(view.text()).toContain("Состояние запуска неизвестно");
    double.now.diagnostics = { start: START, hold: HOLD };
    await view.revise();
    expect(view.text()).not.toContain("Состояние запуска неизвестно");
  });
});

describe("(2) один итог о запуске (D937)", () => {
  type Double = ReturnType<typeof fine>;
  const said = async (double: Double, store: UiStore = selected()) => verdict(await show(double, { store }));
  const start = (over: Record<string, unknown>) => (double: Double) => void (double.now.diagnostics = { start: { ...START, ...over }, hold: HOLD });
  const diagnostics = (value: unknown) => (double: Double) => void (double.now.diagnostics = value);
  const roles = (executors: TeamView["executors"]) => (double: Double) => {
    double.now.team = { ...(double.now.team as TeamView), executors };
  };
  const launch = (over: Partial<TeamView["launch"]>, invalid: readonly string[] = []) => (double: Double) => {
    const now = double.now.team as TeamView;
    double.now.team = { ...now, invalid, launch: { ...now.launch, ...over } } as TeamView;
  };
  const gate = (value: Double["now"]["gate"]) => (double: Double) => void (double.now.gate = value);

  it("все условия выполнены — «Запуск доступен», итог один", async () => {
    expect(await said(fine())).toEqual(["Запуск доступен"]);
  });

  it.each<[string, (double: Double) => void, string]>([
    ["плагин запускается", start({ outcome: "starting", reconciled: false, journal: null, mode: null }), "Запуск закрыт: плагин запускается"],
    ["старт не завершён", start({ outcome: "failed", step: "migrate", reconciled: false, journal: null }), "Запуск закрыт: запуск плагина не завершён"],
    ["журнал", start({ journal: "down" }), "Запуск закрыт: журнал не прошёл проверку"],
    ["сверка", start({ reconciled: false }), "Запуск закрыт: сверка запуска не прошла"],
    ["безопасный режим", start({ storageSafeMode: "backup_required" }), "Запуск закрыт: безопасный режим"],
    ["только чтение", start({ mode: "read_only", modeReason: "blocked.threads_read_missing" }), "Запуск закрыт: только чтение"],
    ["удержание", diagnostics({ start: START, hold: { ...HOLD, held: true } }), "Запуск закрыт: намерения удержаны"],
    ["диагностика не подключена", diagnostics({ start: null, hold: null }), "Запуск закрыт: состояние запуска: источник не подключён"],
    ["нет раздела удержания", diagnostics({ start: START, hold: null }), "Запуск закрыт: состояние запуска: источник не подключён"],
    ["нет раздела запуска", diagnostics({ start: null, hold: HOLD }), "Запуск закрыт: состояние запуска: источник не подключён"],
    ["раздел не той формы", diagnostics({ start: "ready", hold: HOLD }), "Запуск закрыт: состояние запуска неизвестно"],
    ["неизвестное значение журнала", start({ journal: "later" }), "Запуск закрыт: состояние запуска неизвестно"],
    ["неизвестный режим", start({ mode: "later" }), "Запуск закрыт: состояние запуска неизвестно"],
    ["диагностика не прочитана", diagnostics(new Error("boom")), "Запуск закрыт: состояние запуска неизвестно"],
    ["состав не прочитан", (double) => void (double.now.team = new Error("boom")), "Запуск закрыт: состав не прочитан"],
    ["предел негоден", roles({ limit: null, live: 0 }), "Запуск закрыт: предел исполнителей негоден"],
    ["занятость неизвестна", roles({ limit: 2, live: null }), "Запуск закрыт: занятость исполнителей неизвестна"],
    ["мест нет", roles({ limit: 2, live: 2 }), "Запуск закрыт: все места исполнителей заняты"],
    ["режим разрешений", launch({ permissionMode: "bypass" }, ["permissionMode"]), "Запуск закрыт: недопустимый режим разрешений"],
    ["список проектов негоден", launch({ allowedProjects: [] }, ["allowedProjects"]), "Запуск закрыт: список проектов негоден"],
    ["ни одного проекта", launch({ allowedProjects: [] }), "Запуск закрыт: не разрешён ни один проект"],
    ["перечень негоден", launch({ attestedProviders: [] }, ["attestedProviders"]), "Запуск закрыт: перечень исполнителей негоден"],
    ["исполнитель не подтверждён", launch({ attestedProviders: [] }), "Запуск закрыт: исполнитель не подтверждён"],
    ["отказ допуска", gate({ allowed: false, reason: "safe_mode" }), "Запуск закрыт: запись отключена: включён безопасный режим"],
    ["допуск не прочитан", gate(new Error("boom")), "Запуск закрыт: допуск задачи не прочитан"],
  ])("%s — названо, и «доступен» нет", async (_name, broken, expected) => {
    const double = fine();
    broken(double);
    const view = await show(double, { store: selected() });
    expect(verdict(view)).toEqual([expected]);
    expect(view.text()).not.toContain("Запуск доступен");
  });

  it.each<[string, ((double: Double) => void)[], string]>([
    ["журнал и подтверждение", [start({ journal: "down" }), launch({ attestedProviders: [] })],
      "Запуск закрыт: журнал не прошёл проверку; исполнитель не подтверждён"],
    ["нет проектов и отказ допуска", [launch({ allowedProjects: [] }), gate({ allowed: false, reason: "what_is_this" })],
      "Запуск закрыт: не разрешён ни один проект; причина не названа"],
  ])("две причины сразу: %s", async (_name, broken, expected) => {
    const double = fine();
    for (const one of broken) one(double);
    expect(await said(double)).toEqual([expected]);
  });

  it("проверяющие пуск исполнителя не закрывают", async () => {
    const double = fine();
    double.now.team = { ...(double.now.team as TeamView), reviewers: { limit: null, live: null } };
    expect(await said(double)).toEqual(["Запуск доступен"]);
  });

  it("задача не выбрана: допуск задачи не проверен — «доступен» нет, закрывающие причины названы", async () => {
    expect(await said(fine(), createUiStore())).toEqual(["Запуск: выберите задачу"]);
    const double = fine();
    start({ journal: "down" })(double);
    expect(await said(double, createUiStore())).toEqual(["Запуск закрыт: журнал не прошёл проверку"]);
  });

  it.each(["team", "diagnostics", "launchGate"] as const)("чтение %s ещё идёт — «проверяется», а не «доступен»", async (name) => {
    const double = fine();
    const port = { ...double.port, [name]: () => new Promise<never>(() => {}) };
    expect(await said({ ...double, port })).toEqual(["Запуск: проверяется"]);
  });

  it("смена задачи: допуск прежней задачи не переносится на новую", async () => {
    const double = fine();
    const port = { ...double.port, launchGate: (taskId: string) => (taskId === "t1" ? Promise.resolve({ allowed: true, reason: null }) : new Promise<never>(() => {})) };
    const view = await show({ ...double, port }, { store: selected() });
    expect(verdict(view)).toEqual(["Запуск доступен"]);
    act(() => view.store.selectTask("t2"));
    expect(verdict(view)).toEqual(["Запуск: проверяется"]);
  });

  it.each([
    ["team", "Запуск закрыт: состав не прочитан"],
    ["diagnostics", "Запуск закрыт: состояние запуска неизвестно"],
    ["gate", "Запуск закрыт: допуск задачи не прочитан"],
  ] as const)("повторное чтение %s не удалось — прежнее «доступен» не держится", async (name, expected) => {
    const double = fine();
    const view = await show(double, { store: selected() });
    double.now[name] = new Error("boom");
    await view.revise();
    expect(verdict(view)).toEqual([expected]);
  });
});

describe("(2) потерянный ответ и подтверждение значением (D979)", () => {
  const executors = (limit: number) => team({ executors: { limit, live: 0 } });
  const idsOf = (view: { sent: { commandId: string }[] }) => view.sent.map((one) => one.commandId);

  it("после потерянного ответа и другой принятой правки прежний command_id не уходит снова", async () => {
    const view = await show();
    await view.add();
    view.now.team = executors(2);
    await view.drop();
    await view.add("Убавить исполнителей");
    view.now.team = executors(1);
    await view.reply(ok);
    await view.add();
    expect(view.sent[2]!.input).toStrictEqual(view.sent[0]!.input);
    expect(idsOf(view)[2]).not.toBe(idsOf(view)[0]);
  });
  it("ушло другое значение — прежний id забыт, даже если состояние не менялось", async () => {
    const view = await show();
    await view.add();
    await view.drop();
    await view.add("Добавить проверяющего");
    await view.drop();
    await view.add();
    expect(view.sent[2]!.input).toStrictEqual(view.sent[0]!.input);
    expect(idsOf(view)[2]).not.toBe(idsOf(view)[0]);
  });
  it("прочитано другое состояние — новый id, хотя потом вернулось прежнее", async () => {
    const view = await show();
    await view.add();
    await view.drop();
    view.now.team = executors(3);
    await view.revise();
    view.now.team = executors(1);
    await view.revise();
    await view.add();
    expect(idsOf(view)[1]).not.toBe(idsOf(view)[0]);
  });
  it("состояние прежнее и ответа не было — тот же id", async () => {
    const view = await show();
    await view.add();
    await view.drop();
    await view.revise();
    await view.add();
    expect(idsOf(view)[1]).toBe(idsOf(view)[0]);
  });

  it("ok, а прочитанное значение не то — не «Сохранено», а «не подтверждён»", async () => {
    const view = await show();
    await view.add();
    await view.reply(ok);
    expect(view.text()).toContain("Результат не подтверждён");
    expect(view.text()).not.toContain("Сохранено");
    view.now.team = executors(2);
    await view.revise();
    expect(view.text()).toContain("Сохранено");
  });
  it("ok, новое чтение ещё идёт — «Проверяется», «Сохранено» после него", async () => {
    const double = portDouble();
    const held: ((value: TeamView) => void)[] = [];
    let hold = false;
    const port = { ...double.port, team: () => (hold ? new Promise<TeamView>((resolve) => held.push(resolve)) : double.port.team()) };
    const view = await show({ ...double, port });
    await view.add();
    hold = true;
    await view.reply(ok);
    expect(view.text()).toContain("Проверяется…");
    expect(view.text()).not.toContain("Сохранено");
    act(() => held.at(-1)!(executors(2)));
    await settle();
    expect(view.text()).toContain("Сохранено");
  });
  it("ok, а чтение не удалось — «не подтверждён»", async () => {
    const view = await show();
    await view.add();
    view.now.team = new Error("boom");
    await view.reply(ok);
    expect(view.text()).toContain("Результат не подтверждён");
    expect(view.text()).not.toContain("Сохранено");
  });
  it.each([
    ["значения прежние", "accept-edits", "Результат не подтверждён"],
    ["значения новые", "full", "Сохранено"],
  ])("настройка пуска: ok и %s — исход по значению", async (_name, stored, said) => {
    const view = await show();
    expect(view.all('[data-part="launch-form"]')).toHaveLength(1);
    await settle();
    view.click(view.field("полный доступ"));
    view.click(view.button("Проверить изменения"));
    view.click(view.button("Подтвердить"));
    await settle();
    view.now.team = team({}, { permissionMode: stored });
    await view.reply(ok);
    expect(view.text()).toContain(said);
  });
});

describe("(2) допуск после настройки (D979)", () => {
  const two = () => {
    const double = fine();
    double.now.team = team({ executors: { limit: 2, live: 1 } }, { allowedProjects: ["bbp1", "bbp2"], attestedProviders: ["claude-code"] });
    return double;
  };
  /** Снимает проект задачи из списка пуска. */
  const drop = async (view: Awaited<ReturnType<typeof show>>) => {
    expect(view.all('[data-part="launch-form"]')).toHaveLength(1);
    await settle();
    view.click(view.field("web"));
    view.click(view.button("Проверить изменения"));
    view.click(view.button("Подтвердить"));
    await settle();
  };

  it("снят проект задачи — допуск перечитан, «доступен» не остаётся", async () => {
    const view = await show(two(), { store: selected() });
    expect(verdict(view)).toEqual(["Запуск доступен"]);
    await drop(view);
    view.now.team = team({ executors: { limit: 2, live: 1 } }, { allowedProjects: ["bbp2"], attestedProviders: ["claude-code"] });
    view.now.gate = { allowed: false, reason: "project_not_allowed" };
    await view.reply(ok);
    expect(verdict(view)).toEqual(["Запуск закрыт: проект BB этой задачи не разрешён для пуска"]);
  });
  it("пока команда в пути — «проверяется»", async () => {
    const view = await show(two(), { store: selected() });
    await drop(view);
    expect(verdict(view)).toEqual(["Запуск: проверяется"]);
  });
  it.each(["launchGate", "team"] as const)("после ответа, пока %s не перечитан, — «проверяется»", async (name) => {
    const double = two();
    let hold = false;
    const port = { ...double.port, [name]: (...args: string[]) => (hold ? new Promise<never>(() => {}) : (double.port[name] as (...a: string[]) => Promise<never>)(...args)) };
    const view = await show({ ...double, port }, { store: selected() });
    expect(verdict(view)).toEqual(["Запуск доступен"]);
    await drop(view);
    hold = true;
    await view.reply(ok);
    expect(verdict(view)).toEqual(["Запуск: проверяется"]);
  });
  it("изменён состав — допуск тоже перечитывается", async () => {
    const view = await show(two(), { store: selected() });
    await view.add();
    view.now.gate = { allowed: false, reason: "launch_limit_reached" };
    view.now.team = team({ executors: { limit: 3, live: 1 } }, { allowedProjects: ["bbp1"], attestedProviders: ["claude-code"] });
    await view.reply(ok);
    expect(verdict(view)[0]).toContain("Запуск закрыт: ");
  });
});

describe("находки QA шапки (D1001) и неотправленная команда (T1524)", () => {
  const executors = (limit: number) => team({ executors: { limit, live: 0 } });

  it("подтверждённое чтением остаётся «Сохранено», когда то же значение позже меняет другой", async () => {
    const view = await show();
    await view.add();
    view.now.team = executors(2);
    await view.reply(ok);
    expect(view.text()).toContain("Сохранено");
    view.now.team = executors(3);
    await view.revise();
    expect(view.all('[data-part="role"] > b')[0]?.textContent).toBe("3");
    expect(view.text()).toContain("Сохранено");
    expect(view.text()).not.toContain("Результат не подтверждён");
  });

  it("отброшенное позднее чтение не забывает command_id", async () => {
    const double = portDouble();
    const held: ((value: TeamView) => void)[] = [];
    let hold = false;
    const port = { ...double.port, team: () => (hold ? new Promise<TeamView>((resolve) => held.push(resolve)) : double.port.team()) };
    const view = await show({ ...double, port });
    hold = true;
    await view.revise();
    await view.revise();
    act(() => held[1]!(executors(1)));
    await settle();
    await view.add();
    await view.drop();
    act(() => held[0]!(executors(3)));
    await settle();
    hold = false;
    await view.add();
    expect(view.sent).toHaveLength(2);
    expect(view.sent[1]!.commandId).toBe(view.sent[0]!.commandId);
  });

  it("две кнопки «Задать 1» различаются по имени и начинаются с видимого текста", async () => {
    const double = portDouble();
    double.now.team = team({ executors: { limit: null, live: null }, reviewers: { limit: null, live: null }, invalid: ["executors", "reviewers"] });
    const view = await show(double);
    const buttons = view.all("button").filter((b) => b.textContent === "Задать 1");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Задать 1 исполнителя", "Задать 1 проверяющего"]);
  });

  it("окно называет оба изменения, когда негодный предел другой роли станет 1", async () => {
    const double = portDouble();
    double.now.team = team({ reviewers: { limit: null, live: null }, invalid: ["reviewers"] });
    const view = await show(double);
    view.click(view.button("Добавить исполнителя"));
    const lines = Array.from(view.dialog()!.querySelectorAll("p"), (p) => p.textContent);
    expect(lines).toEqual(["Исполнителей: 1 → 2", "Проверяющих: негодное значение → 1"]);
  });

  it("окно без лишней строки, когда другая роль не меняется", async () => {
    const view = await show();
    view.click(view.button("Добавить проверяющего"));
    expect(Array.from(view.dialog()!.querySelectorAll("p"), (p) => p.textContent)).toEqual(["Проверяющих: 1 → 2"]);
  });

  it("команда не ушла — сказано «не отправлена», а не «не подтверждён»; повтор идёт с тем же id", async () => {
    const view = await show();
    await view.add();
    act(() => view.waiting.at(-1)!.reject(new NotSent("cancelled")));
    await settle();
    expect(view.text()).toContain("Команда не отправлена");
    expect(view.text()).not.toContain("Результат не подтверждён");
    expect(view.text()).not.toContain("Сохранено");
    await view.add();
    expect(view.sent[1]!.commandId).toBe(view.sent[0]!.commandId);
  });
});

describe("находка ревью T1524: подтверждение называет проекты, а не только их число", () => {
  it("замена одного проекта другим при равном числе: видны оба имени, добавленный и снятый", async () => {
    const double = portDouble();
    double.now.team = team({}, { allowedProjects: ["gone"] });
    const view = await show(double);
    expect(view.all('[data-part="launch-form"]')).toHaveLength(1);
    await settle();
    view.click(view.field("gone · привязки нет"));
    view.click(view.field("web"));
    view.click(view.button("Проверить изменения"));
    const lines = Array.from(view.dialog()!.querySelectorAll("p"), (p) => p.textContent);
    expect(lines).toEqual(["Проекты для запуска: gone → web", "Добавлены: web", "Сняты: gone"]);
  });
});

// D1155: своя идущая, остановленная и принятая задача — не авария: спокойная строка вместо красного отказа.
describe("итог о запуске, когда задача сама всё объясняет (D1155)", () => {
  const seen = (phase: string, attempt: string | null, stopProven = false) => ({
    task: { id: "t1", title: "Выгрузка", phase, rev: 7, projectId: "p1", campaignId: "c1" },
    assignment: { hostId: "h1" }, criteria: [], totals: { criteria: { mandatory: 0 } }, currentCheck: null, criteriaState: null, checkRun: null, reviewComplete: false,
    currentAttempt: attempt === null ? null : { attemptId: "at1", executionState: attempt, threadRef: null, stopProven, withdrawn: false },
    reports: [], stopRefused: false,
  });
  /** Всё выполнено, кроме названного шлюзом; `full` — единственное место занято. */
  async function said(reason: string | null, task: (() => Promise<unknown>) | undefined, { full = true, hold = HOLD as object } = {}) {
    const double = fine();
    double.now.team = team({ executors: { limit: 1, live: full ? 1 : 0 } }, { allowedProjects: ["bbp1"], attestedProviders: ["claude-code"] });
    double.now.diagnostics = { start: START, hold };
    double.now.gate = reason === null ? { allowed: true, reason: null } : { allowed: false, reason };
    const store = createUiStore();
    store.selectTask("t1");
    const view = mount(<HeaderStatus store={store} port={double.port} projects={PROJECTS} task={task} />);
    await settle();
    await settle();
    return [verdict(view)[0], view.all('[data-part="verdict"]')[0]!.getAttribute("data-kind")];
  }
  const reads = (...of: Parameters<typeof seen>) => async () => seen(...of);

  it.each(["queued", "dispatching", "running", "awaiting_input", "stop_requested"])("идущая попытка (%s) занимает место — обычный ход, спокойно", async (attempt) => {
    expect(await said("attempt_exists", reads("work", attempt))).toEqual(["Идёт попытка: новый пуск — после её завершения", "running"]);
  });
  it("остановлена и BB это подтвердил — «Задача остановлена», занятое другой попыткой место не меняет слова", async () => {
    expect(await said("task_not_ready", reads("work", "stopped", true))).toEqual(["Задача остановлена", "stopped"]);
    expect(await said("task_not_ready", reads("work", "stopped", true), { full: false })).toEqual(["Задача остановлена", "stopped"]);
  });
  it("принята — «Задача принята»", async () => {
    expect(await said("task_not_ready", reads("accepted", "succeeded"))).toEqual(["Задача принята", "accepted"]);
  });

  it.each([
    ["исход пуска неизвестен", "attempt_exists", reads("work", "unknown")],
    ["попытка потеряна", "attempt_exists", reads("work", "lost")],
    ["остановка не подтверждена BB", "task_not_ready", reads("work", "stopped", false)],
    ["другой отказ шлюза", "safe_mode", reads("work", "running")],
    ["задачу не прочитали", "attempt_exists", async () => { throw new Error("offline"); }],
    ["читать задачу нечем", "attempt_exists", undefined],
  ])("%s — прежний красный отказ", async (_name, reason, task) => {
    const [text, kind] = await said(reason, task);
    expect([text!.startsWith("Запуск закрыт: "), kind]).toEqual([true, "closed"]);
  });
  it("настоящий запрет вместе со своей попыткой — красный, с обеими причинами", async () => {
    const [text, kind] = await said("attempt_exists", reads("work", "running"), { hold: { ...HOLD, held: true, heldCount: 4 } });
    expect([kind, text!.includes("идущая попытка")]).toEqual(["closed", true]);
  });
  it("место занято другой задачей, а эту пустить можно — красное «все места заняты»", async () => {
    expect(await said(null, reads("ready", null))).toEqual(["Запуск закрыт: все места исполнителей заняты", "closed"]);
  });
  it("пока задача читается, известный запрет уже назван", async () => {
    expect(await said("safe_mode", () => new Promise(() => undefined), { full: false }))
      .toEqual(["Запуск закрыт: запись отключена: включён безопасный режим", "closed"]);
  });

  it("состояние другой задачи не объясняет отказ выбранной", async () => {
    const task = seen("work", "running");
    const [text, kind] = await said("attempt_exists", async () => ({ ...task, task: { ...task.task, id: "t2" } }), { full: false });
    expect([text, kind]).toEqual(["Запуск закрыт: у задачи уже есть идущая попытка", "closed"]);
  });

  it("занятое место названо один раз при совпадении причин", async () => {
    expect(await said("launch_limit_reached", reads("ready", null)))
      .toEqual(["Запуск закрыт: все места исполнителей заняты", "closed"]);
  });

  it("пока задача читается, шапка не пугает: «проверяется»", async () => {
    expect(await said("attempt_exists", () => new Promise(() => undefined))).toEqual(["Запуск: проверяется", "checking"]);
  });
});

describe("проверка изменений запуска", () => {
  it("полный доступ отмечен в форме и при подтверждении, основа и скрытые проекты сохраняются", async () => {
    const double = portDouble();
    double.now.team = team({}, { allowedProjects: ["old"], attestedProviders: ["claude-code"] });
    const view = await show(double);
    await settle();
    view.click(view.field("полный доступ"));
    const warning = "Полный доступ позволяет исполнителю выполнять команды без вашего подтверждения.";
    expect(view.text()).toContain(warning);
    view.now.team = team({}, { permissionMode: "auto", allowedProjects: ["bbp1"] });
    await view.revise();
    view.click(view.button("Проверить изменения"));
    expect(view.dialog()?.textContent).toContain(warning);
    view.click(view.button("Подтвердить"));
    expect(view.sent[0]?.input).toEqual({
      permissionMode: "full", allowedProjects: ["old"], attestedProviders: ["claude-code"],
      expected: { permissionMode: "accept-edits", allowedProjects: ["old"], attestedProviders: ["claude-code"] },
    });
    expect(view.field("авто").checked).toBe(true);
    expect(view.button("Проверить изменения").getAttribute("aria-disabled")).toBe("true");
  });

  it("сбой повторного чтения состава блокирует оба изменения", async () => {
    const view = await show();
    await settle();
    view.click(view.field("авто"));
    view.now.team = new Error("offline");
    await view.revise();
    expect(view.text()).toContain("Состав не прочитан");
    for (const name of ["Добавить исполнителя", "Проверить изменения"]) {
      expect(view.button(name).getAttribute("aria-disabled")).toBe("true");
      view.click(view.button(name));
      expect(view.dialog()).toBeNull();
    }
    expect(view.sent).toEqual([]);
  });
});
