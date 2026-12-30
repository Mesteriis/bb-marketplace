// @vitest-environment jsdom
// T1552: ежедневные кнопки нажатиями в смонтированном окне (`app.tsx` настоящий) поверх настоящего корня плагина.
// Двойники — только хост BB и `useRpc()`: подписи делает окно, проверяет сервер.
import { act, type ComponentType } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { launchPrepare } from "../../src/composition/launch.ts";
import { nodeIdentity } from "../../src/composition/node-local.ts";
import type { CommandEnvelope } from "../../src/core/application/envelope.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { booted, seed, unloadWorlds, type World } from "../support/root-world.ts";
import { click, mount, testid, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
/** Переходы к тредам, которые окно просит у BB. */
const opened = vi.hoisted(() => [] as string[]);
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useBbNavigate: () => ({ toThread: (id: string) => void opened.push(id) }),
  experimental_useSidebarThreads: () => ({ status: "ready", threads: [] }),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
}));

afterAll(() => disposeStorageHosts());
beforeEach(() => vi.resetModules());
afterEach(async () => {
  unmountAll();
  window.localStorage.clear();
  await unloadWorlds();
});

/** Ждать настоящий корень: общий предел, как у `until`, — под полным прогоном пуск не укладывается в секунду. */
const eventually = (check: () => unknown) => vi.waitFor(check, { timeout: 12_000 });

/** Настоящий корень: узел допущен при старте, посеяны проект, привязка и задача `t1` в «Готово к работе». */
async function world() {
  const t: World = await booted(undefined, undefined, { ownerKey: true });
  await eventually(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope> = {}) => {
    const body = t.envelope(name, payload, over);
    return t.application().execute(body, t.signed(body));
  };
  seed(t);
  await eventually(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  host.rpc = {
    call: async (method, input) =>
      t.h.rpc[method]!(JSON.parse(JSON.stringify(input ?? {})), { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal }),
  };
  return { t, owner };
}

type Stand = Awaited<ReturnType<typeof world>>;

/** Пуск `t1` настоящими командами; тред создан диспетчером. */
async function running({ t, owner }: Stand): Promise<string> {
  const criterion = { change: "edit", criterion_id: "cr-t1", check: { path: "REPORT.md", expect: { kind: "exists" } } };
  expect(owner("criteria.modify", criterion, { expected_rev: t.rev() })).toMatchObject({ status: "ok" });
  const body = t.envelope("attempt.start", {}, { scope: { task: "t1" }, expected_rev: t.rev() });
  expect(await launchPrepare.execute(body, t.signed(body))).toMatchObject({ status: "ok" });
  await t.imperium.tick();
  await t.imperium.tick();
  return t.port.get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt")!.thread_id;
}

/** Открыть окно так, как его открывает BB: шапка и тело навигационной панели. */
async function open(w: Stand, taskId = "t1") {
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let entry: { component: ComponentType; headerContent: ComponentType } | undefined;
  app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
  const { component: Body, headerContent: Header } = entry!;
  mount(<Header />);
  mount(<Body />);
  const card = () => document.querySelector<HTMLElement>(`[data-task-id="${taskId}"]`);
  await until(() => expect(card()).not.toBeNull());
  const named = (where: ParentNode, label: string) => Array.from(where.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === label);
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const press = async (where: () => ParentNode | null, label: string) => {
    const find = () => (where() === null ? undefined : named(where()!, label));
    await until(() => expect(find()?.getAttribute("aria-disabled") === "true" || find() === undefined, label).toBe(false));
    await click(find());
  };
  /** Пункт меню карточки; меню появляется после чтения разрешённого. */
  const choose = async (label: string) => {
    const button = () => card()?.querySelector<HTMLButtonElement>('[data-part="menu-button"]');
    await until(() => expect(button()?.getAttribute("aria-disabled")).toBe("false"));
    await click(button()!);
    await press(() => card(), label);
  };
  const set = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return { card, dialog, press, choose, set };
}

const row = (t: World) => t.port.get<{ phase: string; title: string }>("SELECT phase, title FROM task WHERE id = 't1'")!;

describe("ежедневные кнопки в окне (T1552)", () => {
  it("«Изменить»: новое название записано и видно на карточке", async () => {
    const w = await world();
    const view = await open(w);
    await view.choose("Изменить…");
    await view.set(view.dialog()!.querySelector<HTMLInputElement>('input[name="title"]')!, "Выгрузка без потерь");
    await view.press(view.dialog, "Сохранить");
    await until(() => expect(row(w.t).title).toBe("Выгрузка без потерь"));
    await until(() => expect(view.card()!.textContent).toContain("Выгрузка без потерь"));
  });

  it("«Отменить» у задачи без попытки: задача отменена и ушла с доски", async () => {
    const w = await world();
    const view = await open(w);
    await view.choose("Отменить");
    await view.press(view.dialog, "Подтвердить");
    await until(() => expect(row(w.t).phase).toBe("cancelled"));
    await until(() => expect(view.card()).toBeNull());
  });

  it("«Отменить» у идущей попытки: остановка, подтверждение хоста, затем отмена", async () => {
    const w = await world();
    const threadId = await running(w);
    const view = await open(w);
    await view.choose("Отменить");
    await view.press(view.dialog, "Подтвердить");
    const attempt = () => w.t.port.get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt")!.execution_state;
    await until(() => expect(attempt()).toBe("stop_requested"));
    expect(row(w.t).phase).toBe("work");
    await w.t.imperium.tick();
    // Конец хода остановленного треда — подтверждение хоста.
    await w.t.h.settle(threadId);
    await eventually(() => expect(attempt()).toBe("stopped"));
    await until(() => expect(row(w.t).phase).toBe("cancelled"));
  });

  it("«Вернуть на доработку»: замечание уходит в поручение новой попытки", async () => {
    const w = await world();
    const threadId = await running(w);
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: "t1" } }), w.t.tool(threadId));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    const view = await open(w);
    await view.choose("Вернуть на доработку…");
    await view.set(view.dialog()!.querySelector("textarea")!, "Нет теста пустого списка");
    await view.press(view.dialog, "Вернуть");
    await until(() => expect(row(w.t).phase).toBe("work"));
    // Прежний тред остановлен возвратом; после подтверждения хоста новая попытка пускается кнопкой карточки.
    await w.t.imperium.tick();
    w.t.h.fake.controls.confirmStop(threadId);
    await w.t.h.settle(threadId);
    await eventually(async () => {
      await w.t.imperium.tick();
      expect(w.t.port.get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt ORDER BY attempt_no LIMIT 1")!.execution_state).toBe("stopped");
    });
    unmountAll();
    const again = await open(w);
    await until(() => expect(again.card()!.textContent).not.toContain("Проверяется"));
    await again.press(again.card, "Запустить снова");
    await eventually(async () => {
      await w.t.imperium.tick();
      const prompts = w.t.h.fake.calls.filter((call) => call.method === "threads.spawn").map((call) => (call.args as { prompt: string }).prompt);
      expect(prompts).toHaveLength(2);
      expect(prompts[1]).toContain("Нет теста пустого списка");
    });
  });

  it("«В архив» у принятой задачи: записано и ушла с доски", async () => {
    const w = await world();
    // Принятие проверяют сквозные тесты приёмки; здесь нужна только задача в «Принято».
    expect(w.t.storage().uow.run((tx) => tx.run("UPDATE task SET phase = 'accepted' WHERE id = 't1'"))).toMatchObject({ ok: true });
    const view = await open(w);
    await view.choose("В архив");
    await view.press(view.dialog, "Подтвердить");
    await until(() => expect(row(w.t).phase).toBe("archived"));
    await until(() => expect(view.card()).toBeNull());
  });

  it("прежний тред не остановлен: задача говорит об этом, открывает тред и отменяется (D1212)", async () => {
    const w = await world();
    const threadId = await running(w);
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: "t1" } }), w.t.tool(threadId));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    w.t.h.faults.stopRefused = true;
    expect(w.owner("review.reject", {}, { scope: { task: "t1" }, expected_rev: w.t.rev() })).toMatchObject({ status: "ok" });
    await w.t.imperium.tick();
    const view = await open(w);
    const card = () => view.card()!;
    await until(() => expect(card().textContent).toContain("Прежний исполнитель ещё работает. BB не остановил его тред: откройте тред и остановите там"));
    expect(card().textContent).toContain("BB отказал в остановке");
    // T1560: тред в ошибке сам не расходится — назван выход.
    expect(card().textContent).toContain("крайняя мера архив");
    expect(card().textContent).toContain("вместе с незакоммиченным");
    // Вместо совета, которому некуда следовать.
    expect(card().textContent).not.toContain("остановите попытку");
    expect(card().textContent).not.toContain("Запустить снова");
    await view.press(view.card, "Открыть тред исполнителя");
    expect(opened).toEqual([threadId]);
    await view.press(view.card, "Отменить");
    await view.press(view.dialog, "Подтвердить");
    await until(() => expect(row(w.t).phase).toBe("cancelled"));
  });

  it("возврат: окно само дочитывает остановку прежнего треда и показывает «Запустить снова» (T1552)", async () => {
    const w = await world();
    const threadId = await running(w);
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: "t1" } }), w.t.tool(threadId));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    expect(w.owner("review.reject", {}, { scope: { task: "t1" }, expected_rev: w.t.rev() })).toMatchObject({ status: "ok" });
    await w.t.imperium.tick();
    const view = await open(w);
    await until(() => expect(view.card()!.textContent).toContain("Останавливаем прежнего исполнителя…"));
    expect(view.card()!.textContent).not.toContain("BB не остановил");
    // Тред закончил ход; дальше в окне никто ничего не нажимает.
    w.t.h.fake.controls.confirmStop(threadId);
    await until(() => expect(view.card()!.textContent).toContain("Запустить снова"));
    expect(view.card()!.textContent).not.toContain("прежнего исполнителя");
  }, 30_000);

  it("прежний тред не остановился за две минуты: сказано, что BB его не остановил (T1552)", async () => {
    // Часы плагин берёт при старте: подменяются до него.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const w = await world();
    await running(w);
    const threadId = w.t.port.get<{ thread_id: string }>("SELECT thread_id FROM execution_attempt")!.thread_id;
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: "t1" } }), w.t.tool(threadId));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    expect(w.owner("review.reject", {}, { scope: { task: "t1" }, expected_rev: w.t.rev() })).toMatchObject({ status: "ok" });
    await w.t.imperium.tick();
    vi.setSystemTime(Date.now() + 121_000);
    const view = await open(w);
    await until(() => expect(view.card()!.textContent).toContain("Прежний исполнитель ещё работает. BB не остановил его тред: откройте тред и остановите там"));
  }, 30_000);

  it("пуск при нечитаемом прежнем треде: тред назван и сказано, что делать (T1560)", async () => {
    const w = await world();
    const threadId = await running(w);
    const executor = (name: string, payload: unknown) => w.t.application().execute(w.t.envelope(name, payload, { scope: { task: "t1" } }), w.t.tool(threadId));
    expect(executor("result.report", { result: "pass", summary: "Сделано" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
    expect(w.owner("review.reject", {}, { scope: { task: "t1" }, expected_rev: w.t.rev() })).toMatchObject({ status: "ok" });
    await w.t.imperium.tick();
    w.t.h.fake.controls.confirmStop(threadId);
    await w.t.h.settle(threadId);
    await eventually(() => expect(w.t.port.get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt ORDER BY attempt_no LIMIT 1")!.execution_state).toBe("stopped"));
    w.t.h.faults.unreadable = threadId;
    const view = await open(w);
    await view.press(view.card, "Запустить снова");
    await until(() => expect(view.card()!.textContent).toContain(`прежний тред ${threadId} не читается у BB, поэтому пуск закрыт`));
    // T1561: пока BB тред не отдаёт, «повторите пуск» ничего не откроет — так и сказано.
    expect(view.card()!.textContent).toContain("Пуск откроется, только когда BB снова отдаст тред или покажет его в архиве остановленным");
    expect(view.card()!.textContent).not.toContain("повторите пуск");
    expect(view.card()!.textContent).toContain("удаляет его папку вместе с незакоммиченным");
  }, 30_000);

  it("остановленную задачу пускает снова та же кнопка «Запустить снова» (T1561)", async () => {
    const w = await world();
    const threadId = await running(w);
    const attempt = w.t.port.get<{ id: string }>("SELECT id FROM execution_attempt")!.id;
    expect(w.owner("request_stop", { attempt_id: attempt }, { scope: { task: "t1" }, expected_rev: w.t.rev() })).toMatchObject({ status: "ok" });
    await w.t.imperium.tick();
    w.t.h.fake.controls.confirmStop(threadId);
    await w.t.h.settle(threadId);
    await eventually(() => expect(w.t.port.get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt")!.execution_state).toBe("stopped"));
    const view = await open(w);
    await view.press(view.card, "Запустить снова");
    expect(view.card()!.textContent).not.toContain("заведите новую");
    await eventually(async () => {
      await w.t.imperium.tick();
      expect(w.t.h.fake.calls.filter((call) => call.method === "threads.spawn")).toHaveLength(2);
    });
  }, 30_000);

  it("потерянную попытку останавливают с карточки, и она пускается снова (T1565)", async () => {
    const w = await world();
    const threadId = await running(w);
    w.t.h.fake.controls.activateThread(threadId);
    w.t.h.fake.controls.archiveThread(threadId);
    await w.t.h.settle(threadId);
    await eventually(() => expect(w.t.port.get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt")!.execution_state).toBe("lost"));
    const view = await open(w);
    // На карточке доски названы оба выхода.
    await until(() => expect(view.card()!.textContent).toContain("«Остановить попытку»"));
    expect(view.card()!.textContent).toContain("«Отменить»");
    await click(view.card()!);
    const stop = () => document.querySelector<HTMLButtonElement>('button[data-part="stop"]');
    await until(() => expect(stop()).not.toBeNull());
    await click(stop()!);
    await view.press(() => document.body, "Подтвердить");
    await until(() => expect(view.card()!.textContent).toContain("Остановка запрошена"));
    expect(stop()).toBeNull();
    w.t.h.fake.controls.confirmStop(threadId);
    await until(() => expect(view.card()!.textContent).toContain("Запустить снова"));
  }, 30_000);

  it("отвязка проекта из списка проектов", async () => {
    const w = await world();
    await open(w);
    const pane = () => testid("projects-list") ?? document.body;
    const named = (label: string) => Array.from(pane().querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === label);
    await until(() => expect(named("Сведения")).toBeDefined());
    await click(named("Сведения"));
    await until(() => expect(named("Отвязать")).toBeDefined());
    await click(named("Отвязать"));
    const confirm = () => pane().querySelector<HTMLButtonElement>('[data-focus^="confirm:"]');
    await until(() => expect(confirm()).not.toBeNull());
    await click(confirm());
    await until(() => expect(w.t.port.get<{ state: string }>("SELECT state FROM project_binding WHERE id = 'b1'")!.state).toBe("unbound"));
  });
});
