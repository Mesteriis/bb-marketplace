// @vitest-environment jsdom
// T1519: что видит и делает владелец в смонтированной панели. `app.tsx` настоящий; BB отдаёт `useRpc()`; подписи команд
// проверяет настоящее ядро (owner-rpc-kit), чтения — литералы форм P4-04b/P4-05b.
import { act, useState, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, click, createPanel, mount, testid, unmountAll, until, type Panel } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const activity = vi.hoisted(() => ({
  signal: new Map<string, (payload: unknown) => void>(),
  connection: (_value: string) => {},
  open: vi.fn(),
}));
const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: (channel: string, handler: (payload: unknown) => void) => activity.signal.set(channel, handler),
  useRealtimeConnectionState: () => {
    const [state, set] = useState("connected");
    activity.connection = set;
    return state;
  },
  useBbNavigate: () => ({ toThread: activity.open }),
  experimental_useSidebarThreads: () => ({ threads: [] }),
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
}));

beforeEach(() => vi.resetModules());
afterEach(() => {
  unmountAll();
  window.localStorage.clear();
});

const TASK = {
  taskId: "t1", rev: 4, title: "Разбор", priority: 0, project: { id: "p1", name: "web" }, campaign: { id: "c1", title: "Запуск" },
  phase: "ready", stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null,
  reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [],
};
const LOCAL = { nodeId: "node-7", admission: "admitted", linkState: "up", confirmedAt: null };

/** Чтения сервера — изменяемое состояние; команды и ключ владельца — у настоящего проверяющего набора P4-01c. */
function server(panel: Panel) {
  const reads: Record<string, () => unknown> = {
    "view.board": () => ({
      nodes: [], tasks: [TASK], projects: [{ projectId: "p1", inWork: 2, blocked: true }], totals: { tasks: { total: 1, truncated: false } },
      corrupt: { tasks: 1, events: 0 }, localNode: LOCAL,
    }),
    "projects.list": () => [{ id: "p1", name: "web", rev: 3, bindings: [{ id: "b1", rev: 1, state: "active", refState: "ok", nodeId: "node-7", bbProjectId: "bb-1", admission: "admitted", sourceRef: null }] }],
    "projects.candidates": () => [{ id: "bb-new", name: "clone" }],
    "view.workspace": () => ({ bindings: [{ id: "b1", baseCommit: "0123456789abcdef0123456789abcdef01234567" }] }),
    "view.create_targets": () => ({ targets: [{ projectId: "p1", projectName: "web", campaignId: "c1", campaignTitle: "Запуск" }], total: { total: 1, truncated: false } }),
    "view.assign_options": () => ({ options: [{ profileRevisionId: "r1", profileName: "Механикус", nodeId: "node-7", hostId: "h1" }], total: { total: 1, truncated: false }, corrupt: 0 }),
    "view.task": () => ({ assignment: { hostId: "h1" } }),
    // Шапка среза (P4-14): команда и диагностика.
    "view.team": () => ({ executors: { limit: 1, live: 0 }, reviewers: { limit: 1, live: null }, invalid: [], launch: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: [] } }),
    "view.diagnostics": () => ({}),
    "view.launch_gate": () => ({ allowed: true, reason: null }),
    "view.project.passport": () => ({ check: null, run: null, checkOff: false }),
    "view.project.rules": () => ({ rules: [], offers: [] }),
  };
  const log: string[] = [];
  const rpc = {
    call: async (method: string, input?: unknown): Promise<unknown> => {
      const read = reads[method];
      if (read === undefined) return panel.rpc.call(method, input);
      log.push(method);
      return { ok: true, value: await read() };
    },
  };
  return { rpc, reads, log, count: (method: string) => log.filter((name) => name === method).length };
}

async function registered() {
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let entry: { component: ComponentType<Record<string, unknown>>; headerContent: ComponentType<Record<string, unknown>> } | undefined;
  app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
  return entry!;
}

async function open(panel = createPanel()) {
  const api = server(panel);
  host.rpc = api.rpc;
  const { component: Body, headerContent: Header } = await registered();
  const header = mount(<Header />);
  const body = mount(<Body />);
  await until(() => expect(document.querySelector("[data-task-id]")).not.toBeNull());
  const { appStore } = await import("../../src/ui/shell/app-store.ts");
  await click(named(body.host, "Отдельные задачи"));
  return { panel, api, header: header.host, body: body.host, store: appStore };
}

const named = (root: ParentNode, label: string) => Array.from(root.querySelectorAll("button")).find((b) => b.textContent === label);
const type = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
});
const submitForm = (element: Element) => click(element.closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]'));
const press = (key: string) => act(() => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key, code: `Key${key.toUpperCase()}`, bubbles: true }));
});

async function campaignArea() {
  const projects = testid("projects-pane")!;
  expect(named(testid("board-pane")!, "Создать кампанию")).toBeUndefined();
  await until(() => expect(named(projects, "Сведения")).toBeDefined());
  await click(named(projects, "Сведения"));
  await until(() => expect(named(projects, "Создать кампанию")).toBeDefined());
  return projects;
}

describe("что показано", () => {
  it.each([["Добавить существующий проект", false], ["Создайте первую задачу", true]] as const)("первое действие — %s", async (label, bound) => {
    const api = server(createPanel());
    const read = api.reads["view.board"]!;
    api.reads["view.board"] = () => ({ ...(read() as object), tasks: [], corrupt: { tasks: 0, events: 0 }, totals: { tasks: { total: 0, truncated: false } } });
    if (!bound) api.reads["projects.list"] = () => [];
    host.rpc = api.rpc;
    const { component: Body } = await registered();
    mount(<Body />);
    await until(() => expect(named(testid("board-pane")!, label)).toBeDefined());
    await click(named(testid("board-pane")!, label));
    await until(() => expect(testid("board-pane")!.querySelector('[role="dialog"]')).not.toBeNull());
  });

  it("слева проект со счётчиком и значком, в центре доска с порчей числом, в шапке «Создать»", async () => {
    const t = await open();
    await until(() => expect(named(t.header, "Создать")).toBeDefined());
    const projects = testid("projects-pane")!;
    await until(() => expect(projects.textContent).toContain("В работе: 2"));
    expect(projects.textContent).toContain("есть блокировки");
    expect(named(projects, "Отвязать")).toBeUndefined();
    await click(named(projects, "Сведения"));
    expect(named(projects, "Отвязать")).toBeDefined();
    const board = testid("board-pane")!;
    expect(board.textContent).toContain("Разбор");
    expect(board.textContent).toContain("Задач с повреждёнными связями: 1 — на доске их нет.");
  });

  it("перетаскивание и «Переместить» закрыты, правка и отмена есть (T1552); щелчок по карточке выбирает задачу", async () => {
    const t = await open();
    const card = document.querySelector<HTMLElement>("[data-task-id]")!;
    await until(() => expect(card.querySelector('button[aria-haspopup="menu"]')).not.toBeNull());
    expect(card.getAttribute("draggable")).not.toBe("true");
    await click(card.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]'));
    expect(Array.from(document.querySelectorAll('[role="menuitem"]'), (item) => item.textContent)).toEqual(["Назначить…", "Изменить…", "Отменить"]);
    await click(card);
    expect(t.store.get().selectedTaskId).toBe("t1");
  });

  it("коммит привязки показан целиком в сведениях проекта", async () => {
    await open();
    const projects = testid("projects-pane")!;
    await until(() => expect(named(projects, "Сведения")).toBeDefined());
    await click(named(projects, "Сведения"));
    await until(() => expect(projects.textContent).toContain("Коммит привязки: 0123456789abcdef0123456789abcdef01234567"));
  });
});

/** Исполнитель уже есть, а созданная задача читается там, куда её продвинули отправленные команды (T1550). */
function executorReady({ api, panel }: Awaited<ReturnType<typeof open>>): void {
  api.reads["view.agents"] = () => [{
    profileId: "a1", profileRev: 1, name: "Механикус", slug: "a1", department: "mechanicus", kind: "agent", archived: false,
    publishedRevId: "r1", current: { roleId: "role1", model: { providerId: "claude-code", modelId: "sonnet" }, tools: [] }, revisions: [{ id: "r1", revNo: 1, state: "published" }],
  }];
  api.reads["view.task"] = () => {
    const moved = panel.of("task.transition").length;
    const assigned = panel.of("task.assign").length > 0;
    return {
      task: { id: "t2", title: "Новая", rev: 1 + moved + Number(assigned), phase: ["inbox", "analysis", "ready"][moved], projectId: "p1", campaignId: "c1" },
      assignment: assigned ? { hostId: "h1" } : null, currentAttempt: null, criteria: [], totals: { criteria: { mandatory: 0 } },
      criteriaState: null, currentCheck: null, reviewComplete: null, reports: [], checkRun: null,
    };
  };
}

/** Окно «Новая задача» из раздела отдельных задач с набранным текстом; возвращает поле. */
async function newTask(t: Awaited<ReturnType<typeof open>>, text: string) {
  executorReady(t);
  await until(() => expect(named(t.body, "Новая задача")).toBeDefined());
  await click(named(t.body, "Новая задача"));
  await until(() => expect(t.body.querySelector('select[name="project"] option')).not.toBeNull());
  act(() => {
    const project = t.body.querySelector<HTMLSelectElement>('select[name="project"]')!;
    project.value = "bb-1";
    project.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const field = t.body.querySelector<HTMLTextAreaElement>('textarea[name="text"]')!;
  type(field, text);
  return field;
}

describe("команды владельца", () => {
  async function create(t: Awaited<ReturnType<typeof open>>) {
    const field = await newTask(t, "Новая задача");
    await click(named(t.body, "Только создать"));
    return field;
  }

  it("«Только создать»: одна команда task.create, после ответа доска и цели перечитаны", async () => {
    const t = await open();
    const before = [t.api.count("view.board"), t.api.count("view.create_targets")];
    await create(t);
    await until(() => expect(t.body.textContent).toContain("Задача создана"));
    const sent = t.panel.of("task.create");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ scope: { project: "p1", campaign: "c1" }, payload: { title: "Новая задача", project_id: "p1" } });
    expect(sent[0]!).not.toHaveProperty("owner_proof");
    await until(() => expect(t.api.count("view.board")).toBeGreaterThan(before[0]!));
    expect(t.api.count("view.create_targets")).toBeGreaterThan(before[1]!);
  });

  it("потерянный ответ — шаг назван, «Продолжить» повторяет с тем же command_id", async () => {
    const t = await open();
    t.panel.next("task.create", () => { throw new Error("offline"); });
    await create(t);
    await until(() => expect(t.body.textContent).toContain("Остановилось на шаге «создание задачи». Ответ не получен"));
    await click(named(t.body, "Продолжить"));
    await until(() => expect(t.panel.of("task.create")).toHaveLength(2));
    const [first, second] = t.panel.of("task.create");
    expect(second!.command_id).toBe(first!.command_id);
  });

  it("назначение клавишей A: команда с ревизией и host, затем сверка view.task", async () => {
    const t = await open();
    await until(() => expect(document.querySelector('button[aria-haspopup="menu"]')).not.toBeNull());
    act(() => document.querySelector<HTMLElement>("[data-task-id]")!.focus());
    press("a");
    await until(() => expect(document.querySelector('input[type="radio"]')).not.toBeNull());
    const pair = document.querySelector<HTMLInputElement>('input[type="radio"]')!;
    await click(pair);
    await submitForm(pair);
    await until(() => expect(t.api.count("view.task")).toBe(1));
    expect(t.panel.of("task.assign")[0]).toMatchObject({
      scope: { task: "t1" }, expected_rev: 4, payload: { profile_revision_id: "r1", assignee_node_id: "node-7", assignee_host_id: "h1" },
    });
    expect(testid("board")!.textContent).not.toContain("запуск закрыт");
    expect(document.querySelector('[data-part="settings"]')!.hasAttribute("hidden")).toBe(true);
  });

  it("кампания: форма открывается кнопкой, проект выбран, уходит campaign.create с областью проекта", async () => {
    const t = await open();
    const board = await campaignArea();
    await click(named(board, "Создать кампанию"));
    const form = board.querySelector<HTMLFormElement>('form[aria-label="Новая кампания"]')!;
    for (const field of Array.from(form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"))) type(field, "а");
    await click(form.querySelector<HTMLButtonElement>('button[type="submit"]'));
    await until(() => expect(t.panel.of("campaign.create")).toHaveLength(1));
    expect(t.panel.of("campaign.create")[0]).toMatchObject({ scope: { project: "p1" }, payload: { title: "а", requirement: { code: "а", text: "а" } } });
  });

  it("добавление: проект BB своего узла уходит командой project.introduce", async () => {
    const t = await open();
    const projects = testid("projects-pane")!;
    await until(() => expect(named(projects, "Добавить существующий проект")).toBeDefined());
    await click(named(projects, "Добавить существующий проект"));
    await until(() => expect(projects.querySelector('[name="newName"]')).not.toBeNull());
    type(projects.querySelector<HTMLInputElement>('[name="newName"]')!, "клон");
    await until(() => expect(buttonNamed("Добавить")!.disabled).toBe(false));
    await click(buttonNamed("Добавить"));
    await until(() => expect(t.panel.of("project.introduce")).toHaveLength(1));
    expect(t.panel.of("project.introduce")[0]).toMatchObject({ scope: {}, expected_rev: 0, payload: { binding: { new_project_name: "клон", node_id: "node-7", bb_project_id: "bb-new" }, wishes: [], map: true, review: true } });
  });
});

describe("«Обновить» и возврат на вкладку (D1113)", () => {
  const center = () => testid("board-pane")!;
  const control = () => center().querySelector<HTMLButtonElement>('[data-part="refresh"] button')!;
  const said = () => center().querySelector('[data-part="refresh"] [role="status"]')!.textContent;
  const pause = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const COUNTED = ["view.board", "projects.list", "view.create_targets"];
  const counts = (t: Awaited<ReturnType<typeof open>>) => COUNTED.map((method) => t.api.count(method));

  /** Исполнитель сдал работу: сервер это знает, окно — пока не перечитает. */
  function handOver(t: Awaited<ReturnType<typeof open>>): void {
    const before = t.api.reads["view.board"]!;
    t.api.reads["view.board"] = () => ({ ...(before() as object), tasks: [{ ...TASK, rev: 5, title: "Разбор сдан" }] });
  }

  async function ready() {
    const t = await open();
    await until(() => expect(named(t.body, "Новая задача")).toBeDefined());
    await until(() => expect(named(testid("projects-pane")!, "Сведения")).toBeDefined());
    return t;
  }

  it("кнопка у поиска перечитывает доску, проекты и цели «Создать»: сдача видна без переоткрытия вкладки", async () => {
    const t = await ready();
    expect([control().textContent, control().closest('[data-part="bar"]')?.querySelector('input[type="search"]') != null, said()]).toEqual(["Обновить", true, ""]);
    handOver(t);
    const before = counts(t);
    await pause(30);
    expect([center().textContent!.includes("Разбор сдан"), counts(t)]).toEqual([false, before]);
    await click(control());
    await until(() => expect(center().textContent).toContain("Разбор сдан"));
    await until(() => counts(t).forEach((now, i) => expect(now, COUNTED[i]).toBeGreaterThan(before[i]!)));
  });

  it("возврат на вкладку перечитывает не чаще раза в 5 секунд; уход с вкладки не перечитывает", async () => {
    let at = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => at);
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    try {
      const t = await ready();
      const reads = () => t.api.count("view.board");
      const first = reads();
      const focus = async () => { await act(async () => void window.dispatchEvent(new Event("focus"))); await pause(30); };
      const turn = async (state: DocumentVisibilityState) => {
        visibility.mockReturnValue(state);
        await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
        await pause(30);
      };
      at += 4_999;
      await focus();
      expect(reads()).toBe(first);
      at += 1;
      await focus();
      expect(reads()).toBe(first + 1);
      await pause(250);
      at += 10_000;
      await turn("hidden");
      expect(reads()).toBe(first + 1);
      await turn("visible");
      expect(reads()).toBe(first + 2);
      await pause(250);
      // Оба события одного возвращения — одно чтение.
      await focus();
      expect(reads()).toBe(first + 2);
      // Часы перевели назад: возвращения не замирают до тех пор, пока они догонят.
      at -= 100_000;
      await focus();
      expect(reads()).toBe(first + 3);
    } finally {
      clock.mockRestore();
      visibility.mockRestore();
    }
  });

  it("перечитывание не теряет набранное, открытые окна, выбор и прокрутку", async () => {
    const t = await ready();
    const title = await newTask(t, "Набрано в окне");
    const projects = await campaignArea();
    await click(named(projects, "Создать кампанию"));
    const goal = projects.querySelector<HTMLInputElement>('form[aria-label="Новая кампания"] input, form[aria-label="Новая кампания"] textarea')!;
    type(goal, "Набрано в форме");
    await click(document.querySelector<HTMLElement>("[data-task-id]"));
    const pane = center();
    await act(async () => {
      pane.scrollTop = 40;
      pane.dispatchEvent(new Event("scroll", { bubbles: true }));
    });
    handOver(t);
    await click(control());
    await until(() => expect(center().textContent).toContain("Разбор сдан"));
    await until(() => expect(said()).toBe(""));
    expect([t.body.querySelector('[data-part="create"] textarea[name="text"]') === title, title.value]).toEqual([true, "Набрано в окне"]);
    expect([goal.isConnected, goal.value]).toEqual([true, "Набрано в форме"]);
    expect([t.store.get().selectedTaskId, pane.scrollTop]).toEqual(["t1", 40]);
  });

  it("D1136: попытка в пути, прочитанная при открытии, перечитывается без нажатия; состояние сменилось — чтения прекращаются", async () => {
    let state: "dispatching" | "running" = "dispatching";
    const panel = createPanel();
    const api = server(panel);
    const board = api.reads["view.board"]!;
    const attempt = () => ({ attemptNo: 1, executionState: state, nodeId: "node-7", hostId: "h1", ...(state === "dispatching" ? { inFlight: true } : {}) });
    api.reads["view.board"] = () => ({ ...(board() as object), tasks: [{ ...TASK, phase: "work", attempt: attempt() }] });
    host.rpc = api.rpc;
    const { component: Body } = await registered();
    mount(<Body />);
    await until(() => expect(document.querySelector("[data-task-id]")!.textContent).toContain("Отправляется"));
    const projects = await campaignArea();
    await click(named(projects, "Создать кампанию"));
    const goal = projects.querySelector<HTMLInputElement>('form[aria-label="Новая кампания"] input, form[aria-label="Новая кампания"] textarea')!;
    type(goal, "Набрано");
    const first = api.count("view.board");
    const spoken: string[] = [];
    const ear = new MutationObserver(() => spoken.push(said()!));
    ear.observe(center().querySelector('[data-part="refresh"] [role="status"]')!, { childList: true, characterData: true, subtree: true });
    state = "running";
    await until(() => expect(document.querySelector("[data-task-id]")!.textContent).toContain("В работе"));
    expect([api.count("view.board") > first, said(), goal.isConnected, goal.value]).toEqual([true, "", true, "Набрано"]);
    // Выравнивающее чтение — и всё.
    await pause(2_500);
    const settled = api.count("view.board");
    await pause(3_500);
    expect(api.count("view.board")).toBe(settled);
    ear.disconnect();
    expect(spoken).toEqual([]);
  }, 30_000);

  it("D1136: исход не пришёл за 2 минуты — слова на карточке настоящего окна, и чтения прекращаются", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
    try {
      const panel = createPanel();
      const api = server(panel);
      const board = api.reads["view.board"]!;
      const attempt = { attemptNo: 1, executionState: "dispatching", nodeId: "node-7", hostId: "h1", inFlight: true };
      api.reads["view.board"] = () => ({ ...(board() as object), tasks: [{ ...TASK, phase: "work", attempt }] });
      host.rpc = api.rpc;
      const { component: Body } = await registered();
      mount(<Body />);
      await until(() => expect(document.querySelector("[data-task-id]")!.textContent).toContain("Отправляется"));
      const card = () => document.querySelector("[data-task-id]")!.textContent!;
      const words = "Исход не пришёл за 2 минуты: нажмите «Обновить» или откройте «Настройки»";
      expect(card()).not.toContain(words);
      await act(async () => void (await vi.advanceTimersByTimeAsync(121_000)));
      await until(() => expect(card()).toContain(words));
      await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)));
      const settled = api.count("view.board");
      await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
      expect(api.count("view.board")).toBe(settled);
    } finally {
      vi.useRealTimers();
    }
  }, 30_000);

  it("пока чтение идёт — «Обновляется…»; сбой — «Не удалось обновить» и «Повторить»", async () => {
    const t = await ready();
    const original = t.api.reads["view.board"]!;
    let release = (): void => undefined;
    t.api.reads["view.board"] = () => new Promise((resolve) => (release = () => resolve(original())));
    await click(control());
    expect([said(), control().getAttribute("aria-disabled")]).toEqual(["Обновляется…", "true"]);
    await pause(300);
    const asked = t.api.count("view.board");
    await click(control());
    expect([said(), t.api.count("view.board")]).toEqual(["Обновляется…", asked]);
    await act(async () => release());
    await until(() => expect([said(), control().getAttribute("aria-disabled")]).toEqual(["", "false"]));

    t.api.reads["view.board"] = () => { throw new Error("offline"); };
    await click(control());
    await until(() => expect([said(), control().textContent]).toEqual(["Не удалось обновить", "Повторить"]));
    t.api.reads["view.board"] = original;
    await click(control());
    await until(() => expect([said(), control().textContent]).toEqual(["", "Обновить"]));
  });

  it("сбой чтения кнопки шага на карточке виден у «Обновить» (T1537)", async () => {
    const t = await ready();
    // Кнопка шага читает задачу, когда диагностика узла сказала, что владелец настроен.
    t.api.reads["view.diagnostics"] = () => ({ owner: { state: "configured" }, hold: { held: false }, ownerProofEnabled: true });
    await click(control());
    await until(() => expect([said(), t.api.count("view.task") > 0]).toEqual(["", true]));
    const asked = t.api.count("view.task");
    // Это чтение в этом окне делает только кнопка шага: задача не выбрана, вкладка «Задача» её не спрашивает.
    t.api.reads["view.task"] = () => { throw new Error("offline"); };
    await click(control());
    await until(() => expect([said(), control().textContent]).toEqual(["Не удалось обновить", "Повторить"]));
    expect([t.store.get().selectedTaskId, t.api.count("view.task") > asked]).toEqual([null, true]);
  });

  it("шапка среза перечитывается тем же нажатием, и сбой её чтения виден", async () => {
    const t = await ready();
    await until(() => expect(t.api.count("view.team")).toBeGreaterThan(0));
    const before = [t.api.count("view.team"), t.api.count("view.diagnostics")];
    await click(control());
    await until(() => expect([said(), t.api.count("view.team") > before[0]!, t.api.count("view.diagnostics") > before[1]!]).toEqual(["", true, true]));
    t.api.reads["view.team"] = () => { throw new Error("offline"); };
    await click(control());
    await until(() => expect(said()).toBe("Не удалось обновить"));
  });

  it("сбой виден у каждого, кто читает своим портом: проекты, цели «Создать», правая панель", async () => {
    const t = await ready();
    const failing = async (method: string) => {
      const original = t.api.reads[method];
      t.api.reads[method] = () => { throw new Error("offline"); };
      await click(control());
      await until(() => expect(said(), method).toBe("Не удалось обновить"));
      if (original !== undefined) t.api.reads[method] = original;
      await click(control());
    };
    await failing("projects.list");
    await until(() => expect(said()).toBe(""));
    await failing("view.create_targets");
    await until(() => expect(said()).toBe(""));
    t.api.reads["view.attention"] = () => { throw new Error("offline"); };
    await act(async () => void t.store.selectProject("p1"));
    await click(Array.from(testid("right-pane")!.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((tab) => tab.textContent!.includes("Требуют решения")));
    await until(() => expect(t.api.count("view.attention")).toBeGreaterThan(0));
    await click(control());
    await until(() => expect(said()).toBe("Не удалось обновить"));
  });
});

it("сигнал BB показывает одно предупреждение диспетчера над доской и снимает его после восстановления", async () => {
  const t = await open();
  await click(named(t.body, "Доска"));
  const notice = () => Array.from(t.body.querySelectorAll("[data-part=dispatcher-notice]"), (node) => node.textContent);
  expect(notice()).toEqual([]);
  t.api.reads["view.diagnostics"] = () => ({ dispatcher: { alert: { cause: "pass_hung", since: 0, minutes: 5 } } });
  act(() => activity.signal.get("attempt-activity")!({}));
  await until(() => expect(notice()).toEqual(["Диспетчер не отвечает 5 мин. Проход не завершился. Перезагрузите плагин."]));
  t.api.reads["view.diagnostics"] = () => ({ dispatcher: { alert: null } });
  act(() => activity.signal.get("attempt-activity")!({}));
  await until(() => expect(notice()).toEqual([]));
});

it("T1574: сигнал BB переносит карточку к владельцу, после переподключения ответ уже дан", async () => {
  const t = await open();
  const original = t.api.reads["view.board"]!;
  t.api.reads["view.diagnostics"] = () => ({ owner: { state: "configured" }, hold: { held: false }, ownerProofEnabled: true });
  const waiting = { count: 1, kind: "approval", subject: "command", reason: "Проверить сборку" };
  const task = { ...TASK, phase: "work", id: "t1", projectId: "p1", campaignId: "c1" };
  let attempt = { attemptNo: 1, nodeId: "node-7", hostId: "h1", executionState: "awaiting_input", waiting };
  t.api.reads["view.board"] = () => ({ ...(original() as object), tasks: [{ ...task, attempt }] });
  t.api.reads["view.task"] = () => ({ task, assignment: { hostId: "h1" }, currentAttempt: { ...attempt, attemptId: "a1", threadRef: { threadId: "thr_123" } },
    criteria: [], totals: { criteria: { mandatory: 0 } }, criteriaState: null, currentCheck: null, reviewComplete: false, reports: [], checkRun: null });
  expect(activity.signal.has("attempt-activity")).toBe(true);
  act(() => activity.signal.get("attempt-activity")!({ taskId: "t1" }));
  const card = () => t.body.querySelector('[data-task-id="t1"]')!;
  await until(() => expect(named(card(), "Открыть вопрос")).toBeDefined());
  expect(card().closest("[data-column]")?.getAttribute("data-column")).toBe("waiting");
  expect(card().textContent).toContain("Исполнитель ждёт вашего ответа");
  expect(card().textContent).toContain("Запуск команды · Проверить сборку");
  await click(named(card(), "Открыть вопрос"));
  expect(activity.open.mock.calls).toEqual([["thr_123", { split: true }]]);
  act(() => activity.connection("reconnecting"));
  attempt = { ...attempt, executionState: "running" };
  act(() => activity.connection("connected"));
  await until(() => expect(card().closest("[data-column]")?.getAttribute("data-column")).toBe("active"));
  await until(() => expect(named(card(), "Открыть вопрос")).toBeUndefined());
  expect(card().textContent).not.toContain("Проверить сборку");
});
