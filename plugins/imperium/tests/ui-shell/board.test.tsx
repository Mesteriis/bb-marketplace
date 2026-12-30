// @vitest-environment jsdom
// P4-04: доска задач, карточка, фильтры, поиск, большая доска и клавиатура (screens.md §3). Порт — двойник.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Board } from "../../src/ui/board/board.tsx";
import type { BoardPort, BoardSnapshot, BoardTask, ServerNode } from "../../src/ui/ports.ts";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = Date.parse("2026-12-24T15:00:00Z");
const node = (nodeId: string, over: Partial<ServerNode> = {}): ServerNode =>
  ({ nodeId, name: nodeId, local: false, admission: "admitted", linkState: "up", confirmedAt: null, ...over });

function task(taskId: string, over: Partial<BoardTask> = {}): BoardTask {
  return {
    taskId, rev: 1, title: `Задача ${taskId}`, priority: 0, project: { id: "p1", name: "web" }, campaign: { id: "c1", title: "Запуск" },
    phase: "work", stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null,
    reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [], ...over,
  };
}
const attempt = (over: Partial<NonNullable<BoardTask["attempt"]>> = {}) =>
  ({ attemptNo: 1, executionState: "running" as const, nodeId: "n2", hostId: "h7" as string | null, ...over });

/** Card P4-04 (8), copied by hand. */
const LITERAL: BoardTask = {
  taskId: "t1", rev: 3, title: "Изменение ТЗ: добавить платформу", priority: 1, project: { id: "p1", name: "web" }, campaign: { id: "c1", title: "Запуск" },
  phase: "work", stageName: "Сборка", availability: "blocked", blockReason: "dependency_open", assignee: { profileId: "a1", name: "Механикус" },
  attempt: { attemptNo: 2, executionState: "failed_infra", nodeId: "n2", hostId: "h7" }, reviewComplete: false, evidenceComplete: false,
  lastEvent: { action: "task.assign", at: new Date("2026-12-24T10:00:00Z") }, requirementCodes: ["R04-05"],
};
const DOWN: ServerNode = { nodeId: "n2", name: null, local: false, admission: "admitted", linkState: "down", confirmedAt: null };

function fakePort(tasks: readonly BoardTask[], nodes: readonly ServerNode[] = [node("n2")]) {
  const fake = { data: { nodes, tasks } as BoardSnapshot, fails: false, loads: 0 };
  const port: BoardPort = {
    load: async () => {
      fake.loads += 1;
      if (fake.fails) throw new Error("ECONNRESET");
      return fake.data;
    },
  };
  return Object.assign(fake, { port });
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
  const one = (selector: string) => host.querySelector<HTMLElement>(selector)!;
  const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
  const button = (name: string) => all("button").find((b) => b.textContent === name);
  return {
    host, all, one, text, button,
    render: (next: ReactElement) => act(() => root.render(next)),
    click: (target: HTMLElement) => act(() => target.click()),
    cards: (column?: string) => all(column === undefined ? "[data-task-id]" : `[data-column="${column}"] [data-task-id]`),
    ids: (column?: string) => all(column === undefined ? "[data-task-id]" : `[data-column="${column}"] [data-task-id]`).map((el) => el.dataset["taskId"]!),
    card: (taskId: string) => one(`[data-task-id="${taskId}"]`),
    columns: () => all("[data-column]").map((el) => el.querySelector("h3")!.textContent),
    press(key: string, modifiers: KeyboardEventInit = {}) {
      act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers })); });
    },
    /** The release of Tab on the element the browser has moved the focus to. */
    tabbedTo(target: HTMLElement) {
      act(() => target.focus());
      act(() => { target.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true })); });
    },
    /** The task ids of the cards Tab reaches. */
    tabbable: () => all("[data-task-id]").filter((card) => card.tabIndex === 0).map((card) => card.dataset["taskId"]),
    focused: () => (document.activeElement as HTMLElement).dataset["taskId"],
  };
}

interface Options {
  readonly store?: UiStore;
  readonly opened?: string[];
  readonly nodes?: readonly ServerNode[];
}

const board = (fake: ReturnType<typeof fakePort> | undefined, store: UiStore, opened: string[] = []) => (
  <Board store={store} port={fake?.port} onOpenTask={(id) => opened.push(id)} now={() => NOW} />
);

async function show(tasks: readonly BoardTask[], options: Options = {}) {
  const { store = createUiStore(), opened = [], nodes } = options;
  const fake = fakePort(tasks, nodes ?? [node("n2")]);
  const view = mount(board(fake, store, opened));
  await settle();
  /** A new snapshot of the single check. */
  const reload = async (next: readonly BoardTask[]) => {
    fake.data = { ...fake.data, tasks: next };
    act(() => store.setRevision((store.get().revision ?? 1) + 1, false));
    await settle();
  };
  const choose = (value: string) => act(() => {
    const select = view.one('select[data-part="grouping"]') as HTMLSelectElement;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const type = (value: string) => act(() => {
    const input = view.one('input[type="search"]') as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { ...view, fake, store, opened, reload, choose, type };
}
const filtered = (filters: Record<string, readonly string[]>, projectId: string | null = null) => {
  const store = createUiStore();
  for (const [name, values] of Object.entries(filters)) store.setFilter(name, values);
  store.selectProject(projectId);
  return store;
};

describe("(1) label and block on a card", () => {
  it("blocked by a dependency: the label and the reason", async () => {
    const view = await show([task("t1", { availability: "blocked", blockReason: "dependency_open" })]);
    expect(view.card("t1").textContent).toContain("Заблокировано");
    expect(view.card("t1").textContent).toContain("Не завершена зависимость");
  });
  it.each([
    [true, true, "Готово к приёмке"], [true, false, "Сделано, ждёт проверки"], [false, true, "Сделано, ждёт проверки"], [false, false, "Сделано, ждёт проверки"],
  ] as const)("review without an attempt, review=%s evidence=%s: %s", async (reviewComplete, evidenceComplete, label) => {
    const view = await show([task("t1", { phase: "review", reviewComplete, evidenceComplete })]);
    expect(view.card("t1").querySelector('[data-part="label"]')!.textContent).toBe(label);
  });
  it.each([["review", "Готово к приёмке"], ["accepted", "Принята без автоматической проверки"]] as const)("без автоматической проверки, %s: «%s» и пометка на карточке (D1184)", async (phase, label) => {
    const view = await show([task("t1", { phase, withoutCheck: true }), task("t2", { phase })]);
    expect(view.card("t1").querySelector('[data-part="label"]')!.textContent).toBe(label);
    expect(view.card("t1").textContent).toContain("без автоматической проверки");
    expect(view.card("t2").textContent).not.toContain("без автоматической проверки");
  });
  it("review, blocked, both complete: «Заблокировано»", async () => {
    const view = await show([task("t1", { phase: "review", availability: "blocked", blockReason: "dependency_open", reviewComplete: true, evidenceComplete: true })]);
    expect(view.card("t1").querySelector('[data-part="label"]')!.textContent).toBe("Заблокировано");
  });
  it("раскладывает задачи по состоянию работы и не выводит номер в заголовке", async () => {
    const view = await show([task("idle"), task("go", { attempt: attempt(), title: "Загрузка" }),
      task("in", { phase: "inbox" }), task("plan", { phase: "analysis" }), task("ready", { phase: "ready" }),
      task("review", { phase: "review" }), task("done", { phase: "accepted" })]);
    expect(view.ids("waiting")).toEqual(["idle", "review"]);
    expect(view.ids("active")).toEqual(["go"]);
    expect(view.ids("new")).toEqual(["in", "plan", "ready"]);
    expect(view.ids("accepted")).toEqual(["done"]);
    expect(view.card("go").querySelector('[data-part="title"]')!.textContent).toBe("Загрузка");
  });
  it("archived and cancelled are in no column without the phase key, «Принято» included", async () => {
    const view = await show([task("a", { phase: "archived" }), task("c", { phase: "cancelled" }), task("d", { phase: "accepted" })]);
    expect(view.ids()).toEqual(["d"]);
    expect(view.columns()).toEqual(["Ждут вас", "В работе", "Новые", "Приняты"]);
  });
  it("phase=archived shows the «Архив» column with the task", async () => {
    const view = await show([task("a", { phase: "archived" }), task("d", { phase: "accepted" })], { store: filtered({ phase: ["archived"] }) });
    expect(view.columns().at(-1)).toBe("Архив");
    expect(view.ids("archive")).toEqual(["a"]);
  });
});

describe("(3) filters", () => {
  const inN2 = (over: Partial<BoardTask> = {}) => ({ attempt: attempt({ nodeId: "n2", hostId: "h7" }), ...over });
  const blocked = { availability: "blocked" as const, blockReason: "dependency_open" as const };
  const TASKS = [task("t1", inN2(blocked)), task("t2", { attempt: attempt({ nodeId: "n1" }), ...blocked }), task("t3", inN2()), task("t4")];

  it("the store's filters narrow the board", async () => {
    const view = await show(TASKS, { store: filtered({ server: ["n2"], host: ["h7"], blocked: ["yes"] }) });
    expect(view.ids()).toEqual(["t1"]);
  });
  it("another project: no cards and «В проекте нет задач»", async () => {
    const view = await show(TASKS, { store: filtered({}, "p2") });
    expect(view.ids()).toEqual([]);
    expect(view.text()).toContain("В проекте нет задач");
  });
  it("nothing matches: the message and the chip of the filter stays", async () => {
    const view = await show(TASKS, { store: filtered({ blocked: ["maybe"] }) });
    expect(view.ids()).toEqual([]);
    expect(view.text()).toContain("Ничего не найдено по фильтрам");
    expect(view.all('[data-part="chip"]').map((chip) => chip.textContent)).toEqual(["Блокировка: maybe"]);
  });
  it("«Сбросить всё» clears every active key of the table and not the project", async () => {
    const base = filtered({ blocked: ["yes"], host: ["h7"], zzz: ["x"] }, "p1");
    const cleared: [string, readonly string[]][] = [];
    const projects: (string | null)[] = [];
    const store: UiStore = {
      ...base,
      setFilter: (name, values) => { cleared.push([name, values]); return base.setFilter(name, values); },
      selectProject: (id) => { projects.push(id); return base.selectProject(id); },
    };
    const view = await show(TASKS, { store });
    view.click(view.button("Сбросить всё")!);
    expect(cleared).toEqual([["host", []], ["blocked", []]]);
    expect(projects).toEqual([]);
    expect(base.get().view.filters).toEqual({ zzz: ["x"] });
    expect(view.ids()).toEqual(["t4", "t1", "t2", "t3"]);
    expect(view.all('[data-part="chip"]')).toEqual([]);
    expect(view.button("Сбросить всё")).toBeUndefined();
  });
  it("a checkbox writes the key, a chip removes one value", async () => {
    const view = await show(TASKS);
    view.click(view.one('input[data-filter="server"][value="n2"]'));
    view.click(view.one('input[data-filter="server"][value="n1"]'));
    expect(view.store.get().view.filters).toEqual({ server: ["n2", "n1"] });
    expect(view.ids()).toEqual(["t1", "t2", "t3"]);
    view.click(view.one('button[data-part="chip"]'));
    expect(view.store.get().view.filters).toEqual({ server: ["n1"] });
    expect(view.ids()).toEqual(["t2"]);
  });
  it("names are shown for campaigns, agents and servers, not identifiers", async () => {
    const view = await show([task("t1", { assignee: { profileId: "a1", name: "Механикус" }, attempt: attempt() })], {
      nodes: [node("n2", { name: null, local: true })],
      store: filtered({ campaign: ["c1"], agent: ["a1"], server: ["n2"], phase: ["work"], decision: ["no"] }),
    });
    expect(view.all('[data-part="chip"]').map((chip) => chip.textContent)).toEqual([
      "Кампания: Запуск", "Исполнитель: Механикус", "Этап: Работа", "Сервер: Этот сервер", "Требует решения: нет",
    ]);
  });
  it("a refused value is said at the filter and nothing changes", async () => {
    const many = Array.from({ length: 100 }, (_, i) => `h${i}`);
    const view = await show([task("t1", { attempt: attempt({ hostId: "extra" }) })], { store: filtered({ host: many }) });
    view.click(view.one('input[data-filter="host"][value="extra"]'));
    expect(view.store.get().view.filters["host"]).toHaveLength(100);
    expect(view.one('[data-filter-group="host"] [role="alert"]').textContent).toBe("Фильтр не сохранён: значений слишком много или значение слишком длинное");
  });
});

describe("(2) search is not a view setting", () => {
  it("narrows the board and lives in the store outside the view", async () => {
    const view = await show([LITERAL, task("t2", { title: "Ёлка зелёная" })]);
    view.type("елка");
    expect(view.ids()).toEqual(["t2"]);
    expect(view.store.get().search).toBe("елка");
    view.type("  ");
    expect(view.ids()).toEqual(["t1", "t2"]);
  });
  it("300 characters change no filter and ask for no save", async () => {
    const view = await show([LITERAL]);
    let edits = 0;
    view.store.onEdit(() => { edits += 1; });
    view.type("я".repeat(300));
    expect(view.store.get().search).toHaveLength(300);
    expect(view.store.get().view.filters).toEqual({});
    expect(edits).toBe(0);
    expect(view.text()).toContain("Ничего не найдено по фильтрам");
  });
});

describe("(4) stage names", () => {
  const staged = task("t1", { stageName: "Сборка" });
  it("on a project board the card shows the own name", async () => {
    const view = await show([staged], { store: filtered({}, "p1") });
    expect(view.card("t1").querySelector('[data-part="stage"]')!.textContent).toBe("Сборка");
  });
  it("on the common board it needs attention without an attempt with the hint", async () => {
    const view = await show([staged]);
    const label = view.one('[data-column="waiting"] [data-task-id="t1"] [data-part="label"]');
    expect(label.textContent).toBe("Исполнитель не запущен");
    expect(label.getAttribute("title")).toBe("Сборка");
  });
  it("without an own name it is the group label", async () => {
    const view = await show([task("t1")], { store: filtered({}, "p1") });
    expect(view.card("t1").querySelector('[data-part="context"]')!.textContent).toBe("Запуск");
    expect(view.card("t1").querySelector('[data-part="project-tag"]')!.textContent).toBe("web");
    expect(view.card("t1").querySelector("summary")!.textContent).toBe("Не назначен");
    expect(view.card("t1").querySelector('[data-part="label"]')!.hasAttribute("title")).toBe(false);
  });
});

describe("(5) order and lanes", () => {
  it("a column goes c, a, b", async () => {
    const view = await show([task("b", { priority: 1 }), task("a", { priority: 1 }), task("c", { priority: 2 })]);
    expect(view.ids("waiting")).toEqual(["c", "a", "b"]);
  });
  it("by assignee: «Анна», «Яков», «Не назначен»", async () => {
    const view = await show([task("n"), task("y", { assignee: { profileId: "a2", name: "Яков" } }), task("a", { assignee: { profileId: "a1", name: "Анна" } })]);
    expect((view.one('select[data-part="grouping"]') as HTMLSelectElement).value).toBe("none");
    view.choose("assignee");
    expect(view.all("[data-lane] > h3").map((h) => h.textContent)).toEqual(["Анна", "Яков", "Не назначен"]);
    expect(view.all("[data-lane]").map((lane) => lane.querySelector<HTMLElement>("[data-task-id]")!.dataset["taskId"])).toEqual(["a", "y", "n"]);
  });
  it("the common board is no copy: the same task id on the project board", async () => {
    const common = await show([LITERAL]);
    const own = await show([LITERAL], { store: filtered({}, "p1") });
    expect(common.ids()).toEqual(["t1"]);
    expect(own.ids()).toEqual(common.ids());
  });
});

const many = (count: number, over: (i: number) => Partial<BoardTask> = () => ({})) =>
  Array.from({ length: count }, (_, i) => task(`t${String(i).padStart(4, "0")}`, over(i)));

describe("(6) a large board: fifty cards a column", () => {
  const line = (view: { text(): string }) => view.text().match(/Показано [\d ]+ из [\d ]+/g) ?? [];

  it("3000 cards: 50 and the line; «Ещё» adds 50; a new snapshot keeps them; a search starts at 50 again", async () => {
    const tasks = many(3000, (i) => (i < 60 ? { title: `нужная ${i}` } : {}));
    const view = await show(tasks);
    expect(view.cards()).toHaveLength(50);
    expect(view.ids()[0]).toBe("t0000");
    expect(view.ids().at(-1)).toBe("t0049");
    // Число пишет форматирование каталога (src/ui/i18n/format.ts): разряды разделены неразрывным пробелом.
    expect(line(view)).toEqual(["Показано 50 из 3 000"]);
    view.click(view.button("Ещё")!);
    expect(view.cards()).toHaveLength(100);
    expect(line(view)).toEqual(["Показано 100 из 3 000"]);
    await view.reload(tasks.map((t) => ({ ...t })));
    expect(view.cards()).toHaveLength(100);
    view.type("нужная");
    expect(view.cards()).toHaveLength(50);
    expect(line(view)).toEqual(["Показано 50 из 60"]);
  });
  it("50 cards: neither the line nor the button; 51: «Показано 50 из 51»", async () => {
    const fifty = await show(many(50));
    expect(fifty.cards()).toHaveLength(50);
    expect(line(fifty)).toEqual([]);
    expect(fifty.button("Ещё")).toBeUndefined();
    const more = await show(many(51));
    expect(more.cards()).toHaveLength(50);
    expect(line(more)).toEqual(["Показано 50 из 51"]);
  });
  it("in lanes a lane column shows the first 50 of 312; «Ещё» — 100", async () => {
    const view = await show(many(312));
    view.choose("project");
    expect(view.cards()).toHaveLength(50);
    expect(line(view)).toEqual(["Показано 50 из 312"]);
    view.click(view.button("Ещё")!);
    expect(view.cards()).toHaveLength(100);
    expect(line(view)).toEqual(["Показано 100 из 312"]);
  });
  it.each([
    ["a filter", (view: Awaited<ReturnType<typeof show>>) => { act(() => { view.store.setFilter("phase", ["work"]); }); act(() => { view.store.setFilter("phase", []); }); }],
    ["the project", (view: Awaited<ReturnType<typeof show>>) => { act(() => { view.store.selectProject("p1"); }); act(() => { view.store.selectProject(null); }); }],
    ["the grouping", (view: Awaited<ReturnType<typeof show>>) => { view.choose("campaign"); view.choose("none"); }],
    ["the search", (view: Awaited<ReturnType<typeof show>>) => { view.type("t"); view.type(""); }],
  ] as const)("%s changed and changed back: 50 again", async (_name, change) => {
    const view = await show(many(120));
    view.click(view.button("Ещё")!);
    expect(view.cards()).toHaveLength(100);
    change(view);
    expect(view.cards()).toHaveLength(50);
  });
  it("the focused card stays shown: from position 10 to position 120 the column shows 150", async () => {
    const view = await show(many(200));
    act(() => view.card("t0009").focus());
    // 119 карточек выше неё: её позиция в колонке — 120.
    const moved = many(200, (i) => ({ priority: i === 9 ? 0 : i <= 119 ? 1 : -1 }));
    await view.reload(moved);
    expect(view.cards()).toHaveLength(150);
    expect(view.ids()[119]).toBe("t0009");
    expect(view.focused()).toBe("t0009");
    expect(line(view)).toEqual(["Показано 150 из 200"]);
    act(() => view.one('input[type="search"]').focus());
    await settle();
    await view.reload(many(200));
    expect(view.cards()).toHaveLength(150);
  });
  it("a focus taken away does not grow the column", async () => {
    const view = await show(many(200));
    act(() => view.card("t0009").focus());
    act(() => view.one('input[type="search"]').focus());
    await settle();
    await view.reload(many(200, (i) => ({ priority: i === 9 ? -1 : 0 })));
    expect(view.cards()).toHaveLength(50);
  });
  it("a title of 300 characters and the reason are whole, without «…»", async () => {
    const title = "Ж".repeat(300);
    const view = await show([task("t1", { title, availability: "blocked", blockReason: "unknown_attempt_state" })]);
    const card = view.card("t1");
    expect(card.textContent).toContain(title);
    expect(card.textContent).toContain("Состояние прежней попытки неизвестно");
    expect(card.textContent).not.toContain("…");
    expect(view.one("style").textContent).not.toMatch(/ellipsis|line-clamp|nowrap|overflow:\s*hidden|[^-]height:\s*\d/);
  });
});

describe("(7) keyboard", () => {
  const TASKS = [task("w1", { priority: 2, attempt: attempt() }), task("w2", { priority: 1, attempt: attempt() }), task("r1", { phase: "ready" }), task("r2", { phase: "ready", priority: -1 })];
  const start = async (tasks = TASKS) => {
    const view = await show(tasks);
    act(() => view.card("w1").focus());
    return view;
  };

  it("↓ and ↑ walk the column, → and ← go to the first card of the neighbouring column", async () => {
    const view = await start();
    view.press("ArrowDown");
    expect(view.focused()).toBe("w2");
    view.press("ArrowDown");
    expect(view.focused()).toBe("w2");
    view.press("ArrowRight");
    expect(view.focused()).toBe("r1");
    view.press("ArrowLeft");
    expect(view.focused()).toBe("w1");
    view.press("ArrowUp");
    expect(view.focused()).toBe("w1");
  });
  it("Enter calls onOpenTask once with the card's id; so does a click", async () => {
    const view = await start();
    view.press("Enter");
    expect(view.opened).toEqual(["w1"]);
    view.click(view.card("r1"));
    expect(view.opened).toEqual(["w1", "r1"]);
  });
  it("one card is in the Tab order, the focused one", async () => {
    const view = await start();
    const tabbable = () => view.cards().filter((card) => card.tabIndex === 0).map((card) => card.dataset["taskId"]);
    expect(tabbable()).toEqual(["w1"]);
    view.press("ArrowDown");
    expect(tabbable()).toEqual(["w2"]);
  });
  it("after a new snapshot the focus stays on the card with the same id", async () => {
    const view = await start();
    view.press("ArrowDown");
    view.fake.data = { ...view.fake.data, tasks: TASKS.map((t) => ({ ...t })) };
    act(() => view.store.setRevision(2, false));
    await settle();
    expect(view.fake.loads).toBe(2);
    expect(view.focused()).toBe("w2");
  });
  it("the card moved to another column keeps the focus", async () => {
    const view = await start();
    view.fake.data = { ...view.fake.data, tasks: TASKS.map((t) => (t.taskId === "w1" ? { ...t, phase: "review" as const } : t)) };
    act(() => view.store.setRevision(2, false));
    await settle();
    expect(view.ids("waiting")).toContain("w1");
    expect(view.focused()).toBe("w1");
  });
  it("a focus the user took away is not pulled back by a new snapshot", async () => {
    const view = await start();
    const search = view.one('input[type="search"]');
    act(() => search.focus());
    act(() => view.store.setRevision(2, false));
    await settle();
    expect(document.activeElement).toBe(search);
  });
  it("↓ from the fiftieth card of a column of 51 goes to «Ещё»; of a column of 50 it stays", async () => {
    const more = await show(many(51));
    act(() => more.card("t0049").focus());
    more.press("ArrowDown");
    expect(document.activeElement).toBe(more.button("Ещё"));
    const fifty = await show(many(50));
    act(() => fifty.card("t0049").focus());
    fifty.press("ArrowDown");
    expect(fifty.focused()).toBe("t0049");
  });
  it.each([[51, "the button goes away"], [120, "the button stays below"]])("«Ещё» in a column of %s puts the focus on the first new card (%s)", async (count) => {
    const view = await show(many(count));
    const button = view.button("Ещё")!;
    act(() => button.focus());
    view.click(button);
    expect(view.focused()).toBe("t0050");
    expect(view.button("Ещё") === undefined).toBe(count === 51);
  });
  it("a filter change with a focused card past the first page still returns to 50", async () => {
    const view = await show(many(120));
    view.click(view.button("Ещё")!);
    act(() => view.card("t0060").focus());
    act(() => { view.store.setFilter("phase", ["work"]); });
    expect(view.cards()).toHaveLength(50);
  });
});

describe("keyboard in lanes: everything without a mouse", () => {
  const inProject = (taskId: string, id: string, over: Partial<BoardTask> = {}) => task(taskId, { project: { id, name: id }, ...over });
  const TASKS = [inProject("a1", "A"), inProject("a2", "A"), inProject("b1", "B"), inProject("b2", "B"), inProject("b3", "B", { phase: "ready" })];

  it("each lane has its own Tab card, and the arrows reach every card of the lane", async () => {
    const view = await show(TASKS);
    view.choose("project");
    expect(view.tabbable()).toEqual(["a1", "b1"]);
    act(() => view.card("b1").focus());
    view.press("ArrowDown");
    expect(view.focused()).toBe("b2");
    view.press("ArrowRight");
    expect(view.focused()).toBe("b3");
    expect(view.tabbable()).toEqual(["a1", "b3"]);
    view.press("Enter");
    expect(view.opened).toEqual(["b3"]);
  });
  it("«Ещё» of one lane leaves the other at 50", async () => {
    const view = await show(many(120, (i) => ({ project: i < 60 ? { id: "A", name: "A" } : { id: "B", name: "B" } })));
    view.choose("project");
    view.click(view.button("Ещё")!);
    expect(view.all("[data-lane]").map((lane) => lane.querySelectorAll("[data-task-id]").length)).toEqual([60, 50]);
  });
});

describe("a grouped board is walked with the keys alone (QA T1335)", () => {
  const who = (id: string, name: string) => ({ assignee: { profileId: id, name } });
  /** Ten cards, four lanes, several columns. */
  const TEN = [
    task("a1", who("p1", "Анна")), task("a2", who("p1", "Анна")), task("a3", { ...who("p1", "Анна"), phase: "review" }),
    task("b1", who("p2", "Борис")), task("b2", { ...who("p2", "Борис"), phase: "inbox" }),
    task("v1", who("p3", "Вера")), task("v2", { ...who("p3", "Вера"), phase: "accepted" }),
    task("n1"), task("n2"), task("n3", { phase: "analysis" }),
  ];

  /** From one Tab card: to the leftmost column, then down every column, left to right. */
  function walk(view: Awaited<ReturnType<typeof show>>, seen: Set<string>) {
    const press = (key: string) => {
      const before = view.focused()!;
      view.press(key);
      return view.focused() !== before;
    };
    while (press("ArrowLeft"));
    do {
      while (press("ArrowUp"));
      do seen.add(view.focused()!); while (press("ArrowDown"));
    } while (press("ArrowRight"));
  }

  it("Tab cards of the lanes and the arrows reach all 10 cards", async () => {
    const view = await show(TEN);
    view.choose("assignee");
    const entries = view.tabbable() as string[];
    expect(entries).toHaveLength(4);
    const seen = new Set<string>();
    for (const entry of entries) {
      act(() => view.card(entry).focus());
      walk(view, seen);
    }
    expect(seen.size).toBe(10);
  });
  it("the grouping is a native list in the Tab order with a label", async () => {
    const view = await show(TEN);
    const select = view.one('select[data-part="grouping"]') as HTMLSelectElement;
    expect(select.closest("label")!.textContent).toContain("Группировать");
    expect(select.disabled).toBe(false);
    expect(select.tabIndex).toBe(0);
    expect(Array.from(select.options, (option) => option.textContent)).toEqual(["нет", "по проектам", "по кампаниям", "по исполнителям"]);
  });
});

describe("a value the board does not know stays on its card (QA T1335)", () => {
  const odd = (over: Record<string, unknown>) => task("x1", over as Partial<BoardTask>);
  const fine = task("ok1");

  it.each([
    ["attempt state", { attempt: attempt({ executionState: "teleporting" as never }) }, ["Состояние неизвестно", "Исход неизвестен"]],
    ["availability", { availability: "asleep" }, ["Состояние неизвестно"]],
    ["block reason", { availability: "blocked", blockReason: "solar_flare" }, ["Состояние неизвестно", "Неизвестно"]],
    ["phase", { phase: "limbo" }, ["Состояние неизвестно"]],
    ["profile", { assignee: { profileId: "ghost", name: undefined } }, ["Неизвестно"]],
    ["node link", { attempt: attempt({ nodeId: "n7" }) }, ["Связь с узлом неизвестна"]],
    ["event time", { lastEvent: { action: "task.assign", at: new Date("nonsense") } }, ["Нет сведений"]],
  ])("unknown %s", async (_name, over, texts) => {
    const view = await show([odd(over), fine], { nodes: [node("n2"), node("n7", { linkState: "sideways" as never })] });
    expect(view.ids().sort()).toEqual(["ok1", "x1"]);
    const card = view.card("x1").textContent!;
    for (const text of texts) expect(card).toContain(text);
    for (const machine of ["teleporting", "asleep", "solar_flare", "limbo", "sideways", "NaN", "undefined"]) expect(view.text()).not.toContain(machine);
  });
  it("an unknown phase needs attention", async () => {
    const view = await show([odd({ phase: "limbo" }), fine]);
    expect(view.ids("waiting")).toContain("x1");
    expect(view.card("x1").getAttribute("aria-label")).toContain("Этап неизвестен");
    expect((await show([fine])).columns()).toHaveLength(4);
  });
  it("an unknown profile does not break its lane or the filter", async () => {
    const view = await show([odd({ assignee: { profileId: "ghost", name: undefined } }), task("ok1", { assignee: { profileId: "a1", name: "Анна" } })]);
    expect(view.one('input[data-filter="agent"][value="ghost"]').closest("label")!.textContent).toBe("Неизвестно");
    view.choose("assignee");
    expect(view.all("[data-lane] > h3").map((h) => h.textContent)).toEqual(["Неизвестно", "Анна"]);
  });
});

describe("sideways only the columns move on a narrow panel (T1537)", () => {
  it("the search and the filters stand outside the area that scrolls; the columns and what is said are inside", async () => {
    const view = await show([LITERAL]);
    const scroll = view.one('[data-part="board-scroll"]');
    expect(scroll.querySelectorAll("[data-column]")).toHaveLength(4);
    expect(scroll.querySelector('[data-part="reports"]')).not.toBeNull();
    expect(view.one('input[type="search"]').closest('[data-part="board-scroll"]')).toBeNull();
    expect(view.one('[data-part="filters"]').closest('[data-part="board-scroll"]')).toBeNull();
  });
  it("the area scrolls sideways by itself only there: a wide panel keeps the sticky headings of the columns", async () => {
    const view = await show([LITERAL]);
    const css = view.one("style").textContent!;
    expect(css).toContain('[data-narrow="true"] [data-part="board-scroll"] { overflow-x: auto; }');
    expect(css).toContain('[data-narrow="true"] [data-part="board-scroll"] [data-part="reports"] { left: 0; }');
    expect(css).toContain("@container imperium-board (max-width: 983px)");
    expect(css.match(/\[data-part="board-scroll"\][^{]*\{[^}]*overflow/g)).toHaveLength(2);
  });
});

describe("an empty result offers a way back (screens.md §3.4)", () => {
  it("of a search: «Сбросить фильтры» clears it and puts the focus in the field", async () => {
    const view = await show([LITERAL], { store: filtered({ zzz: ["x"] }, "p1") });
    view.type("ничего такого");
    view.click(view.button("Сбросить фильтры")!);
    expect(view.store.get().search).toBe("");
    expect(view.ids()).toEqual(["t1"]);
    expect(view.store.get().view).toMatchObject({ projectId: "p1", filters: { zzz: ["x"] } });
    expect(document.activeElement).toBe(view.one('input[type="search"]'));
    expect(view.button("Сбросить фильтры")).toBeUndefined();
  });
  it("of filters: it clears them", async () => {
    const view = await show([LITERAL], { store: filtered({ blocked: ["no"] }) });
    view.click(view.button("Сбросить фильтры")!);
    expect(view.store.get().view.filters).toEqual({});
    expect(view.ids()).toEqual(["t1"]);
  });
  it("an empty project offers none", async () => {
    const view = await show([LITERAL], { store: filtered({}, "p9") });
    expect(view.button("Сбросить фильтры")).toBeUndefined();
  });
});

describe("a focused card that a snapshot takes away (QA T1335)", () => {
  it("the focus goes to the Tab card, not to the page", async () => {
    const view = await show([task("w1", { priority: 1 }), task("w2")]);
    act(() => view.card("w1").focus());
    await view.reload([task("w2")]);
    expect(view.focused()).toBe("w2");
  });
  it("with no card left — to the search field", async () => {
    const view = await show([task("w1")]);
    act(() => view.card("w1").focus());
    await view.reload([]);
    expect(document.activeElement).toBe(view.one('input[type="search"]'));
  });
});

describe("the focused card is brought into view", () => {
  const revealed: [string | undefined, unknown][] = [];
  const NEAREST = { block: "nearest", inline: "nearest" };
  beforeEach(() => {
    revealed.length = 0;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, options?: unknown) { revealed.push([this.dataset["taskId"], options]); };
  });
  afterEach(() => { delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView; });
  const TASKS = [task("w1", { priority: 1, attempt: attempt() }), task("w2", { attempt: attempt() }), task("r1", { phase: "ready" })];

  it("after an arrow and after Tab, not after a click", async () => {
    const view = await show(TASKS);
    view.tabbedTo(view.card("w1"));
    view.press("ArrowDown");
    view.press("ArrowRight");
    expect(revealed).toEqual([["w1", NEAREST], ["w2", NEAREST], ["r1", NEAREST]]);
    view.click(view.card("w1"));
    expect(revealed).toHaveLength(3);
  });
  it("below the sticky heading of the column", async () => {
    const view = await show(TASKS);
    expect(view.one("style").textContent).toMatch(/article \{[^}]*scroll-margin-top: \d+px/);
  });
  it("a card restored after a redraw gets the focus back without scrolling", async () => {
    const view = await show(TASKS);
    act(() => view.card("w1").focus());
    const asked: (FocusOptions | undefined)[] = [];
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions) { asked.push(options); focus.call(this, options); };
    try {
      await view.reload(TASKS.map((t) => (t.taskId === "w1" ? { ...t, phase: "review" as const } : t)));
    } finally {
      HTMLElement.prototype.focus = focus;
    }
    expect(view.focused()).toBe("w1");
    expect(asked).toEqual([{ preventScroll: true }]);
    expect(revealed).toEqual([]);
  });
});

describe("keys and columns around the arrows", () => {
  it("← goes to the nearest column on the left, not to the first one", async () => {
    const view = await show([task("i1", { phase: "review" }), task("a1", { attempt: attempt() }), task("w1", { phase: "ready" })]);
    act(() => view.card("w1").focus());
    view.press("ArrowLeft");
    expect(view.focused()).toBe("a1");
  });
  it.each(["altKey", "ctrlKey", "metaKey"] as const)("with %s the keys are not the board's", async (modifier) => {
    const view = await show([task("w1", { priority: 1 }), task("w2")]);
    act(() => view.card("w1").focus());
    view.press("ArrowDown", { [modifier]: true });
    view.press("Enter", { [modifier]: true });
    expect(view.focused()).toBe("w1");
    expect(view.opened).toEqual([]);
  });
  it("a focused card that lands exactly on the 51st place grows the column", async () => {
    const view = await show(many(200));
    act(() => view.card("t0009").focus());
    // 50 карточек выше неё: она пятьдесят первая.
    await view.reload(many(200, (i) => ({ priority: i === 9 ? 0 : i <= 50 ? 1 : -1 })));
    expect(view.ids()[50]).toBe("t0009");
    expect(view.cards()).toHaveLength(100);
    expect(view.focused()).toBe("t0009");
  });
});

describe("loading keeps the shape of the board", () => {
  it("column skeletons, search and filters are there before the first answer", async () => {
    const fake = fakePort([LITERAL]);
    let answer: (data: BoardSnapshot) => void = () => undefined;
    const port: BoardPort = { load: () => new Promise((resolve) => { answer = resolve; }) };
    const store = createUiStore();
    const view = mount(board({ ...fake, port }, store));
    expect(view.one('[role="status"]').textContent).toBe("Загрузка…");
    expect(view.columns()).toEqual(["Ждут вас", "В работе", "Новые", "Приняты"]);
    expect(view.all('[data-part="skeleton"]').length).toBeGreaterThanOrEqual(6);
    expect(view.text()).not.toContain("Задач пока нет");
    const search = view.one('input[type="search"]');
    view.click(view.one('input[data-filter="blocked"][value="yes"]'));
    expect(store.get().view.filters).toEqual({ blocked: ["yes"] });
    await act(async () => { answer(fake.data); });
    expect(view.one('input[type="search"]')).toBe(search);
    expect(view.all('[data-part="skeleton"]')).toEqual([]);
    expect(view.ids()).toEqual(["t1"]);
  });
});

describe("removing a chip keeps the focus", () => {
  const start = async () => {
    const view = await show([LITERAL], { store: filtered({ server: ["n2", "n1"], blocked: ["yes"] }) });
    const chips = () => view.all('button[data-part="chip"]');
    return { ...view, chips };
  };
  it("on the chip that takes its place, else on the search field", async () => {
    const view = await start();
    view.click(view.chips()[0]!);
    expect(document.activeElement).toBe(view.chips()[0]);
    expect(document.activeElement!.textContent).toBe("Сервер: n1");
    view.click(view.chips()[1]!);
    expect(document.activeElement).toBe(view.one('input[type="search"]'));
  });
  it("after «Сбросить всё» — on the search field", async () => {
    const view = await start();
    view.click(view.button("Сбросить всё")!);
    expect(document.activeElement).toBe(view.one('input[type="search"]'));
  });
});

describe("(8) the literal card", () => {
  it("shows every field of the card", async () => {
    const view = await show([LITERAL], { nodes: [DOWN] });
    expect(view.ids("waiting")).toEqual(["t1"]);
    const card = view.card("t1");
    const shown = card.textContent!;
    for (const code of ["t1", "n2", "h7"]) expect(shown).not.toContain(code);
    for (const piece of ["Изменение ТЗ: добавить платформу", "web", "Запуск", "Механикус", "Заблокировано", "Не завершена зависимость",
      "Ошибка инфраструктуры", "Попытка 2", "Нет подтверждения", "Назначен исполнитель", "11:00"]) expect(shown).toContain(piece);
    expect(card.querySelector('[data-part="label"]')!.getAttribute("title")).toBe("Сборка");
    expect(view.text()).not.toContain("актуально");
    expect(card.getAttribute("aria-label")).toBe("web, Изменение ТЗ: добавить платформу, этап Работа, исполнитель Механикус, блокировка Не завершена зависимость");
  });
});

describe("исход не пришёл (D1136)", () => {
  it("на карточке названной задачи — слова и что делать; у прочих их нет", async () => {
    const fake = fakePort([task("t1"), task("t2")]);
    let late: ReadonlySet<string> = new Set();
    const heard: (() => void)[] = [];
    const port: BoardPort = { ...fake.port, late: { get: () => late, subscribe: (fn) => (heard.push(fn), () => undefined) } };
    const view = mount(<Board store={createUiStore()} port={port} onOpenTask={() => {}} />);
    await settle();
    const words = "Исход не пришёл за 2 минуты: нажмите «Обновить» или откройте «Настройки»";
    expect(view.text()).not.toContain(words);
    act(() => {
      late = new Set(["t2"]);
      for (const fn of heard) fn();
    });
    const card = (id: string) => view.one(`article[data-task-id="${id}"]`)!.textContent;
    expect([card("t1")!.includes(words), card("t2")!.includes(words)]).toEqual([false, true]);
  });
});

describe("тред создан, действия ещё нет (D1147)", () => {
  const words = "Тред создан, ждём первого действия исполнителя";
  const waiting = () => attempt({ executionState: "dispatching", inFlight: true, awaitingAction: true });

  it("вместо «Отправляется» — слова об ожидании; отправка без треда остаётся «Отправляется»", async () => {
    const view = await show([task("t1", { attempt: waiting() }), task("t2", { attempt: attempt({ executionState: "dispatching", inFlight: true }) })]);
    const said = (id: string) => view.card(id).querySelector('[data-part="execution"]')!.textContent;
    expect([said("t1"), said("t2")]).toEqual([words, "Отправляется"]);
  });

  it("T1574: тред уже создан, окно по-прежнему слушает события после срока", async () => {
    const fake = fakePort([task("t1", { attempt: waiting() })]);
    const late: ReadonlySet<string> = new Set(["t1"]);
    const port: BoardPort = { ...fake.port, late: { get: () => late, subscribe: () => () => undefined } };
    const view = mount(<Board store={createUiStore()} port={port} onOpenTask={() => {}} />);
    await settle();
    const card = view.one('article[data-task-id="t1"]').textContent!;
    expect(card).toContain(words);
    expect(card).not.toContain("Окно больше не перечитывает само");
    expect(card).not.toContain("Исход не пришёл");
  });
});

describe("state on a card", () => {
  // The thirteen values of data-schema.md §0b and their labels, copied from src/ui/i18n/ru/status.ts:21-33.
  it.each([
    ["none", "Попыток нет"], ["queued", "В очереди"], ["dispatching", "Отправляется"], ["running", "В работе"], ["awaiting_input", "Ожидает ответа"],
    ["stop_requested", "Остановка запрошена"], ["stopped", "Остановлена"], ["unknown", "Исход неизвестен"], ["finished", "Завершена"],
    ["failed_agent", "Ошибка агента"], ["failed_infra", "Ошибка инфраструктуры"], ["lost", "Связь потеряна"], ["superseded", "Заменена"],
  ] as const)("the attempt state %s is «%s»", async (executionState, label) => {
    const view = await show([task("t1", { attempt: attempt({ executionState }) })]);
    expect(view.card("t1").querySelector('[data-part="execution"]')!.textContent).toBe(label);
  });

  it("a launch the owner withdrew is not told as an infrastructure failure (T1528-r2)", async () => {
    const view = await show([task("t1", { attempt: attempt({ executionState: "failed_infra", withdrawn: true }) })]);
    expect(view.card("t1").querySelector('[data-part="execution"]')!.textContent).toBe("Пуск снят до отправки");
  });

  it.each([
    [true, "Исполнитель работает не на назначенной модели"],
    [undefined, "Модель недоступна на узле"],
  ])("a foreign model (%s) is not told as an unavailable one (T1528-r2)", async (modelMismatch, words) => {
    const view = await show([task("t1", {
      availability: "blocked", blockReason: "model_unavailable", attempt: attempt({ executionState: "running", ...(modelMismatch === undefined ? {} : { modelMismatch }) }),
    })]);
    expect(view.card("t1").querySelector('[data-part="block"]')!.textContent).toBe(words);
  });

  it("«stopped» without the host's confirmation is not told as stopped (D1121)", async () => {
    const view = await show([task("t1", { attempt: attempt({ executionState: "stopped", stopUnproven: true }) })]);
    const text = view.host.querySelector('[data-task-id="t1"] [data-part="execution"]')!.textContent;
    expect(text).toBe("Остановка не подтверждена BB: тред может ещё работать");
  });
});

describe("negative cases", () => {
  const shown = async (over: Partial<BoardTask>, nodes?: readonly ServerNode[]) => {
    const view = await show([task("t1", over)], nodes === undefined ? {} : { nodes });
    return view.card("t1").textContent!.replace(/\u00a0/g, " ");
  };
  it("no attempt: «Попыток нет», no number and no node", async () => {
    const card = await shown({});
    expect(card).toContain("Попыток нет");
    expect(card).not.toContain("Попытка");
    expect(card).not.toContain("n2");
  });
  it("no assignee: «Не назначен»", async () => expect(await shown({})).toContain("Не назначен"));
  it("no host: no technical address", async () => expect(await shown({ attempt: attempt({ hostId: null }) })).not.toContain("n2"));
  it.each([["no event", null], ["an unknown action", { action: "x.y", at: new Date(NOW) }]] as const)("%s: «Нет сведений», no machine name", async (_name, lastEvent) => {
    const card = await shown({ lastEvent });
    expect(card).toContain("Нет сведений");
    expect(card).not.toContain("x.y");
  });
  it("an action named like an object property is unknown too", async () => {
    expect(await shown({ lastEvent: { action: "toString", at: new Date(NOW) } })).toContain("Нет сведений");
  });
  it("a node that is down with a confirmation shows the link and the time", async () => {
    const card = await shown({ attempt: attempt() }, [node("n2", { linkState: "down", confirmedAt: new Date("2026-12-23T08:30:00Z") })]);
    expect(card).toContain("Нет связи с узлом");
    expect(card).toContain("23.12.2026, 09:30");
    expect(card).not.toContain("актуально");
  });
  it.each([["up", "Узел на связи"], ["degraded", "Связь с узлом нестабильна"], ["unknown", "Связь с узлом неизвестна"]] as const)("link %s: «%s»", async (linkState, label) => {
    expect(await shown({ attempt: attempt() }, [node("n2", { linkState })])).toContain(label);
  });
  it("the node of the attempt is not among the nodes: unknown", async () => {
    expect(await shown({ attempt: attempt({ nodeId: "n9" }) })).toContain("Связь с узлом неизвестна");
  });
  it("times are shown in the zone of the store", async () => {
    const store = createUiStore();
    store.setTimeZone("Asia/Tokyo");
    const view = await show([LITERAL], { store });
    expect(view.card("t1").textContent).toContain("19:00");
  });
});

describe("states of the board", () => {
  it("without a port nothing is claimed", () => {
    const view = mount(board(undefined, createUiStore()));
    expect(view.one('[data-part="note"]').textContent).toBe("Данные ещё не подключены в этой версии.");
    expect(view.all("[data-column]")).toEqual([]);
  });
  it("loading, then an empty board", async () => {
    const fake = fakePort([]);
    const view = mount(board(fake, createUiStore()));
    expect(view.one('[role="status"]').textContent).toBe("Загрузка…");
    await settle();
    expect(view.text()).toContain("Задач пока нет");
  });
  it("a failed first load: the reason and «Повторить»", async () => {
    const fake = fakePort([LITERAL]);
    fake.fails = true;
    const view = mount(board(fake, createUiStore()));
    await settle();
    expect(view.one('[role="alert"]').textContent).toContain("ECONNRESET");
    expect(view.cards()).toEqual([]);
    fake.fails = false;
    view.click(view.button("Повторить")!);
    await settle();
    expect(view.ids()).toEqual(["t1"]);
  });
  it("an answer that comes after a later one is dropped", async () => {
    const answers: ((data: BoardSnapshot) => void)[] = [];
    const port: BoardPort = { load: () => new Promise((resolve) => { answers.push(resolve); }) };
    const store = createUiStore();
    const view = mount(<Board store={store} port={port} onOpenTask={() => undefined} now={() => NOW} />);
    act(() => store.setRevision(2, false));
    await act(async () => { answers[1]!({ nodes: [], tasks: [task("new")] }); });
    await act(async () => { answers[0]!({ nodes: [], tasks: [task("old")] }); });
    expect(view.ids()).toEqual(["new"]);
  });
  it("a failed refresh keeps the cards; a reconnection reloads", async () => {
    const view = await show([LITERAL]);
    view.fake.fails = true;
    act(() => view.store.setRevision(2, false));
    await settle();
    expect(view.ids()).toEqual(["t1"]);
    expect(view.one('[role="status"]').textContent).toContain("ECONNRESET");
    view.fake.fails = false;
    act(() => view.store.setRevision(2, true));
    await settle();
    expect(view.fake.loads).toBe(3);
    expect(view.all('[role="status"]')).toEqual([]);
  });
});

describe("(9) strings come from the catalogue", () => {
  const dir = join(import.meta.dirname, "../../src/ui/board");
  const sources = () => readdirSync(dir).filter((name) => !name.includes(".test.")).map((name) =>
    readFileSync(join(dir, name), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ""));
  it("no Cyrillic literal but the «ё» folding of the search", () => {
    expect(sources()).toHaveLength(25);
    expect(sources().join("\n").match(/[А-Яа-яЁё]+/g)).toEqual(["ё", "е"]);
  });
  it("no scroll area of its own and no host", () => {
    expect(sources().filter((code) => /overflow(-y)?:\s*(auto|scroll)|@get-bb|position:\s*fixed/.test(code))).toEqual([]);
  });
});
