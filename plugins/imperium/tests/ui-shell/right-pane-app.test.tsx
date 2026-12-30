// @vitest-environment jsdom
// P4-06b: app.tsx подставляет правой панели настоящий порт поверх `useRpc()`, один на плагин (D774, п. 4).
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import setup from "../../app.tsx";
import { appStore } from "../../src/ui/shell/app-store.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ calls: [] as [string, unknown][], ports: [] as unknown[] }));

vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  // Хост вправе отдавать новый клиент на каждом рендере.
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({
    call: async (method: string, input: unknown) => {
      host.calls.push([method, input]);
      return { ok: false, code: "not_found" };
    },
  }),
}));

vi.mock("../../src/ui/rpc/right-pane.ts", async (original) => {
  const real = await original<typeof import("../../src/ui/rpc/right-pane.ts")>();
  return {
    rightPanePort: (...args: Parameters<typeof real.rightPanePort>) => {
      const port = real.rightPanePort(...args);
      host.ports.push(port);
      return port;
    },
  };
});

type Registration = { id?: string; component: () => ReactElement };

function register(withTabs: boolean) {
  const nav: Registration[] = [];
  const tabs: Registration[] = [];
  const slots = {
    navPanel: (reg: Registration) => void nav.push(reg),
    ...(withTabs ? { experimental_tab: (reg: Registration) => void tabs.push(reg) } : {}),
  };
  (setup as unknown as { setup: (a: unknown) => void }).setup({ slots });
  return { Panel: nav[0]!.component, tabs };
}

const roots: { root: Root; element: HTMLDivElement }[] = [];
const mount = async (Component: () => ReactElement) => {
  const element = document.body.appendChild(document.createElement("div"));
  const root = createRoot(element);
  roots.push({ root, element });
  await act(async () => root.render(<Component />));
  return element;
};
const reads = () => host.calls.filter(([method]) => ["view.task", "view.journal", "view.attention"].includes(method));

beforeEach(() => {
  host.calls.length = 0;
  host.ports.length = 0;
  act(() => {
    appStore.selectProject("p1");
    appStore.selectTask("t1");
  });
});
afterEach(() => {
  for (const { root, element } of roots.splice(0)) {
    act(() => root.unmount());
    element.remove();
  }
  act(() => {
    appStore.selectTask(null);
    appStore.selectProject(null);
  });
});

describe("правая панель в продукте", () => {
  // Вкладки BB показывает только значками (D1119): значок — свой у каждой и из набора BB (незнакомое имя BB заменяет значком
  // плагина), имя и подсказка — `title` и `tooltip` регистрации: из них BB берёт всплывающий текст и имя кнопки.
  it("у каждой правой вкладки свой значок из набора BB, имя и подсказка", () => {
    const tabs = register(true).tabs as unknown as { title: string; icon: string; tooltip?: string }[];
    expect(tabs.map(({ title, icon, tooltip }) => [title, icon, tooltip])).toStrictEqual([
      ["Задача", "ListTodo", "Задача"],
      ["Требуют решения", "MessageQuestion", "Требуют решения"],
      ["События", "Clock", "События"],
    ]);
  });

  it("каждая вкладка BB читает через клиент панели то, что выбрано", async () => {
    const { tabs } = register(true);
    const texts: string[] = [];
    for (const tab of tabs) texts.push((await mount(tab.component)).textContent!);
    expect(reads()).toEqual([
      ["view.task", { taskId: "t1" }],
      // Вкладка «Задача» читает и для шага (P4-14): своим портом и своей формой.
      ["view.task", { taskId: "t1" }],
      ["view.attention", { projectId: "p1" }],
      ["view.journal", { projectId: "p1" }],
    ]);
    for (const text of texts) {
      expect(text).toContain("не найдено или нет доступа.");
      expect(text).not.toContain("Источник не подключён");
    }
  });

  it("порт — один на плагин: повторные монтажи панели и вкладок нового не создают", async () => {
    const { Panel, tabs } = register(true);
    await mount(Panel);
    await mount(Panel);
    for (const tab of [...tabs, ...tabs]) await mount(tab.component);
    expect(host.ports).toHaveLength(1);
  });

  it("без правых вкладок BB тот же порт читает из оболочки", async () => {
    const { Panel } = register(false);
    const element = await mount(Panel);
    expect(reads()).toContainEqual(["view.task", { taskId: "t1" }]);
    expect(element.querySelector('[data-testid="right-pane"]')!.textContent).not.toContain("Источник не подключён");
    expect(host.ports).toHaveLength(1);
  });
});
