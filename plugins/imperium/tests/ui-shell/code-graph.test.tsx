// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { ProjectsPort } from "../../src/ui/ports.ts";
import { ProjectMap } from "../../src/ui/projects/project-map.tsx";
import { CodeGraphView } from "../../src/ui/projects/code-graph-view.tsx";
import { createBoardShared } from "../../src/ui/rpc/board-port.ts";
import { projectsPort } from "../../src/ui/rpc/projects-port.ts";
import { CodeGraphSettings } from "../../src/ui/settings/code-graph-settings.tsx";
import { click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(unmountAll);
const parts = [
  { key: "api", title: "Приём", dependsOn: ["store"] },
  { key: "store", title: "Склад", dependsOn: [] },
  { key: "journal", title: "Журнал", dependsOn: ["api"] },
];
const commit = "1234567890123456789012345678901234567890";
const builder = {
  id: "third", name: "Третий построитель", version: "2.0", license: "MIT", url: "https://example.test/third",
  enabled: true, state: "ready" as const, commit, builtAt: 1_767_225_600_000, bytes: 2048,
};
const graph = {
  builders: [builder], hasFileGraph: true,
  links: [{ from: "api", to: "store", count: 2, sample: [{ from: "api/import.ts", to: "store/index.ts", line: 12 }],
    confirmed: false, builders: ["third"] }],
};
const button = (where: ParentNode, name: string) => Array.from(where.querySelectorAll("button")).find(el => el.textContent === name);

it("схема показывает связи кода в обе стороны и открывает связанную часть", async () => {
  const { host } = mount(<CodeGraphView parts={parts} graph={graph}/>);
  const details = () => host.querySelector("[data-graph-detail]")!;
  expect(details().textContent).toContain("Зависит от");
  expect(details().textContent).toContain("Третий построитель");
  expect(details().textContent).toContain("api/import.ts:12 → store/index.ts");
  expect(host.querySelectorAll("[data-graph-arrow]")).toHaveLength(1);
  expect(details().textContent).not.toContain("Журнал");
  await click(button(details(), "Склад"));
  expect(details().textContent).toContain("Используют");
  expect(button(details(), "Приём")).toBeDefined();
});

it("без графа указывает источник модели и передаёт части сменной раскладке", () => {
  const layout = vi.fn(() => ({ width: 400, height: 300, nodes: [] }));
  const { host } = mount(<CodeGraphView parts={parts} graph={{ builders: [], hasFileGraph: false, links: [] }} layout={layout}/>);
  expect(layout.mock.calls[0]).toEqual([["api", "store", "journal"]]);
  expect(host.textContent).toContain("Граф ещё не построен");
  expect(host.querySelector("[data-graph-detail]")?.textContent).toContain("По карте модели");
});

it.each([
  ["building", "Строится"],
  ["stale", "Устарел, коммит 123456789"],
  ["failed", "Не удалось построить"],
] as const)("статус %s остаётся виден рядом с построителем", (state, expected) => {
  const { host } = mount(<CodeGraphView parts={parts} graph={{ ...graph, builders: [{ ...builder, state, reason: "Код 17" }] }}/>);
  expect(host.textContent).toContain(expected);
  if (state === "failed" || state === "stale") expect(host.textContent).toContain("Код 17");
});

it("установка ждёт согласия, команды направлены ровно одному построителю", async () => {
  const installed = { builders: [builder], editable: true };
  const call = vi.fn(async (_method: string, input: object) => ({ ok: true, value: "kind" in input ? installed
    : { ...installed, builders: [{ ...builder, state: "not_installed" as const }] } }));
  const port = projectsPort({ call }, { submit: vi.fn() }, createBoardShared(), () => {}).codeGraph!;
  const { host } = mount(<CodeGraphSettings projectId="p" port={port}/>);
  await until(() => expect(host.textContent).toContain("Третий построитель"));
  await click(button(host, "Установить"));
  expect(call.mock.calls).toEqual([["projects.code_graph", { projectId: "p" }]]);
  expect(host.textContent).toContain("2.0");
  expect(host.textContent).toContain("MIT");
  expect(host.querySelector("a")?.getAttribute("href")).toBe("https://example.test/third");
  await click(button(host, "Подтвердить установку"));
  await until(() => expect(call).toHaveBeenNthCalledWith(2, "projects.code_graph", { projectId: "p", kind: "install", builderId: "third", approved: true }));
  await click(host.querySelector("input"));
  await until(() => expect(call).toHaveBeenNthCalledWith(3, "projects.code_graph", { projectId: "p", kind: "enable", builderId: "third", enabled: false }));
  await click(button(host, "Перестроить"));
  await until(() => expect(call).toHaveBeenNthCalledWith(4, "projects.code_graph", { projectId: "p", kind: "rebuild", builderId: "third" }));
});

it("настройки сами обновляют данные и возвращают кнопку после перестройки", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const ready = { builders: [builder], editable: true };
    const read = vi.fn(async () => ready);
    const change = vi.fn(async () => ({ ...ready, builders: [{ ...builder, state: "building" as const }] }));
    const { host } = mount(<CodeGraphSettings projectId="p" port={{ read, change }}/>);
    await act(async () => {});
    await click(button(host, "Перестроить"));
    expect(host.textContent).toContain("Строится");
    expect(button(host, "Перестроить")?.disabled).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Готово");
    expect(button(host, "Перестроить")?.disabled).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("очередь, отсутствие сверки и скрытые примеры видны рядом со схемой", () => {
  const { host } = mount(<CodeGraphView parts={parts} graph={{
    ...graph, activity: "queued", freshness: "unchecked", hidden: 37,
    links: [{ ...graph.links[0]!, hidden: 1 }],
  }}/>);
  expect(host.textContent).toContain("В очереди");
  expect(host.textContent).toContain("Свежесть не проверена");
  expect(host.textContent).toContain("Скрыто примеров: 37");
  expect(host.textContent).toContain("ещё 1");
});

it("карта опрашивает очередь без отчётов и останавливает опрос после перестройки", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const saved = { commit, createdAt: 10, incomplete: false, stale: [], fingerprint: null,
      map: { overview: "Описание", parts: [], howTo: { build: null, run: null, check: null, install: null }, external: [], unread: [] } };
    const base = { bindingId: "b", checked: true, saved };
    const read = vi.fn<NonNullable<ProjectsPort["map"]>>(async () => ({ ...base, graph }));
    read.mockResolvedValueOnce({ ...base, graph: { ...graph, builders: [], links: [], hasFileGraph: false, activity: "queued" } });
    const { host } = mount(<ProjectMap projectId="p" port={{ map: read }}/>);
    await act(async () => {});
    expect(host.textContent).toContain("В очереди");
    expect(host.textContent).not.toContain("Не установлено");
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Готово");
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(read).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it("связи по файлу и по пакету Go занимают одну стрелку и различимы в подробностях", () => {
  const { host } = mount(<CodeGraphView parts={parts} graph={{
    ...graph, links: [graph.links[0]!, { ...graph.links[0]!, scope: "package",
      sample: [{ from: "api/import.go", to: "store/store.go", line: 2 }] }],
  }}/>);
  expect(host.textContent).toContain("Граф показывает связи кода. SQL не разбирается.");
  expect(host.querySelectorAll("[data-graph-arrow]")).toHaveLength(1);
  const details = host.querySelector("[data-graph-detail]")!;
  expect(details.textContent).toContain("Пакет Go");
  expect(details.textContent).toContain("api/import.go:2 → store/store.go");
  expect(details.textContent).toContain("api/import.ts:12 → store/index.ts");
});
