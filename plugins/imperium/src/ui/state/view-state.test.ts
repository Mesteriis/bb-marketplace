import { describe, expect, it, vi } from "vitest";
import type { ViewSnapshot, ViewState, ViewStatePort } from "../ports.ts";
import { createUiStore, createViewPersistence, timeZoneOf } from "./view-state.ts";

const EMPTY = { projectId: null, filters: {}, panes: null };
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function server(initial: ViewSnapshot = { rev: 0, view: EMPTY }) {
  let current = initial;
  const saved: ViewState[] = [];
  const port: ViewStatePort = {
    load: async () => current,
    save: async (view) => {
      saved.push(view);
      current = { rev: current.rev + 1, view };
      return { rev: current.rev };
    },
  };
  return { port, saved };
}

describe("ui-store", () => {
  it("начало: вид пуст, задача не выбрана, связь «не подключено», сбоя сохранения нет", () => {
    expect(createUiStore().get()).toEqual({ view: EMPTY, selectedTaskId: null, connection: null, saveFailed: false, revision: null, reconnects: 0, diagnosticsAsked: 0, runCreationAsked: 0, launchSettingsAsked: false, search: "" });
  });
  it("выбор, фильтры, раскладка и задача меняют состояние и оповещают подписчиков", () => {
    const store = createUiStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.selectProject("p1");
    store.setFilter("host", ["h7"]);
    store.setPanes({ leftCollapsed: true, rightCollapsed: false });
    store.selectTask("t1");
    expect(listener).toHaveBeenCalledTimes(4);
    expect(store.get().view).toEqual({ projectId: "p1", filters: { host: ["h7"] }, panes: { leftCollapsed: true, rightCollapsed: false } });
    expect(store.get().selectedTaskId).toBe("t1");
  });
  it("повтор того же значения не оповещает; отписка работает", () => {
    const store = createUiStore();
    store.selectProject("p1");
    const listener = vi.fn();
    const off = store.subscribe(listener);
    store.selectProject("p1");
    store.setConnection(null);
    expect(listener).not.toHaveBeenCalled();
    off();
    store.selectProject("p2");
    expect(listener).not.toHaveBeenCalled();
  });
  it("пустой список значений убирает фильтр", () => {
    const store = createUiStore();
    store.setFilter("host", ["h7"]);
    store.setFilter("host", []);
    expect(store.get().view.filters).toEqual({});
  });
  it("прокрутка хранится локально и переживает новое хранилище", () => {
    let kept: Readonly<Record<string, number>> = {};
    const scrollStorage = { load: () => kept, save: (next: Readonly<Record<string, number>>) => { kept = next; } };
    createUiStore({ scrollStorage }).rememberScroll("board", 120);
    expect(createUiStore({ scrollStorage }).scrollOf("board")).toBe(120);
    expect(createUiStore().scrollOf("board")).toBe(0);
  });
});

describe("негодное значение вида не попадает в хранилище (P4-02b)", () => {
  const EDGE = "h".repeat(200);
  it.each([
    ["значение 201 знак", "host", ["h".repeat(201)]],
    ["пустое значение", "host", [""]],
    ["имя вне образца", "Хост", ["h1"]],
    ["101 значение", "host", Array.from({ length: 101 }, (_, i) => `h${i}`)],
  ])("фильтр: %s — отказ, вид прежний, несохранённого нет", (_name, filter, values) => {
    const store = createUiStore();
    const listener = vi.fn();
    store.subscribe(listener);
    expect(store.setFilter(filter, values)).toBe(false);
    expect([store.get().view, store.unsaved(), listener.mock.calls.length]).toEqual([EMPTY, false, 0]);
  });
  /** A view of exactly 16 384 characters without a saved layout. */
  function full() {
    const store = createUiStore();
    expect(store.setFilter("a", Array.from({ length: 79 }, () => EDGE))).toBe(true);
    const room = 16_384 - JSON.stringify(store.get().view).length - ',"b":["",""]'.length;
    expect(store.setFilter("b", ["y".repeat(100), "z".repeat(room - 100)])).toBe(true);
    expect(JSON.stringify(store.get().view).length).toBe(16_384);
    return store;
  }
  it("26. раскладка сверх 16 384 знаков — отказ без сбоя сохранения, следующий выбор проекта сохраняется", async () => {
    const { port, saved } = server();
    const store = full();
    createViewPersistence(store, port).connect();
    await flush();
    const before = store.get().view;
    expect(store.setPanes({ leftCollapsed: false, rightCollapsed: false })).toBe(false);
    expect([store.get().view, store.get().saveFailed]).toEqual([before, false]);
    expect(store.selectProject("p")).toBe(true);
    await flush();
    expect([saved.at(-1)!.projectId, saved.at(-1)!.panes, store.get().saveFailed, store.unsaved()]).toEqual(["p", null, false, false]);
  });
  it("годная раскладка принимается, повтор той же — тоже успех", () => {
    const store = createUiStore();
    expect(store.setPanes({ leftCollapsed: true, rightCollapsed: false })).toBe(true);
    expect(store.setPanes({ leftCollapsed: true, rightCollapsed: false })).toBe(true);
    expect(store.get().view.panes).toEqual({ leftCollapsed: true, rightCollapsed: false });
  });
  it("имя фильтра, совпадающее со свойством объекта, — обычное имя", () => {
    const store = createUiStore();
    expect(store.setFilter("constructor", ["c1"])).toBe(true);
    expect(store.get().view.filters).toEqual({ constructor: ["c1"] });
  });
  it.each(["__proto__", "toString"])("25. setFilter(%s) — отказ, вид прежний, прототип объекта фильтров не изменён", (name) => {
    const store = createUiStore();
    expect(store.setFilter(name, ["x"])).toBe(false);
    const { filters } = store.get().view;
    expect([Object.keys(filters), Object.getPrototypeOf(filters) === Object.prototype]).toEqual([[], true]);
  });
  it.each([
    ["значения", ["v1"]],
    ["что угодно большого размера", Array.from({ length: 5000 }, () => EDGE)],
  ])("имя фильтра __proto__ (%s) — отказ, вид прежний", (_name, values) => {
    const store = createUiStore();
    expect(store.setFilter("__proto__", values)).toBe(false);
    expect([Object.keys(store.get().view.filters), store.unsaved()]).toEqual([[], false]);
  });
  it("ключ __proto__ в виде из порта не берётся, остальные фильтры берутся", () => {
    const store = createUiStore();
    store.hydrate({ projectId: "p1", filters: JSON.parse('{"__proto__":["x"],"host":["h7"]}'), panes: null });
    expect(Object.keys(store.get().view.filters)).toEqual(["host"]);
    expect(store.setFilter("kind", ["k1"])).toBe(true);
  });
  it("на границе — принято: 200 знаков и 100 значений", () => {
    const store = createUiStore();
    expect(store.setFilter("host", [EDGE])).toBe(true);
    expect(store.setFilter("kind", Array.from({ length: 100 }, (_, i) => `k${i}`))).toBe(true);
  });
  it.each(["p".repeat(201), ""])("проект «%s» — отказ, прежний остаётся", (bad) => {
    const store = createUiStore();
    expect(store.selectProject("p1")).toBe(true);
    expect(store.selectProject(bad)).toBe(false);
    expect(store.get().view.projectId).toBe("p1");
  });
  it("фильтр, с которым вид стал бы длиннее 16 384 знаков, — отказ, вид прежний", () => {
    const store = createUiStore();
    const long = Array.from({ length: 79 }, () => EDGE);
    expect(store.setFilter("a", long)).toBe(true);
    const before = store.get().view;
    expect(store.setFilter("b", [EDGE, EDGE])).toBe(false);
    expect(store.get().view).toBe(before);
    expect(JSON.stringify(before).length).toBeLessThanOrEqual(16_384);
  });
  it("вид из порта с негодной частью: берутся только годные поля и фильтры", () => {
    const store = createUiStore();
    store.hydrate({ projectId: "p".repeat(201), filters: { host: ["h7"], bad: ["x".repeat(201)] }, panes: null, timeZone: "Mars/Phobos" });
    expect(store.get().view).toEqual({ projectId: null, filters: { host: ["h7"] }, panes: null });
  });
});

describe("поиск, ревизия и пояс (P4-02b)", () => {
  it("строка поиска вне вида: 300 знаков не меняют фильтры и не сохраняются", async () => {
    const { port, saved } = server();
    const store = createUiStore();
    createViewPersistence(store, port).connect();
    store.setFilter("host", ["h7"]);
    await flush();
    store.setSearch("я".repeat(300));
    await flush();
    expect(store.get().search).toHaveLength(300);
    expect([store.get().view.filters, saved.length, store.get().saveFailed]).toEqual([{ host: ["h7"] }, 1, false]);
  });
  it("ревизия в хранилище вне вида; повтор не оповещает", () => {
    const store = createUiStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.setRevision(3, false);
    store.setRevision(3, false);
    expect([store.get().revision, listener.mock.calls.length, store.unsaved()]).toEqual([3, 1, false]);
  });
  it("вид без поля пояса: поля целы, пояс Europe/Madrid", () => {
    const store = createUiStore();
    store.hydrate(JSON.parse('{"projectId":"p1","filters":{},"panes":null}'));
    expect(store.get().view).toEqual({ projectId: "p1", filters: {}, panes: null });
    expect(timeZoneOf(store.get().view)).toBe("Europe/Madrid");
  });
  it("годный пояс уходит в сохранённое", async () => {
    const { port, saved } = server();
    const store = createUiStore();
    createViewPersistence(store, port).connect();
    await flush();
    expect(store.setTimeZone("Asia/Tokyo")).toBe(true);
    await flush();
    expect(JSON.stringify(saved.at(-1))).toContain('"timeZone":"Asia/Tokyo"');
    expect(timeZoneOf(store.get().view)).toBe("Asia/Tokyo");
  });
  it.each(["Mars/Phobos", "", "A".repeat(65)])("пояс «%s» — отказ, прежний остаётся", (bad) => {
    const store = createUiStore();
    store.setTimeZone("Asia/Tokyo");
    expect(store.setTimeZone(bad)).toBe(false);
    expect(timeZoneOf(store.get().view)).toBe("Asia/Tokyo");
  });
});

describe("сохранение вида через порт", () => {
  it("изменение пользователя уходит в save целиком; прокрутка, задача и связь в порт не попадают", async () => {
    const { port, saved } = server();
    const store = createUiStore();
    createViewPersistence(store, port).connect();
    await flush();
    store.selectProject("p1");
    store.selectTask("t1");
    store.rememberScroll("board", 50);
    store.setConnection({ state: "live", lastConfirmedAt: null });
    await flush();
    expect(saved).toEqual([{ projectId: "p1", filters: {}, panes: null }]);
  });
  it("новое хранилище получает сохранённый вид и не пишет его обратно", async () => {
    const view = { projectId: "p1", filters: { host: ["h7"] }, panes: { leftCollapsed: true, rightCollapsed: false } };
    const { port, saved } = server({ rev: 3, view });
    const store = createUiStore();
    createViewPersistence(store, port).connect();
    await flush();
    expect(store.get().view).toEqual(view);
    expect(saved).toEqual([]);
  });
  it("изменение во время загрузки побеждает загруженное поле, остальные поля берутся с сервера", async () => {
    const { port, saved } = server({ rev: 3, view: { projectId: "old", filters: { host: ["h1"] }, panes: null } });
    const store = createUiStore();
    createViewPersistence(store, port).connect();
    store.selectProject("new");
    await flush();
    expect(store.get().view).toEqual({ projectId: "new", filters: { host: ["h1"] }, panes: null });
    expect(saved).toEqual([{ projectId: "new", filters: { host: ["h1"] }, panes: null }]);
  });
  it("сбой загрузки виден, чужое сохранённое не затирается; следующая правка повторяет загрузку и сливает", async () => {
    const { port, saved } = server({ rev: 3, view: { projectId: "old", filters: { host: ["h1"] }, panes: null } });
    let down = true;
    const store = createUiStore();
    createViewPersistence(store, { save: port.save, load: async () => { if (down) throw new Error("rpc"); return port.load(); } }).connect();
    await flush();
    expect(store.get().saveFailed).toBe(true);
    store.setPanes({ leftCollapsed: true, rightCollapsed: true });
    await flush();
    expect(saved).toEqual([]);
    down = false;
    store.selectProject("new");
    await flush();
    expect(saved).toEqual([{ projectId: "new", filters: { host: ["h1"] }, panes: { leftCollapsed: true, rightCollapsed: true } }]);
    expect(store.get().saveFailed).toBe(false);
  });
  it("сбой записи виден и не теряет правку: она уходит со следующей", async () => {
    const { port, saved } = server();
    let down = true;
    const store = createUiStore();
    createViewPersistence(store, { load: port.load, save: async (v) => { if (down) throw new Error("quota"); return port.save(v); } }).connect();
    store.selectProject("p1");
    await flush();
    expect(store.get().saveFailed).toBe(true);
    down = false;
    store.setFilter("host", ["h7"]);
    await flush();
    expect(saved.at(-1)).toEqual({ projectId: "p1", filters: { host: ["h7"] }, panes: null });
    expect(store.get().saveFailed).toBe(false);
  });
  it("записи идут по очереди: пока первая не завершилась, вторая не отправлена; итог — последнее значение", async () => {
    const calls: ViewState[] = [];
    let release: () => void = () => undefined;
    const store = createUiStore();
    createViewPersistence(store, {
      load: async () => ({ rev: 0, view: EMPTY }),
      save: (v) => { calls.push(v); return new Promise((resolve) => { release = () => resolve({ rev: calls.length }); }); },
    }).connect();
    await flush();
    store.selectProject("p1");
    await flush();
    store.selectProject("p2");
    store.selectProject("p3");
    await flush();
    expect(calls.map((v) => v.projectId)).toEqual(["p1"]);
    release();
    await flush();
    expect(calls.map((v) => v.projectId)).toEqual(["p1", "p3"]);
    release();
    await flush();
    expect(calls).toHaveLength(2);
  });
  it("локальная реализация с peek применяется сразу, до ответа load", () => {
    const view = { projectId: "p1", filters: {}, panes: { leftCollapsed: true, rightCollapsed: false } };
    const store = createUiStore();
    createViewPersistence(store, { peek: () => ({ rev: 0, view }), load: async () => ({ rev: 0, view }), save: async () => ({ rev: 1 }) });
    expect(store.get().view).toEqual(view);
  });
  it("два дерева подключают одно сохранение: запись одна; после отключения обоих правки не пишутся", async () => {
    const { port, saved } = server();
    const store = createUiStore();
    const persistence = createViewPersistence(store, port);
    const a = persistence.connect();
    const b = persistence.connect();
    await flush();
    a();
    store.selectProject("p1");
    await flush();
    expect(saved).toHaveLength(1);
    b();
    store.selectProject("p2");
    await flush();
    expect(saved).toHaveLength(1);
  });
});

// D1036: выбранная задача принадлежит проекту. Сменился проект — задача снимается той же записью состояния.
describe("смена проекта снимает выбранную задачу", () => {
  const chosen = () => {
    const store = createUiStore();
    store.selectProject("p1");
    store.selectTask("t1");
    return store;
  };
  /** Состояния, которые увидели подписчики: промежуточного «новый проект, старая задача» быть не должно. */
  const seen = (store: ReturnType<typeof createUiStore>) => {
    const states: [string | null, string | null][] = [];
    store.subscribe(() => void states.push([store.get().view.projectId, store.get().selectedTaskId]));
    return states;
  };

  it.each([["другой проект", "p2"], ["все проекты", null]])("выбор: %s — одна запись, задача не выбрана", (_name, next) => {
    const store = chosen();
    const states = seen(store);
    store.selectProject(next);
    expect(states).toEqual([[next, null]]);
  });

  it("тот же проект — задача остаётся", () => {
    const store = chosen();
    store.selectProject("p1");
    expect(store.get().selectedTaskId).toBe("t1");
  });

  it("отклонённый проект ничего не меняет", () => {
    const store = chosen();
    expect(store.selectProject("p".repeat(201))).toBe(false);
    expect(store.get().selectedTaskId).toBe("t1");
  });

  it.each([["с другим проектом — снимает", "p2", null], ["с тем же проектом — оставляет", "p1", "t1"]])("загрузка вида %s", (_name, projectId, task) => {
    const store = chosen();
    const states = seen(store);
    // Проект, выбранный пользователем и ещё не сохранённый, загрузка не перебивает: вид берётся в нетронутое хранилище.
    store.saved(store.get().view);
    store.hydrate({ projectId, filters: {}, panes: null });
    expect(states).toEqual([[projectId, task]]);
  });

  it("внешнее обновление вида (перечитанный снимок) снимает задачу прежнего проекта", async () => {
    const store = createUiStore();
    const { port } = server({ rev: 3, view: { ...EMPTY, projectId: "p1" } });
    const release = createViewPersistence(store, port).connect();
    await flush();
    store.selectTask("t1");
    release();
    await port.save({ ...EMPTY, projectId: "p2" });
    createViewPersistence(store, port).connect();
    await flush();
    expect([store.get().view.projectId, store.get().selectedTaskId]).toEqual(["p2", null]);
  });

  it("переход к задаче другого проекта: сначала проект, потом задача — обе на месте", () => {
    const store = chosen();
    store.selectProject("p2");
    store.selectTask("t9");
    expect([store.get().view.projectId, store.get().selectedTaskId]).toEqual(["p2", "t9"]);
  });
});
