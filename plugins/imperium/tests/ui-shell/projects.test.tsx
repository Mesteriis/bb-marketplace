// @vitest-environment jsdom
// P4-03: список проектов и диалог привязки (screens.md §2; проверки 1–6, 8, 9, 11, 13, 14 карточки; D363). Порт — двойник.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createTranslator } from "../../src/ui/i18n/translator.ts";
import { ru } from "../../src/ui/i18n/ru.ts";
import { UI_PROJECTS_RU } from "../../src/ui/i18n/ru/ui-projects.ts";
import type { BbProjectCandidate, BindInput, BindingRow, ProjectsAnswer, ProjectsPort, ProjectsSnapshot, ProjectWork, ServerNode } from "../../src/ui/ports.ts";
import { ProjectsPane } from "../../src/ui/projects/projects-pane.tsx";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";
import { NotSent } from "../../src/ui/not-sent.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const T0 = Date.parse("2026-01-15T03:03:00Z");
const node = (nodeId: string, over: Partial<ServerNode> = {}): ServerNode =>
  ({ nodeId, name: nodeId, local: false, admission: "admitted", linkState: "up", confirmedAt: null, ...over });
const LOCAL = node("n1", { local: true, name: null });
const binding = (bindingId: string, nodeId: string, over: Partial<BindingRow> = {}): BindingRow =>
  ({ bindingId, rev: 1, nodeId, bbProjectId: `bb-${bindingId}`, state: "active", refState: "ok", repository: null, ...over });
const project = (projectId: string, name: string, rev: number, ...bindings: BindingRow[]) => ({ projectId, name, rev, bindings });
const SNAPSHOT: ProjectsSnapshot = {
  nodes: [LOCAL, node("n2", { name: "сервер-2" })],
  projects: [project("p1", "web", 3, binding("b1", "n1", { rev: 5 })), project("p2", "web", 7, binding("b2", "n2", { rev: 2 }))],
};
const one = (over: Partial<BindingRow> = {}, local: ServerNode = LOCAL): ProjectsSnapshot => ({ nodes: [local], projects: [project("p1", "web", 3, binding("b1", "n1", over))] });
const FREE: BbProjectCandidate = { nodeId: "n1", bbProjectId: "bb-new", name: "web-clone" };
const DETACHED: BbProjectCandidate = { nodeId: "n1", bbProjectId: "bb-old", name: "old", previous: { bindingId: "b9", projectId: "p2", rev: 4 } };
const refusal = (code: string): ProjectsAnswer => ({ ok: false, error: { i18n_key: `error.${code}`, params: {} } });
const never = <T,>() => new Promise<T>(() => undefined);

/** A port double: the snapshot and the candidates are values, the calls are recorded. */
function fakePort(initial: ProjectsSnapshot = SNAPSHOT) {
  const fake = {
    data: initial,
    offered: [FREE] as readonly BbProjectCandidate[],
    listFails: false,
    lists: 0,
    asked: 0,
    bound: [] as BindInput[],
    unbound: [] as [string, number][],
    answer: (): Promise<ProjectsAnswer> => Promise.resolve({ ok: true }),
    loadCandidates: null as (() => Promise<readonly BbProjectCandidate[]>) | null,
  };
  const port = {
    list: async () => {
      fake.lists += 1;
      if (fake.listFails) throw new Error("ECONNRESET");
      return fake.data;
    },
    candidates: () => {
      fake.asked += 1;
      return fake.loadCandidates === null ? Promise.resolve(fake.offered) : fake.loadCandidates();
    },
    bind: (input: BindInput) => {
      fake.bound.push(input);
      return fake.answer();
    },
    unbind: (bindingId: string, expectedRev: number) => {
      fake.unbound.push([bindingId, expectedRev]);
      return fake.answer();
    },
  } satisfies ProjectsPort;
  return Object.assign(fake, { port });
}
type Fake = ReturnType<typeof fakePort>;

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
  const find = (name: string) => all("button").find((b) => b.textContent === name) as HTMLButtonElement | undefined;
  const view = {
    host,
    all,
    find,
    text: () => host.textContent ?? "",
    rows: () => all('[role="row"]'),
    labels: () => all('[role="row"]').map((el) => el.querySelector('[data-part="label"]')!.textContent),
    focused: () => document.activeElement as HTMLElement,
    click: async (target: HTMLElement | string) => {
      const element = typeof target === "string" ? find(target)! : target;
      act(() => {
        element.focus();
        element.click();
      });
      await settle();
    },
    key: (key: string, over: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...over });
      act(() => { (document.activeElement ?? document.body).dispatchEvent(event); });
      return event;
    },
    field: (name: string) => host.querySelector<HTMLSelectElement>(`[name="${name}"]`)!,
    choose: async (name: string, value: string) => {
      const element = view.field(name);
      const prototype = element.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      act(() => {
        Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
        element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
      });
      await settle();
    },
    dialog: () => host.querySelector<HTMLElement>('[role="dialog"]'),
    confirm: () => find("Связать")!,
    confirmOff: () => find("Связать")!.getAttribute("aria-disabled") === "true",
  };
  return view;
}

async function pane(fake: Fake = fakePort(), options: { store?: UiStore; now?: () => number } = {}) {
  const store = options.store ?? createUiStore();
  const view = mount(<ProjectsPane port={fake.port} store={store} now={options.now} />);
  await settle();
  return { ...view, fake, store };
}

/** The pane with the dialog opened by its button. */
async function dialog(fake: Fake = fakePort()) {
  const view = await pane(fake);
  await view.click("Связать проект");
  return view;
}

/** A complete choice: an existing project, so that «Связать» is offered. */
async function ready(fake: Fake = fakePort()) {
  const view = await dialog(fake);
  await view.choose("target", "p1");
  return view;
}

describe("(1) два проекта «web» на разных серверах", () => {
  it("показаны раздельно, каждый под своим узлом с подписью сервера", async () => {
    const p = await pane();
    expect(p.labels()).toEqual(["Все проекты", "Локальный узел", "web", "сервер-2", "web"]);
    expect(p.rows().map((el) => el.getAttribute("aria-level"))).toEqual(["1", "1", "2", "1", "2"]);
    expect(p.rows()[2]!.querySelector('[data-part="server"]')!.textContent).toBe("Локальный узел");
    expect(p.rows()[4]!.querySelector('[data-part="server"]')!.textContent).toBe("сервер-2");
  });
  it("(3) два проекта выбираются по отдельности; «Все проекты» — из того же снимка, других вызовов порта нет", async () => {
    const p = await pane();
    await p.click(p.rows()[2]!);
    expect(p.store.get().view.projectId).toBe("p1");
    await p.click(p.rows()[4]!);
    expect(p.store.get().view.projectId).toBe("p2");
    expect(p.rows().map((el) => el.getAttribute("aria-selected"))).toEqual(["false", null, "false", null, "true"]);
    await p.click(p.rows()[0]!);
    expect(p.store.get().view.projectId).toBeNull();
    expect([p.fake.lists, p.fake.asked, p.fake.bound.length, p.fake.unbound.length]).toEqual([1, 0, 0, 0]);
  });
});

describe("клавиатура и фокус в списке (screens.md §2)", () => {
  it("одна остановка Tab по строкам; ↑↓ Home End двигают фокус, Enter выбирает", async () => {
    const p = await pane();
    expect(p.rows().filter((el) => el.tabIndex === 0)).toHaveLength(1);
    act(() => p.rows()[0]!.focus());
    p.key("ArrowDown");
    p.key("ArrowDown");
    expect(p.focused()).toBe(p.rows()[2]);
    p.key("Enter");
    expect(p.store.get().view.projectId).toBe("p1");
    p.key("End");
    expect(p.focused()).toBe(p.rows()[4]);
    p.key("Home");
    expect(p.focused()).toBe(p.rows()[0]);
    p.key("ArrowUp");
    expect(p.focused()).toBe(p.rows()[0]);
  });
  it("← сворачивает узел и ведёт к нему от строки, → раскрывает и ведёт в него", async () => {
    const p = await pane();
    act(() => p.rows()[2]!.focus());
    p.key("ArrowLeft");
    expect(p.focused().querySelector('[data-part="label"]')!.textContent).toBe("Локальный узел");
    p.key("ArrowLeft");
    expect(p.focused().getAttribute("aria-expanded")).toBe("false");
    expect(p.labels()).toEqual(["Все проекты", "Локальный узел", "сервер-2", "web"]);
    p.key("ArrowRight");
    expect(p.labels()).toHaveLength(5);
    p.key("ArrowRight");
    expect(p.focused().querySelector('[data-part="label"]')!.textContent).toBe("web");
  });
  it.each([{ metaKey: true }, { ctrlKey: true }, { altKey: true }])("сочетание с модификатором %o список не перехватывает", async (modifier) => {
    const p = await pane();
    act(() => p.rows()[0]!.focus());
    const event = p.key("ArrowDown", modifier);
    expect([event.defaultPrevented, p.focused()]).toEqual([false, p.rows()[0]]);
  });
  it("кнопки строк лежат в ячейках таблицы-дерева, а не в дереве", async () => {
    const p = await pane(fakePort(one({ refState: "unavailable" })));
    expect(p.all('[role="tree"], [role="treeitem"]')).toEqual([]);
    expect(p.all('[role="treegrid"] button').map((b) => [b.textContent, b.closest('[role="gridcell"]') !== null]))
      .toEqual([["Перепривязать", true], ["Отвязать", true]]);
  });
  it("Tab достаёт только кнопки текущей строки; Enter и щелчок по кнопке строки проект не выбирают", async () => {
    const p = await pane();
    const actions = () => p.all('[role="treegrid"] button').map((b) => b.tabIndex);
    expect(actions()).toEqual([-1, -1]);
    act(() => p.rows()[4]!.focus());
    expect(actions()).toEqual([-1, 0]);
    const button = p.all('[role="treegrid"] button')[1]!;
    act(() => button.focus());
    const event = p.key("Enter");
    expect(event.defaultPrevented).toBe(false);
    await p.click(button);
    expect(p.store.get().view.projectId).toBeNull();
  });
  it("отказ хранилища выбрать проект показывается у списка", async () => {
    const p = await pane(fakePort({ nodes: [LOCAL], projects: [project("p".repeat(201), "web", 1, binding("b1", "n1"))] }));
    await p.click(p.rows()[2]!);
    expect(p.store.get().view.projectId).toBeNull();
    expect(p.all('[role="alert"]').map((e) => e.textContent)).toContain("Не удалось выбрать проект.");
  });
  it("перечитывание убрало строку с фокусом — фокус остаётся в списке", async () => {
    const p = await pane();
    act(() => p.rows()[4]!.focus());
    p.fake.data = one();
    act(() => { p.store.setRevision(1, false); });
    await settle();
    expect(p.focused()).toBe(p.rows()[0]);
  });
  it("после успешного «Повторить» фокус не уходит на body", async () => {
    const fake = fakePort();
    fake.listFails = true;
    const p = await pane(fake);
    fake.listFails = false;
    await p.click("Повторить");
    expect(p.focused()).toBe(p.rows()[0]);
  });
});

describe("узлы и проекты BB", () => {
  it.each([
    ["draining", "выводится из работы"],
    ["revoked", "отозван"],
    ["quarantined", "на карантине"],
    ["pending", "ещё не принят"],
  ] as const)("(4) узел %s помечен «%s», назначения недоступны", async (admission, mark) => {
    const p = await pane(fakePort(one({}, node("n1", { admission }))));
    expect(p.rows()[1]!.textContent).toContain(mark);
    expect(p.rows()[2]!.textContent).toContain("назначения недоступны");
  });
  it("принятый узел не помечен", async () => {
    expect((await pane()).text()).not.toContain("назначения недоступны");
  });
  it("узел недоступен: строки серые с временем в поясе пользователя, проект выбирается", async () => {
    const store = createUiStore();
    store.setTimeZone("Asia/Tokyo");
    const p = await pane(fakePort(one({}, node("n1", { linkState: "down", confirmedAt: new Date(T0) }))), { store, now: () => T0 + 60_000 });
    expect(p.rows()[1]!.textContent).toContain("нет связи");
    expect(p.rows()[1]!.textContent).toContain("Данные устарели от 12:03");
    expect(p.rows()[2]!.getAttribute("data-stale")).toBe("true");
    await p.click(p.rows()[2]!);
    expect(store.get().view.projectId).toBe("p1");
  });
  it.each(["up", "degraded", "unknown"] as const)("связь %s — не «нет связи»: строки не серые, давность не показана", async (linkState) => {
    const p = await pane(fakePort(one({}, node("n1", { linkState, confirmedAt: new Date(T0) }))));
    expect(p.rows()[1]!.textContent).not.toMatch(/Данные устарели|не подтверждены/);
    expect(p.rows()[2]!.getAttribute("data-stale")).toBe("false");
  });
  it("узел недоступен без подтверждения — время не выдаётся", async () => {
    const p = await pane(fakePort(one({}, node("n1", { linkState: "down" }))));
    expect(p.rows()[1]!.textContent).toContain("Данные узла не подтверждены");
  });
  it("(5) проект, удалённый в BB, остаётся строкой «недоступен» с кнопкой «Перепривязать»", async () => {
    const p = await pane(fakePort({ nodes: [LOCAL], projects: [project("p1", "web", 1, binding("b1", "n1", { refState: "unavailable" })), project("p2", "api", 1, binding("b2", "n1", { refState: "replaced" }))] }));
    expect(p.rows()[2]!.textContent).toContain("Проект недоступен в BB");
    expect(p.rows()[3]!.textContent).not.toContain("Проект недоступен");
    expect(p.all("button").filter((b) => b.textContent === "Перепривязать")).toHaveLength(1);
  });
});

describe("(6) «Показать недоступные»", () => {
  const toggle = (p: { all: (s: string) => HTMLElement[] }) => p.all('input[type="checkbox"]')[0] as HTMLInputElement | undefined;
  it("снятая привязка скрыта по умолчанию и видна под переключателем с пометкой, без кнопок", async () => {
    const p = await pane(fakePort({ nodes: [LOCAL], projects: [project("p1", "web", 1, binding("b1", "n1")), project("p2", "api", 1, binding("b2", "n1", { state: "unbound", refState: "unavailable" }))] }));
    expect(p.labels()).toEqual(["Все проекты", "Локальный узел", "web"]);
    expect(toggle(p)!.closest("label")!.textContent).toBe("Показать недоступные");
    await p.click(toggle(p)!);
    expect(p.labels()).toEqual(["Все проекты", "Локальный узел", "web", "api"]);
    expect(p.rows()[3]!.textContent).toContain("отвязан");
    expect(p.rows()[3]!.querySelectorAll("button")).toHaveLength(0);
  });
  it("все привязки сняты: пустой список и переключатель, под ним строки", async () => {
    const p = await pane(fakePort(one({ state: "unbound" })));
    expect(p.text()).toContain("Нет проектов. Свяжите проект BB.");
    await p.click(toggle(p)!);
    expect(p.labels()).toEqual(["Все проекты", "Локальный узел", "web"]);
    expect(p.text()).not.toContain("Нет проектов");
  });
  it("снятых нет — переключателя нет", async () => {
    expect(toggle(await pane())).toBeUndefined();
  });
});

describe("(11) снятие привязки", () => {
  const detach = async (fake: Fake) => {
    const p = await pane(fake);
    act(() => p.rows()[2]!.focus());
    await p.click("Отвязать");
    return p;
  };
  it("спрашивает подтверждение, вызывает unbind с rev привязки; после успеха строка скрыта и видна под «Показать недоступные»", async () => {
    const fake = fakePort(one({ rev: 5 }));
    const p = await detach(fake);
    expect(p.text()).toContain("Отвязать проект «web» от узла?");
    expect(p.focused().textContent).toBe("Подтвердить отвязку");
    expect(fake.unbound).toEqual([]);
    fake.answer = async () => {
      fake.data = one({ rev: 6, state: "unbound" });
      return { ok: true };
    };
    await p.click("Подтвердить отвязку");
    expect(fake.unbound).toEqual([["b1", 5]]);
    expect(p.text()).toContain("Нет проектов");
    expect(document.activeElement).not.toBe(document.body);
    await p.click(p.all('input[type="checkbox"]')[0]!);
    expect(p.rows()[2]!.textContent).toContain("отвязан");
  });
  it.each([["«Оставить»", "click"], ["Escape", "key"]])("отмена через %s ничего не снимает и возвращает фокус на «Отвязать»", async (_name, way) => {
    const p = await detach(fakePort(one()));
    if (way === "click") await p.click("Оставить");
    else p.key("Escape");
    await settle();
    expect(p.fake.unbound).toEqual([]);
    expect(p.text()).not.toContain("Отвязать проект");
    expect(p.focused().textContent).toBe("Отвязать");
  });
  it("отказ показан у строки, список перечитан", async () => {
    const fake = fakePort(one());
    fake.answer = async () => refusal("binding_not_active");
    const p = await pane(fake);
    const t = createTranslator({ ...ru, ...UI_PROJECTS_RU, "error.binding_not_active": "привязка уже снята" }, { strict: true });
    const view = mount(<ProjectsPane port={fake.port} store={p.store} t={t as never} />);
    await settle();
    act(() => view.rows()[2]!.focus());
    await view.click("Отвязать");
    const before = fake.lists;
    await view.click("Подтвердить отвязку");
    expect(view.rows()[2]!.querySelector('[role="alert"]')!.textContent).toBe("Отвязка не выполнена: привязка уже снята.");
    expect(fake.lists).toBe(before + 1);
    expect(document.activeElement).not.toBe(document.body);
  });
  it("сбой транспорта — «Не удалось выполнить отвязку.»; повторное нажатие до ответа не шлёт второй раз", async () => {
    const fake = fakePort(one());
    let fail: () => void = () => undefined;
    fake.answer = () => new Promise<ProjectsAnswer>((_resolve, reject) => { fail = () => reject(new Error("offline")); });
    const p = await detach(fake);
    await p.click("Подтвердить отвязку");
    await p.click("Подтвердить отвязку");
    expect(fake.unbound).toHaveLength(1);
    act(() => fail());
    await settle();
    expect(p.rows()[2]!.querySelector('[role="alert"]')!.textContent).toBe("Не удалось выполнить отвязку.");
  });
});

describe("(11) снятие двух привязок: состояние — по привязке", () => {
  const TWO: ProjectsSnapshot = {
    nodes: [LOCAL],
    projects: [project("p1", "web", 3, binding("b1", "n1", { rev: 5 })), project("p2", "api", 7, binding("b2", "n1", { rev: 2 }))],
  };
  const [WEB, API] = [2, 3];
  async function twoRows() {
    const fake = fakePort(TWO);
    const answers: Array<{ done: (answer: ProjectsAnswer) => void; fail: () => void }> = [];
    fake.answer = () => new Promise<ProjectsAnswer>((resolve, reject) => { answers.push({ done: resolve, fail: () => reject(new Error("offline")) }); });
    const p = await pane(fake);
    const button = (row: number, name: string) =>
      Array.from(p.rows()[row]!.querySelectorAll("button")).find((b) => b.textContent === name)!;
    const press = (row: number, name: string) => p.click(button(row, name));
    const ask = async (row: number) => {
      act(() => p.rows()[row]!.focus());
      await press(row, "Отвязать");
    };
    const send = async (row: number) => {
      await ask(row);
      await press(row, "Подтвердить отвязку");
    };
    const reply = async (answer: () => void) => {
      act(answer);
      await settle();
    };
    const busy = (row: number) => button(row, "Подтвердить отвязку").getAttribute("aria-disabled") === "true";
    return { ...p, answers, button, press, ask, send, reply, busy };
  }
  const ONCE = [["b1", 5], ["b2", 2]];

  it("два снятия подряд, ответы в обратном порядке — каждая привязка отправлена ровно один раз", async () => {
    const p = await twoRows();
    await p.send(WEB);
    await p.send(API);
    await p.reply(() => p.answers[1]!.done({ ok: true }));
    expect(p.busy(WEB)).toBe(true);
    await p.press(WEB, "Подтвердить отвязку");
    await p.reply(() => p.answers[0]!.done({ ok: true }));
    expect(p.fake.unbound).toEqual(ONCE);
  });
  it("ответ по первой не убирает вопрос по второй и не уводит фокус", async () => {
    const p = await twoRows();
    await p.send(WEB);
    await p.ask(API);
    await p.reply(() => p.answers[0]!.done({ ok: true }));
    expect(p.rows()[API]!.textContent).toContain("Отвязать проект «api» от узла?");
    expect(p.focused()).toBe(p.button(API, "Подтвердить отвязку"));
  });
  it("отказ первой при успехе второй: вторая не становится неотправленной, отказ остаётся у первой", async () => {
    const p = await twoRows();
    await p.send(WEB);
    await p.send(API);
    await p.reply(() => p.answers[0]!.fail());
    expect(p.busy(API)).toBe(true);
    expect(p.focused()).toBe(p.button(API, "Подтвердить отвязку"));
    await p.press(API, "Подтвердить отвязку");
    await p.reply(() => p.answers[1]!.done({ ok: true }));
    expect(p.rows()[WEB]!.querySelector('[role="alert"]')!.textContent).toBe("Не удалось выполнить отвязку.");
    expect(p.fake.unbound).toEqual(ONCE);
  });
  it("отказ по строке, где стоит фокус, возвращает его на «Отвязать»", async () => {
    const p = await twoRows();
    await p.send(WEB);
    await p.reply(() => p.answers[0]!.fail());
    expect(p.focused()).toBe(p.button(WEB, "Отвязать"));
  });
  it.each(["Escape", "«Оставить»"])("%s во время отправки её не отменяет: повторное нажатие не шлёт второй запрос", async (way) => {
    const p = await twoRows();
    await p.send(WEB);
    if (way === "Escape") p.key("Escape");
    else await p.press(WEB, "Оставить");
    await settle();
    expect(p.busy(WEB)).toBe(true);
    expect(p.button(WEB, "Оставить").getAttribute("aria-disabled")).toBe("true");
    await p.press(WEB, "Подтвердить отвязку");
    expect(p.fake.unbound).toEqual([["b1", 5]]);
  });
});

describe("состояния списка (areaStatus)", () => {
  it("без порта — «не подключено», без призыва и без «Все проекты»", async () => {
    const view = mount(<ProjectsPane store={createUiStore()} />);
    await settle();
    expect(view.all("p").map((p) => p.textContent)).toEqual(["Данные ещё не подключены в этой версии."]);
    expect([view.rows(), view.all("button")]).toEqual([[], []]);
  });
  it("первая загрузка → «Загрузка…» → список", async () => {
    const fake = fakePort();
    let release: () => void = () => undefined;
    const list = () => new Promise<ProjectsSnapshot>((resolve) => { release = () => resolve(SNAPSHOT); });
    const view = mount(<ProjectsPane store={createUiStore()} port={{ ...fake.port, list }} />);
    await settle();
    expect(view.text()).toContain("Загрузка…");
    act(() => release());
    await settle();
    expect(view.labels()).toHaveLength(5);
  });
  it("пусто: «Нет проектов. Свяжите проект BB.» и кнопка «Связать проект»", async () => {
    const p = await pane(fakePort({ nodes: [LOCAL], projects: [] }));
    expect(p.text()).toContain("Нет проектов. Свяжите проект BB.");
    expect(p.find("Связать проект")).toBeDefined();
  });
  it("ошибка первой загрузки — деталь и «Повторить»", async () => {
    const fake = fakePort();
    fake.listFails = true;
    const p = await pane(fake);
    expect(p.text()).toContain("Не удалось загрузить данные.");
    expect(p.text()).toContain("ECONNRESET");
    expect(p.find("Связать проект")).toBeUndefined();
  });
  it("ошибка перезапроса — список остаётся, над ним плашка «Данные устарели»", async () => {
    const p = await pane();
    p.fake.listFails = true;
    act(() => { p.store.setRevision(1, false); });
    await settle();
    expect(p.labels()).toHaveLength(5);
    expect(p.text()).toContain("Данные устарели");
  });
  it("перезапрашивает при смене revision и reconnects, но не при прочих изменениях store", async () => {
    const p = await pane();
    expect(p.fake.lists).toBe(1);
    act(() => { p.store.setRevision(1, false); });
    await settle();
    expect(p.fake.lists).toBe(2);
    act(() => { p.store.setRevision(1, true); });
    await settle();
    expect(p.fake.lists).toBe(3);
    act(() => { p.store.selectProject("p1"); });
    await settle();
    expect(p.fake.lists).toBe(3);
  });
  it("опоздавший ответ прежнего запроса не заменяет новый", async () => {
    const waiting: Array<(data: ProjectsSnapshot) => void> = [];
    const fake = fakePort();
    const store = createUiStore();
    const view = mount(<ProjectsPane store={store} port={{ ...fake.port, list: () => new Promise<ProjectsSnapshot>((resolve) => waiting.push(resolve)) }} />);
    act(() => { store.setRevision(1, false); });
    await settle();
    act(() => waiting[1]!(one()));
    act(() => waiting[0]!(SNAPSHOT));
    await settle();
    expect(view.labels()).toEqual(["Все проекты", "Локальный узел", "web"]);
  });
});

describe("(9) выбор проекта BB в диалоге", () => {
  it("проекты из candidates(), свободного ввода нет, узел — подписью", async () => {
    const p = await dialog();
    expect(Array.from(p.field("bbProject").options).map((o) => [o.value, o.textContent])).toEqual([["bb-new", "web-clone"]]);
    expect(p.field("bbProject").tagName).toBe("SELECT");
    expect(p.all('[role="dialog"] input').map((i) => i.getAttribute("name"))).toEqual(["newName"]);
    expect(p.field("node")).toBeNull();
    expect(p.dialog()!.textContent).toContain("Узел: Локальный узел");
    expect(document.activeElement).toBe(p.field("bbProject"));
  });
  it("пока список грузится — «Загрузка…», «Связать» недоступна", async () => {
    const fake = fakePort();
    fake.loadCandidates = never;
    const p = await dialog(fake);
    expect(p.dialog()!.textContent).toContain("Загрузка…");
    expect(p.confirmOff()).toBe(true);
    expect(p.field("bbProject")).toBeNull();
  });
  it("пустой список — сообщение, «Связать» недоступна", async () => {
    const fake = fakePort();
    fake.offered = [{ ...FREE, nodeId: "n2" }];
    const p = await dialog(fake);
    expect(p.dialog()!.textContent).toContain("Нет несвязанных проектов BB.");
    expect(p.confirmOff()).toBe(true);
    await p.click(p.confirm());
    expect(fake.bound).toEqual([]);
  });
  it("ошибка загрузки — причина у поля выбора, ручного ввода нет", async () => {
    const fake = fakePort();
    fake.loadCandidates = () => Promise.reject(new Error("offline"));
    const p = await dialog(fake);
    expect(p.dialog()!.querySelector('[role="alert"]')!.textContent).toBe("Список проектов BB не загружен.");
    expect(p.field("bbProject")).toBeNull();
    expect(p.confirmOff()).toBe(true);
  });
  it.each([["draining", "выводится из работы"], ["revoked", "отозван"]] as const)("свой узел %s — сообщение, «Связать» недоступна", async (admission, mark) => {
    const p = await dialog(fakePort(one({}, node("n1", { local: true, name: null, admission }))));
    expect(p.dialog()!.textContent).toContain(`Этот узел не принимает новые привязки: ${mark}.`);
    // Выбор полный: недоступна кнопка только из-за узла.
    await p.choose("target", "p1");
    expect(p.confirmOff()).toBe(true);
    await p.click(p.confirm());
    expect(p.fake.bound).toEqual([]);
  });
  it("своего узла в снимке нет — причина названа, чужие проекты BB не предлагаются, привязать нельзя", async () => {
    const fake = fakePort({ nodes: [node("n2", { name: "сервер-2" })], projects: [project("p2", "web", 7, binding("b2", "n2"))] });
    fake.offered = [{ ...FREE, nodeId: "n2" }];
    const p = await dialog(fake);
    expect(p.dialog()!.textContent).toContain("Свой узел не найден: привязка недоступна.");
    expect(p.dialog()!.textContent).not.toContain("Локальный узел");
    expect([p.field("bbProject"), p.field("target")]).toEqual([null, null]);
    expect(p.confirmOff()).toBe(true);
    await p.click(p.confirm());
    expect(fake.bound).toEqual([]);
    p.key("Escape");
    await settle();
    expect(p.dialog()).toBeNull();
  });
  it("два проекта «web» в выборе различимы", async () => {
    const p = await dialog();
    expect(Array.from(p.field("target").options).map((o) => o.textContent))
      .toEqual(["Новый проект", "web — Локальный узел · bb-b1", "web — сервер-2 · bb-b2"]);
  });
});

describe("новый проект без названия (T1528-qa)", () => {
  const HINT = "Введите название нового проекта — без него «Связать» недоступна.";

  it("сказано, почему «Связать» недоступна; с названием и с готовым проектом подсказки нет", async () => {
    const p = await dialog();
    expect(p.confirmOff()).toBe(true);
    expect(p.dialog()!.textContent).toContain(HINT);
    await p.choose("newName", "сайт");
    expect(p.confirmOff()).toBe(false);
    expect(p.dialog()!.textContent).not.toContain(HINT);
    await p.choose("newName", "  ");
    expect(p.dialog()!.textContent).toContain(HINT);
    await p.choose("target", "p1");
    expect(p.dialog()!.textContent).not.toContain(HINT);
  });
});

describe("(7), (10), (12) что уходит в bind", () => {
  it("новый проект: имя, узел, проект BB, версия 0 — и ничего больше", async () => {
    const p = await dialog();
    expect(p.confirmOff()).toBe(true);
    await p.choose("newName", "сайт");
    await p.click("Связать");
    expect(p.fake.bound).toStrictEqual([{ newProjectName: "сайт", nodeId: "n1", bbProjectId: "bb-new", expectedRev: 0 }]);
    expect(p.dialog()).toBeNull();
  });
  it("существующий проект — с его rev; после успеха список перечитан", async () => {
    const p = await ready();
    await p.click("Связать");
    expect(p.fake.bound).toStrictEqual([{ projectId: "p1", nodeId: "n1", bbProjectId: "bb-new", expectedRev: 3 }]);
    expect(p.fake.lists).toBe(2);
  });
  it("исчезнувший проект снятой пары назван недоступным", async () => {
    const fake = fakePort(one());
    fake.offered = [DETACHED];
    const p = await dialog(fake);
    const target = p.field("target");
    expect([target.selectedOptions[0]?.textContent, target.value, target.disabled, p.field("newName")])
      .toEqual(["Проект недоступен", "p2", true, null]);
  });

  it("снятая ранее пара: проект фиксирован прежним, rev прежней привязки", async () => {
    const fake = fakePort();
    fake.offered = [DETACHED];
    const p = await dialog(fake);
    expect([p.field("target").value, p.field("target").disabled, p.field("newName")]).toEqual(["p2", true, null]);
    await p.click("Связать");
    expect(fake.bound).toStrictEqual([{ projectId: "p2", nodeId: "n1", bbProjectId: "bb-old", expectedRev: 4 }]);
  });
  it("«Перепривязать»: обычная привязка к тому же проекту, без replaces; чужая снятая пара не предлагается", async () => {
    const fake = fakePort(one({ refState: "unavailable" }));
    fake.offered = [DETACHED, FREE];
    const p = await pane(fake);
    await p.click("Перепривязать");
    expect(p.dialog()!.getAttribute("aria-label")).toBe("Перепривязать проект BB");
    expect(p.field("target")).toBeNull();
    expect(Array.from(p.field("bbProject").options).map((o) => o.value)).toEqual(["bb-new"]);
    await p.click("Связать");
    expect(fake.bound).toStrictEqual([{ projectId: "p1", nodeId: "n1", bbProjectId: "bb-new", expectedRev: 3 }]);
    expect(fake.unbound).toEqual([]);
    expect(Object.keys(fake.port)).toEqual(["list", "candidates", "bind", "unbind"]);
  });
});

describe("(2) отказ сервера", () => {
  it.each([
    ["repo_mismatch", "Привязка не создана: репозитории не совпадают."],
    ["base_commit_unavailable", "Привязка не создана: базовый коммит недоступен в этом репозитории."],
  ])("%s — причина в диалоге, привязки в списке нет", async (code, text) => {
    const fake = fakePort();
    fake.answer = async () => refusal(code);
    const p = await ready(fake);
    await p.click("Связать");
    expect(p.dialog()!.querySelector('[role="alert"]')!.textContent).toBe(text);
    await p.click("Отмена");
    expect(p.labels()).toEqual(["Все проекты", "Локальный узел", "web", "сервер-2", "web"]);
  });
  it("прочие отказы — по ключу каталога из ответа", async () => {
    const fake = fakePort();
    fake.answer = async () => refusal("binding_exists");
    const t = createTranslator({ ...ru, ...UI_PROJECTS_RU, "error.binding_exists": "пара уже связана" }, { strict: true });
    const view = mount(<ProjectsPane port={fake.port} store={createUiStore()} t={t as never} />);
    await settle();
    await view.click("Связать проект");
    await view.choose("target", "p1");
    await view.click("Связать");
    expect(view.dialog()!.querySelector('[role="alert"]')!.textContent).toBe("Привязка не создана: пара уже связана.");
  });
  it("потерянный ответ привязки — исход неизвестен, повтор той же кнопкой (T1519, п. 3)", async () => {
    const fake = fakePort();
    fake.answer = () => Promise.reject(new Error("offline"));
    const p = await ready(fake);
    await p.click("Связать");
    expect(p.dialog()!.querySelector('[role="alert"]')!.textContent)
      .toBe("Привязка не подтверждена: ответ не получен. Повторите — вторая привязка не появится.");
    expect(p.confirmOff()).toBe(false);
  });
  it("команда не уходила (отмена фразы) — ни отказа, ни «не подтверждено», выбор на месте (D914)", async () => {
    const fake = fakePort();
    fake.answer = () => Promise.reject(new NotSent("cancelled"));
    const p = await ready(fake);
    await p.click("Связать");
    expect([p.dialog()!.querySelector('[role="alert"]'), p.confirmOff()]).toEqual([null, false]);
  });
  it("после отказа версии берутся заново: следующая попытка уходит с новым rev снятой пары", async () => {
    const fake = fakePort();
    fake.offered = [DETACHED];
    fake.answer = async () => {
      fake.offered = [{ ...DETACHED, previous: { bindingId: "b9", projectId: "p2", rev: 6 } }];
      return refusal("repo_mismatch");
    };
    const p = await dialog(fake);
    await p.click("Связать");
    await p.click("Связать");
    expect(fake.bound.map((input) => input.expectedRev)).toEqual([4, 6]);
  });
  it("изменение выбора убирает прежний отказ", async () => {
    const fake = fakePort();
    fake.answer = async () => refusal("repo_mismatch");
    const p = await ready(fake);
    await p.click("Связать");
    await p.choose("target", "p2");
    expect(p.dialog()!.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("(13) ответ после закрытия диалога", () => {
  it.each([
    ["успех", { ok: true } as ProjectsAnswer],
    ["отказ", refusal("repo_mismatch")],
  ])("%s: открытый заново диалог на месте, введённое цело, список перечитан", async (_name, answer) => {
    const fake = fakePort();
    let release: () => void = () => undefined;
    fake.answer = () => new Promise<ProjectsAnswer>((resolve) => { release = () => resolve(answer); });
    const p = await ready(fake);
    await p.click("Связать");
    await p.click("Отмена");
    await p.click("Связать проект");
    await p.choose("newName", "сайт");
    const before = fake.lists;
    act(() => release());
    await settle();
    expect(p.dialog()).not.toBeNull();
    expect(p.field("newName").value).toBe("сайт");
    expect(p.dialog()!.querySelector('[role="alert"]')).toBeNull();
    expect(fake.lists).toBe(before + 1);
  });
  it("повторное «Связать» до ответа не шлёт вторую привязку, фокус остаётся на кнопке", async () => {
    const fake = fakePort();
    fake.answer = never;
    const p = await ready(fake);
    await p.click("Связать");
    await p.click("Связать");
    expect(fake.bound).toHaveLength(1);
    expect(document.activeElement).toBe(p.confirm());
    expect([p.confirmOff(), p.confirm().disabled]).toEqual([true, false]);
  });
});

describe("клавиатура диалога целиком", () => {
  const name = (element: Element) => element.getAttribute("name") ?? element.textContent;
  it("Tab идёт по кругу вперёд и назад", async () => {
    const p = await dialog();
    const seen = [name(p.focused())];
    for (let i = 0; i < 5; i += 1) {
      expect(p.key("Tab").defaultPrevented).toBe(true);
      seen.push(name(p.focused()));
    }
    expect(seen).toEqual(["bbProject", "target", "newName", "Связать", "Отмена", "bbProject"]);
    p.key("Tab", { shiftKey: true });
    expect(name(p.focused())).toBe("Отмена");
  });
  it.each([
    ["загрузка списка", (fake: Fake) => { fake.loadCandidates = never; }],
    ["ошибка списка", (fake: Fake) => { fake.loadCandidates = () => Promise.reject(new Error("offline")); }],
    ["пустой список", (fake: Fake) => { fake.offered = []; }],
    ["узел вне допуска", (fake: Fake) => { fake.data = one({}, node("n1", { local: true, name: null, admission: "revoked" })); }],
    ["выбор", () => undefined],
  ])("Escape из состояния «%s» закрывает и возвращает фокус", async (_state, arrange) => {
    const fake = fakePort();
    arrange(fake);
    const p = await dialog(fake);
    expect(p.dialog()!.contains(document.activeElement)).toBe(true);
    p.key("Escape");
    await settle();
    expect(p.dialog()).toBeNull();
    expect(p.focused().textContent).toBe("Связать проект");
  });
  it("Tab при загрузке списка остаётся в диалоге", async () => {
    const fake = fakePort();
    fake.loadCandidates = never;
    const p = await dialog(fake);
    p.key("Tab");
    expect(p.dialog()!.contains(document.activeElement)).toBe(true);
  });
  it("Escape во время отправки закрывает и возвращает фокус", async () => {
    const fake = fakePort();
    fake.answer = never;
    const p = await ready(fake);
    await p.click("Связать");
    p.key("Escape");
    await settle();
    expect([p.dialog(), p.focused().textContent]).toEqual([null, "Связать проект"]);
  });
  it.each([
    ["отказа", () => Promise.resolve(refusal("repo_mismatch"))],
    ["сбоя", () => Promise.reject(new Error("offline"))],
  ])("после %s фокус на сообщении в диалоге; Enter на нём ничего не шлёт; Tab и Escape работают", async (_name, answer) => {
    const fake = fakePort();
    fake.answer = answer as () => Promise<ProjectsAnswer>;
    const p = await ready(fake);
    await p.click("Связать");
    const alert = p.dialog()!.querySelector('[role="alert"]')!;
    expect(document.activeElement).toBe(alert);
    p.key("Enter");
    await settle();
    expect([fake.bound.length, p.dialog() !== null]).toEqual([1, true]);
    p.key("Tab");
    expect(name(p.focused())).toBe("bbProject");
    act(() => (alert as HTMLElement).focus());
    p.key("Escape");
    await settle();
    expect([p.dialog(), p.focused().textContent]).toEqual([null, "Связать проект"]);
  });
  it("(14) «Отмена» и Escape после «Перепривязать» возвращают фокус на неё", async () => {
    const p = await pane(fakePort(one({ refState: "unavailable" })));
    await p.click("Перепривязать");
    p.key("Escape");
    await settle();
    expect(p.focused().textContent).toBe("Перепривязать");
    await p.click("Перепривязать");
    await p.click("Отмена");
    expect(p.focused().textContent).toBe("Перепривязать");
  });
  it("после перепривязки фокус остаётся в списке", async () => {
    const fake = fakePort(one({ refState: "unavailable" }));
    fake.answer = async () => {
      fake.data = one({ bindingId: "b3" });
      return { ok: true };
    };
    const p = await pane(fake);
    await p.click("Перепривязать");
    await p.click("Связать");
    expect(p.dialog()).toBeNull();
    expect(p.focused().getAttribute("role")).toBe("row");
  });
});

describe("границы", () => {
  const sources = () => readdirSync(join(__dirname, "../../src/ui/projects")).filter((f) => /(?<!\.test)\.tsx?$/.test(f))
    .map((f) => readFileSync(join(__dirname, "../../src/ui/projects", f), "utf8").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, ""));
  it("(8) строки только из t(...)", () => {
    expect(sources()).toHaveLength(21);
    expect(sources().filter((code) => /[А-Яа-яЁё]/.test(code))).toEqual([]);
  });
  it("D36: столбец не зависит от experimental_sidebar и от хоста", () => {
    expect(sources().filter((code) => /experimental_sidebar|@get-bb|position:\s*fixed/.test(code))).toEqual([]);
  });
});

describe("P4-04b (5)(7): число задач в работе и значок блокировок у строки проекта", () => {
  const counted = async (work?: readonly ProjectWork[]) => {
    const fake = fakePort();
    const view = mount(<ProjectsPane port={fake.port} store={createUiStore()} {...(work === undefined ? {} : { work })} />);
    await settle();
    return view.all('[role="row"][aria-level="2"]').map((row) => [
      row.querySelector('[data-part="work"]')?.textContent ?? null,
      row.querySelector('[data-part="blocked"]')?.textContent ?? null,
    ]);
  };

  it("три задачи в работе, одна заблокирована — число 3 и значок; без задач в работе — ни того, ни другого", async () => {
    expect(await counted([{ projectId: "p1", inWork: 3, blocked: true }, { projectId: "p2", inWork: 0, blocked: false }]))
      .toEqual([["В работе: 3", "есть блокировки"], [null, null]]);
  });
  it("значения берутся своего проекта; блокировка без задач в работе видна значком без числа", async () => {
    expect(await counted([{ projectId: "p2", inWork: 0, blocked: true }, { projectId: "p9", inWork: 5, blocked: true }]))
      .toEqual([[null, null], [null, "есть блокировки"]]);
  });
  it("значения не поданы — строки без числа и значка", async () => {
    expect(await counted()).toEqual([[null, null], [null, null]]);
  });
});

describe("сервер не предлагает отвязку (D813)", () => {
  it("без unbind в порту кнопки «Отвязать» нет, «Перепривязать» остаётся", async () => {
    const fake = fakePort(one({ refState: "unavailable" }));
    const { unbind: _unbind, ...port } = fake.port;
    const view = mount(<ProjectsPane port={port} store={createUiStore()} />);
    await settle();
    expect([view.find("Отвязать"), view.find("Перепривязать") !== undefined]).toEqual([undefined, true]);
  });
});

describe("D1002: коммит привязки в сведениях, целиком и с копированием", () => {
  const SHA = "0123456789abcdef0123456789abcdef01234567";
  const opened = async (baseCommits: ProjectsPort["baseCommits"], store = createUiStore()) => {
    const fake = fakePort(one());
    const view = mount(<ProjectsPane port={{ ...fake.port, ...(baseCommits === undefined ? {} : { baseCommits }) }} store={store} />);
    await settle();
    return { ...view, store, shown: () => view.host.querySelector('[data-part="commit"]')?.textContent ?? null };
  };

  it("по кнопке «Сведения» спрашивается свой проект и показан весь коммит; копирование кладёт его же", async () => {
    const asked: string[] = [];
    const written: string[] = [];
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void written.push(text) } });
    const p = await opened(async (projectId) => (asked.push(projectId), new Map([["b1", SHA], ["b9", "чужой"]])));
    expect([asked, p.shown()]).toEqual([[], null]);
    await p.click("Сведения");
    expect([asked, p.shown()]).toEqual([["p1"], `Коммит привязки: ${SHA}`]);
    await p.click("Скопировать");
    expect(written).toEqual([SHA]);
    expect(p.host.querySelector('[data-part="copied"]')!.textContent).toBe("Скопировано");
    await p.click("Сведения");
    expect(p.shown()).toBeNull();
  });

  it("копирование отказано — сказано словами, коммит остаётся на виду", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async () => { throw new Error("denied"); } } });
    const p = await opened(async () => new Map([["b1", SHA]]));
    await p.click("Сведения");
    await p.click("Скопировать");
    expect([p.host.querySelector('[data-part="copied"]')!.textContent, p.shown()]).toEqual(["Не удалось скопировать", `Коммит привязки: ${SHA}`]);
  });

  it("коммита нет — «не записан» без кнопки копирования; сбой чтения — отказ с повтором", async () => {
    let fails = true;
    const p = await opened(async () => {
      if (fails) throw new Error("offline");
      return new Map([["b1", null]]);
    });
    await p.click("Сведения");
    expect(p.host.querySelector('[data-part="details"] [role="alert"]')!.textContent).toBe("Сведения не загружены.");
    fails = false;
    await p.click("Повторить");
    expect([p.shown(), p.find("Скопировать")]).toEqual(["Коммит привязки: не записан", undefined]);
  });

  it("новая ревизия данных перечитывает открытые сведения", async () => {
    let commit = SHA;
    const p = await opened(async () => new Map([["b1", commit]]));
    await p.click("Сведения");
    commit = "f".repeat(40);
    act(() => p.store.setRevision(1, false));
    await settle();
    expect(p.shown()).toBe(`Коммит привязки: ${"f".repeat(40)}`);
  });

  // T1531, действие 9 листа: проект BB, источник, состояние привязки и кампании проекта.
  it("проект BB, источник и состояние привязки — из строки списка; кампании проекта — своим чтением", async () => {
    const fake = fakePort(one({ repository: "git@x:web", refState: "unavailable" }));
    const asked: string[] = [];
    const port = { ...fake.port, baseCommits: async () => new Map([["b1", SHA]]), campaigns: async (projectId: string) => (asked.push(projectId), [
      { campaignId: "c1", title: "Прогон S1", state: "active" }, { campaignId: "c2", title: "Старая", state: "archived_elsewhere" },
    ]) };
    const view = mount(<ProjectsPane port={port} store={createUiStore()} />);
    await settle();
    await view.click("Сведения");
    const details = view.host.querySelector('[data-part="details"]')!.textContent!;
    for (const part of ["Проект BB: bb-b1", "Источник: git@x:web", "Состояние: проект BB недоступен", "Прогон S1 — действует", "Старая — неизвестно"]) expect(details).toContain(part);
    expect(asked).toEqual(["p1"]);
  });

  it("источника нет — «не указан»; кампаний нет и кампании не прочитаны — разные слова", async () => {
    let fails = false;
    const fake = fakePort(one());
    const port = { ...fake.port, baseCommits: async () => new Map([["b1", SHA]]), campaigns: async () => {
      if (fails) throw new Error("offline");
      return [];
    } };
    const store = createUiStore();
    const view = mount(<ProjectsPane port={port} store={store} />);
    await settle();
    await view.click("Сведения");
    const details = () => view.host.querySelector('[data-part="details"]')!.textContent!;
    for (const part of ["Источник: не указан", "Состояние: действует", "Кампаний нет"]) expect(details()).toContain(part);
    await view.click("Сведения");
    fails = true;
    await view.click("Сведения");
    expect(details()).toContain("Кампании не прочитаны");
    expect(details()).not.toContain("Кампаний нет");
  });

  it("порт без чтения коммитов — кнопки «Сведения» нет", async () => {
    const p = await opened(undefined);
    expect(p.find("Сведения")).toBeUndefined();
  });
});

describe("(D1057) выбор владельца в диалоге привязки не меняется сам", () => {
  const API: BbProjectCandidate = { nodeId: "n1", bbProjectId: "bb-api", name: "api-сервис" };
  const lost = () => Promise.reject(new Error("unconfirmed"));
  const BOUND = "Проект BB уже привязан к проекту «Сервис API»";
  const two = () => Object.assign(fakePort(), { offered: [FREE, API] });
  /** Команда прошла, ответ потерян: пара есть в перечне проектов и пропала из кандидатов. */
  const boundNow = (fake: Fake, { bbProjectId }: BbProjectCandidate) => {
    fake.offered = fake.offered.filter((c) => c.bbProjectId !== bbProjectId);
    fake.data = { ...fake.data, projects: [...fake.data.projects, project("p9", "Сервис API", 1, binding("b9", "n1", { bbProjectId }))] };
  };
  /** Кандидат пропал, а привязки в перечне не видно; проекты тем временем изменились. */
  const vanished = (fake: Fake) => {
    fake.offered = [API];
    fake.data = { ...fake.data, projects: fake.data.projects.map((p) => ({ ...p, rev: p.rev + 1 })) };
  };
  const SENT = { projectId: "p1", nodeId: "n1", bbProjectId: "bb-new", expectedRev: 3 };

  it.each([["по умолчанию", FREE], ["выбранный", API]])("ответ потерян, проект BB (%s) уже привязан: назван «привязан», повтор закрыт, соседний не берётся", async (_name, meant) => {
    const fake = two();
    fake.answer = () => { boundNow(fake, meant); return lost(); };
    const p = await dialog(fake);
    if (meant === API) await p.choose("bbProject", "bb-api");
    await p.choose("newName", "Сервис API");
    await p.click("Связать");
    expect(p.field("bbProject").value).toBe(meant.bbProjectId);
    expect(p.dialog()!.textContent).toContain(BOUND);
    expect(p.dialog()!.textContent).not.toContain("вторая привязка");
    expect(p.confirmOff()).toBe(true);
    await p.click("Связать");
    expect(fake.bound).toHaveLength(1);
  });

  it.each([["отвязанная пара", { state: "unbound" as const }, "n1"], ["пара другого узла", {}, "n2"]])("%s — не «привязан»: повтор открыт", async (_name, over, nodeId) => {
    const fake = two();
    fake.answer = () => {
      fake.data = { ...fake.data, projects: [...fake.data.projects, project("p9", "Сервис API", 1, binding("b9", nodeId, { bbProjectId: "bb-new", ...over }))] };
      return lost();
    };
    const p = await ready(fake);
    await p.click("Связать");
    expect(p.dialog()!.textContent).not.toContain(BOUND);
    expect(p.confirmOff()).toBe(false);
  });

  it("после «привязан» другой проект BB выбирает только сам владелец", async () => {
    const fake = two();
    fake.answer = () => { boundNow(fake, FREE); return lost(); };
    const p = await ready(fake);
    await p.click("Связать");
    await p.choose("bbProject", "bb-api");
    expect(p.dialog()!.textContent).not.toContain(BOUND);
    expect(p.confirmOff()).toBe(false);
  });

  it("неясно (кандидат пропал, привязки не видно): повтор только тем же телом", async () => {
    const fake = two();
    fake.answer = () => { vanished(fake); return lost(); };
    const p = await ready(fake);
    await p.click("Связать");
    expect(p.field("bbProject").value).toBe("bb-new");
    expect(p.confirmOff()).toBe(false);
    fake.answer = lost;
    await p.click("Связать");
    expect(fake.bound).toStrictEqual([SENT, SENT]);
  });

  it("перечень кандидатов после потери не прочитался — повтор тем же телом всё равно доступен", async () => {
    const fake = two();
    fake.answer = () => { fake.loadCandidates = () => Promise.reject(new Error("ECONNRESET")); return lost(); };
    const p = await ready(fake);
    await p.click("Связать");
    expect(p.confirmOff()).toBe(false);
    await p.click("Связать");
    expect(fake.bound).toStrictEqual([SENT, SENT]);
  });

  it.each([["cancelled", 3], ["changed", 4]] as const)("повтор не ушёл (%s): тело следующего повтора — с rev %i", async (reason, rev) => {
    const fake = two();
    fake.answer = () => { fake.data = { ...fake.data, projects: fake.data.projects.map((p) => ({ ...p, rev: p.rev + 1 })) }; return lost(); };
    const p = await ready(fake);
    await p.click("Связать");
    fake.answer = () => Promise.reject(new NotSent(reason));
    await p.click("Связать");
    fake.answer = lost;
    await p.click("Связать");
    expect(fake.bound[2]).toStrictEqual({ ...SENT, expectedRev: rev });
  });

  it("владелец изменил выбор после потери — это новая команда", async () => {
    const fake = two();
    fake.answer = lost;
    const p = await ready(fake);
    await p.click("Связать");
    await p.choose("target", "p2");
    await p.click("Связать");
    expect(fake.bound[1]).toStrictEqual({ projectId: "p2", nodeId: "n1", bbProjectId: "bb-new", expectedRev: 7 });
  });
});

it("в сведениях выключает автообновление и сохраняет подтверждённое значение при отказе", async () => {
  const fake = fakePort(one());
  const changes: boolean[] = [];
  let enabled = true;
  const port = Object.assign(fake.port, {
    baseCommits: async () => new Map([["b1", "abc"]]),
    mapSettings: async (projectId: string, value?: boolean) => {
      expect(projectId).toBe("p1");
      if (value !== undefined) {
        changes.push(value);
        if (value) throw new Error("отказ");
        enabled = value;
      }
      return { enabled, editable: true };
    },
  });
  const view = mount(<ProjectsPane port={port} store={createUiStore()} />);
  await settle();
  await view.click("Сведения");
  const checkbox = view.host.querySelector<HTMLInputElement>('[data-part="details"] input[type="checkbox"]')!;
  expect(checkbox.labels?.[0]?.textContent).toBe("Обновлять карту после влитых заявок");
  expect(checkbox.checked).toBe(true);
  await view.click(checkbox);
  expect(checkbox.checked).toBe(false);
  await view.click(checkbox);
  expect(checkbox.checked).toBe(false);
  expect(changes).toEqual([false, true]);
  expect(view.text()).toContain("Не удалось сохранить настройку обновления карты.");
});
