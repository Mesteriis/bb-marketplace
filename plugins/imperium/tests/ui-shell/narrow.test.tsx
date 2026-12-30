// @vitest-environment jsdom
// T1505-2: на узкой панели одна видимая область с переключателем вместо трёх сжатых и прокрутки вбок. Ширина — самой
// панели, её сообщает ResizeObserver; пороги — литералы: 280 (левая) + 480 (центр) + 48 (правая полоска) = 808, без правой 760.
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DialogFrame } from "../../src/ui/board/dialog.tsx";
import { UI_SHELL_RU } from "../../src/ui/i18n/ru/ui-shell.ts";
import { ru } from "../../src/ui/i18n/ru.ts";
import { createTranslator } from "../../src/ui/i18n/translator.ts";
import type { PaneStatus } from "../../src/ui/ports.ts";
import { ImperiumHeader } from "../../src/ui/shell/header.tsx";
import { ImperiumApp, ImperiumShell, type ShellProps } from "../../src/ui/shell/imperium-app.tsx";
import { createUiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const strictT = createTranslator({ ...ru, ...UI_SHELL_RU }, { strict: true });
const READY: PaneStatus = { kind: "ready" };

/** Подменный наблюдатель размеров: ширину панели задаёт тест. */
let width = 0;
const watchers = new Set<() => void>();
class Sizes {
  private readonly tell: () => void;
  constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
    this.tell = () => callback([{ contentRect: { width } }]);
  }
  observe() {
    watchers.add(this.tell);
    this.tell();
  }
  disconnect() {
    watchers.delete(this.tell);
  }
}
const resize = (next: number) => act(() => {
  width = next;
  for (const tell of [...watchers]) tell();
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  width = 480;
  vi.stubGlobal("ResizeObserver", Sizes);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  watchers.clear();
  vi.unstubAllGlobals();
});

function mount(props: Partial<ShellProps> = {}) {
  const full: ShellProps = {
    t: strictT, status: { projects: READY, board: READY, right: READY }, connection: null, viewportWidth: 1920,
    slots: { projects: <input aria-label="поле проектов" />, board: <input aria-label="поле доски" />, right: <input aria-label="поле панели" /> },
    ...props,
  };
  act(() => root.render(<ImperiumShell {...full} />));
}
const pane = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}-pane"]`);
const shown = () => ["projects", "board", "right"].filter((id) => pane(id) !== null && !pane(id)!.hidden);
const switcher = () => host.querySelector<HTMLElement>('[data-testid="area-switch"]');
const buttons = () => Array.from(switcher()?.querySelectorAll("button") ?? []);
const pressed = () => buttons().filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent);
const choose = (label: string) => act(() => buttons().find((b) => b.textContent === label)!.click());
const field = (label: string) => host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const f6 = (shift = false) => act(() => {
  (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "F6", shiftKey: shift, bubbles: true, cancelable: true }));
});

describe("узкая панель: одна область с переключателем", () => {
  it("видна доска; остальные скрыты и недоступны, но смонтированы", () => {
    mount();
    expect(shown()).toEqual(["board"]);
    expect(buttons().map((b) => b.textContent)).toEqual(["Проекты", "Доска", "Панель"]);
    expect(pressed()).toEqual(["Доска"]);
    expect(switcher()!.getAttribute("aria-label")).toBe("Область панели");
    for (const id of ["projects", "right"]) {
      expect(pane(id)!.hasAttribute("inert")).toBe(true);
      expect(pane(id)!.contains(field(id === "projects" ? "поле проектов" : "поле панели"))).toBe(true);
    }
    expect(pane("board")!.hasAttribute("inert")).toBe(false);
    expect(pane("board")!.style.minWidth).toBe("");
    expect(host.querySelector('[data-part="toggle"]')).toBeNull();
  });
  it("переключение кнопкой: другая область, ввод сохранён, фокус остаётся на кнопке", () => {
    mount();
    field("поле доски").value = "черновик";
    const node = field("поле доски");
    const button = buttons()[0]!;
    button.focus();
    choose("Проекты");
    expect(shown()).toEqual(["projects"]);
    expect(pressed()).toEqual(["Проекты"]);
    expect(document.activeElement).toBe(button);
    choose("Доска");
    expect(field("поле доски")).toBe(node);
    expect(node.value).toBe("черновик");
  });
  it("переключатель стоит раньше областей в порядке Tab", () => {
    mount();
    expect(switcher()!.compareDocumentPosition(pane("projects")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("F6 и Shift+F6 показывают следующую область по кругу и ставят на неё фокус", () => {
    mount();
    field("поле доски").focus();
    f6();
    expect(shown()).toEqual(["right"]);
    expect(document.activeElement).toBe(pane("right"));
    f6();
    expect(shown()).toEqual(["projects"]);
    expect(document.activeElement).toBe(pane("projects"));
    f6(true);
    expect(shown()).toEqual(["right"]);
    expect(document.activeElement).toBe(pane("right"));
  });
  it("сохранённое сворачивание не меняется и не прячет выбранную область", () => {
    const changed = vi.fn();
    mount({ panes: { leftCollapsed: true, rightCollapsed: true }, onPanesChange: changed });
    choose("Проекты");
    expect(pane("projects")!.getAttribute("data-collapsed")).toBe("false");
    expect(field("поле проектов").closest("[hidden]")).toBeNull();
    resize(1200);
    expect(pane("projects")!.getAttribute("data-collapsed")).toBe("true");
    expect(changed).not.toHaveBeenCalled();
  });
  it("в режиме host областей две", () => {
    mount({ rightMode: "host" });
    expect(buttons().map((b) => b.textContent)).toEqual(["Проекты", "Доска"]);
    field("поле доски").focus();
    f6();
    expect(shown()).toEqual(["projects"]);
    f6();
    expect(shown()).toEqual(["board"]);
  });
});

describe("выбор задачи на узкой панели", () => {
  it("смена выбранной задачи показывает правую область и переносит туда фокус из доски", () => {
    mount({ selectedTaskId: null });
    field("поле доски").focus();
    mount({ selectedTaskId: "t1" });
    expect(shown()).toEqual(["right"]);
    expect(document.activeElement).toBe(pane("right"));
    choose("Доска");
    mount({ selectedTaskId: "t1" });
    expect(shown()).toEqual(["board"]);
    mount({ selectedTaskId: "t2" });
    expect(shown()).toEqual(["right"]);
  });
  it("уже выбранная при открытии и снятый выбор области не меняют", () => {
    mount({ selectedTaskId: "t1" });
    expect(shown()).toEqual(["board"]);
    mount({ selectedTaskId: null });
    expect(shown()).toEqual(["board"]);
  });
  it("в режиме host правой области нет: остаётся доска; фокус вне области не переносится", () => {
    mount({ selectedTaskId: null, rightMode: "host" });
    mount({ selectedTaskId: "t1", rightMode: "host" });
    expect(shown()).toEqual(["board"]);
  });
  it("выбор в широкой панели не запоминается до её сужения", () => {
    width = 1200;
    mount({ selectedTaskId: null });
    mount({ selectedTaskId: "t1" });
    resize(480);
    expect(shown()).toEqual(["board"]);
  });
});

describe("повторное нажатие выбранной задачи (T1532-r1)", () => {
  it("возвращает правую область; снятие выбора её не открывает", () => {
    const store = createUiStore();
    act(() => root.render(<ImperiumApp store={store} viewPort={{ load: async () => ({ view: store.get().view, rev: 1 }), save: async () => ({ rev: 2 }) } as never} />));
    act(() => store.selectTask("t1"));
    expect(shown()).toEqual(["right"]);
    choose("Доска");
    act(() => store.selectTask("t1"));
    expect(shown()).toEqual(["right"]);
    choose("Доска");
    act(() => store.selectTask(null));
    expect(shown()).toEqual(["board"]);
  });
});

describe("окно в скрытой области клавиш не ловит (T1532-r1)", () => {
  const press = (key: string) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    act(() => void document.body.dispatchEvent(event));
    return event.defaultPrevented;
  };
  it("Tab, F6 и Escape проходят мимо, форма и набранное целы; после возврата окно снова их берёт", () => {
    const closed = vi.fn();
    mount({ slots: { projects: <p>проекты</p>, board: <DialogFrame title="Форма" onClose={closed}><input aria-label="поле формы" /></DialogFrame>, right: <p>панель</p> } });
    field("поле формы").value = "набранное";
    choose("Проекты");
    (document.activeElement as HTMLElement).blur();
    expect([press("Tab"), press("F6"), press("Escape")]).toEqual([false, false, false]);
    expect(closed).not.toHaveBeenCalled();
    expect(field("поле формы").value).toBe("набранное");
    choose("Доска");
    (document.activeElement as HTMLElement).blur();
    expect(press("Escape")).toBe(true);
    expect(closed).toHaveBeenCalledTimes(1);
  });
});

describe("переключатель и смена ширины (T1537)", () => {
  it("область, выбранная кнопкой, помнится после расширения и сужения", () => {
    width = 560;
    mount({ rightMode: "host" });
    choose("Проекты");
    resize(1440);
    resize(560);
    expect(shown()).toEqual(["projects"]);
  });
  it("расширение убирает переключатель вместе с фокусом — фокус переходит на выбранную область", () => {
    width = 560;
    mount({ rightMode: "host" });
    buttons()[0]!.focus();
    choose("Проекты");
    resize(1440);
    expect(document.activeElement).toBe(pane("projects"));
  });
});

describe("ручка изменения ширины BB (T1537)", () => {
  // Ручка BB лежит поверх последних 8 px панели: окно туда не заходит, и «Запустить» у края не накрыта.
  it.each([560, 1440])("при ширине %i корень окна отступает от правого края на 8 px", (next) => {
    width = next;
    mount();
    const css = Array.from(host.querySelectorAll("style"), (style) => style.textContent).join("\n");
    expect(css).toContain('[data-testid="imperium-root"] { box-sizing: border-box; padding-right: 8px; }');
  });
});

describe("порог узости", () => {
  it.each([
    [280, "limited", true, true], [807, "limited", true, true], [808, "limited", true, false], [1440, "limited", true, false],
    [808, "limited", false, true], [1119, "limited", false, true], [1120, "limited", false, false],
    [759, "host", false, true], [760, "host", false, false],
  ] as const)("ширина %i, %s, правая свёрнута: %s → одна область: %s", (next, rightMode, rightCollapsed, narrow) => {
    width = next;
    mount({ rightMode, panes: { leftCollapsed: false, rightCollapsed } });
    expect(switcher() !== null).toBe(narrow);
    expect(shown()).toHaveLength(narrow ? 1 : rightMode === "host" ? 2 : 3);
  });
  it("расширилась — три области как раньше; сузилась — видна та, где фокус", () => {
    width = 1200;
    mount();
    expect(switcher()).toBeNull();
    field("поле панели").focus();
    resize(480);
    expect(shown()).toEqual(["right"]);
    expect(document.activeElement).toBe(field("поле панели"));
    resize(1200);
    expect(shown()).toEqual(["projects", "board", "right"]);
    expect(host.querySelector("[hidden][data-part='pane'], [inert][data-part='pane']")).toBeNull();
  });
  it("раскрытая колонка не помещается (900): одна область, а в «Панели» колонку можно свернуть и вернуться к трём", () => {
    width = 900;
    const changed = vi.fn();
    mount({ panes: { leftCollapsed: false, rightCollapsed: false }, onPanesChange: changed });
    expect(shown()).toEqual(["board"]);
    choose("Панель");
    const toggle = pane("right")!.querySelector<HTMLButtonElement>('[data-part="toggle"]')!;
    expect(toggle.getAttribute("aria-label")).toBe("Свернуть правую панель");
    expect(pane("projects")!.querySelector('[data-part="toggle"]')).toBeNull();
    act(() => toggle.click());
    expect(changed.mock.calls).toEqual([[{ leftCollapsed: false, rightCollapsed: true }]]);
  });
  it("уже 808 свернуть колонку не помогает: кнопки нет", () => {
    width = 807;
    mount({ panes: { leftCollapsed: false, rightCollapsed: false } });
    choose("Панель");
    expect(host.querySelector('[data-part="toggle"]')).toBeNull();
  });
  it("панель не измерена (ширина 0) — раскладка прежняя", () => {
    width = 0;
    mount();
    expect(switcher()).toBeNull();
    expect(shown()).toEqual(["projects", "board", "right"]);
  });
});

// Шапка BB — контейнер `page-header`: запросы к нему jsdom не считает, поэтому проверяются сами правила; вид — на стенде.
const styleOf = (selector: string) => host.querySelector(selector)!.querySelector("style")!.textContent!;
/** Правила вне запросов к контейнеру (широкая шапка) и внутри запроса с данной шириной. */
const wideRules = (css: string) => css.split("@container")[0]!;
const narrowRules = (css: string, max: number) => css.split("@container").find((block) => block.startsWith(` page-header (max-width: ${max}px)`)) ?? "";

describe("шапка в заголовке BB (T1532, D1114)", () => {
  const header = () => {
    const linked = createUiStore();
    linked.setConnection({ state: "live", lastConfirmedAt: null });
    act(() => root.render(<ImperiumHeader store={linked} actions={<span data-part="create"><button type="button">Создать</button></span>} />));
    // Правила шапки React поднимает в head документа: в тексте самой шапки их нет.
    return { group: host.querySelector<HTMLElement>('[data-part="indicators"]')!, css: document.head.querySelector('style[data-href="imperium-header"]')!.textContent! };
  };
  it("незаписанные настройки: полная фраза в разметке и подсказке, коротко — пока не помещается", () => {
    const store = createUiStore();
    store.setSaveFailed(true);
    act(() => root.render(<ImperiumHeader store={store} />));
    const notice = host.querySelector<HTMLElement>('[data-part="indicators"] > [role="status"]')!;
    expect([notice.textContent, notice.title, notice.dataset["short"]]).toEqual(["Настройки вида не сохраняются", "Настройки вида не сохраняются", "Не сохраняется"]);
    const css = document.head.querySelector('style[data-href="imperium-header"]')!.textContent!;
    expect(wideRules(css)).not.toContain("content:");
    expect(narrowRules(css, 900)).toContain("content: attr(data-short)");
  });
  it("узкая шапка — индикаторы столбиком; в самой узкой «Создать» — «+» с прежним именем кнопки", () => {
    const { css } = header();
    expect(narrowRules(css, 775)).toContain("flex-direction: column");
    // Окно «Создать» встаёт по строке заголовка BB, а не по кнопке: иначе на 280 его левый край за экраном.
    expect(narrowRules(css, 775)).toContain("position: static");
    expect(narrowRules(css, 775)).toContain("width: min(420px, 100%)");
    expect(narrowRules(css, 288)).toContain('content: "+"');
    expect(host.querySelector('[data-part="create"] button')!.textContent).toBe("Создать");
  });
});
