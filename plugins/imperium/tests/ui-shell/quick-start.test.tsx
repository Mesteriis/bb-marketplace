// @vitest-environment jsdom
// T1550, D1184: «Новая задача → Запустить». Цепочка команд из окна поверх подставных портов: порядок, пропуск сделанного,
// обрыв и «Продолжить» без дублей, и сама форма.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Board } from "../../src/ui/board/board.tsx";
import { CreateButton } from "../../src/ui/board/create-button.tsx";
import { QuickForm } from "../../src/ui/board/quick-form.tsx";
import { boardT } from "../../src/ui/board/card.tsx";
import type { BoardActionsPort, BoardPort, BoardSnapshot, BoardTask, QuickPorts } from "../../src/ui/ports.ts";
import { ExecutorLink, type ExecutorTarget } from "../../src/ui/s1/executor-advice.tsx";
import { quickStartOf, remaining } from "../../src/ui/s1/quick-start.ts";
import { createUiStore } from "../../src/ui/state/view-state.ts";
import { hearConfirm, resetConfirm } from "../../src/ui/owner/confirm-mode.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("remaining: по прочитанному — только оставшиеся шаги", () => {
  const fresh = { bound: false, campaign: false, executor: "none", task: null } as const;

  it("пустой узел — все шаги в порядке таблицы", () => {
    expect(remaining(fresh, true)).toEqual(["bind", "campaign", "role", "agent", "publish", "create", "analyze", "ready", "assign", "start"]);
  });

  it("всё уже есть — четыре шага, с пуском пять", () => {
    const ready = { bound: true, campaign: true, executor: "published", task: null } as const;
    expect(remaining(ready, false)).toEqual(["create", "analyze", "ready", "assign"]);
    expect(remaining(ready, true)).toEqual(["create", "analyze", "ready", "assign", "start"]);
  });

  it("исполнитель наполовину заведён — только недостающее", () => {
    expect(remaining({ ...fresh, bound: true, campaign: true, executor: "role" }, false)).toEqual(["agent", "publish", "create", "analyze", "ready", "assign"]);
    expect(remaining({ ...fresh, bound: true, campaign: true, executor: "draft" }, false)).toEqual(["publish", "create", "analyze", "ready", "assign"]);
  });

  it("существующая задача продолжает свои шаги без новой привязки и кампании", () => {
    const at = (phase: string, assigned: boolean, attempt: boolean) =>
      remaining({ bound: false, campaign: false, executor: "published", task: { phase, assigned, attempt } }, true);
    expect(at("inbox", false, false)).toEqual(["analyze", "ready", "assign", "start"]);
    expect(at("analysis", false, false)).toEqual(["ready", "assign", "start"]);
    expect(at("ready", false, false)).toEqual(["assign", "start"]);
    expect(at("ready", true, false)).toEqual(["start"]);
    expect(at("work", true, true)).toEqual([]);
    expect(at("review", true, true)).toEqual([]);
  });
});

type Fail = "lost" | { code: string; params?: Record<string, unknown> };
interface Agent { profileId: string; name: string; published: boolean; archived?: boolean }
interface Role { roleId: string; name: string; department: string; permissions: readonly string[] }
interface State {
  bound: boolean; campaign: boolean; agents: Agent[]; roles: Role[]; published: string[];
  task: null | { phase: string; assigned: boolean; attempt: boolean; rev: number };
}
type Run = <T>(name: string, commandId: string, apply: () => T) => T;

/** Одна команда: повтор того же id отдаёт прежний итог и ничего не делает. */
function commands(sent: string[], fails: Record<string, Fail>): Run {
  const seenIds = new Map<string, unknown>();
  return <T,>(name: string, commandId: string, apply: () => T): T => {
    if (seenIds.has(commandId)) return seenIds.get(commandId) as T;
    const fail = fails[name];
    if (fail !== undefined && fail !== "lost") throw { refused: fail };
    sent.push(name);
    const value = apply();
    seenIds.set(commandId, value);
    if (fail === "lost") {
      delete fails[name];
      throw new Error("ответ потерян");
    }
    return value;
  };
}

const result = (status: string, entity: string, rev = 1) => ({ status, event_id: "e1", entity_refs: [{ type: "task", id: entity, rev }] }) as never;

const BOUND = [{ projectId: "p1", name: "web", rev: 1, bindings: [{ bindingId: "b1", rev: 1, nodeId: "n1", bbProjectId: "bb1", state: "active", refState: "ok", repository: null }] }];

function projects(state: State, run: Run): QuickPorts["projects"] {
  return {
    list: async () => ({
      nodes: [{ nodeId: "n1", name: null, local: true, admission: "admitted", linkState: "up", confirmedAt: null }],
      projects: state.bound ? BOUND : [],
    }) as never,
    candidates: async () => (state.bound ? [{ nodeId: "n1", bbProjectId: "bb2", name: "docs" }] : [{ nodeId: "n1", bbProjectId: "bb1", name: "web" }]),
    bind: async () => {
      try {
        run("project.bind", "bind-0", () => void (state.bound = true));
      } catch (error) {
        const refused = (error as { refused?: { code: string } }).refused;
        if (refused === undefined) throw error;
        return { ok: false, error: { i18n_key: `error.${refused.code}`, params: {} } };
      }
      return { ok: true };
    },
  };
}

const RIGHTS = ["task.view", "task.update"];
const role = (name: string, permissions: readonly string[] = RIGHTS): Role => ({ roleId: `r-${name}`, name, department: "mechanicus", permissions });

const agentView = ({ profileId, name, published, archived = false }: Agent) => ({
  profileId, profileRev: 1, name, slug: profileId, department: "mechanicus" as const, kind: "agent" as const, archived,
  publishedRevId: published ? `rev-${profileId}` : null, current: { roleId: "r1", model: { providerId: "claude-code", modelId: "sonnet" }, tools: [] },
  revisions: [{ id: `rev-${profileId}`, revNo: 1, state: published ? "published" : "draft" }],
});

function createdAgent(state: State, name: string) {
  const profileId = `a${state.agents.length + 1}`;
  state.agents.push({ profileId, name, published: false });
  return { ok: true as const, id: profileId, rev: 1 };
}

function publishedAgent(state: State, profileId: string) {
  state.agents.find((one) => one.profileId === profileId)!.published = true;
  state.published.push(profileId);
  return { ok: true as const, id: profileId, rev: 2 };
}

function roster(state: State, run: Run): QuickPorts["roster"] {
  return {
    options: async () => ({
      departments: [{ department: "mechanicus", base: RIGHTS, denied: [], invariantClass: "none" }],
      actions: RIGHTS.map((action) => ({ action, class: "work", forAgent: true, ownTask: false })), tools: [],
    }) as never,
    roles: async () => state.roles as never,
    agents: async () => state.agents.map(agentView) as never,
    models: async () => [{ providerId: "claude-code", modelId: "claude-sonnet-5-5" }],
    createRole: async (input, id) => run("role.create", id, () => {
      state.roles.push({ roleId: `r${state.roles.length + 1}`, name: input.name, department: input.department, permissions: input.permissions });
      return { ok: true as const, id: state.roles.at(-1)!.roleId, rev: 1 };
    }),
    createAgent: async (input, id) => run("profile.create", id, () => createdAgent(state, input.name)),
    publish: async (input, id) => run("profile.publish", id, () => publishedAgent(state, input.profileId)),
  };
}

function board(state: State, run: Run, titles: string[]): QuickPorts["board"] {
  return {
    createTargets: async () => (state.campaign ? [{ projectId: "p1", projectName: "web", campaignId: "c1", campaignTitle: "Текущие задачи" }] : []),
    assignOptions: async () => Object.assign(
      state.agents.filter((one) => one.published).map((one) => ({ profileRevisionId: `rev-${one.profileId}`, profileName: one.name, nodeId: "n1", hostId: "h1" })),
      { corrupt: 0, total: 1 }),
    submit: async (command) => run(command.name, command.commandId, () => {
      titles.push((command.payload as { title: string }).title);
      state.task = { phase: "inbox", assigned: false, attempt: false, rev: 1 };
      return result("ok", "t1");
    }),
  };
}

const detail = (task: NonNullable<State["task"]>, title: string | undefined) => ({
  task: { id: "t1", title, rev: task.rev, phase: task.phase, projectId: "p1", campaignId: "c1" },
  assignment: task.assigned ? { hostId: "h1" } : null,
  currentAttempt: task.attempt ? { attemptId: "at1", executionState: "dispatching" } : null,
  criteria: [], totals: { criteria: { mandatory: 0 } }, criteriaState: null, currentCheck: null, reviewComplete: null, reports: [], checkRun: null,
});

/** Что меняет в задаче отправленная команда шага. */
function move(task: NonNullable<State["task"]>, name: string, payload: unknown): void {
  if (name === "task.transition") task.phase = (payload as { to: string }).to;
  if (name === "task.assign") task.assigned = true;
  if (name === "attempt.start") Object.assign(task, { attempt: true, phase: "work" });
  task.rev += 1;
}

function steps(state: State, run: Run, titles: string[]): QuickPorts["steps"] {
  return {
    task: async () => detail(state.task!, titles[0]),
    submit: async (command) => ({
      kind: "answer" as const,
      result: run(command.name, command.commandId, () => {
        move(state.task!, command.name, command.payload);
        return result("ok", "t1", state.task!.rev);
      }),
    }),
  };
}

/** Подставной сервер окна: команды меняют то, что потом читают; `fails` — на какой команде ответ потерять или отказать. */
function world(have: { bound?: boolean; executor?: boolean } = {}) {
  const sent: string[] = [];
  const titles: string[] = [];
  const bound = have.bound === true;
  const executor = have.executor === true;
  const state: State = {
    bound, campaign: bound, published: [], task: null,
    agents: executor ? [{ profileId: "a0", name: "Исполнитель", published: true }] : [], roles: executor ? [role("Исполнитель")] : [],
  };
  const fails: Record<string, Fail> = {};
  const run = commands(sent, fails);
  const ports: QuickPorts = {
    projects: projects(state, run),
    campaign: { create: async (_input, id) => run("campaign.create", id, () => ((state.campaign = true), { ok: true as const, campaignId: "c1" })) },
    roster: roster(state, run),
    board: board(state, run, titles),
    steps: steps(state, run, titles),
  };
  return { ports, sent, titles, state, fails };
}

const INPUT = { text: "Выгрузить отчёт", bbProjectId: "bb1", profileId: null, launch: true };
const FULL = ["project.bind", "campaign.create", "role.create", "profile.create", "profile.publish", "task.create", "task.transition", "task.transition", "task.assign", "attempt.start"];

describe("цепочка команд из окна", () => {
  it("пустой узел — по одной команде каждого вида в порядке таблицы", async () => {
    const w = world();
    await expect(quickStartOf(w.ports).run(INPUT)).resolves.toMatchObject({ kind: "done", task: { taskId: "t1", projectId: "p1" } });
    expect(w.sent).toEqual(FULL);
    expect(w.titles).toEqual(["Выгрузить отчёт"]);
  });

  it("всё уже есть, «Только создать» — четыре команды", async () => {
    const w = world({ bound: true, executor: true });
    await quickStartOf(w.ports).run({ ...INPUT, launch: false });
    expect(w.sent).toEqual(["task.create", "task.transition", "task.transition", "task.assign"]);
  });

  it.each(["project.bind", "campaign.create", "role.create", "profile.create", "profile.publish", "task.create", "task.assign", "attempt.start"])(
    "ответ на «%s» потерян — остановка на этом шаге, «Продолжить» доводит до конца без дублей", async (name) => {
      const w = world();
      w.fails[name] = "lost";
      const quick = quickStartOf(w.ports);
      const first = await quick.run(INPUT);
      expect(first).toMatchObject({ kind: "stopped", failure: { kind: "lost" } });
      await expect(quick.resume()).resolves.toMatchObject({ kind: "done", task: { taskId: "t1", projectId: "p1" } });
      expect(w.sent).toEqual(FULL);
    });

  it("отказ привязки — шаг и код отказа; после устранения «Продолжить» идёт дальше", async () => {
    const w = world();
    w.fails["project.bind"] = { code: "repo_facts_unavailable" };
    const quick = quickStartOf(w.ports);
    await expect(quick.run(INPUT)).resolves.toMatchObject({ kind: "stopped", step: "bind", failure: { kind: "refused", code: "repo_facts_unavailable" } });
    expect(w.sent).toEqual([]);
    delete w.fails["project.bind"];
    await expect(quick.resume()).resolves.toMatchObject({ kind: "done" });
    expect(w.sent).toEqual(FULL);
  });

  it("оставленная как есть цепочка забывается: следующий пуск — новая задача", async () => {
    const w = world({ bound: true, executor: true });
    w.fails["task.assign"] = "lost";
    const quick = quickStartOf(w.ports);
    await quick.run({ ...INPUT, launch: false });
    quick.drop();
    expect(quick.state()).toEqual({ kind: "idle" });
  });
});

const roots: Array<{ root: Root; host: HTMLElement }> = [];
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

async function mount(element: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  await act(async () => root.render(element));
  await settle();
  const one = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector)!;
  const button = (name: string) => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === name)!;
  const press = async (name: string) => {
    await act(async () => button(name).click());
    for (let i = 0; i < 30; i += 1) await settle();
  };
  const type = async (value: string) => act(async () => {
    const field = one<HTMLTextAreaElement>('textarea[name="text"]');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { host, one, button, press, type, text: () => host.textContent ?? "" };
}

const actions = (w: ReturnType<typeof world>): BoardActionsPort =>
  ({ ...w.ports.board, allowed: async () => ({ create: true, update: false, transition: false, assign: true }), quick: w.ports });

describe("форма «Новая задача»", () => {
  const form = async (w: ReturnType<typeof world>) => {
    if (!window.localStorage.getItem("imperium.quick.bbProject")) window.localStorage.setItem("imperium.quick.bbProject", "bb1");
    const view = await mount(<CreateButton actions={actions(w)} store={createUiStore()} />);
    await view.press("Создать");
    return view;
  };

  it("одно поле «Что сделать», проект BB, исполнитель и две кнопки; на пустом узле кнопка «Создать» есть", async () => {
    const view = await form(world());
    expect(view.host.querySelectorAll("textarea, input[type=text]")).toHaveLength(1);
    expect(view.text()).toContain("Что сделать");
    expect(Array.from(view.one<HTMLSelectElement>('select[name="project"]').options, (o) => o.textContent)).toEqual(["Выберите проект", "web (будет привязан)"]);
    expect(Array.from(view.one<HTMLSelectElement>('select[name="executor"]').options, (o) => o.textContent)).toEqual(["Новый исполнитель — создам сам"]);
    expect([view.button("Запустить в web").getAttribute("aria-disabled"), view.button("Только создать").getAttribute("aria-disabled")]).toEqual(["true", "true"]);
  });

  it("длинный многострочный текст уходит целиком; «Запустить» доводит до пуска и закрывает окно", async () => {
    const w = world();
    const view = await form(w);
    const text = `Первая строка\n${"Подробность.\n".repeat(300)}Последняя строка`;
    await view.type(text);
    await view.press("Запустить в web");
    expect(w.titles).toEqual([text]);
    expect(w.sent.at(-1)).toBe("attempt.start");
    expect(view.host.querySelector('[role="dialog"]')).toBeNull();
    expect(view.text()).toContain("Задача запущена");
  });

  it("«Только создать» не пускает", async () => {
    const w = world({ bound: true, executor: true });
    const view = await form(w);
    await view.type("Задача без пуска");
    await view.press("Только создать");
    expect(w.sent).toEqual(["task.create", "task.transition", "task.transition", "task.assign"]);
    expect(view.text()).toContain("Задача создана");
  });

  it("проект BB, выбранный в последний раз, стоит по умолчанию", async () => {
    const w = world({ bound: true, executor: true });
    const first = await form(w);
    const select = first.one<HTMLSelectElement>('select[name="project"]');
    expect(Array.from(select.options, (o) => o.textContent)).toEqual(["Выберите проект", "web", "docs (будет привязан)"]);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(select, "bb2");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await first.type("Задача для документации");
    await first.press("Только создать");
    expect(window.localStorage.getItem("imperium.quick.recent")).toBe('["bb2","bb1"]');
    const second = await form(world({ bound: true, executor: true }));
    expect(second.one<HTMLSelectElement>('select[name="project"]').value).toBe("bb2");
  });

  it("обрыв: назван шаг и что делать, «Продолжить» доводит до конца", async () => {
    const w = world();
    w.fails["project.bind"] = { code: "repo_facts_unavailable" };
    const view = await form(w);
    await view.type("Выгрузить отчёт");
    await view.press("Запустить в web");
    expect(view.one('[role="alert"]').textContent).toBe(
      "Остановилось на шаге «привязка проекта». Не удалось прочитать репозиторий проекта BB. Проверьте, что папка проекта — git-репозиторий хотя бы с одним коммитом, затем «Продолжить».",
    );
    delete w.fails["project.bind"];
    await view.press("Продолжить");
    expect(w.sent).toEqual(FULL);
    expect(view.host.querySelector('[role="dialog"]')).toBeNull();
  });

  it("confirm: none — отказ по узлу не отсылает к допуску, которого в окне нет (D1193)", async () => {
    hearConfirm({ confirm: "none" });
    try {
      const w = world();
      w.fails["project.bind"] = { code: "node_not_admitted" };
      const view = await form(w);
      await view.type("Выгрузить отчёт");
      await view.press("Запустить в web");
      expect(view.one('[role="alert"]').textContent).toContain(
        "Остановилось на шаге «привязка проекта». Этот компьютер ещё не готов: он подключается сам. Подождите немного и нажмите «Продолжить».");
    } finally {
      resetConfirm();
    }
  });

  it("окно, закрытое после обрыва, открывается на нём же; ответ создания потерян — «Оставить как есть» текст не стирает", async () => {
    const w = world();
    w.fails["task.create"] = "lost";
    const view = await form(w);
    await view.type("Выгрузить отчёт");
    await view.press("Запустить в web");
    await view.press("Отмена");
    await view.press("Создать");
    expect(view.one('[role="alert"]').textContent).toContain("Остановилось на шаге «создание задачи»");
    await view.press("Оставить как есть");
    expect(view.host.querySelector('[role="alert"]')).toBeNull();
    expect(view.one<HTMLTextAreaElement>('textarea[name="text"]').value).toBe("Выгрузить отчёт");
  });
});

const actionsFor = (w: ReturnType<typeof world>, projectId: string | null = null) => {
  const store = createUiStore();
  store.selectProject(projectId);
  return <CreateButton actions={actions(w)} store={store} />;
};
async function opened(w: ReturnType<typeof world>, projectId: string | null = null) {
  if (!projectId) window.localStorage.setItem("imperium.quick.bbProject", "bb1");
  const view = await mount(actionsFor(w, projectId));
  await view.press("Создать");
  return view;
}
type View = Awaited<ReturnType<typeof mount>>;
const field = (view: View) => view.one<HTMLTextAreaElement>('textarea[name="text"]');
const projectSelect = (view: View) => view.one<HTMLSelectElement>('select[name="project"]');
const choose = (view: View, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(projectSelect(view), value);
  projectSelect(view).dispatchEvent(new Event("change", { bubbles: true }));
});
const lockedNote = (view: View) => view.host.querySelector('[data-part="locked"]')?.textContent;
const locks = (view: View) => [field(view).readOnly, projectSelect(view).disabled, view.one<HTMLSelectElement>('select[name="executor"]').disabled];

describe("T1550, ревью: «Продолжить» берёт то, что в форме", () => {
  it("задачи ещё нет — с правленым текстом", async () => {
    const w = world();
    w.fails["project.bind"] = { code: "repo_facts_unavailable" };
    const view = await opened(w);
    await view.type("Старый текст");
    await view.press("Запустить в web");
    expect(locks(view)).toEqual([false, false, false]);
    await view.type("Новый текст");
    delete w.fails["project.bind"];
    await view.press("Продолжить");
    expect(w.titles).toEqual(["Новый текст"]);
    expect(w.sent).toEqual(FULL);
  });

  it("стёртый текст «Продолжить» не отправляет", async () => {
    const w = world();
    w.fails["project.bind"] = { code: "repo_facts_unavailable" };
    const view = await opened(w);
    await view.type("Текст");
    await view.press("Запустить в web");
    await view.type("  ");
    delete w.fails["project.bind"];
    expect(view.button("Продолжить").getAttribute("aria-disabled")).toBe("true");
    await view.press("Продолжить");
    expect(w.sent).toEqual([]);
  });

  it("смена исполнителя после отказа запуска — с карточки уже созданной задачи", async () => {
    const w = world({ bound: true, executor: true });
    const submit = w.ports.steps.submit;
    w.ports.steps.submit = async (command, options) => command.name !== "attempt.start" ? submit(command, options) : ({
      kind: "answer", result: { status: "rejected", entity_refs: [], event_id: null,
        error: { code: "executor_not_attested", i18n_key: "error.executor_not_attested", params: { provider: "acp-codex-acp" }, retryable: false } },
    });
    const view = await opened(w);
    await view.type("Выгрузить отчёт");
    await view.press("Запустить в web");
    expect(view.one('[role="alert"]').textContent).toBe("Остановилось на шаге «запуск». Эта модель не может сдать работу. Нажмите «Оставить как есть» и откройте карточку задачи. Если новая версия агента уже опубликована, нажмите «Взять новую версию агента».");
    expect(lockedNote(view)).toBeUndefined();
    await view.press("Оставить как есть");
    expect(w.titles).toEqual(["Выгрузить отчёт"]);
    expect(w.state.task?.assigned).toBe(true);
  });

  it("задача уже создана — поля закрыты с объяснением, второй задачи нет", async () => {
    const w = world({ bound: true, executor: true });
    w.fails["task.assign"] = { code: "node_not_admitted" };
    const view = await opened(w);
    await view.type("Выгрузить отчёт");
    await view.press("Запустить в web");
    expect(locks(view)).toEqual([true, true, true]);
    expect(lockedNote(view)).toBe("Задача уже на доске, поэтому поля закрыты: «Продолжить» доведёт именно её.");
    delete w.fails["task.assign"];
    await view.press("Продолжить");
    expect(w.sent).toEqual(["task.create", "task.transition", "task.transition", "task.assign", "attempt.start"]);
  });

  it("ответ создания потерян — поля закрыты: задача могла создаться", async () => {
    const w = world({ bound: true, executor: true });
    w.fails["task.create"] = "lost";
    const view = await opened(w);
    await view.type("Выгрузить отчёт");
    await view.press("Запустить в web");
    expect(locks(view)).toEqual([true, true, true]);
    expect(lockedNote(view)).toBe("Задача могла создаться, поэтому поля закрыты: «Продолжить» повторит ту же команду, а не создаст вторую.");
    await view.press("Продолжить");
    expect(w.sent.filter((name) => name === "task.create")).toHaveLength(1);
  });

  it("порт: новый ввод после создания задачи не берётся", async () => {
    const w = world({ bound: true, executor: true });
    w.fails["task.assign"] = "lost";
    const quick = quickStartOf(w.ports);
    await expect(quick.run(INPUT)).resolves.toMatchObject({ kind: "stopped", created: "yes" });
    await quick.resume({ ...INPUT, text: "Другой" });
    expect(w.titles).toEqual(["Выгрузить отчёт"]);
  });
});

describe("T1550, ревью: текст не теряется, пока задачи нет", () => {
  it("«Оставить как есть» после отказа привязки и «Отмена» до запуска оставляют набранное", async () => {
    const w = world();
    w.fails["project.bind"] = { code: "repo_facts_unavailable" };
    const view = await opened(w);
    await view.type("Черновик");
    await view.press("Отмена");
    await view.press("Создать");
    expect(field(view).value).toBe("Черновик");
    await view.press("Запустить в web");
    await view.press("Оставить как есть");
    expect(field(view).value).toBe("Черновик");
    await view.press("Отмена");
    await view.press("Создать");
    expect(field(view).value).toBe("Черновик");
  });

  it("задача создана — новое окно пустое: и после успеха, и после «Оставить как есть»", async () => {
    const w = world({ bound: true, executor: true });
    const view = await opened(w);
    await view.type("Первая");
    await view.press("Только создать");
    await view.press("Создать");
    expect(field(view).value).toBe("");
    w.fails["task.assign"] = { code: "node_not_admitted" };
    w.state.task = null;
    await view.type("Вторая");
    await view.press("Запустить в web");
    await view.press("Оставить как есть");
    expect(field(view).value).toBe("");
  });

  it("ответ создания потерян и окно оставлено — тот же текст тем же запросом второй задачи не делает", async () => {
    const w = world({ bound: true, executor: true });
    w.fails["task.create"] = "lost";
    const view = await opened(w);
    await view.type("Выгрузить отчёт");
    await view.press("Только создать");
    await view.press("Оставить как есть");
    await view.press("Только создать");
    expect(w.sent.filter((name) => name === "task.create")).toHaveLength(1);
    expect(view.text()).toContain("Задача создана");
  });

  it("намеренно одинаковые задачи после успеха — две разные команды", async () => {
    const w = world({ bound: true, executor: true });
    const quick = quickStartOf(w.ports);
    await quick.run({ ...INPUT, launch: false });
    quick.drop();
    await quick.run({ ...INPUT, launch: false });
    expect(w.sent.filter((name) => name === "task.create")).toHaveLength(2);
  });
});

describe("T1550, ревью: проект по умолчанию — доска, чат, последний; не выбранный явно назван на кнопке", () => {
  const two = () => world({ bound: true, executor: true });
  const form = async (prefer: { board?: string | null; chat?: string | null }) =>
    mount(<QuickForm t={boardT} ports={two().ports} prefer={prefer} onClose={() => {}} onDone={() => {}} />);
  const shown = (view: View) => [projectSelect(view).value, view.one('button[type="submit"]').textContent];

  it.each<[string, { board?: string; chat?: string }, string | null, [string, string]]>([
    ["проект доски сильнее чата и последнего", { board: "p1", chat: "bb2" }, "bb2", ["bb1", "Запустить в web"]],
    ["без доски — проект чата", { chat: "bb2" }, "bb1", ["bb2", "Запустить в docs"]],
    ["без доски и чата — последний", {}, "bb2", ["bb2", "Запустить в docs"]],
    ["нет предпочтений — ждём выбора", {}, null, ["", "Запустить"]],
    ["прежний проект исчез", {}, "gone", ["", "Запустить"]],
    ["незнакомые значения пропускаются", { board: "p9", chat: "bb9" }, "bb2", ["bb2", "Запустить в docs"]],
  ])("%s", async (_name, prefer, last, expected) => {
    if (last !== null) window.localStorage.setItem("imperium.quick.bbProject", last);
    expect(shown(await form(prefer))).toEqual(expected);
  });

  it("поиск проекта среди 60 имён не выбирает первый результат и не запускает задачу", async () => {
    const w = two();
    const others = Array.from({ length: 60 }, (_, i) => ({ nodeId: "n1", bbProjectId: "p" + i, name: "Архив " + (60 - i) }));
    Object.assign(w.ports.projects, { candidates: async () => others });
    const view = await mount(<QuickForm t={boardT} ports={w.ports} onClose={() => {}} onDone={() => {}} />);
    await view.type("Проверить сборку");
    const list = () => Array.from(projectSelect(view).options, o => o.value);
    expect(list().slice(0, 4)).toEqual(["", "bb1", "p59", "p58"]);
    expect(projectSelect(view).selectedOptions[0]?.textContent).toBe("Выберите проект");
    expect(view.button("Запустить").getAttribute("aria-disabled")).toBe("true");
    await view.press("Только создать");
    await view.press("Запустить");
    expect(w.sent).toEqual([]);
    const filter = view.one<HTMLInputElement>('input[type=search]');
    const search = (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, value);
      filter.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await search("  аРхИв 54 ");
    expect(list()).toEqual(["", "p6"]);
    expect(shown(view)).toEqual(["", "Запустить"]);
    await choose(view, "p6");
    expect(shown(view)).toEqual(["p6", "Запустить"]);
    expect(view.button("Запустить").getAttribute("aria-disabled")).toBe("false");
    await search("несуществующий");
    expect(view.text()).toContain("Проекты не найдены");
    expect(projectSelect(view).value).toBe("");
    expect(view.button("Только создать").getAttribute("aria-disabled")).toBe("true");
    expect(field(view).value).toBe("Проверить сборку");
  });

  it("недавние проекты показываются без повторов перед остальными", async () => {
    window.localStorage.setItem("imperium.quick.bbProject", "bb2");
    window.localStorage.setItem("imperium.quick.recent", '["bb2","gone","bb1","bb2"]');
    const view = await form({});
    expect(Array.from(projectSelect(view).options, o => o.value)).toEqual(["", "bb2", "bb1"]);
  });

  it("выбран явно — на кнопке просто «Запустить»", async () => {
    const view = await form({ board: "p1" });
    await choose(view, "bb2");
    expect(shown(view)).toEqual(["bb2", "Запустить"]);
  });

  it("кнопка «Создать» передаёт форме проект, открытый на доске", async () => {
    window.localStorage.setItem("imperium.quick.bbProject", "bb2");
    const view = await opened(two(), "p1");
    expect(projectSelect(view).value).toBe("bb1");
  });
});

describe("T1550, ревью: чужой черновик агента не публикуется", () => {
  const foreign = (w: ReturnType<typeof world>) => w.state.agents.push({ profileId: "x1", name: "Исполнитель", published: false });

  it("черновик владельца не тронут: заводится и публикуется свой, под свободным именем", async () => {
    const w = world();
    foreign(w);
    await quickStartOf(w.ports).run(INPUT);
    expect(w.state.published).toEqual(["a2"]);
    expect(w.state.agents.map((one) => [one.name, one.published])).toEqual([["Исполнитель", false], ["Исполнитель 2", true]]);
  });

  it.each(["profile.create", "profile.publish"])("свой черновик после потерянного «%s» доводится — без третьего агента", async (name) => {
    const w = world();
    foreign(w);
    w.fails[name] = "lost";
    const quick = quickStartOf(w.ports);
    await quick.run(INPUT);
    await expect(quick.resume()).resolves.toMatchObject({ kind: "done" });
    expect(w.state.agents).toHaveLength(2);
    expect(w.state.published).toEqual(["a2"]);
  });

  it("свой черновик помнится и после «Оставить как есть»", async () => {
    const w = world();
    w.fails["profile.publish"] = { code: "not_ready" };
    const quick = quickStartOf(w.ports);
    await quick.run(INPUT);
    quick.drop();
    delete w.fails["profile.publish"];
    await quick.run(INPUT);
    expect(w.state.agents).toHaveLength(1);
  });

  it("роль с теми же правами берётся, с другими — заводится своя", async () => {
    const same = world();
    same.state.roles.push(role("Исполнитель"));
    await quickStartOf(same.ports).run(INPUT);
    expect(same.sent).not.toContain("role.create");
    const wider = world();
    wider.state.roles.push(role("Исполнитель", [...RIGHTS, "task.cancel"]));
    await quickStartOf(wider.ports).run(INPUT);
    expect(wider.state.roles.map((one) => [one.name, one.permissions])).toEqual([["Исполнитель", [...RIGHTS, "task.cancel"]], ["Исполнитель 2", RIGHTS]]);
  });

  it("форма одной строкой называет, кто будет создан и с какими правами", async () => {
    const w = world();
    foreign(w);
    const view = await opened(w);
    expect(view.one('[data-part="creates"]').closest("details")?.open).toBe(false);
    expect(view.one('button[type="submit"]').hasAttribute("data-primary")).toBe(true);
    expect(view.one('[data-part="creates"]').textContent).toBe(
      "Будет создан агент «Исполнитель 2» (Механикус). Права: Видеть задачи, Править задачи. Инструменты: Отчёт о результате, Передача на проверку.",
    );
    const ready = await opened(world({ bound: true, executor: true }));
    expect(ready.host.querySelector('[data-part="creates"]')).toBeNull();
  });
});

describe("T1550, ревью: две вкладки — вторая кампания", () => {
  it("кампания, появившаяся после чтения прохода, перечитана перед созданием — своей не заводим", async () => {
    const w = world({ executor: true });
    w.state.bound = true;
    const read = w.ports.board.createTargets;
    let asked = 0;
    // Другая вкладка успела между чтением прохода и созданием.
    Object.assign(w.ports.board, { createTargets: () => ((w.state.campaign = w.state.campaign || (asked += 1) > 1), read()) });
    await quickStartOf(w.ports).run(INPUT);
    expect(w.sent).not.toContain("campaign.create");
    expect(w.sent.at(-1)).toBe("attempt.start");
  });
});

describe("T1550-r1, хвосты ревью", () => {
  it("«Отмена» без текста забывает выбранный проект: новое окно берёт проект доски", async () => {
    const w = world({ bound: true, executor: true });
    const view = await opened(w, "p1");
    await choose(view, "bb2");
    await view.press("Отмена");
    await view.press("Создать");
    expect([projectSelect(view).value, view.one('button[type="submit"]').textContent]).toEqual(["bb1", "Запустить в web"]);
    // С набранным текстом выбор остаётся.
    await view.type("Черновик");
    await choose(view, "bb2");
    await view.press("Отмена");
    await view.press("Создать");
    expect(projectSelect(view).value).toBe("bb2");
  });

  const two = () => {
    const w = world({ bound: true, executor: true });
    w.state.agents.push({ profileId: "a5", name: "Второй", published: true });
    return w;
  };

  it("выбранный исполнитель ушёл в архив — остановка с просьбой выбрать другого, черновиков нет", async () => {
    const w = two();
    const view = await opened(w);
    w.state.agents[0]!.archived = true;
    await view.type("Выгрузить отчёт");
    await view.press("Запустить в web");
    expect(view.one('[role="alert"]').textContent).toContain("Выбранный исполнитель больше не доступен: выберите другого и нажмите «Продолжить».");
    // Перечень перечитан: ушедшего в нём нет.
    const executor = view.one<HTMLSelectElement>('select[name="executor"]');
    expect(Array.from(executor.options, (one) => one.textContent)).toEqual(["Второй"]);
    await view.press("Продолжить");
    expect(w.sent).toEqual(["task.create", "task.transition", "task.transition", "task.assign", "attempt.start"]);
    expect(w.state.agents).toHaveLength(2);
  });

  it("исполнитель ушёл в архив, когда задача уже создана, — сказано, что можно сделать", async () => {
    const w = two();
    w.fails["task.assign"] = { code: "node_not_admitted" };
    const view = await opened(w);
    await view.type("Выгрузить отчёт");
    await view.press("Запустить в web");
    w.state.agents[0]!.archived = true;
    delete w.fails["task.assign"];
    await view.press("Продолжить");
    expect(view.one('[role="alert"]').textContent).toContain(
      "Исполнитель больше не доступен. Нажмите «Оставить как есть» и назначьте задачу другому кнопкой на карточке.",
    );
    expect(w.state.agents).toHaveLength(2);
  });

  it("проект BB пропал после создания задачи — слова, которые можно выполнить при закрытых полях", async () => {
    const w = world({ bound: true, executor: true });
    w.fails["task.assign"] = { code: "node_not_admitted" };
    const view = await opened(w);
    await view.type("Выгрузить отчёт");
    await view.press("Запустить в web");
    w.state.bound = false;
    Object.assign(w.ports.projects, { candidates: async () => [] });
    await view.press("Продолжить");
    expect(view.one('[role="alert"]').textContent).toContain(
      "Проект BB этой задачи больше не виден. Верните его в BB и нажмите «Продолжить» или нажмите «Оставить как есть»: задача останется на доске.",
    );
  });

  it.each(["cancelled", "archived"])("задача закрыта в другом окне (%s) — не «Задача запущена»", async (phase) => {
    const w = world({ bound: true, executor: true });
    w.fails["task.assign"] = { code: "node_not_admitted" };
    const view = await opened(w);
    await view.type("Выгрузить отчёт");
    await view.press("Запустить в web");
    w.state.task!.phase = phase;
    delete w.fails["task.assign"];
    await view.press("Продолжить");
    expect(view.one('[role="alert"]').textContent).toContain("Задачу отменили или убрали в архив в другом окне: дальше цепочка не идёт. Нажмите «Оставить как есть».");
    expect([view.text().includes("Задача запущена"), w.sent.includes("attempt.start")]).toEqual([false, false]);
  });
});

describe("на карточке — первая строка", () => {
  it("многострочный заголовок показан первой строкой, и в имени карточки тоже", async () => {
    const task: BoardTask = {
      taskId: "t1", rev: 1, title: "Первая строка\nВторая строка с подробностями", priority: 0, project: { id: "p1", name: "web" },
      campaign: { id: "c1", title: "Запуск" }, phase: "work", stageName: null, availability: "runnable", blockReason: null, assignee: null,
      attempt: null, reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [],
    };
    const data: BoardSnapshot = { nodes: [], tasks: [task] };
    const port: BoardPort = { load: async () => data };
    const view = await mount(<Board store={createUiStore()} port={port} onOpenTask={() => {}} />);
    const card = view.one('article[data-task-id="t1"]');
    expect(card.querySelector('[data-part="title"]')!.textContent).toBe("Первая строка");
    expect(card.querySelector('[data-part="context"]')!.textContent).toBe("Вторая строка с подробностями");
    expect(card.getAttribute("aria-label")).not.toContain("подробностями");
  });
});

describe("модель опубликованного исполнителя в новой задаче", () => {
  const other = {
    ...agentView({ profileId: "other", name: "Редактор", published: true }),
    current: { roleId: "r1", model: { providerId: "acp-codex-acp", modelId: "GPT" }, tools: [] },
  };
  const select = async (agents: typeof other[]) => {
    const w = world({ bound: true });
    const roster = { ...w.ports.roster, agents: async () => agents };
    const view = await opened({ ...w, ports: { ...w.ports, roster } });
    return view.one<HTMLSelectElement>('select[name="executor"]');
  };
  it("неподходящий первый агент отмечен и недоступен, выбран подходящий", async () => {
    const good = { ...other, profileId: "good", name: "Автор", current: { ...other.current, model: { providerId: "claude-code", modelId: "Sonnet" } } };
    const field = await select([other, good]);
    expect(field.value).toBe("good");
    expect(Array.from(field.options, o => [o.textContent, o.disabled])).toContainEqual(["Редактор · Нужна другая модель", true]);
  });
  it("подходящих нет — предлагается новый, неподходящий остаётся в списке", async () => {
    const field = await select([other]);
    expect(field.value).toBe("");
    expect(Array.from(field.options, o => [o.textContent, o.disabled])).toEqual([
      ["Новый исполнитель — создам сам", false], ["Редактор · Нужна другая модель", true],
    ]);
  });
  it("выключенный Codex показывает настройки запуска, а неподдерживаемый поставщик просит другую модель", async () => {
    const w = world({ bound: true });
    const codex = { ...other, profileId: "codex", name: "Автор", current: { ...other.current, model: { providerId: "codex", modelId: "c1" } } };
    const roster = { ...w.ports.roster, agents: async () => [codex, other] };
    const opened: ExecutorTarget[] = [];
    const dialog = await mount(<ExecutorLink.Provider value={(target) => opened.push(target)}>
      <CreateButton actions={actions({ ...w, ports: { ...w.ports, roster, allowedProviders: async () => ["claude-code"] } })}
        store={createUiStore()} />
    </ExecutorLink.Provider>);
    await dialog.press("Создать");
    expect(dialog.host.querySelector('[role="dialog"]')).not.toBeNull();
    const options = dialog.one<HTMLSelectElement>('select[name="executor"]').options;
    expect(Array.from(options, option => [option.textContent, option.disabled])).toEqual([
      ["Новый исполнитель — создам сам", false], ["Автор · Codex выключен в настройках запуска", true],
      ["Редактор · Нужна другая модель", true],
    ]);
    await dialog.press("Открыть настройки запуска");
    expect(opened).toEqual([{ kind: "launch" }]);
    expect(dialog.host.querySelector('[role="dialog"]')).toBeNull();
  });
  it("чужая модель в черновике не закрывает опубликованную версию", async () => {
    const field = await select([{ ...other, revisions: [{ id: "draft", revNo: 2, state: "draft" }, ...other.revisions] }]);
    expect(field.value).toBe("");
    expect(field.selectedOptions[0]?.textContent).toBe("Новый исполнитель — создам сам");
    expect(field.querySelector<HTMLOptionElement>('option[value="other"]')?.disabled).toBe(false);
  });
});
