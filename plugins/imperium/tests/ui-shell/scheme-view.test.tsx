// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { createBoardShared } from "../../src/ui/rpc/board-port.ts";
import { projectsPort } from "../../src/ui/rpc/projects-port.ts";
import { SchemePanel } from "../../src/ui/projects/scheme-view.tsx";
import { click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
afterEach(unmountAll);

const overview = {
  title: "Как есть", composed: true, checked: true,
  nodes: [{ id: "b:api", title: "Веб", size: 2, target: { kind: "block" as const, id: "api" } },
    { id: "b:core", title: "Ядро", size: 1, target: { kind: "block" as const, id: "core" } }],
  links: [{ a: "b:api", b: "b:core", count: 90, back: 2, sample: [{ from: "web.ts", to: "api.ts", line: 12 }] }],
  placed: { width: 430, height: 220, nodes: [{ id: "b:api", x: 0, y: 0 }, { id: "b:core", x: 0, y: 150 }],
    lines: [{ a: "b:api", b: "b:core", count: 90, back: 2, points: [{ x: 100, y: 64 }, { x: 100, y: 150 }] }] },
};
const key = (node: Element, key: string) => act(async () => { node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });

it("фокус только выделяет, Enter открывает части, Назад возвращает и Esc снимает выбор", async () => {
  const parts = { ...overview, title: "Веб", nodes: [{ id: "p:api", title: "HTTP", size: 1 }], links: [], placed: null };
  const read = vi.fn(async (_id: string, selection?: unknown) => selection ? parts : overview);
  const { host } = mount(<SchemePanel projectId="p1" port={{ read }}/>);
  await until(() => expect(host.querySelector('[data-scheme-node="b:api"]')).not.toBeNull());
  const node = host.querySelector<HTMLElement>('[data-scheme-node="b:api"]')!;
  await act(async () => { node.focus(); });
  expect(node.getAttribute("data-selected")).toBe("true");
  expect(read).toHaveBeenCalledTimes(1);
  await key(node, "Escape");
  expect(node.getAttribute("data-selected")).toBe("false");
  await key(node, "Enter");
  await until(() => expect(host.textContent).toContain("HTTP"));
  expect(read).toHaveBeenNthCalledWith(2, "p1", { kind: "block", id: "api" }, false);
  await click(Array.from(host.querySelectorAll("button")).find(el => el.textContent === "Назад"));
  await until(() => expect(host.querySelector('[data-scheme-node="b:api"]')).not.toBeNull());
  expect(host.querySelector(".scheme-links details summary")?.textContent).toContain("90 / 2");
  expect(host.textContent).toContain("web.ts:12 → api.ts");
});

it("без принятой схемы показывает части и передаёт команду проекту", async () => {
  const read = vi.fn(async () => ({ ...overview, composed: false, placed: null,
    nodes: [{ id: "p:api", title: "HTTP", size: 2 }], links: [] }));
  const compose = vi.fn(async () => {});
  const { host } = mount(<SchemePanel projectId="p1" port={{ read, compose }}/>);
  await until(() => expect(host.textContent).toContain("HTTP"));
  await click(Array.from(host.querySelectorAll("button")).find(el => el.textContent === "Составить схему"));
  expect(compose).toHaveBeenCalledExactlyOnceWith("p1");
});

it("порт посылает строго пустой payload с областью проекта", async () => {
  const submit = vi.fn(async () => ({ kind: "answer" as const, result: { status: "ok" as const, entity_refs: [], event_id: null } }));
  const port = projectsPort({ call: vi.fn() }, { submit }, createBoardShared(), vi.fn());
  await port.scheme!.compose!("p1");
  expect(submit).toHaveBeenCalledExactlyOnceWith({
    commandId: expect.any(String), name: "project.scheme.compose", scope: { project: "p1" }, payload: {},
  }, { current: expect.any(Function), reload: expect.any(Function) });
});

it("на уровне из 60 частей после срока раскладки доступны все 400 связей", async () => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({ id: String(i), title: "Часть " + (i + 1), size: 2 }));
  const links = Array.from({ length: 400 }, (_, i) => ({
    a: String(Math.floor(i / 10)), b: String(Math.floor(i / 10) + 1 + i % 10), count: 1, back: 0,
    sample: [{ from: "api.ts", to: "store.ts", line: 29 }],
  }));
  const { host } = mount(<SchemePanel projectId="p1" port={{ read: async () => ({
    ...overview, nodes, links, placed: null, layoutIssue: "too_large",
  }) }}/>);
  await until(() => expect(host.textContent).toContain("Схема слишком большая. Связи доступны списком."));
  expect(host.querySelector("svg")).toBeNull();
  expect(host.textContent).toContain("Часть 60 · файлов: 2");
  expect(host.querySelectorAll(".scheme-links details summary")).toHaveLength(400);
  expect(host.querySelector(".scheme-links details summary")?.textContent).toBe("Часть 1 → Часть 2 · 1");
  expect(host.textContent).toContain("api.ts:29 → store.ts");
});

it("даёт выбрать предложение и показывает добавление, удаление и правку текстом", async () => {
  const proposals = [{ id: "r1", title: "Импорт" }, { id: "r2", title: "Доставка" }];
  const block = (key: string, title: string) => ({ key, title, purpose: "", parts: [] });
  const proposal = { conflicts: [], reasons: {}, diff: { blocks: {
    added: [block("new", "Новый")], removed: [block("old", "Старый")],
    changed: [{ before: block("api", "Приём"), after: block("api", "Веб-вход") }],
  }, rules: { added: [], removed: [], changed: [] } } };
  const read = vi.fn(async (_id: string, _selection?: unknown, _tests?: boolean, variant?: { kind: string; runId: string }) =>
    ({ ...overview, proposals, ...(variant?.kind === "difference" ? { difference: proposal } : {}),
      ...(variant?.kind === "proposed" ? { title: "Будущая схема" } : {}) }));
  const { host } = mount(<SchemePanel projectId="p1" port={{ read }}/>);
  const button = (text: string) => Array.from(host.querySelectorAll("button")).find(el => el.textContent === text);
  await until(() => expect(button("Как будет")).toBeDefined());
  await click(button("Как будет"));
  await until(() => expect(host.textContent).toContain("Будущая схема"));
  const request = host.querySelector("select")!;
  expect(Array.from(request.options, option => option.textContent)).toEqual(["Импорт", "Доставка"]);
  await act(async () => { request.value = "r2"; request.dispatchEvent(new Event("change", { bubbles: true })); });
  await click(button("Разница"));
  await until(() => expect(host.querySelectorAll("[data-scheme-change]").length).toBe(3));
  expect(Array.from(host.querySelectorAll("[data-scheme-change] strong"), el => el.textContent))
    .toEqual(["Добавлено", "Убрано", "Изменено"]);
  expect(read).toHaveBeenLastCalledWith("p1", undefined, false, { kind: "difference", runId: "r2" });
});

it("показывает два формата скачивания схемы", async () => {
  const { host } = mount(<SchemePanel projectId="p1" port={{ read: async () => overview }}/>);
  await until(() => expect(host.querySelector("[data-scheme-download] summary")?.textContent).toBe("Скачать"));
  expect(Array.from(host.querySelectorAll("[data-scheme-download] a"), a => [a.textContent, a.getAttribute("download")]))
    .toEqual([["Mermaid", "architecture.mmd"], ["LikeC4", "architecture.c4"]]);
});

it("показывает счётчики без наведения и на схеме из 15 связей", async () => {
  const links = Array.from({ length: 15 }, (_, i) => ({ a: "вход-" + i, b: "выход-" + i, count: i + 41, back: 0, sample: [] }));
  const { host } = mount(<SchemePanel projectId="p1" port={{ read: async () => ({ ...overview, links,
    placed: { ...overview.placed, lines: links.map((one, i) => ({ ...one, points: [{ x: 300, y: 30 + 36 * i }, { x: 415, y: 30 + 36 * i }] })) },
  }) }}/>);
  await until(() => expect(host.querySelectorAll(".scheme-edge")).toHaveLength(15));
  expect(Array.from(host.querySelectorAll(".scheme-count text"), node => node.textContent))
    .toEqual(["41", "42", "43", "44", "45", "46", "47", "48", "49", "50", "51", "52", "53", "54", "55"]);
});
