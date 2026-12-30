// @vitest-environment jsdom
// T1555 (D1202): проекты Империума доступны в шапке BB. `app.tsx` настоящий; слоты и
// `useRpc()` — подставного BB, подписи команд проверяет настоящее ядро (owner-rpc-kit).
import { act, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImperiumShell } from "../../src/ui/shell/imperium-app.tsx";
import type { PaneStatus } from "../../src/ui/ports.ts";
import { buttonNamed, click, createPanel, mount, testid, unmountAll, until, type Panel } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bb = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => bb.rpc!.call(method, input) }),
}));

/** Окно BB узкое: боковая панель у него скрыта. Тот же запрос, что у самого BB. */
let compact = false;
beforeEach(() => {
  vi.resetModules();
  compact = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: compact && query === "(max-width: 767px)", addEventListener: () => undefined, removeEventListener: () => undefined,
  }));
});
afterEach(() => {
  unmountAll();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const task = (taskId: string, title: string, id: string, name: string) => ({
  taskId, rev: 1, title, priority: 0, project: { id, name }, campaign: { id: `c-${id}`, title: "Запуск" },
  phase: "ready", stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null,
  reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [],
});
const bound = (id: string, name: string, binding: string) => ({
  id, name, rev: 1, bindings: [{ id: binding, rev: 1, state: "active", refState: "ok", nodeId: "node-7", bbProjectId: `bb-${id}`, admission: "admitted", sourceRef: null }],
});

function server(panel: Panel, empty = false) {
  const reads: Record<string, () => unknown> = {
    "view.board": () => ({
      nodes: [], tasks: [task("t1", "Разбор почты", "p1", "web"), task("t2", "Сверка счетов", "p2", "ledger")], projects: [],
      totals: { tasks: { total: 2, truncated: false } }, corrupt: { tasks: 0, events: 0 },
      localNode: { nodeId: "node-7", admission: "admitted", linkState: "up", confirmedAt: null },
    }),
    "view.changes": () => ({seq:1,runs:[]}),
    "view.cards": () => ({cards:[],ideas:[],questions:[],paused:[],doneTotal:0,otherQuestions:0}),
    "view.groups": () => ({ available: false, installed: false, groups: [] }),
    "view.pipelines": () => ({pipelines:[],builtin:null}),
    "projects.list": () => empty ? [] : [bound("p1", "web", "b1"), bound("p2", "ledger", "b2")],
    "projects.candidates": () => [{ id: "bb-new", name: "clone" }],
    "view.workspace": () => ({ bindings: [], campaigns: [] }),
    "view.create_targets": () => ({ targets: [], total: { total: 0, truncated: false } }),
    "view.diagnostics": () => ({}),
    "view.team": () => ({ executors: { limit: 1, live: 0 }, reviewers: { limit: 1, live: null }, invalid: [], launch: { permissionMode: "accept-edits", allowedProjects: [], attestedProviders: [] } }),
  };
  return {
    call: async (method: string, input?: unknown): Promise<unknown> => {
      const read = reads[method];
      return read === undefined ? panel.rpc.call(method, input) : { ok: true, value: read() };
    },
  };
}

type Slot = ComponentType<Record<string, unknown>>;
type Nav = { id: string; path: string; component: Slot; headerContent: Slot; experimental_sidebar?: Slot };
type Tab = { context: { panelId: string } };

/** `tabs`: BB с правыми вкладками; `refuses`: BB, не знающий поля боковой панели, — идентификатор он уже занял. */
async function registered({ tabs = true, refuses = false } = {}) {
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  const taken = new Set<string>();
  const nav: Nav[] = [];
  const right: Tab[] = [];
  const navPanel = (given: Nav) => {
    if (taken.has(given.id)) throw new Error(`duplicate id "${given.id}"`);
    taken.add(given.id);
    if (refuses && "experimental_sidebar" in given) throw new Error('unknown field "experimental_sidebar"');
    nav.push(given);
  };
  app.setup({ slots: { navPanel, ...(tabs ? { experimental_tab: (tab: Tab) => void right.push(tab) } : {}) } });
  return { nav, right };
}

async function open(details = true, observe?: { click: () => void; key: () => void }) {
  const panel = createPanel();
  bb.rpc = server(panel);
  const { nav } = await registered();
  const Body = nav[0]!.component;
  const Header = nav[0]!.headerContent;
  const header = mount(<Header />).host;
  const body = mount(<div onClick={observe?.click} onKeyDown={observe?.key}><Body /></div>).host;
  await until(() => expect(body.querySelector("[data-task-id]")).not.toBeNull());
  const sidebar = body.querySelector<HTMLElement>('[data-part="project-picker"]')!;
  await until(() => expect(sidebar.textContent).toContain("ledger"));
  expect(header.querySelector('[data-part="project-picker"]')).toBeNull();
  if (!details) return { panel, sidebar, body };
  await pick(sidebar, "Сведения");
  await until(() => expect(sidebar.querySelector("h2")).not.toBeNull());
  return { panel, sidebar, body };
}

const cards = (body: ParentNode) => Array.from(body.querySelectorAll("[data-task-id]"), (card) => card.getAttribute("data-task-id")).sort();
const named = (root: ParentNode, label: string) => Array.from(root.querySelectorAll("button")).find((b) => b.textContent === label);
const projectRow = (root: ParentNode, name: string) =>
  Array.from(root.querySelectorAll<HTMLElement>('[role="row"]')).find((row) => row.querySelector('[data-part="label"]')?.textContent === name)!;

describe("регистрация боковой панели", () => {
  it("BB с правыми вкладками: остаётся список чатов BB", async () => {
    const { nav } = await registered();
    expect(nav.map((entry) => [entry.id, typeof entry.experimental_sidebar])).toEqual([["imperium", "undefined"]]);
  });

  it.each([
    ["без правых вкладок (старый BB)", { tabs: false }, "imperium"],
    ["не знает поля боковой панели", { refuses: true }, "imperium"],
  ])("BB %s — доступ к проектам сохраняется", async (_name, options, id) => {
    bb.rpc = server(createPanel());
    const { nav, right } = await registered(options);
    expect(nav.map((entry) => [entry.id, entry.path, entry.experimental_sidebar])).toEqual([[id, "imperium", undefined]]);
    expect(right.every((tab) => tab.context.panelId === id)).toBe(true);
    const Body = nav[0]!.component;
    const body = mount(<Body />).host;
    if ("tabs" in options && options.tabs === false) await until(() => expect(testid("projects-pane")!.textContent).toContain("ledger"));
    else {
      await until(() => expect(body.textContent).toContain("ledger"));
      expect(testid("projects-pane")).toBeNull();
    }
  });
});

describe("проекты в меню проектов BB", () => {
  it("в окне левой колонки нет; список, «Связать проект», «Отвязать» и сведения — в меню проектов", async () => {
    const t = await open();
    expect(testid("projects-pane")).toBeNull();
    expect(picker(t.sidebar)!.options[3]!.textContent).toBe("Добавить существующий проект");
    expect(t.sidebar.querySelector("h2")!.textContent).toBe("Проекты");
    expect(named(t.sidebar, "Добавить существующий проект")).toBeDefined();
    expect(named(projectRow(t.sidebar, "ledger"), "Отвязать")).toBeUndefined();
    expect(named(projectRow(t.sidebar, "ledger"), "Сведения")).toBeDefined();
  });

  it("карточка даёт доступ к задаче без правой панели BB", async () => {
    const t = await open(false);
    const card = t.body.querySelector('[data-task-id="t1"]')!;
    // jsdom has the element but no modal top layer.
    const prototype = HTMLDialogElement.prototype;
    const show = vi.fn(function (this: HTMLDialogElement) { this.open = true; });
    const saved = [prototype.showModal, prototype.close] as const;
    prototype.showModal = show;
    prototype.close = function () { this.open = false; };
    try {
      await click(named(card, "Подробности"));
      expect(show).toHaveBeenCalledOnce();
      expect(card.getAttribute("aria-current")).toBe("true");
      const dialog = t.body.querySelector("dialog")!;
      expect(dialog.getAttribute("aria-label")).toBe("Задача");
      await click(named(dialog, "Закрыть"));
      expect(t.body.querySelector('dialog')).toBeNull();
    } finally {
      [prototype.showModal, prototype.close] = saved;
    }
  });

  it("выбор проекта в меню проектов фильтрует доску в окне", async () => {
    const t = await open();
    expect(cards(t.body)).toEqual(["t1", "t2"]);
    await click(projectRow(t.sidebar, "ledger"));
    await until(() => expect(cards(t.body)).toEqual(["t2"]));
    await click(projectRow(t.sidebar, "Все проекты"));
    await until(() => expect(cards(t.body)).toEqual(["t1", "t2"]));
  });

  it("клик и клавиши в окне знакомства не меняют выбранный проект в дереве React", async () => {
    const observe = { click: vi.fn(), key: vi.fn() };
    const t = await open(true, observe);
    const row = projectRow(t.sidebar, "ledger");
    await click(named(row, "Сведения"));
    await click(named(row, "Прочитать заново"));
    const field = row.querySelector("textarea")!;
    expect(field).not.toBeNull();
    observe.click.mockClear();
    observe.key.mockClear();
    await click(field);
    act(() => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
    expect(projectRow(t.sidebar, "Все проекты").getAttribute("aria-selected")).toBe("true");
    expect(row.getAttribute("aria-selected")).toBe("false");
    expect(row.querySelector("dialog")).not.toBeNull();
    expect(observe.click).not.toHaveBeenCalled();
    expect(observe.key).not.toHaveBeenCalled();
  });

  it("«Отвязать» из меню проектов — команда project.unbind", async () => {
    const t = await open();
    await click(named(projectRow(t.sidebar, "ledger"), "Сведения"));
    await click(named(projectRow(t.sidebar, "ledger"), "Отвязать"));
    await click(named(projectRow(t.sidebar, "ledger"), "Подтвердить отвязку"));
    await until(() => expect(t.panel.of("project.unbind")).toHaveLength(1));
    expect(t.panel.of("project.unbind")[0]).toMatchObject({ scope: { project: "p2" }, expected_rev: 1, payload: { binding_id: "b2" } });
  });
});

const picker = (body: ParentNode) => body.querySelector<HTMLSelectElement>('select');
const pick = (body: ParentNode, label: string) => act(async () => {
  const select = picker(body)!;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, Array.from(select.options).find((o) => o.textContent === label)!.value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
});

describe("узкое окно BB: боковая панель скрыта, выбор проекта — в шапке", () => {
  it("широкое окно — проект можно выбрать и при скрытой боковой панели", async () => {
    const t = await open(false);
    await pick(t.sidebar, "web");
    expect(picker(t.sidebar)!.selectedOptions[0]!.textContent).toBe("web");
  });

  it("выбор проекта в шапке фильтрует доску; пунктом того же списка связывают проект", async () => {
    compact = true;
    const t = await open(false);
    await until(() => expect(picker(t.sidebar)!.options).toHaveLength(5));
    expect(Array.from(picker(t.sidebar)!.options, (o) => o.textContent)).toEqual(["Все проекты", "web", "ledger", "Добавить существующий проект", "Сведения"]);
    await pick(t.sidebar, "ledger");
    await until(() => expect(cards(t.body)).toEqual(["t2"]));

    await pick(t.sidebar, "Добавить существующий проект");
    const dialog = () => t.sidebar.querySelector<HTMLElement>('[data-part="project-picker"] [role="dialog"]');
    await until(() => expect(dialog()!.querySelector('[name="newName"]')).not.toBeNull());
    // Сам выбор не меняется: пункт открывает окно.
    expect(picker(t.sidebar)!.selectedOptions[0]!.textContent).toBe("ledger");
    // Escape с боковой панелью — «Back to app» у BB: окно забирает нажатие себе.
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => void document.activeElement!.dispatchEvent(escape));
    expect(escape.defaultPrevented).toBe(true);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(picker(t.sidebar));
  });

  it("добавление из шапки уходит подписанной командой project.introduce", async () => {
    compact = true;
    const t = await open(false);
    await until(() => expect(picker(t.sidebar)!.options).toHaveLength(5));
    await pick(t.sidebar, "Добавить существующий проект");
    const name = () => t.sidebar.querySelector<HTMLInputElement>('[data-part="project-picker"] [name="newName"]');
    await until(() => expect(name()).not.toBeNull());
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name(), "клон");
      name()!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await until(() => expect(buttonNamed("Добавить")!.disabled).toBe(false));
    await click(buttonNamed("Добавить"));
    await until(() => expect(t.panel.of("project.introduce")).toHaveLength(1));
    expect(t.panel.of("project.introduce")[0]).toMatchObject({ payload: { binding: { node_id: "node-7", bb_project_id: "bb-new" }, wishes: [], map: true, review: true } });
  });
});

describe("раскладка без левой колонки", () => {
  const READY: PaneStatus = { kind: "ready" };
  class Sizes {
    constructor(private readonly tell: (entries: { contentRect: { width: number } }[]) => void) {}
    observe() {
      this.tell([{ contentRect: { width } }]);
    }
    disconnect() {}
  }
  let width = 0;
  const shell = (panelWidth: number, rightMode: "host" | "limited") => {
    width = panelWidth;
    vi.stubGlobal("ResizeObserver", Sizes);
    return mount(<ImperiumShell projectsInHost rightMode={rightMode} connection={null} viewportWidth={1920}
      status={{ projects: READY, board: READY, right: READY }} slots={{ board: <input aria-label="поле доски" /> }} />).host;
  };
  const areas = (view: ParentNode) => Array.from(view.querySelectorAll('[data-testid="area-switch"] button'), (b) => b.textContent);

  it.each([[300], [600], [1200]])("с вкладками BB на %i px: одна доска, без переключателя и подсказки про F6", (panelWidth) => {
    const view = shell(panelWidth, "host");
    expect(testid("projects-pane")).toBeNull();
    expect(testid("board-pane")!.hidden).toBe(false);
    expect(areas(view)).toEqual([]);
    expect(view.textContent).not.toContain("F6");
  });

  it("своя правая колонка: 480 + 360 — помещается; уже — две области, «Проектов» среди них нет", () => {
    expect(areas(shell(840, "limited"))).toEqual([]);
    unmountAll();
    expect(areas(shell(839, "limited"))).toEqual(["Доска", "Панель"]);
  });
});

it.each([true,false])("первый экран, нет связанных проектов — %s", async empty => {
  bb.rpc = server(createPanel(),empty);
  const {nav}=await registered();
  const {component:Body,headerContent:Header}=nav[0]!;
  const header=mount(<Header/>).host;
  const body=mount(<Body/>).host;
  await until(()=>expect(body.querySelector(".if-first")).not.toBeNull());
  expect(header.querySelector('input[type=search]')).not.toBeNull();
  expect(body.querySelector('[data-part=header]')!.firstElementChild?.getAttribute("data-part")).toBe("project-picker");
  expect(body.querySelector(".if-flow,.ip-columns")).toBeNull();
  const first=body.querySelector(".if-first")!;
  if(empty){
    expect(first.textContent).toContain("Свяжите проект, чтобы завести первую заявку");
    await click(named(first,"Добавить проект"));
    await until(()=>expect(body.querySelector('[name=newName]')).not.toBeNull());
  } else {
    expect(first.textContent).toContain("Заявок пока нет");
    await click(named(first,"Создать заявку"));
    await until(()=>expect(body.querySelector('dialog[aria-label="Создать заявку"]')).not.toBeNull());
  }
});
