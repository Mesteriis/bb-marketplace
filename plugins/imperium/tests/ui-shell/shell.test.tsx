// @vitest-environment jsdom
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { act, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UI_SHELL_KEYS } from "../../src/core/i18n/keys/ui-shell.ts";
import { UI_SHELL_RU } from "../../src/ui/i18n/ru/ui-shell.ts";
import { ru } from "../../src/ui/i18n/ru.ts";
import { createTranslator } from "../../src/ui/i18n/translator.ts";
import type { ConnectionInfo, PaneStatus } from "../../src/ui/ports.ts";
import { ImperiumApp, ImperiumShell, type ShellProps } from "../../src/ui/shell/imperium-app.tsx";
import { ImperiumHeader } from "../../src/ui/shell/header.tsx";
import { shellT } from "../../src/ui/shell/i18n.ts";
import { PANE_TESTID } from "../../src/ui/shell/slots.ts";
import { createUiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const strictT = createTranslator({ ...ru, ...UI_SHELL_RU }, { strict: true });
const READY: PaneStatus = { kind: "ready" };
const LIVE: ConnectionInfo = { state: "live", lastConfirmedAt: null };

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function fresh() {
  act(() => root.unmount());
  root = createRoot(host);
}
function mount(props: Partial<ShellProps> = {}, slots: { projects?: ReactNode; board?: ReactNode; right?: ReactNode } = {}) {
  const full: ShellProps = {
    t: strictT,
    status: { projects: READY, board: READY, right: READY },
    connection: LIVE,
    viewportWidth: 1920,
    slots: {
      projects: slots.projects ?? <button type="button">проект-кнопка</button>,
      board: slots.board ?? <button type="button">доска-кнопка</button>,
      right: slots.right ?? <button type="button">правая-кнопка</button>,
    },
    ...props,
  };
  act(() => root.render(<ImperiumShell {...full} />));
}
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const text = () => host.textContent ?? "";

describe("(1) один корневой контейнер и три области", () => {
  it("в DOM ровно один корень плагина с тремя областями", () => {
    mount();
    expect(host.querySelectorAll('[data-testid="imperium-root"]')).toHaveLength(1);
    const root1 = q("imperium-root")!;
    for (const id of ["projects-pane", "board-pane", "right-pane"]) {
      expect(host.querySelectorAll(`[data-testid="${id}"]`)).toHaveLength(1);
      expect(root1.contains(q(id))).toBe(true);
    }
    expect(PANE_TESTID).toEqual({ projects: "projects-pane", board: "board-pane", right: "right-pane" });
  });
  it("оболочка не создаёт второго контейнера поверх BB: ни портала, ни fixed/absolute-корня", () => {
    mount();
    expect(document.body.children).toHaveLength(1);
    expect(document.body.firstElementChild).toBe(host);
    expect(q("imperium-root")!.style.position).toBe("");
  });
  it("области — именованные регионы с русскими подписями", () => {
    mount();
    expect(q("projects-pane")!.getAttribute("aria-label")).toBe("Список проектов");
    expect(q("board-pane")!.getAttribute("aria-label")).toBe("Центральная область");
    expect(q("right-pane")!.getAttribute("aria-label")).toBe("Правая панель");
    expect(host.querySelector("h1")).toBeNull();
    expect(q("imperium-root")!.getAttribute("aria-label")).toBe("Империум");
  });
  it("содержимое слотов попадает в свою область", () => {
    mount();
    expect(q("projects-pane")!.textContent).toContain("проект-кнопка");
    expect(q("board-pane")!.textContent).toContain("доска-кнопка");
    expect(q("right-pane")!.textContent).toContain("правая-кнопка");
  });
});

describe("(2) сворачивание панелей: заданные ширины и состояние", () => {
  it("кнопки меняют ширину и подпись, aria-expanded следует состоянию", () => {
    mount();
    expect(q("projects-pane")!.style.width).toBe("280px");
    expect(q("right-pane")!.style.width).toBe("360px");
    const left = host.querySelector<HTMLButtonElement>('button[aria-label="Свернуть список проектов"]')!;
    expect(left.getAttribute("aria-expanded")).toBe("true");
    act(() => left.click());
    expect(q("projects-pane")!.style.width).toBe("48px");
    expect(q("projects-pane")!.getAttribute("data-collapsed")).toBe("true");
    const expand = host.querySelector<HTMLButtonElement>('button[aria-label="Развернуть список проектов"]')!;
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    const right = host.querySelector<HTMLButtonElement>('button[aria-label="Свернуть правую панель"]')!;
    act(() => right.click());
    expect(q("right-pane")!.style.width).toBe("48px");
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Развернуть правую панель"]')!.click());
    expect(q("right-pane")!.style.width).toBe("360px");
  });
  it("свёрнутая область не размонтирует слот: состояние живёт, содержимое скрыто и недоступно (F-03)", () => {
    function Counter() {
      const [n, setN] = useState(0);
      return <button type="button" onClick={() => setN(n + 1)}>счёт {n}</button>;
    }
    mount({}, { projects: <Counter />, right: <Counter /> });
    for (const [id, collapse, expand] of [["projects-pane", "Свернуть список проектов", "Развернуть список проектов"], ["right-pane", "Свернуть правую панель", "Развернуть правую панель"]] as const) {
      const btn = () => q(id)!.querySelector<HTMLButtonElement>('[data-part="content"] button')!;
      act(() => btn().click());
      act(() => btn().click());
      expect(btn().textContent).toBe("счёт 2");
      act(() => host.querySelector<HTMLButtonElement>(`button[aria-label="${collapse}"]`)!.click());
      const wrapper = btn().closest<HTMLElement>('[data-part="content"]')!;
      expect(wrapper.hasAttribute("hidden")).toBe(true);
      expect(wrapper.hasAttribute("inert")).toBe(true);
      expect(wrapper.getAttribute("aria-hidden")).toBe("true");
      expect(btn().textContent).toBe("счёт 2");
      act(() => host.querySelector<HTMLButtonElement>(`button[aria-label="${expand}"]`)!.click());
      expect(btn().textContent).toBe("счёт 2");
      expect(btn().closest('[data-part="content"]')!.hasAttribute("hidden")).toBe(false);
    }
  });
  it("у свёрнутой панели есть видимая подпись (D-05)", () => {
    mount();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Свернуть список проектов"]')!.click());
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Свернуть правую панель"]')!.click());
    expect(q("projects-pane")!.querySelector('[data-part="strip-label"]')!.textContent).toBe("Проекты");
    expect(q("right-pane")!.querySelector('[data-part="strip-label"]')!.textContent).toBe("Панель");
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Развернуть правую панель"]')!.click());
    expect(q("right-pane")!.querySelector('[data-part="strip-label"]')).toBeNull();
  });
  it("центр не уже 480 px; корень не позиционируется (M-5)", () => {
    mount();
    expect(q("board-pane")!.style.minWidth).toBe("480px");
    const css = host.querySelector("style")!.textContent!;
    expect(css).not.toMatch(/position\s*:\s*(fixed|absolute)/);
    for (const el of Array.from(host.querySelectorAll<HTMLElement>("[data-part]"))) expect(["fixed", "absolute"]).not.toContain(el.style.position);
    expect(host.querySelector<HTMLElement>('[data-part="body"]')!.style.position).toBe("");
  });
  it("литералы ширин документа: 280/360, свёрнутая 48 (карточка P4-01 (2))", () => {
    mount();
    expect([q("projects-pane")!.style.width, q("right-pane")!.style.width]).toEqual(["280px", "360px"]);
  });
  it("по умолчанию при окне уже 1400 px правая панель свёрнута, от 1400 — открыта; сохранённое важнее", () => {
    fresh();
    mount({ viewportWidth: 1399 });
    expect(q("right-pane")!.style.width).toBe("48px");
    expect(q("projects-pane")!.style.width).toBe("280px");
    fresh();
    mount({ viewportWidth: 1400 });
    expect(q("right-pane")!.style.width).toBe("360px");
    fresh();
    mount({ viewportWidth: 1000, panes: { leftCollapsed: false, rightCollapsed: false } });
    expect(q("right-pane")!.style.width).toBe("360px");
  });
  it("сохранённая раскладка применяется, изменение уходит владельцу", () => {
    const save = vi.fn();
    mount({ panes: { leftCollapsed: true, rightCollapsed: false }, onPanesChange: save });
    expect(q("projects-pane")!.style.width).toBe("48px");
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Свернуть правую панель"]')!.click());
    expect(save).toHaveBeenLastCalledWith({ leftCollapsed: true, rightCollapsed: true });
  });
});

const FOCUSABLE = 'a[href],button:not([disabled]),input,select,textarea,summary,[tabindex]:not([tabindex="-1"])';
describe("(3) клавиатура и фокус", () => {
  it("порядок Tab: список проектов → доска → правая панель; положительных tabindex нет", () => {
    mount();
    const all = Array.from(host.querySelectorAll<HTMLElement>(FOCUSABLE));
    expect(all.every((el) => (el.tabIndex ?? 0) <= 0)).toBe(true);
    const zoneOf = (el: HTMLElement) => (["projects-pane", "board-pane", "right-pane"] as const).find((id) => q(id)!.contains(el));
    const zones = all.map(zoneOf).filter((z, i, a) => z !== a[i - 1]);
    expect(zones).toEqual(["projects-pane", "board-pane", "right-pane"]);
    expect(all.map((e) => e.textContent || e.getAttribute("aria-label"))).toContain("доска-кнопка");
  });
  it("F6 и Shift+F6 переводят фокус между областями по кругу", () => {
    mount();
    const press = (shift: boolean) => act(() => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "F6", shiftKey: shift, bubbles: true })); });
    q("projects-pane")!.focus();
    press(false);
    expect(document.activeElement).toBe(q("board-pane"));
    press(false);
    expect(document.activeElement).toBe(q("right-pane"));
    press(false);
    expect(document.activeElement).toBe(q("projects-pane"));
    press(true);
    expect(document.activeElement).toBe(q("right-pane"));
  });
  it("F6 отменяет действие браузера по умолчанию (M-1)", () => {
    mount();
    q("projects-pane")!.focus();
    const ev = new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true });
    act(() => { document.activeElement!.dispatchEvent(ev); });
    expect(ev.defaultPrevented).toBe(true);
    const other = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    act(() => { document.activeElement!.dispatchEvent(other); });
    expect(other.defaultPrevented).toBe(false);
  });
  it("после открытия фокус на заголовке активного раздела, не в слотах (карточка (6))", () => {
    mount();
    const h = host.querySelector<HTMLElement>('[data-testid="section-heading"]')!;
    expect(h.textContent).toBe("Доска");
    expect(h.getAttribute("tabindex")).toBe("-1");
    expect(q("board-pane")!.contains(h)).toBe(true);
    expect(document.activeElement).toBe(h);
  });
  it("F6 пропускает свёрнутую область", () => {
    mount();
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Свернуть правую панель"]')!.click());
    q("board-pane")!.focus();
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", bubbles: true })); });
    expect(document.activeElement).toBe(q("projects-pane"));
  });
  it("у областей и кнопок задан видимый фокус через токены темы BB", () => {
    mount();
    const css = host.querySelector("style")!.textContent!;
    expect(css).toMatch(/\[data-testid="imperium-root"\] :focus-visible\s*\{[^}]*outline:\s*2px solid var\(--ring/);
    expect(css).not.toMatch(/outline:\s*(none|0)/);
    for (const id of ["projects-pane", "board-pane", "right-pane"]) expect(q(id)!.getAttribute("tabindex")).toBe("-1");
  });
});

describe("состояния областей", () => {
  it("загрузка: индикатор в месте данных, известное содержимое не стирается", () => {
    mount({ status: { projects: READY, board: { kind: "loading" }, right: READY } });
    const board = q("board-pane")!;
    expect(board.querySelector('[role="status"]')!.textContent).toBe("Загрузка…");
    expect(board.textContent).toContain("доска-кнопка");
  });
  it("пусто: конкретная причина для каждой области", () => {
    mount({ status: { projects: { kind: "empty" }, board: { kind: "empty" }, right: { kind: "empty" } } });
    expect(q("projects-pane")!.textContent).toContain("Проектов пока нет.");
    expect(q("board-pane")!.textContent).toContain("Нет задач для показа.");
    expect(q("right-pane")!.textContent).toContain("Выберите задачу, чтобы увидеть подробности.");
  });
  it("ошибка: русский текст, «Повторить», раскрываемые «Технические подробности» с исходным кодом", () => {
    const onRetry = vi.fn();
    mount({ status: { projects: READY, board: { kind: "error", details: "ECONNRESET: socket hang up", onRetry }, right: READY } });
    const board = q("board-pane")!;
    expect(board.querySelector('[role="alert"]')!.textContent).toContain("Не удалось загрузить данные.");
    const details = board.querySelector("details")!;
    expect(details.querySelector("summary")!.textContent).toBe("Технические подробности");
    expect(details.textContent).toContain("ECONNRESET: socket hang up");
    const retry = Array.from(board.querySelectorAll("button")).find((b) => b.textContent === "Повторить")!;
    act(() => retry.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
  it("нет связи: постоянная плашка со временем, области помечены устаревшими, индикатор подписан", () => {
    mount({ connection: { state: "lost", lastConfirmedAt: new Date("2026-12-19T12:34:00Z") } });
    const banner = host.querySelector('[data-testid="connection-banner"]')!;
    expect(banner.getAttribute("role")).toBe("alert");
    expect(banner.textContent).toBe("Связь потеряна. Показано последнее подтверждённое состояние от 19.12.2026, 13:34.");
    expect(q("imperium-root")!.getAttribute("data-connection")).toBe("lost");
    for (const id of ["projects-pane", "board-pane", "right-pane"]) expect(q(id)!.getAttribute("data-stale")).toBe("true");
  });
  it("нет связи без подтверждённого времени", () => {
    mount({ connection: { state: "lost", lastConfirmedAt: null } });
    expect(host.querySelector('[data-testid="connection-banner"]')!.textContent).toBe("Связь потеряна. Подтверждённого состояния ещё нет.");
  });
  it("на связи — без плашки; устарели — пометка областей без плашки (индикатор — в шапке, P4-02)", () => {
    mount();
    expect(host.querySelector('[data-testid="connection-banner"]')).toBeNull();
    mount({ connection: { state: "stale", lastConfirmedAt: null } });
    expect(host.querySelector('[data-testid="connection-banner"]')).toBeNull();
    expect(q("imperium-root")!.getAttribute("data-connection")).toBe("stale");
    for (const id of ["projects-pane", "board-pane", "right-pane"]) expect(q(id)!.getAttribute("data-stale")).toBe("true");
    mount();
    for (const id of ["projects-pane", "board-pane", "right-pane"]) expect(q(id)!.getAttribute("data-stale")).toBe("false");
  });
  it("D35: открытая запасная колонка помечена «ограничена» одной строкой у заголовка; свёрнутая и режим host — без пометки", () => {
    const note = () => q("right-pane")!.querySelector('[role="note"]');
    mount({ panes: { leftCollapsed: false, rightCollapsed: false } });
    expect(q("right-pane")!.getAttribute("data-mode")).toBe("limited");
    expect(note()!.textContent).toBe("Ограничена: показана внутри вкладки Империума, а не вкладками BB");
    expect(note()!.previousElementSibling!.textContent).toBe("Панель");
    expect(host.querySelectorAll('[role="note"]')).toHaveLength(1);
    expect(host.textContent).not.toContain("ещё не принят");
    expect(host.textContent).not.toContain("не поддерживает");
    mount({ panes: { leftCollapsed: false, rightCollapsed: true } });
    expect(note()).toBeNull();
    mount({ rightMode: "host", panes: { leftCollapsed: false, rightCollapsed: false } });
    expect(q("right-pane")).toBeNull();
    expect(host.textContent).not.toContain("Ограничена");
  });
  it("P4-06, режим host: F6 не заходит в отсутствующую правую область и при несвёрнутой в виде", () => {
    mount({ rightMode: "host", panes: { leftCollapsed: false, rightCollapsed: false } });
    const press = () => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true })); });
    act(() => q("board-pane")!.focus());
    press();
    expect(document.activeElement).toBe(q("projects-pane"));
  });
  it("P4-06, режим host: нет правой области и её кнопки, F6 ходит «доска → проекты», прокрутка и сворачивание правой не трогаются", () => {
    const remembered: string[] = [];
    const scroll = { scrollOf: (key: string) => { remembered.push(`read:${key}`); return 0; }, rememberScroll: (key: string) => void remembered.push(`write:${key}`) };
    const panes = vi.fn();
    mount({ rightMode: "host", panes: { leftCollapsed: false, rightCollapsed: true }, onPanesChange: panes, scroll, status: { projects: READY, board: READY, right: READY } });
    expect(q("right-pane")).toBeNull();
    expect(Array.from(host.querySelectorAll("button")).map((b) => b.getAttribute("aria-label")).filter((l) => l?.includes("правую"))).toEqual([]);
    const press = () => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "F6", bubbles: true, cancelable: true })); });
    act(() => q("board-pane")!.focus());
    press();
    expect(document.activeElement).toBe(q("projects-pane"));
    press();
    expect(document.activeElement).toBe(q("board-pane"));
    for (const id of ["projects-pane", "board-pane"]) act(() => { q(id)!.dispatchEvent(new Event("scroll")); });
    expect(remembered.filter((entry) => entry.endsWith(":right"))).toEqual([]);
    act(() => Array.from(host.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === "Свернуть список проектов")!.click());
    expect(panes).toHaveBeenLastCalledWith({ leftCollapsed: true, rightCollapsed: true });
  });
});

describe("(4) строки только из t(...)", () => {
  const BLANK = () => "§";
  const cyr = /[А-Яа-яЁё]/;
  const everyStatus: PaneStatus[] = [{ kind: "ready" }, { kind: "loading" }, { kind: "empty" }, { kind: "error", onRetry: () => undefined }];
  it("с подменённым каталогом ни текст, ни доступные подписи не содержат кириллицы", () => {
    for (const status of everyStatus) {
      for (const connection of [LIVE, { state: "stale", lastConfirmedAt: null }, { state: "lost", lastConfirmedAt: null }] as ConnectionInfo[]) {
        for (const rightMode of ["limited", "host"] as const) {
          mount({ t: BLANK, status: { projects: status, board: status, right: status }, connection, rightMode, formatTime: () => "§" }, { projects: <i />, board: <i />, right: <i /> });
          const all = Array.from(host.querySelectorAll("*"));
          const visible = all.flatMap((e) => ["aria-label", "title", "placeholder", "alt", "aria-description"].map((a) => e.getAttribute(a) ?? "")).join("") + text();
          expect(visible).not.toMatch(cyr);
          const store = createUiStore();
          store.setConnection(connection);
          store.setSaveFailed(true);
          act(() => root.render(<ImperiumHeader store={store} t={BLANK} />));
          expect(text() + host.innerHTML).not.toMatch(cyr);
        }
      }
    }
  });
  it("в исходниках оболочки (вне комментариев) нет кириллицы", () => {
    const dir = join(process.cwd(), "src/ui/shell");
    const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f));
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const f of files) {
      const code = readFileSync(join(dir, f), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(code, f).not.toMatch(cyr);
    }
  });
  it("каталог области: у каждого ключа есть непустая русская строка и ни одной лишней", () => {
    expect(Object.keys(UI_SHELL_RU).sort()).toEqual([...UI_SHELL_KEYS].sort());
    for (const v of Object.values(UI_SHELL_RU)) expect(v.trim()).not.toBe("");
  });
});

describe("F-01: без источника данных оболочка ничего не утверждает", () => {
  it("статус «не подключено»: честная строка, без призыва к действию", () => {
    const u: PaneStatus = { kind: "unconnected" };
    mount({ status: { projects: u, board: u, right: u }, connection: null });
    for (const id of ["projects-pane", "board-pane", "right-pane"]) expect(q(id)!.textContent).toContain("Данные ещё не подключены в этой версии.");
    expect(host.querySelector('[data-testid="connection-indicator"]')).toBeNull();
    expect(host.querySelector('[data-testid="connection-banner"]')).toBeNull();
    expect(q("imperium-root")!.getAttribute("data-connection")).toBe("unknown");
    expect(q("board-pane")!.getAttribute("data-stale")).toBe("false");
  });
  it("рабочий корень ImperiumApp: нет «На связи» и «Проектов пока нет», есть «не подключено»; правая панель ограничена", () => {
    act(() => root.render(<ImperiumApp />));
    expect(text()).toContain("Данные ещё не подключены в этой версии.");
    expect(text()).not.toContain("На связи");
    expect(text()).not.toContain("Проектов пока нет");
    expect(text()).not.toContain("Нет задач для показа");
    expect(q("right-pane")!.getAttribute("data-mode")).toBe("limited");
  });
});

describe("D-01: ImperiumApp сохраняет свёрнутость между открытиями вкладки", () => {
  beforeEach(() => window.localStorage.clear());
  const open = async () => {
    await act(async () => root.render(<ImperiumApp store={createUiStore()} />));
  };
  const reopen = async () => {
    act(() => root.unmount());
    root = createRoot(host);
    await open();
  };
  it("свернули → закрыли → открыли: панель осталась свёрнутой", async () => {
    await open();
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Свернуть список проектов"]')!.click());
    expect(JSON.parse(window.localStorage.getItem("imperium.panes") ?? "null")).toEqual({ leftCollapsed: true, rightCollapsed: expect.any(Boolean) });
    await reopen();
    expect(q("projects-pane")!.style.width).toBe("48px");
  });
  it("испорченное значение игнорируется, оболочка открывается с умолчаниями", async () => {
    window.localStorage.setItem("imperium.panes", "{не json");
    await open();
    expect(q("projects-pane")!.style.width).toBe("280px");
    window.localStorage.setItem("imperium.panes", JSON.stringify({ leftCollapsed: "да" }));
    await reopen();
    expect(q("projects-pane")!.style.width).toBe("280px");
  });
});

describe("F-07/D-03: переводчик оболочки строгий в тестах", () => {
  it("неизвестный ключ — ошибка, а не имя ключа", () => {
    expect(() => (shellT as (k: string) => string)("shell.нет-такого")).toThrow(/неизвестный ключ/);
  });
});

describe("N-01: слот сохраняет состояние при любых переходах состояния источника", () => {
  const states: Array<[string, PaneStatus]> = [
    ["loading", { kind: "loading" }],
    ["error", { kind: "error", onRetry: () => undefined }],
    ["empty", { kind: "empty" }],
    ["unconnected", { kind: "unconnected" }],
  ];
  for (const [name, mid] of states) {
    it(`ready → ${name} → ready: тот же элемент и введённый текст`, () => {
      const slot = <input aria-label="поле" />;
      const all = (st: PaneStatus) => ({ projects: st, board: st, right: st });
      mount({ status: all(READY) }, { projects: slot, board: slot, right: slot });
      const inputs = ["projects-pane", "board-pane", "right-pane"].map((id) => q(id)!.querySelector<HTMLInputElement>("input")!);
      inputs.forEach((el, i) => { el.value = `черновик ${i}`; });
      for (const st of [mid, READY]) {
        mount({ status: all(st) }, { projects: slot, board: slot, right: slot });
        const now = ["projects-pane", "board-pane", "right-pane"].map((id) => q(id)!.querySelector<HTMLInputElement>("input"));
        now.forEach((el, i) => {
          expect(el, `${name}/${i}`).toBe(inputs[i]);
          expect(el!.value).toBe(`черновик ${i}`);
        });
      }
    });
  }
  it("в состояниях без данных слот скрыт и недоступен, а не показан поверх сообщения", () => {
    mount({ status: { projects: { kind: "error" }, board: { kind: "empty" }, right: { kind: "unconnected" } } });
    for (const id of ["projects-pane", "board-pane", "right-pane"]) {
      const c = q(id)!.querySelector<HTMLElement>('[data-part="content"]')!;
      expect(c.hasAttribute("hidden")).toBe(true);
      expect(c.hasAttribute("inert")).toBe(true);
    }
  });
});

describe("R2-01: пустое состояние не подаётся фактом без связи", () => {
  it("при потере связи и при устаревших данных «пусто» заменено честной строкой", () => {
    const e: PaneStatus = { kind: "empty" };
    for (const state of ["lost", "stale"] as const) {
      fresh();
      mount({ status: { projects: e, board: e, right: e }, connection: { state, lastConfirmedAt: null } });
      for (const id of ["projects-pane", "board-pane", "right-pane"]) {
        expect(q(id)!.textContent).toContain("Пустота не подтверждена: нет свежих данных.");
      }
      expect(text()).not.toContain("Проектов пока нет");
      expect(text()).not.toContain("Нет задач для показа");
      expect(text()).not.toContain("Выберите задачу");
    }
    fresh();
    mount({ status: { projects: e, board: e, right: e } });
    expect(text()).toContain("Проектов пока нет.");
    expect(text()).not.toContain("Пустота не подтверждена");
  });
});

describe("выжившие мутации QA (2-й круг)", () => {
  it("rightCollapsed не-булево значение отвергает всё сохранённое", () => {
    window.localStorage.setItem("imperium.panes", JSON.stringify({ leftCollapsed: true, rightCollapsed: 1 }));
    act(() => root.render(<ImperiumApp />));
    expect(q("projects-pane")!.style.width).toBe("280px");
    window.localStorage.clear();
  });
  it("без состояния связи индикатора нет, даже если шапка нужна слоту", () => {
    mount({ connection: null, slots: { headerEnd: <button type="button">создать</button> } });
    expect(host.querySelector('[data-testid="connection-indicator"]')).toBeNull();
    expect(host.querySelector('[data-part="header"]')!.textContent).toContain("создать");
  });
  it("пустой шапки нет: без слота шапка не рисуется при любой связи (индикатор — в headerContent, P4-02)", () => {
    mount({ connection: null });
    expect(host.querySelector('[data-part="header"]')).toBeNull();
    mount({ connection: LIVE });
    expect(host.querySelector('[data-part="header"]')).toBeNull();
    mount({ slots: { headerEnd: <button type="button">ещё</button> } });
    expect(host.querySelector('[data-part="header"]')!.textContent).toBe("ещё");
  });
  it("тело оболочки прокручивается по горизонтали, а не сжимает центр", () => {
    mount();
    expect(host.querySelector("style")!.textContent).toMatch(/\[data-part="body"\]\s*\{[^}]*overflow-x:\s*auto/);
  });
});
