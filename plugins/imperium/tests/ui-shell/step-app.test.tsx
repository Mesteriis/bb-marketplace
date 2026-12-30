// @vitest-environment jsdom
// T1528: от «Входящих» до «Принято» нажатиями в смонтированном окне (`app.tsx` настоящий) поверх настоящего корня плагина.
// Двойники — только хост BB и `useRpc()`: подписи делает окно, проверяет сервер.
import { act, type ComponentType } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchPrepare } from "../../src/composition/launch.ts";
import { nodeIdentity } from "../../src/composition/node-local.ts";
import type { CommandEnvelope } from "../../src/core/application/envelope.ts";
import { enqueue } from "../../src/core/storage/outbox.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { booted, seed, unloadWorlds, type World } from "../support/root-world.ts";
import { click, mount, testid, unmountAll, until, showPaneOf } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
  // Тред исполнителя в панели задачи спрашивает BB (T1553).
  useBbNavigate: () => ({ toThread: () => undefined }),
  experimental_useSidebarThreads: () => ({ status: "ready", threads: [] }),
}));

afterAll(() => disposeStorageHosts());
beforeEach(() => vi.resetModules());
afterEach(async () => {
  unmountAll();
  window.localStorage.clear();
  await unloadWorlds();
});

/** Настоящий корень: узел допущен при старте, посеян проект и заведена задача во «Входящих». */
async function world() {
  const t: World = await booted(undefined, undefined, { ownerKey: true });
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope>) => {
    const body = t.envelope(name, payload, over);
    return t.application().execute(body, t.signed(body));
  };
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  const created = owner("task.create", { title: "Выгрузка из окна" }, { scope: { project: "p1", campaign: "c1" } });
  const task = created.entity_refs[0]!.id;
  const methods: string[] = [];
  host.rpc = {
    call: async (method, input) => {
      methods.push(method);
      // Как по сети: состояние владельца приходит позже доски, когда карточки уже смонтированы (D1096).
      if (method === "view.diagnostics") await new Promise((resolve) => setTimeout(resolve, 100));
      return t.h.rpc[method]!(JSON.parse(JSON.stringify(input ?? {})), { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal });
    },
  };
  return { t, task, methods, owner };
}

/** Открыть окно так, как его открывает BB: шапка и тело навигационной панели. */
async function open(w: Awaited<ReturnType<typeof world>>) {
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let entry: { component: ComponentType; headerContent: ComponentType } | undefined;
  app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
  const { component: Body, headerContent: Header } = entry!;

  const card = () => document.querySelector<HTMLElement>(`[data-task-id="${w.task}"]`);
  const pane = () => testid("right-pane");
  const show = () => {
    mount(<Header />);
    mount(<Body />);
  };
  /** Окно само не узнаёт о ходе исполнителя (сверка ревизии не подключена) — владелец открывает его заново. */
  const reopen = async () => {
    unmountAll();
    show();
    await until(() => expect(card()).not.toBeNull());
  };
  /** Нажать, когда кнопка появилась; фразу спрашивают — ввести. */
  const press = async (where: () => ParentNode | null, label: string) => {
    const find = () => Array.from(where()?.querySelectorAll("button") ?? [])
      .find((b) => b.textContent === label && !b.disabled && b.getAttribute("aria-disabled") !== "true");
    await until(() => expect(find(), label).toBeDefined());
    await showPaneOf(where());
    await click(find());
  };
  const says = (where: () => ParentNode | null, words: string) => until(() => expect(where()?.textContent).toContain(words));
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const field = (label: string) => Array.from(dialog()!.querySelectorAll("label")).find((l) => l.textContent!.startsWith(label))!
    .querySelector<HTMLInputElement & HTMLSelectElement>("input, select")!;
  const set = (element: HTMLInputElement | HTMLSelectElement, value: string) => act(() => {
    const proto = element instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event(element instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });

  show();
  await until(() => expect(card()).not.toBeNull());
  return { card, pane, dialog, field, set, press, says, reopen };
}

type Window = Awaited<ReturnType<typeof open>>;

/** Кнопками карточки от «Входящих» до пуска; затем тред создаёт диспетчер. */
async function launch(w: Awaited<ReturnType<typeof world>>, view: Window, beforeStart?: () => void): Promise<string> {
  const { card, dialog, field, set, press, says } = view;
  // Первая подписанная команда открывает сессию владельца — спрашивают фразу.
  await press(card, "В анализ");
  await press(card, "Задать критерий");
  await set(field("Что должно быть сделано"), "Отчёт лежит в корне");
  await set(field("Файл в рабочей копии"), "REPORT.md");
  await set(field("Что проверить"), "contains");
  await set(field("Ожидаемое значение"), "Готово");
  await press(dialog, "Записать критерий");
  await press(card, "Готово к работе");
  await press(card, "Назначить");
  await until(() => expect(dialog()!.querySelector('input[type="radio"]')).not.toBeNull());
  // Свой узел назван словами, а не идентификатором.
  expect(dialog()!.querySelector("fieldset label")!.textContent).toContain("Этот сервер / h1");
  await click(dialog()!.querySelector<HTMLInputElement>('input[type="radio"]'));
  await press(dialog, "Назначить");
  beforeStart?.();
  await press(card, "Запустить");
  // С отказами хоста исход пуска другой — его проверяет сам тест.
  if (beforeStart === undefined) await says(card, "Тред создан, ждём первого действия исполнителя");
  const threadOf = () => w.t.port.get<{ thread_id: string | null }>("SELECT thread_id FROM execution_attempt WHERE task_id = ?", [w.task])?.thread_id;
  await vi.waitFor(async () => {
    await w.t.imperium.tick();
    expect(threadOf()).toEqual(expect.any(String));
  });
  return threadOf()!;
}

const phaseOf = (w: Awaited<ReturnType<typeof world>>) => w.t.port.get<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [w.task])!.phase;

/** Готовая назначенная задача — командами сервера. */
function readyTask({ t, owner }: Awaited<ReturnType<typeof world>>, title: string): string {
  const rev = (task: string) => t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
  const task = owner("task.create", { title }, { scope: { project: "p1", campaign: "c1" } }).entity_refs[0]!.id;
  const on = (name: string, payload: unknown) =>
    expect(owner(name, payload, { scope: { task, project: "p1", campaign: "c1" }, expected_rev: rev(task) })).toMatchObject({ status: "ok" });
  on("task.transition", { to: "analysis" });
  on("criteria.modify", { change: "add", text: "Отчёт есть", check: { path: "REPORT.md", expect: { kind: "exists" } } });
  on("task.transition", { to: "ready" });
  on("task.assign", { profile_revision_id: "pr-live", assignee_node_id: t.nodeId, assignee_host_id: "h1" });
  return task;
}

/** По задаче в каждой фазе с кнопкой — командами сервера, окно ещё не открывали. */
async function phases(w: Awaited<ReturnType<typeof world>>) {
  const { t, owner } = w;
  const rev = (task: string) => t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
  const on = (task: string, name: string, payload: unknown) =>
    expect(owner(name, payload, { scope: { task, project: "p1", campaign: "c1" }, expected_rev: rev(task) })).toMatchObject({ status: "ok" });
  const create = (title: string) => owner("task.create", { title }, { scope: { project: "p1", campaign: "c1" } }).entity_refs[0]!.id;
  const check = { path: "REPORT.md", expect: { kind: "exists" } };
  const launch = async (task: string) => {
    const body = t.envelope("attempt.start", {}, { scope: { task }, expected_rev: rev(task) });
    expect(await launchPrepare.execute(body, t.signed(body))).toMatchObject({ status: "ok" });
  };
  const threadOf = async (task: string) => {
    const read = () => t.port.get<{ thread_id: string | null }>("SELECT thread_id FROM execution_attempt WHERE task_id = ?", [task])?.thread_id;
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(read()).toEqual(expect.any(String));
    });
    return read()!;
  };

  const analysis = create("Анализ");
  on(analysis, "task.transition", { to: "analysis" });
  const ready = create("Готовая");
  on(ready, "task.transition", { to: "analysis" });
  on(ready, "criteria.modify", { change: "add", text: "Отчёт есть", check });
  on(ready, "task.transition", { to: "ready" });
  // Проверка: посеянная задача пущена, исполнитель отчитался и сдал.
  on("t1", "criteria.modify", { change: "edit", criterion_id: "cr-t1", check });
  await launch("t1");
  const reviewer = await threadOf("t1");
  const handOver = (task: string, thread: string) => {
    const executor = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task } }), t.tool(thread));
    expect(executor("result.report", { result: "pass", summary: "Готово" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
  };
  handOver("t1", reviewer);
  // Работа без действующей попытки: вторая задача сдана, остановлена и возвращена — ждёт пуска.
  const limits = { executors: 2, reviewers: 1, expected: { executors: 5, reviewers: 3 } };
  expect(owner("team.limits.set", limits, { scope: {} })).toMatchObject({ status: "ok" });
  const work = create("Возвращённая");
  on(work, "task.transition", { to: "analysis" });
  on(work, "criteria.modify", { change: "add", text: "Отчёт есть", check });
  on(work, "task.transition", { to: "ready" });
  on(work, "task.assign", { profile_revision_id: "pr-live", assignee_node_id: t.nodeId, assignee_host_id: "h1" });
  await launch(work);
  const stopped = await threadOf(work);
  handOver(work, stopped);
  const attempt = t.port.get<{ id: string }>("SELECT id FROM execution_attempt WHERE task_id = ?", [work])!.id;
  expect(owner("request_stop", { attempt_id: attempt }, { scope: { task: work }, expected_rev: rev(work) })).toMatchObject({ status: "ok" });
  await t.imperium.tick();
  await t.h.settle(stopped);
  await vi.waitFor(() => expect(t.port.get("SELECT execution_state FROM execution_attempt WHERE task_id = ?", [work])).toEqual({ execution_state: "stopped" }));
  on(work, "task.transition", { to: "work" });
  return { inbox: w.task, analysis, ready, work, review: "t1" };
}

describe("кнопка шага в смонтированном окне поверх настоящего корня", () => {
  it("свежее окно без единой команды: на карточке каждой фазы своя кнопка (D1096)", async () => {
    const w = await world();
    const tasks = await phases(w);
    await open(w);
    const button = (task: string) => document.querySelector(`[data-task-id="${task}"] button[data-part="step"]`)?.textContent;
    await until(() => expect(Object.fromEntries(Object.entries(tasks).map(([phase, task]) => [phase, button(task)]))).toStrictEqual({
      inbox: "В анализ", analysis: "Готово к работе", ready: "Назначить", work: "Запустить снова", review: "Проверить",
    }));
    expect(testid("owner-phrase")).toBeNull();
  }, 60_000);

  it("новая задача проходит от «Входящих» до «Принято» нажатиями; отчёт и сдачу делает исполнитель", async () => {
    const w = await world();
    const view = await open(w);
    const threadId = await launch(w, view);

    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: w.task } }), w.t.tool(threadId));
    expect(executor("result.report", { result: "pass", summary: "Отчёт записан" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });

    await view.reopen();
    // «Принять» на карточке команды не шлёт; до приёмки задача открывается в панели.
    await click(view.card());
    await view.press(view.pane, "Проверить");
    await view.press(view.pane, "Подтвердить проверку");
    await view.says(view.pane, "Отчёт исполнителя: Отчёт записан");
    await view.says(view.pane, "Проверка № 1 пройдена");
    await view.press(view.pane, "Принять");
    await view.press(view.dialog, "Принять");
    await until(() => expect(phaseOf(w)).toBe("accepted"));
    await until(() => expect(view.card()!.querySelector('[data-part="step"]')).toBeNull());
    expect(w.t.port.all("SELECT result FROM acceptance WHERE task_id = ?", [w.task])).toEqual([{ result: "pass" }]);
  }, 60_000);

  it("перезагрузка плагина с готовой задачей: пустое удержание снимается само — пуск открыт (D1123, D1181)", async () => {
    const w = await world();
    const task = readyTask(w, "Готовая");
    await w.t.reload();
    await vi.waitFor(() => expect(nodeIdentity.state().status).toBe("ready"));
    const view = await open({ ...w, task });
    await view.press(view.card, "Запустить");
    // Пуск принят и ушёл: попытка заведена, диспетчер создаёт тред.
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(w.t.port.get("SELECT execution_state FROM execution_attempt WHERE task_id = ? AND thread_id IS NOT NULL", [task])).toEqual({ execution_state: "dispatching" });
    });
    await view.reopen();
    await view.says(view.card, "Тред создан, ждём первого действия исполнителя");
    expect(view.card()!.textContent).not.toContain("Исполнитель работает");
  }, 60_000);

  it("перезагрузка с намерением прежнего запуска: удержание остаётся, причина названа на карточке (D1181)", async () => {
    const w = await world();
    const task = readyTask(w, "Готовая");
    expect(w.t.storage().uow.run((tx) => enqueue(tx, {
      id: "q-held", kind: "thread.send", effectClass: "mutating", payload: { threadId: "th-gone", text: "продолжай" }, dedupeKey: "send:held", nextAt: 9_000_000_000_000, createdAt: 1, createdBy: "seed",
    }))).toMatchObject({ ok: true });
    // Сообщение уже брали в выдачу: его повтор опасен, и после перезагрузки оно ждёт владельца.
    w.t.port.run("UPDATE outbox SET attempts = 1 WHERE id = 'q-held'");
    await w.t.reload();
    await vi.waitFor(() => expect(nodeIdentity.state().status).toBe("ready"));
    const view = await open({ ...w, task });
    await view.says(view.card, "Запуски удержаны: снимите удержание в «Настройках»");
    expect(view.card()!.querySelector('button[data-part="step"]')).toBeNull();
  }, 60_000);

  it("чужая модель и отказ 403 в остановке: нигде не сказано «подтверждено BB», тред назван (D1121)", async () => {
    const w = await world();
    const view = await open(w);
    const threadId = await launch(w, view, () => {
      w.t.h.faults.model = "claude-opus-5-5";
      w.t.h.faults.stopRefused = true;
    });
    await vi.waitFor(async () => {
      await w.t.imperium.tick();
      expect(w.t.port.all("SELECT state FROM outbox WHERE kind = 'thread.stop'")).toEqual([{ state: "failed" }]);
    });
    await view.reopen();
    const unproven = "Остановка не подтверждена BB: тред может ещё работать";
    await view.says(view.card, unproven);
    // Строка попытки на самой карточке — то же правило: голого «Остановлена» нет.
    expect(view.card()!.querySelector('[data-part="execution"]')!.textContent).toBe(unproven);
    await view.says(view.card, `Остановите тред ${threadId} в BB`);
    await click(view.card());
    await view.says(view.pane, `Остановите тред ${threadId} в BB`);
    const attempts = () => view.pane()!.querySelector('[data-section="attempts"]');
    await view.says(attempts, unproven);
    expect(view.pane()!.querySelector('button[data-part="stop"]')).toBeNull();
    expect(document.body.textContent).not.toContain("подтверждено BB");
  }, 60_000);

  it("«Остановить попытку» во вкладке «Задача»: через «Подтвердить», состояния словами, подтверждает BB (D1047)", async () => {
    const w = await world();
    const view = await open(w);
    const threadId = await launch(w, view);

    await view.reopen();
    await click(view.card());
    // Необратимое — через «Подтвердить»; фразу остановка не спрашивает.
    await view.press(view.pane, "Остановить попытку");
    await view.press(view.dialog, "Подтвердить");
    await view.says(view.pane, "Остановка запрошена, BB её ещё не подтвердил");
    expect(testid("owner-phrase")).toBeNull();
    await w.t.imperium.tick();
    await w.t.h.settle(threadId);
    await vi.waitFor(() => expect(w.t.port.get("SELECT execution_state FROM execution_attempt WHERE task_id = ?", [w.task])).toEqual({ execution_state: "stopped" }));
    await view.reopen();
    await view.says(view.pane, "Остановлена, подтверждено BB");
  }, 60_000);
});
