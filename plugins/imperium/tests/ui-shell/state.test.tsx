// @vitest-environment jsdom
// P4-02: сохранение вида, потеря связи, общее хранилище деревьев, статусы областей и фокус.
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import setup from "../../app.tsx";
import { createViewOperations } from "../../src/core/application/view/view-state.ts";
import type { KvPort } from "../../src/core/storage/kv-port.ts";
import { t } from "../../src/ui/i18n/translator.ts";
import type { PaneStatus, ViewStatePort } from "../../src/ui/ports.ts";
import { ImperiumHeader } from "../../src/ui/shell/header.tsx";
import { ImperiumApp, ImperiumShell, type ShellProps } from "../../src/ui/shell/imperium-app.tsx";
import { browserScrollStorage, browserViewStorage } from "../../src/ui/shell/pane-storage.ts";
import { browserVisibility } from "../../src/ui/shell/visibility.ts";
import { createDataSync, useDataSync } from "../../src/ui/state/use-data.ts";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The panel app.tsx registers asks its host for `useRpc()` (P4-01c); here the host never answers.
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: () => new Promise(() => undefined) }),
}));

const T0 = Date.parse("2026-12-19T11:03:00Z"); // 12:03 Europe/Madrid
const later = () => T0 + 60_000;
const READY: PaneStatus = { kind: "ready" };
const ALL = (s: PaneStatus) => ({ projects: s, board: s, right: s });

const mounted: Array<{ root: Root; host: HTMLElement }> = [];
function tree(element: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const entry = { root, host };
  mounted.push(entry);
  act(() => root.render(element));
  return {
    host,
    q: (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`),
    text: () => host.textContent ?? "",
    render: (next: ReactElement) => act(() => root.render(next)),
    click: (label: string) => act(() => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!.click()),
    unmount: () => {
      act(() => root.unmount());
      host.remove();
      mounted.splice(mounted.indexOf(entry), 1);
    },
  };
}
beforeEach(() => {
  window.localStorage.clear();
  // Wider than 1400 px, so both side panes start open (screens.md §0.2); jsdom's own width is 1024.
  Object.defineProperty(window, "innerWidth", { value: 1920, configurable: true });
});
afterEach(() => {
  for (const { root, host } of mounted.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

/** Transport double until P3C-06: JSON over the wire to the real `view.load/save` handlers on a fake kv. */
function transport() {
  const rows = new Map<string, string>();
  const kv: KvPort = {
    get: async <T,>(key: string) => (rows.has(key) ? (JSON.parse(rows.get(key)!) as T) : undefined),
    set: async (key, value) => void rows.set(key, JSON.stringify(value)),
  };
  const ops = createViewOperations(kv);
  const wire = (v: unknown) => JSON.parse(JSON.stringify(v));
  const port = (): ViewStatePort => ({
    load: async () => wire(await ops.load()),
    save: async (view) => wire(await ops.save(wire(view))),
  });
  return { port, rows };
}

describe("(1) сохранение → перезагрузка компонента → тот же вид", () => {
  it("выбор проекта, фильтры и ширины переживают новый store и новый компонент", async () => {
    const server = transport();
    const first = createUiStore();
    const a = tree(<ImperiumApp store={first} viewPort={server.port()} />);
    await settle();
    act(() => { first.selectProject("p1"); first.setFilter("host", ["h7"]); });
    a.click("Свернуть список проектов");
    await settle();
    a.unmount();

    const second = createUiStore();
    const b = tree(<ImperiumApp store={second} viewPort={server.port()} />);
    await settle();
    expect(JSON.stringify(second.get().view)).toBe(
      '{"projectId":"p1","filters":{"host":["h7"]},"panes":{"leftCollapsed":true,"rightCollapsed":false}}',
    );
    expect(b.q("projects-pane")!.style.width).toBe("48px");
    expect(b.q("right-pane")!.style.width).toBe("360px");
  });
  it("локальная реализация до P3C-06: проект, фильтры и раскладка переживают новый store, раскладка — с первого кадра", async () => {
    const first = createUiStore();
    const a = tree(<ImperiumApp store={first} />);
    await settle();
    act(() => { first.selectProject("p1"); first.setFilter("host", ["h7"]); });
    a.click("Свернуть правую панель");
    await settle();
    a.unmount();
    const second = createUiStore();
    const b = tree(<ImperiumApp store={second} />);
    expect(b.q("right-pane")!.style.width).toBe("48px");
    await settle();
    expect(second.get().view).toEqual({ projectId: "p1", filters: { host: ["h7"] }, panes: { leftCollapsed: false, rightCollapsed: true } });
  });
  it("негодный фильтр не блокирует сохранение остального: настоящие обработчики вида принимают проект", async () => {
    const server = transport();
    const store = createUiStore();
    tree(<ImperiumApp store={store} viewPort={server.port()} />);
    await settle();
    expect(store.setFilter("host", ["h".repeat(201)])).toBe(false);
    act(() => { store.selectProject("p1"); });
    await settle();
    expect(JSON.parse(server.rows.get("imperium.view")!).view).toEqual({ projectId: "p1", filters: {}, panes: null });
    expect(store.get().saveFailed).toBe(false);
  });
  it("испорченный выбор проекта не уносит с собой пояс", () => {
    window.localStorage.setItem("imperium.view", '{"projectId":5,"filters":[],"timeZone":"Asia/Tokyo"}');
    expect(browserViewStorage()!.peek().view).toEqual({ projectId: null, filters: {}, panes: null, timeZone: "Asia/Tokyo" });
  });
  it("видимость документа: браузерная реализация порта читает состояние и сообщает о смене, отписка работает", () => {
    let state: DocumentVisibilityState = "visible";
    const spy = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
    try {
      const port = browserVisibility()!;
      const seen: boolean[] = [];
      const off = port.onChange(() => seen.push(port.isVisible()));
      expect(port.isVisible()).toBe(true);
      state = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      state = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      off();
      document.dispatchEvent(new Event("visibilitychange"));
      expect(seen).toEqual([false, true]);
    } finally {
      spy.mockRestore();
    }
  });
  it("локальная реализация хранит пояс", async () => {
    const port = browserViewStorage()!;
    await port.save({ projectId: null, filters: {}, panes: null, timeZone: "Asia/Tokyo" });
    expect(browserViewStorage()!.peek().view.timeZone).toBe("Asia/Tokyo");
    window.localStorage.setItem("imperium.view", '{"projectId":"p1","filters":{},"timeZone":7}');
    expect(browserViewStorage()!.peek().view).toEqual({ projectId: "p1", filters: {}, panes: null });
  });
  it("прежний формат раскладки P4-01 в localStorage читается", () => {
    window.localStorage.setItem("imperium.panes", JSON.stringify({ leftCollapsed: true, rightCollapsed: false }));
    expect(browserViewStorage()!.peek!().view.panes).toEqual({ leftCollapsed: true, rightCollapsed: false });
  });
  it.each(["{не json", "7", "null", '{"projectId":5,"filters":[]}', '{"projectId":"p","filters":{"a":"b"}}'])("испорченное значение %s → пустой вид", (raw) => {
    window.localStorage.setItem("imperium.view", raw);
    window.localStorage.setItem("imperium.scroll", raw);
    expect(browserViewStorage()!.peek!().view).toEqual({ projectId: null, filters: {}, panes: null });
    expect(browserScrollStorage()!.load()).toEqual({});
  });
  it("отказ записи одной раскладки не проглатывается локальной реализацией", async () => {
    const original = Storage.prototype.setItem;
    const spy = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      if (key === "imperium.panes") throw new Error("quota");
      original.call(this, key, value);
    });
    try {
      await expect(browserViewStorage()!.save({ projectId: null, filters: {}, panes: { leftCollapsed: true, rightCollapsed: false } })).rejects.toThrow("quota");
    } finally {
      spy.mockRestore();
    }
  });
  it("сбой записи виден в шапке", async () => {
    const store = createUiStore();
    const port: ViewStatePort = { load: async () => ({ rev: 0, view: { projectId: null, filters: {}, panes: null } }), save: async () => { throw new Error("quota"); } };
    const app = tree(<ImperiumApp store={store} viewPort={port} />);
    const header = tree(<ImperiumHeader store={store} />);
    await settle();
    expect(header.text()).not.toContain("Настройки вида не сохраняются");
    app.click("Свернуть список проектов");
    await settle();
    expect(header.text()).toContain("Настройки вида не сохраняются");
  });
  it("прокрутка области запоминается локально и восстанавливается после перезагрузки", () => {
    const store = createUiStore({ scrollStorage: browserScrollStorage() });
    const slot = <p>карточки</p>;
    const shell = (s: UiStore) => <ImperiumShell slots={{ board: slot }} status={ALL(READY)} connection={null} scroll={s} viewportWidth={1920} />;
    const a = tree(shell(store));
    const pane = a.q("board-pane")!;
    pane.scrollTop = 120;
    act(() => { pane.dispatchEvent(new Event("scroll")); });
    a.unmount();
    const b = tree(shell(createUiStore({ scrollStorage: browserScrollStorage() })));
    expect(b.q("board-pane")!.scrollTop).toBe(120);
  });
  it("прокрутка свёрнутой или пустой области не затирает запомненную", () => {
    const store = createUiStore();
    store.rememberScroll("right", 70);
    store.rememberScroll("projects", 40);
    const a = tree(
      <ImperiumShell slots={{}} status={{ projects: { kind: "empty" }, board: READY, right: READY }} connection={null} scroll={store} viewportWidth={1000} />,
    );
    for (const id of ["right-pane", "projects-pane"]) act(() => { a.q(id)!.dispatchEvent(new Event("scroll")); });
    expect([store.scrollOf("right"), store.scrollOf("projects")]).toEqual([70, 40]);
  });
});

describe("(2) потеря связи: плашка и шапка", () => {
  const view = (store: UiStore) => ({
    app: tree(<ImperiumApp store={store} now={later} />),
    header: tree(<ImperiumHeader store={store} />),
  });
  it("пока состояние связи никто не выставил, указателя нет вовсе: ни «Не подключено», ни «На связи», ни плашки (D1155)", () => {
    const { app, header } = view(createUiStore());
    expect(header.q("connection-indicator")).toBeNull();
    expect(header.text()).toBe("");
    expect(app.q("connection-banner")).toBeNull();
    expect(app.q("imperium-root")!.getAttribute("data-connection")).toBe("unknown");
  });
  it("live → stale → lost → live: шапка, плашка и пометка областей из одного хранилища", () => {
    const store = createUiStore();
    const { app, header } = view(store);
    const set = (state: "live" | "stale" | "lost") => act(() => store.setConnection({ state, lastConfirmedAt: new Date(T0) }));
    const stale = () => ["projects-pane", "board-pane", "right-pane"].map((id) => app.q(id)!.getAttribute("data-stale"));

    set("live");
    expect(header.text()).toBe("На связи");
    expect(app.q("connection-banner")).toBeNull();
    expect(stale()).toEqual(["false", "false", "false"]);

    set("stale");
    expect(header.text()).toBe("Данные устарели");
    expect(app.q("connection-banner")).toBeNull();
    expect(stale()).toEqual(["true", "true", "true"]);

    set("lost");
    expect(header.text()).toBe("Нет связи");
    expect(header.text()).not.toContain("На связи");
    expect(app.text()).not.toContain("На связи");
    expect(app.q("connection-banner")!.getAttribute("role")).toBe("alert");
    expect(app.q("connection-banner")!.textContent).toBe("Связь потеряна. Показано последнее подтверждённое состояние от 12:03.");
    expect(stale()).toEqual(["true", "true", "true"]);

    set("live");
    expect(app.q("connection-banner")).toBeNull();
    expect(stale()).toEqual(["false", "false", "false"]);
  });
  it("индикатор — живая область role=status", () => {
    const linked = createUiStore();
    linked.setConnection({ state: "live", lastConfirmedAt: null });
    const header = tree(<ImperiumHeader store={linked} />);
    expect(header.q("connection-indicator")!.getAttribute("role")).toBe("status");
  });
  it("после полуночи плашка без новых событий получает дату", () => {
    let now = T0;
    let fire: () => void = () => undefined;
    const store = createUiStore();
    store.setConnection({ state: "lost", lastConfirmedAt: new Date(T0) });
    const app = tree(<ImperiumApp store={store} now={() => now} scheduler={{ every: (_ms, fn) => { fire = fn; return () => undefined; } }} />);
    expect(app.q("connection-banner")!.textContent).toBe("Связь потеряна. Показано последнее подтверждённое состояние от 12:03.");
    now += 24 * 3_600_000;
    act(() => fire());
    expect(app.q("connection-banner")!.textContent).toBe("Связь потеряна. Показано последнее подтверждённое состояние от 19.12.2026, 12:03.");
  });
  it("ушло дерево со сверкой: шапка говорит «Данные устарели» и не стареет до «Нет связи»", async () => {
    let now = T0;
    let tick: (() => void) | undefined;
    const store = createUiStore();
    const sync = createDataSync({
      source: { fetch: () => Promise.resolve(1) }, apply: () => undefined, store, now: () => now,
      scheduler: { every: (_ms, fn) => { tick = fn; return () => { tick = undefined; }; } },
    });
    function Feed() {
      useDataSync(sync, "connected");
      return null;
    }
    const header = tree(<ImperiumHeader store={store} />);
    const feed = tree(<Feed />);
    await settle();
    expect(header.text()).toBe("На связи");
    feed.unmount();
    expect(header.text()).toBe("Данные устарели");
    expect(tick).toBeUndefined();
  });
  it("вернулись после «Нет связи»: «Данные устарели» без плашки, пока не прошли 45 с нового наблюдения", async () => {
    let now = T0;
    let tick: (() => void) | undefined;
    let hang = false;
    const store = createUiStore();
    const sync = createDataSync({
      source: { fetch: () => (hang ? new Promise<number>(() => undefined) : Promise.resolve(1)) },
      apply: () => undefined, store, now: () => now,
      scheduler: { every: (_ms, fn) => { tick = fn; return () => { tick = undefined; }; } },
    });
    function Feed() {
      useDataSync(sync, "connected");
      return null;
    }
    const run = (ms: number) => {
      for (let passed = 0; passed < ms; passed += 1000) {
        now += 1000;
        act(() => tick?.());
      }
    };
    const header = tree(<ImperiumHeader store={store} />);
    const app = tree(<ImperiumApp store={store} now={() => now} />);
    const first = tree(<Feed />);
    await settle();
    hang = true;
    run(45_000);
    expect(app.q("connection-banner")!.getAttribute("role")).toBe("alert");
    first.unmount();
    now += 3_600_000;
    tree(<Feed />);
    expect(header.text()).toBe("Данные устарели");
    expect(app.host.querySelector('[role="alert"]')).toBeNull();
    run(44_000);
    expect(app.q("connection-banner")).toBeNull();
    run(1_000);
    expect(app.q("connection-banner")).not.toBeNull();
  });
  it.each([
    ["Asia/Tokyo", "2026-01-15T03:03:00Z", "2026-01-15T03:04:00Z", "12:03"],
    ["Europe/Madrid", "2026-01-15T03:03:00Z", "2026-01-15T03:04:00Z", "04:03"],
    ["Asia/Tokyo", "2026-01-15T14:30:00Z", "2026-01-15T15:30:00Z", "15.01.2026, 23:30"],
    ["Europe/Madrid", "2026-01-15T14:30:00Z", "2026-01-15T15:30:00Z", "15:30"],
  ])("время плашки в поясе из хранилища: %s, подтверждение %s", (zone, confirmed, at, label) => {
    const store = createUiStore();
    store.setTimeZone(zone);
    store.setConnection({ state: "lost", lastConfirmedAt: new Date(confirmed) });
    const app = tree(<ImperiumApp store={store} now={() => Date.parse(at)} />);
    expect(app.q("connection-banner")!.textContent).toBe(`Связь потеряна. Показано последнее подтверждённое состояние от ${label}.`);
  });
  it("в теле вкладки индикатора связи нет ни в одном состоянии", () => {
    const store = createUiStore();
    const app = tree(<ImperiumApp store={store} />);
    expect(app.q("connection-indicator")).toBeNull();
    for (const state of ["live", "stale", "lost"] as const) {
      act(() => store.setConnection({ state, lastConfirmedAt: null }));
      expect(app.q("connection-indicator")).toBeNull();
    }
  });
  it("шапка принимает действия (слот для «Создать», P4-05)", () => {
    const header = tree(<ImperiumHeader store={createUiStore()} actions={<button type="button">действие</button>} />);
    expect(header.host.querySelector("button")!.textContent).toBe("действие");
  });
  it("с работающей сверкой: тишина дольше 45 с даёт плашку со временем последнего подтверждения", async () => {
    let now = T0;
    let tick: () => void = () => undefined;
    let hang = false;
    const store = createUiStore();
    const sync = createDataSync({
      source: { fetch: () => (hang ? new Promise<number>(() => undefined) : Promise.resolve(1)) },
      apply: () => undefined, store, now: () => now,
      scheduler: { every: (_ms, fn) => { tick = fn; return () => undefined; } },
    });
    function Feed() {
      useDataSync(sync, "connected");
      return null;
    }
    tree(<Feed />);
    const app = tree(<ImperiumApp store={store} now={() => now} />);
    const header = tree(<ImperiumHeader store={store} />);
    await settle();
    expect(header.text()).toBe("На связи");
    hang = true;
    for (let i = 0; i < 46; i += 1) {
      now += 1000;
      act(() => tick());
    }
    expect(header.text()).toBe("Нет связи");
    expect(app.q("connection-banner")!.textContent).toBe("Связь потеряна. Показано последнее подтверждённое состояние от 12:03.");
  });
  it("useDataSync передаёт переподключение realtime и отключается вместе с деревом", async () => {
    const fetch = vi.fn(async () => 1);
    const stopTimer = vi.fn();
    const store = createUiStore();
    const sync = createDataSync({ source: { fetch }, apply: () => undefined, store, now: () => T0, scheduler: { every: () => stopTimer } });
    function Feed({ state }: { state: "connected" | "reconnecting" }) {
      useDataSync(sync, state);
      return null;
    }
    const feed = tree(<Feed state="connected" />);
    await settle();
    feed.render(<Feed state="reconnecting" />);
    expect(store.get().connection!.state).toBe("stale");
    feed.render(<Feed state="connected" />);
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2);
    feed.unmount();
    expect(stopTimer).toHaveBeenCalledTimes(1);
  });
});

describe("ui-store: деревья, смонтированные BB раздельно", () => {
  it("свёрнутая в одном дереве панель свёрнута и в другом; выбор проекта общий", async () => {
    const store = createUiStore();
    const a = tree(<ImperiumApp store={store} />);
    const b = tree(<ImperiumApp store={store} />);
    a.click("Свернуть список проектов");
    expect(b.q("projects-pane")!.style.width).toBe("48px");
    b.click("Развернуть список проектов");
    expect(a.q("projects-pane")!.style.width).toBe("280px");
  });
  it("app.tsx регистрирует navPanel.headerContent с индикатором из общего хранилища", () => {
    const regs: Array<Record<string, unknown>> = [];
    const app = { slots: new Proxy({}, { get: () => (reg: Record<string, unknown>) => void regs.push(reg) }) };
    (setup as unknown as { setup: (a: unknown) => void }).setup(app);
    const HeaderContent = regs[0]!.headerContent as (props: object) => ReactNode;
    const Panel = regs[0]!.component as (props: object) => ReactNode;
    const header = tree(<HeaderContent />);
    const panel = tree(<Panel />);
    expect(header.q("connection-indicator")).toBeNull();
    expect(panel.q("connection-indicator")).toBeNull();
    // Since T1519 the areas are wired: a host that does not answer leaves them loading, not «not connected».
    // Projects now load beside the tabs and leave the BB thread list alone.
    expect(panel.q("projects-pane")).toBeNull();
    expect(regs[0]!.experimental_sidebar).toBeUndefined();
    expect(panel.host.querySelector('[data-part="project-picker"]')!.textContent).toContain("Загрузка");
    expect(panel.q("board-pane")!.textContent).toContain("Загрузка");
    expect(panel.text()).not.toContain("Данные ещё не подключены в этой версии.");
  });
});

describe("причины отката есть в русском каталоге", () => {
  it.each([
    ["error.rev_conflict", "Запись уже изменена кем-то другим: обновите данные и повторите действие"],
    ["error.permission_denied", "Нет права на это действие"],
    ["error.transaction_aborted", "Исход операции неизвестен: проверьте состояние и повторите"],
  ])("%s", (key, text) => {
    expect((t as (k: string) => string)(key)).toBe(text);
  });
  it("запасной ключ для ответа без тела ошибки есть в каталоге", () => {
    expect(() => (t as (k: string, p: object) => string)("error.operation_failed", { storage_code: "x" })).not.toThrow();
  });
});

describe("статусы области (T067)", () => {
  const shell = (patch: Partial<ShellProps>, slot: ReactNode = <input aria-label="поле" />) => (
    <ImperiumShell slots={{ projects: slot, board: slot, right: slot }} status={ALL(READY)} connection={null} viewportWidth={1920} {...patch} />
  );
  const PANES = ["projects-pane", "board-pane", "right-pane"] as const;
  const HEADINGS = { "projects-pane": "Проекты", "board-pane": "Доска", "right-pane": "Панель" } as const;
  const content = (pane: HTMLElement) => pane.querySelector<HTMLElement>('[data-part="content"]')!;

  it("ready → ошибка перезапроса: плашка поверх данных, данные видны, не error", () => {
    const onRetry = vi.fn();
    const s = tree(shell({ status: ALL({ kind: "ready", staleError: { details: "ECONNRESET", onRetry } }) }));
    for (const id of PANES) {
      const pane = s.q(id)!;
      const plaque = pane.querySelector<HTMLElement>('[data-part="stale"]')!;
      expect(plaque.getAttribute("role")).toBe("status");
      expect(plaque.textContent).toContain("Данные устарели");
      expect(plaque.textContent).toContain("Не удалось загрузить данные.");
      expect(plaque.textContent).toContain("ECONNRESET");
      expect(pane.querySelector('[role="alert"]')).toBeNull();
      expect(content(pane).hasAttribute("hidden")).toBe(false);
    }
    act(() => Array.from(s.q("board-pane")!.querySelectorAll("button")).find((b) => b.textContent === "Повторить")!.click());
    expect(onRetry).toHaveBeenCalledTimes(1);
    s.render(shell({}));
    expect(s.host.querySelector('[data-part="stale"]')).toBeNull();
  });
  it("empty с ошибкой перезапроса: сообщение о пустоте и плашка", () => {
    const s = tree(shell({ status: ALL({ kind: "empty", staleError: {} }) }));
    expect(s.q("board-pane")!.textContent).toContain("Нет задач для показа.");
    expect(s.q("board-pane")!.querySelector('[data-part="stale"]')).not.toBeNull();
  });
  it("loading: обёртка содержимого без hidden, рядом role=status «Загрузка…»; ready → loading → ready не мигает", () => {
    const s = tree(shell({}));
    for (const status of [{ kind: "loading" }, READY] as PaneStatus[]) {
      s.render(shell({ status: ALL(status) }));
      for (const id of PANES) expect(content(s.q(id)!).hasAttribute("hidden")).toBe(false);
    }
    s.render(shell({ status: ALL({ kind: "loading" }) }));
    for (const id of PANES) expect(s.q(id)!.querySelector('[role="status"]')!.textContent).toBe("Загрузка…");
  });

  for (const kind of ["empty", "error", "unconnected"] as const) {
    it.each(PANES)(`ready → ${kind}: фокус из %s переходит на заголовок области`, (id) => {
      const s = tree(shell({}));
      act(() => s.q(id)!.querySelector("input")!.focus());
      s.render(shell({ status: ALL({ kind } as PaneStatus) }));
      const active = document.activeElement as HTMLElement;
      expect(s.q(id)!.contains(active)).toBe(true);
      expect(active.hasAttribute("data-area-heading")).toBe(true);
      expect(active.getAttribute("tabindex")).toBe("-1");
      expect(active.textContent).toBe(HEADINGS[id]);
    });
  }
  it.each(["projects-pane", "right-pane"] as const)("сворачивание %s с фокусом внутри: фокус на подпись свёрнутой области", (id) => {
    const open = { leftCollapsed: false, rightCollapsed: false };
    const s = tree(shell({ panes: open }));
    act(() => s.q(id)!.querySelector("input")!.focus());
    s.render(shell({ panes: id === "projects-pane" ? { ...open, leftCollapsed: true } : { ...open, rightCollapsed: true } }));
    const active = document.activeElement as HTMLElement;
    expect(s.q(id)!.contains(active)).toBe(true);
    expect(active.getAttribute("data-part")).toBe("strip-label");
    expect(active.textContent).toBe(HEADINGS[id]);
  });
  it.each(["projects-pane", "right-pane"] as const)("фокус на самом заголовке %s переживает сворачивание и разворачивание", (id) => {
    const open = { leftCollapsed: false, rightCollapsed: false };
    const closed = id === "projects-pane" ? { ...open, leftCollapsed: true } : { ...open, rightCollapsed: true };
    const s = tree(shell({ panes: open }));
    act(() => s.q(id)!.querySelector("input")!.focus());
    s.render(shell({ panes: open, status: ALL({ kind: "empty" }) }));
    const focused = () => {
      const active = document.activeElement as HTMLElement;
      return [s.q(id)!.contains(active), active.getAttribute("data-part"), active.textContent];
    };
    expect(focused()).toEqual([true, "area-heading", HEADINGS[id]]);
    s.render(shell({ panes: closed, status: ALL({ kind: "empty" }) }));
    expect(focused()).toEqual([true, "strip-label", HEADINGS[id]]);
    s.render(shell({ panes: open }));
    expect(focused()).toEqual([true, "area-heading", HEADINGS[id]]);
  });
  it("фокус на «Повторить» переживает error → unconnected: уходит на заголовок", () => {
    const s = tree(shell({ status: ALL({ kind: "error", onRetry: () => undefined }) }));
    act(() => Array.from(s.q("board-pane")!.querySelectorAll("button")).find((b) => b.textContent === "Повторить")!.focus());
    s.render(shell({ status: ALL({ kind: "unconnected" }) }));
    expect((document.activeElement as HTMLElement).textContent).toBe("Доска");
  });
  it("фокус вне изменяющейся области не переносится; ready → loading оставляет его на месте", () => {
    const s = tree(shell({}));
    const outside = s.q("projects-pane")!.querySelector("input")!;
    act(() => outside.focus());
    s.render(shell({ status: { projects: READY, board: { kind: "empty" }, right: { kind: "unconnected" } } }));
    expect(document.activeElement).toBe(outside);
    s.render(shell({ status: ALL({ kind: "loading" }) }));
    expect(document.activeElement).toBe(outside);
    s.click("Свернуть правую панель");
    expect(document.activeElement).toBe(outside);
  });
});
