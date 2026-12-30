// @vitest-environment jsdom
// D1210: у вкладки со своей боковой панелью `Escape` — это «Back to app» BB, и BB пропускает нажатие, которое кто-то забрал
// (`defaultPrevented`). Здесь «BB увёл бы со страницы» — это `defaultPrevented === false` у дошедшего до окна события.
import { act, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DialogFrame } from "../../src/ui/board/dialog.tsx";
import { EscapeScope } from "../../src/ui/shell/escape.tsx";
import { buttonNamed, click, createPanel, mount, unmountAll, until, type Panel } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bb = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => bb.rpc!.call(method, input) }),
}));

beforeEach(() => vi.resetModules());
afterEach(() => {
  unmountAll();
  document.body.replaceChildren();
  window.localStorage.clear();
});

/** Нажатие там, где стоит фокус или на названном узле; `true` — BB увёл бы со страницы. */
async function escape(target: Element = document.activeElement ?? document.body): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  await act(async () => void target.dispatchEvent(event));
  return !event.defaultPrevented;
}
const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => act(async () => {
  field.focus();
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
});

describe("поле вне окна", () => {
  const view = () => mount(<EscapeScope><form><input name="title" /><textarea name="note" /></form><input type="search" name="find" /><select name="group"><option>нет</option></select><button type="button">кнопка</button></EscapeScope>).host;
  const field = (host: ParentNode, name: string) => host.querySelector<HTMLInputElement>(`[name="${name}"]`)!;

  it.each(["title", "note", "find", "group"])("%s: первый Escape только снимает фокус, набранное цело", async (name) => {
    const host = view();
    if (name !== "group") await type(field(host, name), "почта");
    else field(host, name).focus();
    expect(await escape()).toBe(false);
    expect(document.activeElement).toBe(document.body);
    expect(field(host, name).value).toBe(name === "group" ? "нет" : "почта");
  });

  it.each(["title", "note"])("набрано в %s: Escape вне поля никуда не уводит", async (name) => {
    const host = view();
    await type(field(host, name), "почта");
    field(host, name).blur();
    expect(await escape()).toBe(false);
    expect(await escape(host.querySelector("button")!)).toBe(false);
  });

  it.each([
    ["ничего не набрано", async () => undefined],
    ["набрано только в поиске — это отбор, а не форма", async (host: ParentNode) => type(field(host, "find"), "почта")],
    ["набранное стёрто", async (host: ParentNode) => { await type(field(host, "title"), "почта"); await type(field(host, "title"), "  "); }],
    ["форма уже принята: поле только для чтения", async (host: ParentNode) => { await type(field(host, "title"), "почта"); field(host, "title").readOnly = true; }],
  ])("%s — Escape вне поля уводит", async (_name, prepare) => {
    const host = view();
    await prepare(host);
    (document.activeElement as HTMLElement).blur();
    expect(await escape()).toBe(true);
  });

  it("чужое поле (BB) не трогают; пока наших деревьев нет, клавиша ничья", async () => {
    const foreign = document.body.appendChild(document.createElement("input"));
    view();
    foreign.focus();
    expect(await escape()).toBe(true);
    expect(document.activeElement).toBe(foreign);
    unmountAll();
    expect(await escape()).toBe(true);
  });
});

describe("поле в окне", () => {
  it("первый Escape оставляет окно и набранное, фокус — на окне; второй закрывает", async () => {
    const closed = vi.fn();
    const host = mount(<EscapeScope><DialogFrame title="Окно" onClose={closed}><form><textarea name="text" /></form></DialogFrame></EscapeScope>).host;
    const text = host.querySelector("textarea")!;
    await type(text, "поручение");
    expect(await escape()).toBe(false);
    expect([closed.mock.calls.length, document.activeElement, text.value]).toEqual([0, host.querySelector('[role="dialog"]'), "поручение"]);
    expect(await escape()).toBe(false);
    expect(closed).toHaveBeenCalledOnce();
  });
});

const task = { taskId: "t1", rev: 1, title: "Разбор", priority: 0, project: { id: "p1", name: "web" }, campaign: { id: "c1", title: "Запуск" }, phase: "ready", stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null, reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [] };

function server(panel: Panel) {
  const reads: Record<string, () => unknown> = {
    "view.board": () => ({ nodes: [], tasks: [task], projects: [], totals: { tasks: { total: 1, truncated: false } }, corrupt: { tasks: 0, events: 0 }, localNode: { nodeId: "node-7", admission: "admitted", linkState: "up", confirmedAt: null } }),
    "projects.list": () => [{ id: "p1", name: "web", rev: 1, bindings: [{ id: "b1", rev: 1, state: "active", refState: "ok", nodeId: "node-7", bbProjectId: "bb-1", admission: "admitted", sourceRef: null }] }],
    "projects.candidates": () => [{ id: "bb-new", name: "clone" }],
    "view.create_targets": () => ({ targets: [], total: { total: 0, truncated: false } }),
    "view.diagnostics": () => ({}),
  };
  return {
    call: async (method: string, input?: unknown): Promise<unknown> => {
      const read = reads[method];
      return read === undefined ? panel.rpc.call(method, input) : { ok: true, value: read() };
    },
  };
}

type Slot = ComponentType<Record<string, unknown>>;

async function registered() {
  bb.rpc = server(createPanel());
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let nav: { component: Slot; headerContent: Slot } | undefined;
  const tabs: { component: Slot }[] = [];
  app.setup({ slots: { navPanel: (given: typeof nav) => { nav = given; }, experimental_tab: (tab: { component: Slot }) => void tabs.push(tab) } });
  return { ...nav!, tabs };
}

describe("в продукте", () => {
  it("каждое дерево, которое монтирует BB, под стражем", async () => {
    const { component, headerContent, tabs } = await registered();
    for (const Tree of [component, headerContent, ...tabs.map((tab) => tab.component)]) {
      expect(mount(<Tree />).host.querySelector(":scope > [data-imperium-keys]")).not.toBeNull();
    }
  });

  it("форма кампании: Escape из поля не закрывает её и не уводит; пустой Escape — после «Закрыть»", async () => {
    const { component: Sidebar } = await registered();
    const host = mount(<Sidebar />).host.querySelector<HTMLElement>('[data-part=project-picker]')!;
    const select = host.querySelector("select")!;
    await until(() => expect(select.textContent).toContain("Сведения"));
    await act(async () => {
      select.value = "details";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(() => expect(buttonNamed("Сведения")).toBeDefined());
    await click(buttonNamed("Сведения"));
    await until(() => expect(buttonNamed("Создать кампанию")).toBeDefined());
    await click(buttonNamed("Создать кампанию"));
    const title = () => host.querySelector<HTMLInputElement>('[data-part="campaign"] input[name="title"]');
    await type(title()!, "Переезд");
    expect(await escape()).toBe(false);
    expect([document.activeElement, title()?.value]).toEqual([document.body, "Переезд"]);
    expect(await escape()).toBe(false);
    expect(title()?.value).toBe("Переезд");
    await click(buttonNamed("Закрыть"));
    (document.activeElement as HTMLElement).blur();
    expect(await escape()).toBe(true);
  });

  it("окно «Добавить существующий проект» в меню проектов: первый Escape снимает фокус с имени, второй закрывает", async () => {
    const { component: Sidebar } = await registered();
    const host = mount(<Sidebar />).host.querySelector<HTMLElement>('[data-part=project-picker]')!;
    const select = host.querySelector("select")!;
    await until(() => expect(select.textContent).toContain("Сведения"));
    await act(async () => {
      select.value = "details";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await until(() => expect(buttonNamed("Добавить существующий проект")).toBeDefined());
    await click(buttonNamed("Добавить существующий проект"));
    await until(() => expect(host.querySelector('dialog details summary')).not.toBeNull());
    await click(host.querySelector<HTMLElement>('dialog details summary'));
    const name = () => host.querySelector<HTMLInputElement>('[name="newName"]');
    await until(() => expect(name()).not.toBeNull());
    await type(name()!, "клон");
    expect(await escape()).toBe(false);
    expect([document.activeElement, name()?.value]).toEqual([host.querySelector('[role="dialog"]'), "клон"]);
    expect(await escape()).toBe(false);
    expect(name()).toBeNull();
  });
});

it.each([["task-window", false], ["decision", true]] as const)(
  "фокус на отмене в %s — preventScroll=%s",
  (part, preventScroll) => {
    const focus = vi.spyOn(HTMLButtonElement.prototype, "focus");
    try {
      const { host } = mount(<dialog open data-part={part}>
        <DialogFrame title="Подтверждение" onClose={vi.fn()}>
          <button type="button" data-part="cancel">Отмена</button>
        </DialogFrame>
      </dialog>);
      expect(document.activeElement).toBe(host.querySelector("button"));
      expect(focus).toHaveBeenCalledWith({ preventScroll });
    } finally {
      focus.mockRestore();
    }
  },
);
