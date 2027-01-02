// @vitest-environment jsdom
// T1524: шапка S1 и раздел «Агенты» в смонтированной панели. `app.tsx` настоящий; BB отдаёт `useRpc()`; подписи команд
// проверяет настоящее ядро (owner-rpc-kit), чтения — литералы форм P3C-06.
import { act, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRosterOptions } from "../../src/core/application/view/roster-read.ts";
import { buttonNamed, click, createPanel, denied, mount, testid, unmountAll, until, type Panel } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
}));

beforeEach(() => vi.resetModules());
afterEach(() => {
  unmountAll();
  window.localStorage.clear();
});

const TEAM = {
  executors: { limit: 1, live: 0 }, reviewers: { limit: 1, live: null }, invalid: [],
  launch: { permissionMode: "accept-edits", allowedProjects: ["bb-1"], attestedProviders: ["claude-code"] },
};
const DIAGNOSTICS = {
  owner: { state: "configured" },
  start: { outcome: "ready", reason: null, journal: "ok", reconciled: true, mode: "normal", modeReason: null, storageSafeMode: null, bootId: "b1" },
  hold: { held: false, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0 },
  node: { nodeId: "node-7", admitted: true }, ownerProofEnabled: true, environment: [],
};

function server(panel: Panel) {
  const reads: Record<string, () => unknown> = {
    "view.board": () => ({
      nodes: [], tasks: [], projects: [], totals: { tasks: { total: 0, truncated: false } }, corrupt: { tasks: 0, events: 0 },
      localNode: { nodeId: "node-7", admission: "admitted", linkState: "up", confirmedAt: null },
    }),
    "projects.list": () => [],
    "projects.candidates": () => [],
    "view.create_targets": () => ({ targets: [], total: { total: 0, truncated: false } }),
    "view.team": () => TEAM,
    "view.diagnostics": () => DIAGNOSTICS,
    "view.roster_options": () => readRosterOptions(),
    "view.roles": () => [],
    "view.agents": () => [],
    "view.models": () => [],
  };
  const log: [string, unknown][] = [];
  const rpc = {
    call: async (method: string, input?: unknown): Promise<unknown> => {
      const read = reads[method];
      if (read === undefined) return panel.rpc.call(method, input);
      log.push([method, input]);
      return { ok: true, value: read() };
    },
  };
  return { rpc, reads, log, count: (method: string) => log.filter(([name]) => name === method).length };
}

async function open(panel = createPanel(), diagnostics: unknown = DIAGNOSTICS) {
  const api = server(panel);
  api.reads["view.diagnostics"] = () => diagnostics;
  host.rpc = api.rpc;
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let entry: { component: ComponentType<Record<string, unknown>> } | undefined;
  app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
  const Body = entry!.component;
  mount(<Body />);
  await until(() => expect(testid("imperium-root")!.textContent).toContain("Исполнителей одновременно"));
  return { panel, api };
}

const tab = (name: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('[data-part="sections"] [role="tab"]')).find((b) => b.textContent === name)!;
const tabs = () => Array.from(document.querySelectorAll('[data-part="sections"] [role="tab"]'), (b) => [b.textContent, b.getAttribute("aria-selected"), b.getAttribute("tabindex")]);
const heading = () => testid("section-heading")!.textContent;
const roster = () => document.querySelector<HTMLElement>('[data-part="roster"]');
const shown = (element: Element | null) => element !== null && element.closest("[hidden]") === null;
const arrow = (key: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });

describe("шапка в окне", () => {
  it("состав, расход и состояние запуска читаются настоящими чтениями; диагностика — своего узла", async () => {
    const t = await open();
    const text = testid("imperium-root")!.textContent!;
    expect(text).not.toContain("Расход: нет данных");
    for (const part of [ "Режим: правки без вопроса", "Запуск"]) expect(text).toContain(part);
    expect(t.api.log).toContainEqual(["view.diagnostics", {}]);
    expect(t.api.log).toContainEqual(["view.team", {}]);
  });

  it("«+» исполнителей: team.limits.set с показанными значениями, после ответа состав перечитан", async () => {
    const t = await open();
    const before = t.api.count("view.team");
    await click(tab("Настройки"));
    await click(document.querySelector<HTMLElement>('[data-part="launch-controls"] > summary'));
    await click(document.querySelector<HTMLElement>('[aria-label="Добавить исполнителя"]'));
    await click(buttonNamed("Подтвердить"));
    await until(() => expect(t.panel.of("team.limits.set")).toHaveLength(1));
    const [sent] = t.panel.of("team.limits.set");
    expect(sent).toMatchObject({ scope: {}, payload: { executors: 2, reviewers: 1, expected: { executors: 1, reviewers: 1 } } });
    expect(sent!).not.toHaveProperty("owner_proof");
    await until(() => expect(t.api.count("view.team")).toBeGreaterThan(before));
  });
});

describe("раздел «Агенты»", () => {
  it("рядом с «Доской»; до первого открытия состав агентов не читается", async () => {
    const t = await open();
    expect(tabs()).toEqual([["Доска", "true", "0"], ["Конвейеры", "false", "-1"], ["Отдельные задачи", "false", "-1"], ["Агенты", "false", "-1"], ["Настройки", "false", "-1"]]);
    expect(roster()).toBeNull();
    expect(t.api.count("view.agents")).toBe(0);
    expect(heading()).toBe("Доска");
  });

  it("открытие показывает раздел под его заголовком, доска скрыта, но не размонтирована; назад — состояние раздела цело", async () => {
    const t = await open();
    await until(() => expect(testid("board")).not.toBeNull());
    const board = testid("board");
    const runs = document.querySelector<HTMLElement>(".ip")!;
    expect(shown(runs)).toBe(true);
    await click(tab("Агенты"));
    await until(() => expect(t.api.count("view.agents")).toBe(1));
    expect(heading()).toBe("Агенты");
    expect(shown(roster())).toBe(true);
    expect(shown(testid("board"))).toBe(false);
    expect(testid("board")).toBe(board);
    const pane = roster();
    await click(tab("Доска"));
    expect(heading()).toBe("Доска");
    expect(shown(roster())).toBe(false);
    expect(shown(runs)).toBe(true);
    await click(tab("Отдельные задачи"));
    expect(shown(testid("board"))).toBe(true);
    expect(shown(runs)).toBe(false);
    await click(tab("Агенты"));
    expect(roster()).toBe(pane);
  });

  it("на широкой панели нажатие вкладки оставляет фокус на ней", async () => {
    await open();
    tab("Агенты").focus();
    await click(tab("Агенты"));
    expect(document.activeElement).toBe(tab("Агенты"));
  });

  it("стрелки переключают разделы и ведут фокус за выбранной вкладкой", async () => {
    await open();
    tab("Доска").focus();
    await arrow("ArrowRight");
    expect(document.activeElement).toBe(tab("Конвейеры"));
    await arrow("ArrowRight");
    expect(document.activeElement).toBe(tab("Отдельные задачи"));
    await arrow("ArrowRight");
    expect(document.activeElement).toBe(tab("Агенты"));
    expect(tabs()).toEqual([["Доска", "false", "-1"], ["Конвейеры", "false", "-1"], ["Отдельные задачи", "false", "-1"], ["Агенты", "true", "0"], ["Настройки", "false", "-1"]]);
    await arrow("ArrowLeft");
    expect(document.activeElement).toBe(tab("Отдельные задачи"));
    await arrow("ArrowLeft");
    expect(document.activeElement).toBe(tab("Конвейеры"));
    await arrow("ArrowLeft");
    expect(document.activeElement).toBe(tab("Доска"));
    expect(heading()).toBe("Доска");
  });

});

const PRINT = "f".repeat(64);
const OWN_NODE = { nodeId: "node-7", instanceUuid: "u1", identity: "ready", fingerprint: PRINT, admission: null, admitted: false };
const diagnosticsSection = () => document.querySelector<HTMLElement>('[data-part="diagnostics"]');

describe("раздел «Диагностика»", () => {
  it("операции владельца закрыты — первой остаётся доска; выбранный владельцем раздел потом не меняется", async () => {
    await open(createPanel(), { ...DIAGNOSTICS, ownerProofEnabled: false });
    await until(() => expect(heading()).toBe("Доска"));
    expect(diagnosticsSection()).toBeNull();
    await click(tab("Настройки"));
    expect(tabs()[4]).toEqual(["Настройки", "true", "0"]);
    await click(tab("Доска"));
    expect(heading()).toBe("Доска");
    expect(diagnosticsSection()).toBeNull();
  });

  it("операции открыты — первой доска; раздел показывает блоки тем же чтением", async () => {
    await open();
    expect(heading()).toBe("Доска");
    await click(tab("Настройки"));
    await until(() => expect(diagnosticsSection()!.textContent).toContain("Номер запуска: b1"));
    expect(shown(testid("board"))).toBe(false);
    // «Владельца» среди них нет: ключа и операций владельца в окне не показывают (D1219).
    expect(document.querySelectorAll('[data-part="diagnostics"] [data-block]')).toHaveLength(5);
  });

  it("строка удержания в шапке ведёт в раздел, фокус на его вкладке; без удержания кнопки нет", async () => {
    await open(createPanel(), { ...DIAGNOSTICS, hold: { held: true, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0 } });
    await until(() => expect(buttonNamed("Открыть «Настройки»")).toBeDefined());
    expect(document.querySelector('[data-part="s1-header"] [data-part="hold"]')).toBeNull();
    await click(buttonNamed("Открыть «Настройки»"));
    expect(heading()).toBe("Настройки");
    expect(document.activeElement).toBe(tab("Настройки"));
    expect(document.querySelector('[data-part="diagnostics"] [data-part="hold"]')!.textContent).toContain("Удержание эффектов включено");
  });

  it("без удержания кнопки перехода нет", async () => {
    await open();
    expect(buttonNamed("Открыть «Настройки»")).toBeUndefined();
  });

});

// T1537: на узкой панели «Диагностика», спрошенная из кнопки шага, должна оказаться на экране.
describe("переход в «Настройки» на узкой панели (T1537)", () => {
  /** Панель 560 px: видна одна область с переключателем. */
  class Narrow {
    constructor(private readonly tell: (entries: { contentRect: { width: number } }[]) => void) {}
    observe() { this.tell([{ contentRect: { width: 560 } }]); }
    disconnect() {}
  }
  beforeEach(() => void vi.stubGlobal("ResizeObserver", Narrow));
  afterEach(() => void vi.unstubAllGlobals());

  const HELD = { ...DIAGNOSTICS, hold: { held: true, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0 } };
  const choose = (label: string) => click(Array.from(testid("area-switch")!.querySelectorAll("button")).find((b) => b.textContent === label)!);
  const onScreen = () => ["projects", "board", "right"].filter((id) => !testid(`${id}-pane`)!.hidden);

  it.each([["Проекты", "projects"], ["Панель", "right"]])("из области «%s» шаг открывает центр, фокус на его заголовке", async (label, id) => {
    await open(createPanel(), HELD);
    const { appStore } = await import("../../src/ui/shell/app-store.ts");
    await choose(label);
    expect(onScreen()).toEqual([id]);
    // То же, что делает кнопка «Открыть «Настройки»» на карточке и во вкладке «Задача».
    await act(async () => appStore.askDiagnostics());
    expect(onScreen()).toEqual(["board"]);
    expect(heading()).toBe("Настройки");
    expect(document.activeElement).toBe(testid("section-heading"));
  });

  it("кнопка строки удержания в шапке из области «Проекты» открывает центр так же", async () => {
    await open(createPanel(), HELD);
    await until(() => expect(buttonNamed("Открыть «Настройки»")).toBeDefined());
    await choose("Проекты");
    await click(buttonNamed("Открыть «Настройки»"));
    expect(onScreen()).toEqual(["board"]);
    expect(document.activeElement).toBe(testid("section-heading"));
  });

  // D1143: вкладка раздела — тот же переход; «Доска» здесь уже выбрана.
  it.each([
    ["Проекты", "projects", "Агенты"], ["Проекты", "projects", "Настройки"], ["Проекты", "projects", "Доска"],
    ["Панель", "right", "Агенты"], ["Панель", "right", "Доска"],
  ])("из области «%s» (%s) нажатие вкладки «%s» открывает центр, фокус на заголовке раздела", async (label, id, section) => {
    await open();
    await choose(label);
    expect(onScreen()).toEqual([id]);
    await click(tab(section));
    expect(onScreen()).toEqual(["board"]);
    expect([heading(), tab(section).getAttribute("aria-selected")]).toEqual([section, "true"]);
    expect(document.activeElement).toBe(testid("section-heading"));
  });

  it("центр уже на экране — нажатие вкладки тоже ведёт на заголовок раздела", async () => {
    await open();
    tab("Агенты").focus();
    await click(tab("Агенты"));
    expect(document.activeElement).toBe(testid("section-heading"));
    expect(heading()).toBe("Агенты");
  });

  it("стрелки по вкладкам фокус из них не уводят и область не меняют", async () => {
    await open();
    await choose("Проекты");
    tab("Доска").focus();
    await arrow("ArrowRight");
    expect(document.activeElement).toBe(tab("Конвейеры"));
    await arrow("ArrowRight");
    expect(document.activeElement).toBe(tab("Отдельные задачи"));
    await arrow("ArrowRight");
    expect(document.activeElement).toBe(tab("Агенты"));
    await arrow("ArrowRight");
    expect(document.activeElement).toBe(tab("Настройки"));
    expect(onScreen()).toEqual(["projects"]);
  });

  it("центр уже на экране — фокус на вкладке раздела, как на широкой", async () => {
    await open(createPanel(), HELD);
    await until(() => expect(buttonNamed("Открыть «Настройки»")).toBeDefined());
    await click(buttonNamed("Открыть «Настройки»"));
    expect(document.activeElement).toBe(tab("Настройки"));
  });
});

it("в настройках есть отдельный граф кода, проект можно выбрать на месте", async () => {
  const { api } = await open();
  api.reads["projects.list"] = () => [{ id: "p1", name: "Сайт", rev: 1, bindings: [] }];
  api.reads["projects.code_graph"] = () => ({ editable: true, builders: [] });
  await click(tab("Настройки"));
  const summary = Array.from(document.querySelectorAll('[data-part="settings"] > details > summary'))
    .find(node => node.textContent === "Граф кода") as HTMLElement | undefined;
  expect(summary).toBeDefined();
  await click(summary);
  const section = summary!.parentElement!;
  await until(() => expect(section.querySelector(':scope > [data-part="graph-project"] select option[value=p1]')?.textContent).toBe("Сайт"));
  expect(api.count("projects.code_graph")).toBe(0);
  await act(async () => {
    const select = section.querySelector("select")!;
    select.value = "p1";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await until(() => expect(api.log).toContainEqual(["projects.code_graph", { projectId: "p1" }]));
});
