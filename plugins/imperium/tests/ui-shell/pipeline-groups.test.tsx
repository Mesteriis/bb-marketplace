// @vitest-environment jsdom
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { pipelinePort } from "../../src/ui/rpc/pipeline-port.ts";
import { createHeaderSlot, HeaderSlot } from "../../src/ui/pipeline/header-slot.tsx";
import { ImperiumHeaderRoot } from "../../src/ui/root.tsx";
import { ImperiumApp } from "../../src/ui/shell/imperium-app.tsx";
import type { DataPorts } from "../../src/ui/shell/data-ports.ts";
import { createUiStore } from "../../src/ui/state/view-state.ts";
import { click, mount, unmountAll } from "./owner-rpc-kit.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const group = { id: "ab", name: "Окна и отчёты", archivedAt: null, projectIds: ["p1", "p2"] };
const projects = [
  { projectId: "p1", name: "Альфа" }, { projectId: "p2", name: "Бета" }, { projectId: "p3", name: "Гамма" },
].map((p) => ({ ...p, bindings: [{ state: "active", refState: "ok", nodeId: "local" }] }));

const rows = [
  { runId: "idea-a", projectId: "p1", projectName: "Альфа", title: "Идея Альфы" },
  { runId: "question-b", projectId: "p2", projectName: "Бета", title: "Вопрос Беты" },
  { runId: "pause-b", projectId: "p2", projectName: "Бета", title: "Пауза Беты" },
  { runId: "idea-c", projectId: "p3", projectName: "Гамма", title: "Идея Гаммы" },
].map((row) => ({ ...row, state: "backlog", now: { kind: "backlog" }, pipelineId: "development", pipelineName: "Разработка", rev: 1 }));

type GroupsFixture = { available: boolean; installed?: boolean; groups: (Omit<typeof group, "archivedAt"> & { archivedAt: number | null })[] };

function world(initial: GroupsFixture = { available: true, groups: [group] }, options: {
  names?: boolean;
  failGroups?: boolean;
  separateHeader?: boolean;
  outsideQuestions?: number;
} = {}) {
  let groups = initial;
  let seq = 0;
  const submit = vi.fn(async (_command: unknown) => ({ kind: "answer", result: { status: "ok", result: { run_id: "question-b" } } }));
  const call = vi.fn(async (method: string, input: { projectIds?: string[]; projectId?: string; runId?: string } = {}) => {
    const chosen = rows.filter((row) => input.projectIds?.includes(row.projectId) ?? (!input.projectId || input.projectId === row.projectId));
    switch (method) {
      case "view.groups": {
        if (options.failGroups) throw new Error("нет ответа");
        return { ok: true, value: groups };
      }
      case "view.changes": return { ok: true, value: { seq: ++seq, runs: [], list: true, pipelines: false } };
      case "view.pipelines": return { ok: true, value: { pipelines: [{ pipelineId: "development", name: "Разработка", version: 1, state: "active" }] } };
      case "view.cards": return { ok: true, value: {
        cards: chosen.filter((row) => row.runId === "pause-b").map((row) => ({
          ...row, cardId: "card-b", runTitle: row.title, title: "Карточка Беты", state: "work", round: 1, no: 1, label: "Интерфейс",
        })), ideas: chosen.filter((row) => row.runId.startsWith("idea")), now: 0,
        otherQuestions: chosen.length < rows.length ? options.outsideQuestions ?? 0 : 0,
        questions: chosen.filter((row) => row.runId === "question-b").map((row) => ({ ...row, runTitle: row.title, waiting: { reason: "result_ready", actions: [] } })),
        paused: chosen.filter((row) => row.runId === "pause-b").map((row) => ({ ...row, runTitle: row.title })),
      } };
      case "view.runs": return { ok: true, value: { runs: chosen } };
      case "view.run": return { ok: true, value: { now: 0, stages: [], cards: [], run: {
        ...rows.find((row) => row.runId === input.runId), version: 1, text: "Описание", state: "backlog",
      } } };
      default: throw Error(method);
    }
  });
  const pipe = pipelinePort({ call } as never, { submit } as never);
  const availableProjects = options.names ? [...projects, { projectId: "p4", name: "Отчёты" }].map((project, index) => ({
    ...project, name: "Отчёты", bindings: [{
      state: "active", refState: "ok", nodeId: "local", path: ["/a/app", "/b/app", "/c/tools"][index],
      repository: index === 3 ? "https://git.example/work/reporting" : null,
    }],
  })) : projects;
  const data = {
    projects: {
      list: async () => ({ nodes: [], projects: availableProjects }),
      ideas: async () => ({ path: "/Projects/Идеи", pipelineIds: ["new-project"] }),
    },
    board: {}, campaign: {}, actions: {},
  } as unknown as DataPorts;
  function open() {
    const store = createUiStore();
    const header = options.separateHeader ? createHeaderSlot() : null;
    if (header) mount(<ImperiumHeaderRoot header={header} />);
    return mount(<HeaderSlot.Provider value={header}>
      <ImperiumApp store={store} pipeline={pipe} data={data} projectsInHost rightMode="host" />
    </HeaderSlot.Provider>);
  }
  open();
  return { open, call, submit, signal: pipe.signal, groups: (value: GroupsFixture) => { groups = value; } };
}

async function until(check: () => void) {
  await vi.waitFor(async () => {
    await act(async () => { await Promise.resolve(); });
    check();
  }, { interval: 20, timeout: 3000 });
}

const picker = () => document.querySelector<HTMLSelectElement>('[data-part="project-picker"] select')!;
const area = () => document.querySelector(".ip")!;
const button = (label: string) => Array.from(area().querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
const choose = async (target: HTMLSelectElement, value: string) => act(async () => {
  target.value = value;
  target.dispatchEvent(new Event("change", { bubbles: true }));
});

afterEach(() => {
  unmountAll();
  localStorage.clear();
});

it("выбирает одну область для доски и списка, сохраняет её при возврате и открывает исключённый проект из общего списка", async () => {
  const { call, groups, signal } = world();
  await until(() => expect(picker().textContent).toContain("Окна и отчёты"));
  expect(picker().value).toBe("all");
  expect(call).toHaveBeenCalledWith("view.cards", {});
  await choose(picker(), "group:ab");
  await until(() => expect(area().textContent).toContain("Идея Альфы"));
  expect(call).toHaveBeenCalledWith("view.cards", { projectIds: ["p1", "p2"] });
  expect(area().textContent).toContain("Бета · Вопрос Беты");
  expect(area().textContent).toContain("Бета · Пауза Беты");
  expect(area().querySelector('[data-pipe-card="card-b"] small:last-of-type')?.textContent).toBe("Бета");
  expect(area().textContent).not.toContain("Гамма");
  await act(async () => signal());
  expect(call.mock.calls.filter(([method]) => method === "view.groups")).toEqual([["view.groups", {}]]);
  await click(button("Список заявок"));
  await until(() => expect(call).toHaveBeenCalledWith("view.runs", { projectIds: ["p1", "p2"] }));
  await click(document.querySelector<HTMLButtonElement>("button.ip-row"));
  await until(() => expect(area().querySelector("h2")?.textContent).toBe("Идея Альфы"));
  await click(button("‹ Все заявки"));
  await until(() => expect(area().textContent).toContain("Вопрос Беты"));
  expect(picker().value).toBe("group:ab");
  groups({ available: true, groups: [{ ...group, projectIds: ["p1"] }] });
  await choose(picker(), "refresh-groups");
  await until(() => {
    expect(call).toHaveBeenCalledWith("view.runs", { projectIds: ["p1"] });
    expect(area().textContent).toContain("Идея Альфы");
    expect(area().textContent).not.toContain("Вопрос Беты");
  });
  await choose(picker(), "all");
  await until(() => expect(area().textContent).toContain("Идея Гаммы"));
  expect(area().textContent).toContain("Вопрос Беты");
});

it.each([
  [{ available: true, groups: [{ ...group, archivedAt: 123 }] }, "Группа архивирована."],
  [{ available: true, groups: [] }, "Группа больше недоступна."],
  [{ available: false, groups: [] }, "Группы Workspaces недоступны."],
] as const)("сохраняет выбранную группу при потере доступа", async (snapshot, notice) => {
  const { call, groups } = world();
  await until(() => expect(picker().textContent).toContain("Окна и отчёты"));
  await choose(picker(), "group:ab");
  await until(() => expect(call).toHaveBeenCalledWith("view.cards", { projectIds: ["p1", "p2"] }));
  groups({ ...snapshot, groups: [...snapshot.groups] });
  await choose(picker(), "refresh-groups");
  await until(() => expect(area().textContent).toContain(notice));
  expect(picker().value).toBe("group:ab");
  expect(area().textContent).not.toContain("Вопрос Беты");
  expect(area().textContent).not.toContain("Идея Гаммы");
  await click(button("Все проекты"));
  await until(() => expect(picker().value).toBe("all"));
});

it("принимает только явно выбранный проект группы, даже если ранее создавали заявку в другом проекте", async () => {
  localStorage.setItem("imperium.run.project", "p1");
  const { submit } = world();
  await until(() => expect(picker().textContent).toContain("Окна и отчёты"));
  await choose(picker(), "group:ab");
  await until(() => expect(button("＋ Создать заявку")).toBeDefined());
  await click(button("＋ Создать заявку"));
  await until(() => expect(area().querySelector('dialog select[name="project"] option[value="p2"]')).not.toBeNull());
  const project = area().querySelector<HTMLSelectElement>('dialog select[name="project"]')!;
  expect(project.value).toBe("");
  expect(project.querySelector('option[value="p3"]')).toBeNull();
  const field = area().querySelector<HTMLTextAreaElement>("dialog textarea")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Новая заявка Беты");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button("В бэклог")?.disabled).toBe(true);
  await choose(project, "p2");
  await click(button("В бэклог"));
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit.mock.calls[0]?.[0]).toMatchObject({
    name: "pipeline.run.create", scope: { project: "p2" }, payload: { title: "Новая заявка Беты", start: false },
  });
});

it("без Workspaces остаётся общий режим с прежними запросами", async () => {
  const { call } = world({ available: false, groups: [] });
  await until(() => expect(area().textContent).toContain("Идея Гаммы"));
  expect(call).toHaveBeenCalledWith("view.groups", {});
  expect(call).toHaveBeenCalledWith("view.cards", {});
  expect(picker().textContent).not.toContain("Окна и отчёты");
  expect(picker().value).toBe("all");
});

it("восстанавливает группу после переоткрытия с новым хранилищем и сообщает, если её удалили", async () => {
  const { open, call, groups } = world();
  await until(() => expect(picker().textContent).toContain("Окна и отчёты"));
  await choose(picker(), "project:p3");
  await choose(picker(), "group:ab");
  await until(() => expect(call).toHaveBeenCalledWith("view.cards", { projectIds: ["p1", "p2"] }));
  unmountAll();
  call.mockClear();
  open();
  await until(() => expect(call).toHaveBeenCalledWith("view.cards", { projectIds: ["p1", "p2"] }));
  expect(picker().value).toBe("group:ab");
  expect(call).not.toHaveBeenCalledWith("view.cards", {});
  unmountAll();
  groups({ available: true, installed: true, groups: [] });
  open();
  await until(() => expect(area().textContent).toContain("Группа больше недоступна."));
  expect(picker().value).toBe("group:ab");
  await click(button("Все проекты"));
  unmountAll();
  open();
  await until(() => expect(area().textContent).toContain("Идея Гаммы"));
  expect(picker().value).toBe("all");
});

it.each([
  ["＋ Создать заявку", 'dialog select[name="project"]'],
  ["＋ Идея", 'form.ip-idea select[aria-label="Проект"]'],
])("различает одноимённые проекты в форме «%s»", async (label, selector) => {
  const sameNames = { ...group, projectIds: ["p1", "p2", "p3", "p4"] };
  world({ available: true, installed: true, groups: [sameNames] }, { names: true });
  await until(() => expect(picker().textContent).toContain("Окна и отчёты"));
  await choose(picker(), "group:ab");
  await until(() => expect(button(label)).toBeDefined());
  await click(button(label));
  await until(() => {
    const select = area().querySelector<HTMLSelectElement>(selector);
    expect(select?.querySelector('option[value="p1"]')?.textContent).toBe("Отчёты — /a/app");
    expect(select?.querySelector('option[value="p2"]')?.textContent).toBe("Отчёты — /b/app");
    expect(select?.querySelector('option[value="p3"]')?.textContent).toBe("Отчёты — tools");
    expect(select?.querySelector('option[value="p4"]')?.textContent).toBe("Отчёты — p4");
  });
  const search = area().querySelector<HTMLInputElement>("dialog input[type=search]");
  if (search) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Отчёты");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(area().querySelector<HTMLSelectElement>(selector)?.size).toBe(6);
  }
});

it("архив отключает обычное создание даже в отдельной шапке; обсуждение нового проекта доступно", async () => {
  const { groups } = world(undefined, { separateHeader: true });
  await until(() => expect(picker().textContent).toContain("Окна и отчёты"));
  await choose(picker(), "group:ab");
  groups({ available: true, installed: true, groups: [{ ...group, archivedAt: 123 }] });
  await choose(picker(), "refresh-groups");
  await until(() => expect(area().textContent).toContain("Группа архивирована."));
  const headerCreate = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-part="imperium-header"] button'))
    .find((one) => one.textContent?.trim() === "＋ Создать заявку");
  expect(headerCreate?.disabled).toBe(true);
  expect(button("Все проекты")).toBeDefined();
  await click(button("Новый проект"));
  expect(area().querySelector("dialog")?.textContent).toContain("Новый проект");
});

it("обновление групп доступно при сбое установленного Workspaces и после его отключения", async () => {
  const { call, groups } = world({ available: false, installed: true, groups: [] });
  await until(() => expect(picker()?.querySelector('option[value="refresh-groups"]')).not.toBeNull());
  expect(picker().parentElement?.textContent).toContain("Группы Workspaces недоступны.");
  groups({ available: true, installed: true, groups: [group] });
  await choose(picker(), "refresh-groups");
  await until(() => expect(picker().textContent).toContain("Окна и отчёты"));
  groups({ available: false, installed: false, groups: [] });
  await choose(picker(), "refresh-groups");
  await until(() => expect(picker().textContent).not.toContain("Окна и отчёты"));
  expect(call.mock.calls.filter(([method]) => method === "view.groups")).toEqual([["view.groups", {}], ["view.groups", {}], ["view.groups", {}]]);
  expect(picker().querySelector('option[value="refresh-groups"]')?.textContent).toBe("Обновить группы");
  expect(picker().value).toBe("all");
});

it.each(["group:ab", "project:p1"])("доска %s показывает счётчик вне области одним чтением и открывает все проекты", async (scope) => {
  const { call } = world(undefined, { outsideQuestions: 2 });
  await until(() => expect(area().textContent).toContain("Идея Гаммы"));
  expect(area().textContent).not.toContain("Ещё ждут вашего ответа в других проектах");
  await until(() => expect(picker().textContent).toContain("Окна и отчёты"));
  call.mockClear();
  await choose(picker(), scope);
  await until(() => expect(area().textContent).toContain("Ещё ждут вашего ответа в других проектах: 2"));
  expect(call).not.toHaveBeenCalledWith("view.cards", {});
  await click(button("Все проекты"));
  await until(() => expect(area().textContent).toContain("Идея Гаммы"));
  expect(picker().value).toBe("all");
  expect(area().textContent).not.toContain("Ещё ждут вашего ответа в других проектах");
});

it("после первого отказа чтения можно обновить группы", async () => {
  const { call } = world(undefined, { failGroups: true });
  await until(() => expect(picker().parentElement?.textContent).toContain("Группы Workspaces недоступны."));
  await choose(picker(), "refresh-groups");
  expect(call.mock.calls.filter(([method]) => method === "view.groups")).toEqual([["view.groups", {}], ["view.groups", {}]]);
});
