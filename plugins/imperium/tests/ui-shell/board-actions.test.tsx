// @vitest-environment jsdom
// P4-05: меню, клавиши M и A, формы и исходы команды. Оба порта — двойники.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Result, ResultError } from "../../src/core/application/result.ts";
import { AssignDialog } from "../../src/ui/board/assign-dialog.tsx";
import { Board } from "../../src/ui/board/board.tsx";
import { Reports } from "../../src/ui/board/outcome.tsx";
import { commandsOf, stamp } from "../../src/ui/board/board-commands.ts";
import { boardT } from "../../src/ui/board/card.tsx";
import { CreateButton } from "../../src/ui/board/create-button.tsx";
import type { WorkTypeChoice } from "../../src/ui/board/task-form.tsx";
import type { AssignOption, BoardActionsPort, BoardAllowed, BoardCommand, BoardPort, BoardSnapshot, BoardTask, CreateTarget } from "../../src/ui/ports.ts";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function task(over: Partial<BoardTask> = {}): BoardTask {
  return {
    taskId: "t", rev: 4, title: "Разбор", priority: 0, project: { id: "p", name: "web" }, campaign: { id: "c", title: "Запуск" },
    phase: "ready", stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null,
    reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [], ...over,
  };
}

const ALL: BoardAllowed = { create: true, update: true, transition: true, assign: true };
const TARGETS: readonly CreateTarget[] = [{ projectId: "p", projectName: "web", campaignId: "c", campaignTitle: "Запуск" }];
const PAIRS: readonly AssignOption[] = [
  { profileRevisionId: "r0", profileName: "Писец", nodeId: "n0", hostId: "h0" },
  { profileRevisionId: "r1", profileName: "Механикус", nodeId: "n1", hostId: "h1" },
];

const ok: Result = { status: "ok", entity_refs: [], new_rev: 5, event_id: "e1" };
const pending: Result = { status: "accepted_pending", entity_refs: [], event_id: "e1" };
const refusal = (code: string, extra: Partial<ResultError> = {}): ResultError =>
  ({ code, i18n_key: `error.${code}`, params: {}, retryable: false, ...extra });
const no = (code: string, extra: Partial<ResultError> = {}): Result => ({ status: "rejected", entity_refs: [], event_id: null, error: refusal(code, extra) });
const conflict: Result = { status: "conflict", entity_refs: [], event_id: null, error: refusal("rev_conflict", { params: { expected: 4, actual: 5 } }) };

interface Doubles {
  readonly allowed?: BoardAllowed | Error;
  readonly targets?: readonly CreateTarget[];
  readonly pairs?: readonly AssignOption[];
  /** So many first calls of `submit` throw at once. */
  readonly throws?: number;
}

function actionsDouble(over: Doubles = {}) {
  const sent: BoardCommand[] = [];
  const asked: string[] = [];
  const waiting: { resolve: (reply: Result) => void; reject: (error: Error) => void }[] = [];
  const port: BoardActionsPort = {
    submit: (command) => {
      sent.push(command);
      if (sent.length <= (over.throws ?? 0)) throw new Error("boom");
      return new Promise<Result>((resolve, reject) => waiting.push({ resolve, reject }));
    },
    allowed: async () => {
      if (over.allowed instanceof Error) throw over.allowed;
      return over.allowed ?? ALL;
    },
    createTargets: async () => over.targets ?? TARGETS,
    assignOptions: async (taskId) => {
      asked.push(taskId);
      return over.pairs ?? PAIRS;
    },
  };
  return { port, sent, asked, waiting };
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

function mount(element: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  act(() => root.render(element));
  const render = (next: ReactElement) => act(() => root.render(next));
  const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
  const one = (selector: string) => host.querySelector<HTMLElement>(selector)!;
  const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
  const button = (name: string) => all("button").find((b) => b.textContent === name)!;
  const click = (target: HTMLElement) => act(() => target.click());
  const press = (key: string, modifiers: KeyboardEventInit = {}) => act(() => {
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }));
  });
  return {
    host, all, one, text, button, click, press, render,
    unmount: () => act(() => root.unmount()),
    card: (taskId = "t") => one(`[data-task-id="${taskId}"]`),
    ids: (phase: string) => all(`[data-task-id][data-phase="${phase}"]`).map((el) => el.dataset["taskId"]),
    menuButton: (taskId = "t") => one(`[data-task-id="${taskId}"] [data-part="menu-button"]`),
    items: () => all('[role="menuitem"]').map((el) => el.textContent),
    item: (name: string) => all('[role="menuitem"]').find((el) => el.textContent === name)!,
    dialog: () => host.querySelector<HTMLElement>('[role="dialog"]'),
    /** Everything that reports the fate of a command. */
    reports: () => all('[data-part="notice"], [data-part="outcome"], [data-part="flight"]').map((el) => el.textContent).join("|"),
    notice: () => all('[data-part="notice"]').map((el) => el.textContent).join("|"),
    close: (taskId: string) => click(one(`button[aria-label="Закрыть сообщение по задаче ${taskId}"]`)),
    outcome: () => host.querySelector('[data-part="outcome"]')?.textContent ?? "",
    flight: (taskId = "t") => host.querySelector(`[data-task-id="${taskId}"] [data-part="flight"]`)?.textContent ?? "",
    type(value: string, selector = 'input[name="title"]') {
      const input = one(selector) as HTMLInputElement;
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    value: (selector = 'input[name="title"]') => (one(selector) as HTMLInputElement).value,
    select(selector: string, value: string) {
      const select = one(selector) as HTMLSelectElement;
      act(() => {
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
    },
  };
}

interface Options extends Doubles {
  readonly tasks?: readonly BoardTask[];
  readonly store?: UiStore;
  readonly actions?: ReturnType<typeof actionsDouble>;
  readonly workTypes?: readonly WorkTypeChoice[];
  readonly without?: boolean;
}

async function show(options: Options = {}) {
  const { tasks = [task()], store = createUiStore(), actions = actionsDouble(options), workTypes } = options;
  const data = { current: { nodes: [], tasks } as BoardSnapshot, loads: 0 };
  const port: BoardPort = { load: async () => { data.loads += 1; return data.current; } };
  const element = <Board store={store} port={port} actions={options.without === true ? undefined : actions.port} workTypes={workTypes} onOpenTask={(id) => opened.push(id)} now={() => 0} />;
  const opened: string[] = [];
  const view = mount(element);
  await settle();
  /** The next snapshot of the single check; `reconnected` counts one more reconnection. */
  const reload = async (next: readonly BoardTask[], reconnected = false) => {
    data.current = { nodes: [], tasks: next };
    act(() => store.setRevision((store.get().revision ?? 1) + 1, reconnected));
    await settle();
  };
  const reply = async (result: Result, at = actions.waiting.length - 1) => {
    act(() => actions.waiting[at]!.resolve(result));
    await settle();
  };
  const drop = async (at = actions.waiting.length - 1) => {
    act(() => actions.waiting[at]!.reject(new Error("ECONNRESET")));
    await settle();
  };
  /** M on the focused card, then the item of the menu. */
  const choose = async (name: string, taskId = "t") => {
    act(() => view.card(taskId).focus());
    view.press("m");
    view.click(view.item(name));
    await settle();
  };
  /** The edit or assign window of a card, through its menu button. */
  const open = async (name: "Изменить…" | "Назначить…", taskId = "t") => {
    view.click(view.menuButton(taskId));
    view.click(view.item(name));
    await settle();
  };
  return { ...view, store, actions, data, opened, reload, reply, drop, choose, open, element };
}

/** The commands without their ids: those are asserted on their own (D897). */
const bare = (sent: readonly BoardCommand[]) => sent.map(({ commandId: _id, ...command }) => command);

/** D1210: из поля окна первый Escape только выходит в окно, закрывает следующий. */
const escapeFromField = (view: { press(key: string): void }) => {
  view.press("Escape");
  expect(document.activeElement?.getAttribute("role")).toBe("dialog");
  view.press("Escape");
};

describe("(2) управление меню с клавиатуры", () => {
  it("русская раскладка: «ь» открывает меню так же, как M; с Ctrl клавиша не наша", async () => {
    const view = await show();
    act(() => view.card().focus());
    view.press("m", { ctrlKey: true });
    expect(view.all('[role="menu"]')).toHaveLength(0);
    view.press("ь", { code: "KeyM" });
    expect(view.all('[role="menu"]')).toHaveLength(1);
  });
  it("стрелки ходят по пунктам, Escape закрывает и возвращает фокус карточке; карточка не открывается", async () => {
    const view = await show();
    act(() => view.card().focus());
    view.press("m");
    expect(document.activeElement?.textContent).toBe("Назначить…");
    view.press("ArrowDown");
    expect(document.activeElement?.textContent).toBe("Изменить…");
    view.press("ArrowUp");
    view.press("ArrowUp");
    expect(document.activeElement?.textContent).toBe("Изменить…");
    view.press("Escape");
    expect(view.all('[role="menu"]')).toHaveLength(0);
    expect(document.activeElement).toBe(view.card());
    expect(view.opened).toEqual([]);
    expect(view.actions.sent).toEqual([]);
  });
  it("кнопка меню достижима Tab вместе с карточкой и не открывает задачу", async () => {
    const view = await show({ tasks: [task(), task({ taskId: "u" })] });
    expect([view.menuButton("t").tabIndex, view.menuButton("u").tabIndex]).toEqual([0, -1]);
    expect(view.menuButton().getAttribute("aria-label")).toBe("Действия с задачей «Разбор»");
    view.click(view.menuButton());
    expect(view.menuButton().getAttribute("aria-expanded")).toBe("true");
    view.click(view.menuButton());
    expect(view.all('[role="menu"]')).toHaveLength(0);
    expect(view.opened).toEqual([]);
  });
  it("уход фокуса из меню закрывает его", async () => {
    const view = await show();
    view.click(view.menuButton());
    act(() => view.one('input[type="search"]').focus());
    expect(view.all('[role="menu"]')).toHaveLength(0);
  });
});

describe("негативные", () => {
  it("allowed.transition = false: не перетаскивается, пунктов перемещения нет", async () => {
    const view = await show({ allowed: { ...ALL, transition: false } });
    expect(view.card().getAttribute("draggable")).not.toBe("true");
    view.click(view.menuButton());
    expect(view.items()).toEqual(["Назначить…", "Изменить…"]);
    expect(view.text()).not.toContain("Переместить в…");
  });
  it.each([
    ["update", ["Назначить…"]],
    ["assign", ["Изменить…"]],
  ] as const)("allowed.%s = false: пункта нет, клавиша его не открывает", async (key, items) => {
    const view = await show({ allowed: { ...ALL, [key]: false } });
    view.click(view.menuButton());
    expect(view.items()).toEqual(items);
    view.click(view.menuButton());
    act(() => view.card().focus());
    view.press("a");
    await settle();
    expect(view.dialog() === null).toBe(key === "assign");
  });
  it.each([
    ["без порта действий", { without: true }],
    ["allowed отклонён", { allowed: new Error("boom") }],
    ["всё запрещено", { allowed: { create: false, update: false, transition: false, assign: false } }],
  ] as const)("%s: ни меню, ни перетаскивания, ни клавиш", async (_name, options) => {
    const view = await show(options);
    expect(view.all('[data-part="menu-button"]')).toHaveLength(0);
    expect(view.card().getAttribute("draggable")).not.toBe("true");
    act(() => view.card().focus());
    view.press("m");
    view.press("a");
    expect(view.all('[role="menu"], [role="dialog"]')).toHaveLength(0);
    expect(view.actions.sent).toEqual([]);
  });
});

describe("сообщение доски и поздние ответы", () => {
  it("создание: старый снимок и настоящий новый кнопку не меняют id — повтор с тем же", async () => {
    const actions = actionsDouble();
    const view = await show({ actions });
    const head = mount(<CreateButton store={view.store} actions={actions.port} />);
    await settle();
    const send = () => {
      if (head.dialog() === null) head.click(head.button("Создать"));
      head.type("Разбор");
      head.click(head.one('[role="dialog"] [type="submit"]'));
    };
    send();
    await view.drop();
    await view.reload([task()], true);
    send();
    expect(actions.sent).toHaveLength(2);
    expect(actions.sent[1]).toStrictEqual(actions.sent[0]);
  });
  it("исход создания из шапки доска не повторяет", async () => {
    const actions = actionsDouble();
    const view = await show({ actions });
    const head = mount(<CreateButton store={view.store} actions={actions.port} />);
    await settle();
    head.click(head.button("Создать"));
    head.type("Разбор");
    head.click(head.one('[role="dialog"] [type="submit"]'));
    await view.reply(ok);
    expect(view.notice()).toBe("");
    expect(head.text()).toContain("Задача создана");
    expect(head.text()).not.toContain("Готово");
  });
  it.each(["нажатие мышью", "клавиша", "5 секунд"])("«Задача создана» уходит: %s (D1155)", async (how) => {
    const actions = actionsDouble();
    const view = await show({ actions });
    const head = mount(<CreateButton store={view.store} actions={actions.port} />);
    await settle();
    head.click(head.button("Создать"));
    head.type("Разбор");
    head.click(head.one('[role="dialog"] [type="submit"]'));
    vi.useFakeTimers();
    try {
      // `view.reply` ждёт настоящего таймера: при подменных ответ отдаётся здесь.
      await act(async () => { actions.waiting.at(-1)!.resolve(ok); await vi.advanceTimersByTimeAsync(0); });
      expect(head.text()).toContain("Задача создана");
      await act(async () => void (await vi.advanceTimersByTimeAsync(4_999)));
      expect(head.text()).toContain("Задача создана");
      if (how === "нажатие мышью") act(() => void document.body.dispatchEvent(new Event("pointerdown", { bubbles: true })));
      else if (how === "клавиша") act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
      else await act(async () => void (await vi.advanceTimersByTimeAsync(1)));
      expect(head.text()).not.toContain("Задача создана");
    } finally {
      vi.useRealTimers();
    }
  });
});

type Variant = 0 | 1;
interface Path {
  readonly name: string;
  /** Sends the values of a variant: for a form, typed into its window, which is opened when it is closed. */
  readonly start: (actions: ReturnType<typeof actionsDouble>) => Promise<{
    readonly view: ReturnType<typeof mount>;
    readonly send: (variant: Variant) => Promise<void>;
    /** Nothing keeps the same values from going again. */
    readonly open: () => boolean;
  }>;
}

const enabled = (view: ReturnType<typeof mount>, selector: string) => view.one(selector).getAttribute("aria-disabled") === "false";

const PATHS: readonly Path[] = [
  {
    name: "создание",
    start: async (actions) => {
      const view = mount(<CreateButton store={createUiStore()} actions={actions.port} />);
      await settle();
      const send = async (variant: Variant) => {
        if (view.dialog() === null) view.click(view.button("Создать"));
        view.type(["Разбор", "Разбор 2"][variant]!);
        view.click(view.one('[role="dialog"] [type="submit"]'));
      };
      return { view, send, open: () => enabled(view, '[role="dialog"] [type="submit"]') };
    },
  },
  {
    name: "правка",
    start: async (actions) => {
      const view = await show({ actions });
      const send = async (variant: Variant) => {
        if (view.dialog() === null) await view.open("Изменить…");
        view.type(["Разбор 2", "Разбор 3"][variant]!);
        view.click(view.button("Сохранить"));
      };
      return { view, send, open: () => enabled(view, '[role="dialog"] [type="submit"]') };
    },
  },
  {
    name: "назначение",
    start: async (actions) => {
      const view = await show({ actions });
      const send = async (variant: Variant) => {
        if (view.dialog() === null) await view.open("Назначить…");
        view.click(view.all('input[type="radio"]')[variant]!);
        view.click(view.button("Назначить"));
      };
      return { view, send, open: () => enabled(view, '[role="dialog"] [type="submit"]') };
    },
  },
];

const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe.each(PATHS)("command_id (D897): $name", ({ start }) => {
  const answer = async (actions: ReturnType<typeof actionsDouble>, reply: unknown) => {
    act(() => actions.waiting.at(-1)!.resolve(reply as Result));
    await settle();
  };
  const FAILURES: readonly (readonly [string, number, (actions: ReturnType<typeof actionsDouble>) => Promise<void>])[] = [
    ["обещание отклонено", 0, async (actions) => { act(() => actions.waiting.at(-1)!.reject(new Error("ECONNRESET"))); await settle(); }],
    ["порт бросил", 1, async () => { await settle(); }],
    ["ответ не по контракту", 0, (actions) => answer(actions, { status: "ok" })],
    ["исход unknown", 0, (actions) => answer(actions, { status: "unknown", entity_refs: [], event_id: null, error: refusal("operation_failed") })],
  ];

  it.each(FAILURES)("%s: не заперто; тот же набор — тот же id, другой — новый", async (_name, throws, fail) => {
    const actions = actionsDouble({ throws });
    const { send, open } = await start(actions);
    await send(0);
    await fail(actions);
    expect(open()).toBe(true);
    await send(0);
    await settle();
    expect(actions.sent).toHaveLength(2);
    expect(actions.sent[0]!.commandId).toMatch(UUID7);
    expect(actions.sent[1]!.commandId).toBe(actions.sent[0]!.commandId);
    act(() => actions.waiting.at(-1)!.reject(new Error("ECONNRESET")));
    await settle();
    await send(1);
    expect(actions.sent).toHaveLength(3);
    expect(actions.sent[2]!.commandId).not.toBe(actions.sent[0]!.commandId);
  });

  it.each([
    ["rejected", "storage_busy"], ["rejected", "not_ready"], ["conflict", "rev_conflict"],
  ] as const)("временный отказ (%s, %s) id сохраняет; окончательный — нет (D908)", async (status, code) => {
    const actions = actionsDouble();
    const { send } = await start(actions);
    await send(0);
    await answer(actions, { status, entity_refs: [], event_id: null, error: refusal(code, { retryable: true }) });
    await send(0);
    expect(actions.sent).toHaveLength(2);
    expect(actions.sent[1]!.commandId).toBe(actions.sent[0]!.commandId);
    await answer(actions, no("transition_denied"));
    await send(0);
    expect(actions.sent[2]!.commandId).not.toBe(actions.sent[0]!.commandId);
  });

  it("отказ сервера — известный исход: тот же набор уходит с новым id", async () => {
    const actions = actionsDouble();
    const { send } = await start(actions);
    await send(0);
    await answer(actions, no("transition_denied"));
    await send(0);
    expect(actions.sent).toHaveLength(2);
    expect(actions.sent[1]!.commandId).not.toBe(actions.sent[0]!.commandId);
  });
});

describe("command_id: создание и повтор правки", () => {
  it("после «ok» форма пуста, а та же задача создаётся уже новой командой", async () => {
    const view = await header();
    const create = async () => {
      view.click(view.button("Создать"));
      expect(view.value()).toBe("");
      view.type("Разбор");
      view.click(view.one('[role="dialog"] [type="submit"]'));
      await view.reply(ok);
    };
    await create();
    await create();
    expect(view.actions.sent[1]!.commandId).not.toBe(view.actions.sent[0]!.commandId);
  });
  it("окно закрыто и открыто заново после обрыва: тот же набор — тот же id", async () => {
    const actions = actionsDouble();
    const { view, send } = await PATHS[0]!.start(actions);
    await send(0);
    act(() => actions.waiting[0]!.reject(new Error("ECONNRESET")));
    await settle();
    escapeFromField(view);
    await send(0);
    expect(actions.sent[1]!.commandId).toBe(actions.sent[0]!.commandId);
  });
  it("у сообщения о правке кнопки «Повторить» нет: повтор — из формы", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    await view.drop();
    escapeFromField(view);
    expect(view.notice()).toContain("Результат не подтверждён");
    expect(view.button("Повторить")).toBeUndefined();
  });
  it("ответ, пришедший после снимка переподключения, id не забывает: повтор вернёт тот же исход", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    await view.reload([task({ rev: 5 })], true);
    await view.reply(ok);
    view.click(view.button("Сохранить"));
    expect(view.actions.sent[1]).toStrictEqual(view.actions.sent[0]);
  });
});

describe("ответ порта не по контракту не запирает окна", () => {
  it("список исполнителей не список: сказано и есть «Повторить»", async () => {
    const actions = actionsDouble();
    let reply: unknown = { length: 1 };
    const port: BoardActionsPort = { ...actions.port, assignOptions: async () => reply as readonly AssignOption[] };
    const view = await show({ actions: { ...actions, port } });
    await view.open("Назначить…");
    expect(view.dialog()!.textContent).toContain("Не удалось получить список исполнителей");
    reply = PAIRS;
    view.click(view.button("Повторить"));
    await settle();
    expect(view.all('input[type="radio"]')).toHaveLength(2);
  });
  it("цели создания не список: кнопки нет, шапка цела", async () => {
    const actions = actionsDouble();
    const view = mount(<CreateButton store={createUiStore()} actions={{ ...actions.port, createTargets: async () => null as never }} />);
    await settle();
    expect(view.all("button")).toHaveLength(0);
  });
});

const THREE: readonly CreateTarget[] = [
  ...TARGETS,
  { projectId: "q", projectName: "api", campaignId: "d", campaignTitle: "Шина" },
  { projectId: "r", projectName: "ops", campaignId: "e", campaignTitle: "Третья" },
];

/** A header whose lists can be changed under an open window. */
async function living() {
  const actions = actionsDouble();
  const now = { targets: THREE, allowed: ALL, fails: false };
  const read = <T,>(value: () => T) => async (): Promise<T> => {
    if (now.fails) throw new Error("boom");
    return value();
  };
  const store = createUiStore();
  const view = mount(<CreateButton store={store} actions={{ ...actions.port, allowed: read(() => now.allowed), createTargets: read(() => now.targets) }} />);
  await settle();
  let revision = 1;
  const reread = async (patch: Partial<typeof now>) => {
    Object.assign(now, patch);
    act(() => store.setRevision(++revision, false));
    await settle();
  };
  view.click(view.button("Создать"));
  view.type("Разбор");
  const submit = () => view.one('[role="dialog"] [type="submit"]');
  return { ...view, actions, reread, submit };
}

describe("окно «Создать» переживает перечитывание списков", () => {
  it.each([["сбой чтения", { fails: true }], ["не список", { targets: null as never }]])("%s: прежний список и введённое на месте", async (_name, patch) => {
    const view = await living();
    await view.reread(patch);
    expect(view.value()).toBe("Разбор");
    expect(view.all('select[name="target"] option')).toHaveLength(3);
    view.click(view.submit());
    expect(view.actions.sent).toHaveLength(1);
  });
  it.each([["право отозвано", { allowed: { ...ALL, create: false } }], ["целей не стало", { targets: [] }]])("%s: окно и введённое на месте, отправка закрыта", async (_name, patch) => {
    const view = await living();
    await view.reread(patch);
    expect(view.value()).toBe("Разбор");
    expect(view.submit().getAttribute("aria-disabled")).toBe("true");
    escapeFromField(view);
    expect(view.all("button")).toHaveLength(0);
  });
  it("выбранная кампания пропала: поле пустое, отправка закрыта, соседняя строка не берётся", async () => {
    const view = await living();
    view.select('select[name="target"]', "q\nd");
    await view.reread({ targets: [THREE[0]!, THREE[2]!] });
    expect(view.value('select[name="target"]')).toBe("");
    expect(view.one('select[name="target"] option:checked').textContent).toBe("выберите проект и кампанию");
    view.click(view.submit());
    expect(view.actions.sent).toEqual([]);
    view.select('select[name="target"]', "r\ne");
    view.click(view.submit());
    expect(view.actions.sent[0]!.scope).toEqual({ project: "r", campaign: "e" });
  });
  it("порядок списка изменился: выбранная кампания та же", async () => {
    const view = await living();
    view.select('select[name="target"]', "q\nd");
    await view.reread({ targets: [THREE[2]!, THREE[0]!, THREE[1]!] });
    view.click(view.submit());
    expect(view.actions.sent[0]!.scope).toEqual({ project: "q", campaign: "d" });
  });
});

describe("клавиши окна", () => {
  it("до оболочки не доходят", async () => {
    const view = await show();
    await view.open("Изменить…");
    const heard: string[] = [];
    const listen = (event: KeyboardEvent) => heard.push(event.key);
    window.addEventListener("keydown", listen);
    view.press("Tab");
    view.press("F6");
    view.press("Escape");
    window.removeEventListener("keydown", listen);
    expect(heard).toEqual([]);
  });
});

describe("сообщения по карточкам (QA)", () => {
  it("сообщения остаются у видимого края: область внутри ширины колонок", async () => {
    const view = await show();
    const wide = view.one('[data-part="wide"]');
    expect(wide.style.minWidth).toBe("984px");
    expect(wide.querySelector('[data-part="reports"]')).not.toBeNull();
    expect(wide.querySelectorAll("[data-column]")).toHaveLength(4);
    act(() => view.store.setFilter("phase", ["ready", "cancelled"]));
    expect(wide.style.minWidth).toBe("1232px");
  });
});

describe("создание, потерянное при закрытом окне (QA)", () => {
  const LOST = "Создание не подтверждено: «Разбор»";
  /** The board and the header's button on one port. */
  async function two() {
    const actions = actionsDouble();
    const view = await show({ actions });
    const head = mount(<CreateButton store={view.store} actions={actions.port} workTypes={[{ key: "bug", title: "Ошибка в продукте" }]} />);
    await settle();
    const submit = () => head.click(head.one('[role="dialog"] [type="submit"]'));
    const create = (title = "Разбор") => {
      if (head.dialog() === null) head.click(head.button("Создать"));
      head.type(title);
      submit();
    };
    /** Sent, the window closed, then the reply lost. */
    const lose = async (title?: string) => {
      create(title);
      escapeFromField(head);
      await view.drop();
    };
    return { view, head, actions, create, lose, submit };
  }

  it("на доске: «не подтверждено», повтор тем же command_id, после «ok» сообщения нет", async () => {
    const { view, head, actions, lose } = await two();
    await lose();
    expect(view.notice()).toContain(LOST);
    expect(view.button("Открыть форму")).toBeUndefined();
    expect(head.text()).not.toContain("подтверждено");
    view.click(view.button("Повторить"));
    expect(actions.sent).toHaveLength(2);
    expect(actions.sent[1]).toStrictEqual(actions.sent[0]);
    expect(view.button("Повторить")).toBeUndefined();
    await view.reply(ok);
    expect(view.notice()).not.toContain("не подтверждено");
    expect(view.notice()).toContain("Готово");
  });
  it("пока окно открыто, об этом говорит окно; закрыли — говорит доска", async () => {
    const { view, head, create } = await two();
    create();
    await view.drop();
    expect(head.outcome()).toBe("Результат не подтверждён");
    expect(view.notice()).toBe("");
    escapeFromField(head);
    expect(view.notice()).toContain(LOST);
  });
  it("окно открыто заново: введённое на месте, сказано «не подтверждён», повтор с тем же id", async () => {
    const { view, head, actions, lose, submit } = await two();
    head.click(head.button("Создать"));
    head.select('select[name="work_type"]', "bug");
    await lose();
    head.click(head.button("Создать"));
    expect(head.value()).toBe("Разбор");
    expect(head.value('select[name="work_type"]')).toBe("bug");
    expect(head.outcome()).toBe("Результат не подтверждён");
    expect(view.notice()).toBe("");
    submit();
    expect(actions.sent[1]).toStrictEqual(actions.sent[0]);
  });
  it("окно открыто заново, пока команда в пути: введённое на месте", async () => {
    const { head, create } = await two();
    create();
    escapeFromField(head);
    head.click(head.button("Создать"));
    expect(head.value()).toBe("Разбор");
    expect(head.outcome()).toBe("Отправляется…");
  });
  it("два потерянных создания — два сообщения; закрывается каждое своё", async () => {
    const { view, head, lose, create } = await two();
    await lose();
    create("Вторая");
    escapeFromField(head);
    await view.drop();
    expect(view.notice()).toContain(LOST);
    expect(view.notice()).toContain("Создание не подтверждено: «Вторая»");
    view.click(view.one('button[aria-label="Закрыть сообщение о создании «Разбор»"]'));
    expect(view.notice()).not.toContain(LOST);
    expect(view.notice()).toContain("«Вторая»");
  });
  it("удача другой задачи сообщение не снимает", async () => {
    const { view, head, lose, create } = await two();
    await lose();
    create("Вторая");
    await view.reply(ok);
    expect(head.dialog()).toBeNull();
    expect(view.notice()).toContain(LOST);
  });
  it.each([
    ["временный отказ", no("storage_busy", { retryable: true })],
    ["снова нет ответа", null],
  ])("%s на повтор: всё ещё не подтверждено, повторить можно", async (_name, reply) => {
    const { view, actions, lose } = await two();
    await lose();
    view.click(view.button("Повторить"));
    if (reply === null) await view.drop();
    else await view.reply(reply);
    expect(view.notice()).toContain(LOST);
    view.click(view.button("Повторить"));
    expect(actions.sent[2]).toStrictEqual(actions.sent[0]);
  });
  it("окончательный отказ на повтор: сказана причина, «не подтверждено» и кнопки нет", async () => {
    const { view, lose } = await two();
    await lose();
    view.click(view.button("Повторить"));
    await view.reply(no("transition_denied"));
    expect(view.notice()).toContain("Новая задача «Разбор»");
    expect(view.notice()).toContain("Команда отклонена");
    expect(view.notice()).not.toContain("не подтверждено");
    expect(view.button("Повторить")).toBeUndefined();
  });
  it("временный отказ на повтор из окна окно показывает, а «не подтверждено» остаётся", async () => {
    const { view, head, lose, submit } = await two();
    await lose();
    head.click(head.button("Создать"));
    submit();
    await view.reply(no("storage_busy", { retryable: true }));
    expect(head.outcome()).toContain("Команда отклонена");
    escapeFromField(head);
    expect(view.notice()).toContain(LOST);
  });
  it("после окончательного отказа новое окно пустое", async () => {
    const { view, head, lose } = await two();
    await lose();
    view.click(view.button("Повторить"));
    await view.reply(no("transition_denied"));
    head.click(head.button("Создать"));
    expect(head.value()).toBe("");
    expect(head.outcome()).toBe("");
  });
  it("кнопку «Создать» сняли вместе с открытым окном: говорит доска", async () => {
    const { view, head, create } = await two();
    create();
    await view.drop();
    head.unmount();
    expect(view.notice()).toContain(LOST);
  });
  it("одноимённая задача в другой кампании — другое создание: её успех сообщение о потерянной не стирает", async () => {
    const targets = [...TARGETS, { projectId: "p", projectName: "web", campaignId: "d", campaignTitle: "Шина" }];
    const actions = actionsDouble({ targets });
    const view = await show({ actions });
    const head = mount(<CreateButton store={view.store} actions={actions.port} />);
    await settle();
    const create = (target: string) => {
      head.click(head.button("Создать"));
      head.select('select[name="target"]', target);
      head.type("Разбор");
      head.click(head.one('[role="dialog"] [type="submit"]'));
    };
    create("p\nc");
    escapeFromField(head);
    await view.drop();
    create("p\nd");
    await view.reply(ok);
    expect(view.notice()).toContain(LOST);
    view.click(view.button("Повторить"));
    expect(actions.sent[2]).toStrictEqual(actions.sent[0]);
  });
  it("черновик помнит выбранную кампанию, а не подставляет первую", async () => {
    const targets = [...TARGETS, { projectId: "q", projectName: "api", campaignId: "d", campaignTitle: "Шина" }];
    const actions = actionsDouble({ targets });
    const head = mount(<CreateButton store={createUiStore()} actions={actions.port} />);
    await settle();
    head.click(head.button("Создать"));
    head.select('select[name="target"]', "q\nd");
    head.type("Разбор");
    head.click(head.one('[role="dialog"] [type="submit"]'));
    escapeFromField(head);
    act(() => actions.waiting[0]!.reject(new Error("ECONNRESET")));
    await settle();
    head.click(head.button("Создать"));
    expect(head.value('select[name="target"]')).toBe("q\nd");
  });
  const REFUSED = "Команда отклонена: такой переход фазы задачи запрещён";
  /** Sent from the header, its window closed, then refused. */
  async function refused(reply: Result = no("transition_denied")) {
    const made = await two();
    made.create();
    escapeFromField(made.head);
    await made.view.reply(reply);
    return made;
  }
  const reopen = (view: Awaited<ReturnType<typeof two>>["view"]) => view.click(view.button("Открыть форму"));

  it("отказ при закрытом окне: на доске причина и «Открыть форму», без «Повторить»", async () => {
    const { view } = await refused();
    expect(view.notice()).toContain("Новая задача «Разбор»");
    expect(view.notice()).toContain(REFUSED);
    expect(view.button("Повторить")).toBeUndefined();
    expect(view.button("Открыть форму")).toBeDefined();
  });
  it("«Открыть форму»: окно на доске с введённым и причиной, фокус на первом поле, сообщение спрятано", async () => {
    const { view, head, actions, submit } = await two();
    head.click(head.button("Создать"));
    head.type("Разбор");
    head.select('select[name="work_type"]', "bug");
    submit();
    escapeFromField(head);
    await view.reply(no("transition_denied"));
    reopen(view);
    await settle();
    expect(view.dialog()!.querySelector("h4")!.textContent).toBe("Новая задача");
    expect(view.value()).toBe("Разбор");
    expect(document.activeElement).toBe(view.one('input[name="title"]'));
    expect(view.outcome()).toContain(REFUSED);
    expect(view.notice()).toBe("");
    expect(actions.sent).toHaveLength(1);
  });
  it("вид работы из черновика уходит снова", async () => {
    const actions = actionsDouble();
    const view = await show({ actions, workTypes: [{ key: "bug", title: "Ошибка в продукте" }] });
    const head = mount(<CreateButton store={view.store} actions={actions.port} workTypes={[{ key: "bug", title: "Ошибка в продукте" }]} />);
    await settle();
    head.click(head.button("Создать"));
    head.type("Разбор");
    head.select('select[name="work_type"]', "bug");
    head.click(head.one('[role="dialog"] [type="submit"]'));
    escapeFromField(head);
    await view.reply(no("transition_denied"));
    reopen(view);
    await settle();
    view.click(view.one('[role="dialog"] [type="submit"]'));
    expect(actions.sent[1]!.payload).toStrictEqual(actions.sent[0]!.payload);
    expect(actions.sent[1]!.payload["work_type"]).toBe("bug");
  });
  it.each([
    ["окончательный отказ — новый id", no("transition_denied"), false],
    ["временный отказ — тот же id", no("storage_busy", { retryable: true }), true],
  ] as const)("отправка из открытой формы: %s", async (_name, reply, same) => {
    const { view, actions } = await refused(reply);
    reopen(view);
    await settle();
    view.click(view.one('[role="dialog"] [type="submit"]'));
    expect(actions.sent).toHaveLength(2);
    expect(actions.sent[1]!.commandId === actions.sent[0]!.commandId).toBe(same);
  });
  it("Escape возвращает сообщение и фокус на «Открыть форму»", async () => {
    const { view } = await refused();
    reopen(view);
    await settle();
    escapeFromField(view);
    expect(view.dialog()).toBeNull();
    expect(view.notice()).toContain(REFUSED);
    expect(document.activeElement).toBe(view.button("Открыть форму"));
  });
  it("после «ok» из открытой формы сообщения нет, сказано «Готово»", async () => {
    const { view } = await refused();
    reopen(view);
    await settle();
    view.click(view.one('[role="dialog"] [type="submit"]'));
    await view.reply(ok);
    expect(view.dialog()).toBeNull();
    expect(view.notice()).not.toContain("отклонена");
    expect(view.notice()).toContain("Готово");
  });
  it("название исправлено и принято — прежнее сообщение тоже снято", async () => {
    const { view } = await refused();
    reopen(view);
    await settle();
    view.type("Разбор сбоя");
    view.click(view.one('[role="dialog"] [type="submit"]'));
    await view.reply(ok);
    expect(view.notice()).not.toContain("отклонена");
  });
  it("окно открыто заново, пока команда в пути: отказ говорит оно, доска после закрытия молчит", async () => {
    const { view, head, create } = await two();
    create();
    escapeFromField(head);
    head.click(head.button("Создать"));
    await view.reply(no("transition_denied"));
    expect(head.outcome()).toContain(REFUSED);
    expect(head.value()).toBe("Разбор");
    head.press("Escape");
    expect(view.notice()).toBe("");
  });
  it("окно открыто заново, пока команда в пути: «ok» закрывает его", async () => {
    const { view, head, create } = await two();
    create();
    escapeFromField(head);
    head.click(head.button("Создать"));
    await view.reply(ok);
    expect(head.dialog()).toBeNull();
    expect(head.text()).toContain("Задача создана");
  });
  it("открыты два окна создания: сообщения спрятаны, пока не закрыты оба", async () => {
    const { view, head } = await refused();
    reopen(view);
    await settle();
    head.click(head.button("Создать"));
    head.click(head.button("Отмена"));
    expect(view.notice()).toBe("");
    expect(view.dialog()).not.toBeNull();
  });
  it("права создавать нет — кнопки «Открыть форму» нет, причина видна", async () => {
    // One port, so one ledger: the board is told it may not create, the header's button asks after that and may.
    const actions = actionsDouble();
    let asked = 0;
    const port: BoardActionsPort = { ...actions.port, allowed: async () => ({ ...ALL, create: asked++ > 0 }) };
    const view = await show({ actions: { ...actions, port } });
    const head = mount(<CreateButton store={view.store} actions={port} />);
    await settle();
    head.click(head.button("Создать"));
    head.type("Разбор");
    head.click(head.one('[role="dialog"] [type="submit"]'));
    escapeFromField(head);
    await view.reply(no("transition_denied"));
    expect(view.notice()).toContain("отклонена");
    expect(view.button("Открыть форму")).toBeUndefined();
  });
  it("неизвестный вид работы назван причиной и на доске", async () => {
    const { view } = await refused(no("work_type_unknown"));
    expect(view.notice()).toContain("Команда отклонена: такого вида работы нет в справочнике");
  });
  it("окно карточки и форма создания не открыты вместе", async () => {
    const { view } = await refused();
    await view.open("Изменить…");
    reopen(view);
    await settle();
    expect(view.all('[role="dialog"]')).toHaveLength(1);
    expect(view.dialog()!.querySelector("h4")!.textContent).toBe("Новая задача");
    await view.open("Изменить…");
    expect(view.all('[role="dialog"]')).toHaveLength(1);
    expect(view.dialog()!.querySelector("h4")!.textContent).toBe("Изменить задачу t");
  });

  it("обычный отказ при открытом окне на доску не выносится", async () => {
    const { view, head, create } = await two();
    create();
    await view.reply(no("transition_denied"));
    escapeFromField(head);
    expect(view.notice()).toBe("");
  });
});

describe("перетаскивание: мелочи", () => {
  it("карточка закрытой колонки не перетаскивается", async () => {
    const store = createUiStore();
    store.setFilter("phase", ["cancelled"]);
    const view = await show({ store, tasks: [task({ phase: "cancelled" })] });
    expect(view.card().getAttribute("draggable")).not.toBe("true");
  });
});

describe("(3, 4, 7) форма правки", () => {
  it("изменено только название: в payload один ключ; «Отправляется…», кнопка недоступна, повторной отправки нет", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    expect(bare(view.actions.sent)).toStrictEqual([{ name: "task.update", scope: { task: "t" }, expectedRev: 4, payload: { title: "Разбор 2" } }]);
    expect(view.outcome()).toBe("Отправляется…");
    expect(view.button("Сохранить").getAttribute("aria-disabled")).toBe("true");
    view.click(view.button("Сохранить"));
    expect(view.actions.sent).toHaveLength(1);
    expect(view.reports()).not.toContain("Готово");
  });
  it.each([["без изменений", "Разбор"], ["пустое название", "   "], ["пробелы вокруг того же", " Разбор "]])("%s: submit не вызван", async (_name, title) => {
    const view = await show();
    await view.open("Изменить…");
    view.type(title);
    expect(view.button("Сохранить").getAttribute("aria-disabled")).toBe("true");
    view.click(view.button("Сохранить"));
    expect(view.actions.sent).toEqual([]);
  });
  it("Enter в поле отправляет форму", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    act(() => { view.one("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    expect(view.actions.sent).toHaveLength(1);
  });
  it("accepted_pending: «Ожидает принятия» без «Готово»; окно остаётся", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    await view.reply(pending);
    expect(view.outcome()).toBe("Ожидает принятия");
    expect(view.reports()).not.toContain("Готово");
    expect(view.dialog()).not.toBeNull();
  });
  it("ok: «Готово», форма закрыта, фокус на карточке", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    await view.reply(ok);
    expect(view.dialog()).toBeNull();
    expect(view.notice()).toContain("Готово");
    expect(document.activeElement).toBe(view.card());
    expect(view.card().textContent).toContain("Разбор 2");
  });
  it("rejected: причина, «fatal: bad object» в деталях, введённое на месте", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    await view.reply(no("operation_failed", { original_detail: "fatal: bad object" }));
    expect(view.outcome()).toContain("Команда отклонена: операция не выполнена из-за ошибки хранилища");
    expect(view.one('[data-part="outcome"] details pre').textContent).toBe("fatal: bad object");
    expect(view.value()).toBe("Разбор 2");
    expect(view.card().textContent).toContain("Разбор");
    expect(view.card().textContent).not.toContain("Разбор 2");
    expect(view.reports()).not.toContain("Готово");
  });
  it("conflict: текст и основа на месте, снимок перезапрошен; новая ревизия — только по «Взять свежую»", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    view.data.current = { nodes: [], tasks: [task({ rev: 5, title: "Чужое" })] };
    const loads = view.data.loads;
    await view.reply(conflict);
    expect(view.outcome()).toContain("Карточку уже изменили в другом окне");
    expect(view.value()).toBe("Разбор 2");
    expect(view.data.loads).toBe(loads + 1);
    expect(view.actions.sent).toHaveLength(1);
    expect(view.dialog()!.textContent).toContain("Задачу изменили в другом месте. Название сейчас: «Чужое»");
    view.click(view.button("Сохранить"));
    expect(view.actions.sent[1]!.expectedRev).toBe(4);
    await view.reply(conflict);
    await view.reload([task({ rev: 6, title: "Чужое 6" })]);
    view.click(view.button("Сохранить"));
    expect(view.actions.sent[2]!.expectedRev).toBe(4);
    await view.reply(conflict);
    view.click(view.button("Взять свежую"));
    expect(view.value()).toBe("Разбор 2");
    expect(view.dialog()!.textContent).not.toContain("Задачу изменили");
    view.click(view.button("Сохранить"));
    expect(bare(view.actions.sent)[3]).toStrictEqual({ name: "task.update", scope: { task: "t" }, expectedRev: 6, payload: { title: "Разбор 2" } });
  });
  it("«Взять свежую»: нетронутое название берётся новое, отправлять нечего", async () => {
    const view = await show();
    await view.open("Изменить…");
    await view.reload([task({ rev: 5, title: "Чужое" })]);
    expect(view.value()).toBe("Разбор");
    view.click(view.button("Взять свежую"));
    expect(view.value()).toBe("Чужое");
    expect(view.button("Сохранить").getAttribute("aria-disabled")).toBe("true");
  });
  it("пока своя команда в пути, «Взять свежую» не предлагается", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    await view.reload([task({ rev: 5, title: "Разбор 2" })]);
    expect(view.button("Взять свежую")).toBeUndefined();
  });
  it("после «Взять свежую» набрано то, что уже записано другим: отправлять нечего", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    view.data.current = { nodes: [], tasks: [task({ rev: 5, title: "Чужое" })] };
    await view.reply(conflict);
    view.click(view.button("Взять свежую"));
    view.type("Чужое");
    expect(view.button("Сохранить").getAttribute("aria-disabled")).toBe("true");
  });
  it("после конфликта нетронутое название чужую правку не возвращает назад", async () => {
    const view = await show({ workTypes: [{ key: "bug", title: "Ошибка в продукте" }] });
    await view.open("Изменить…");
    view.select('select[name="work_type"]', "bug");
    view.click(view.button("Сохранить"));
    view.data.current = { nodes: [], tasks: [task({ rev: 5, title: "Чужое" })] };
    await view.reply(conflict);
    view.click(view.button("Взять свежую"));
    view.click(view.button("Сохранить"));
    expect(view.actions.sent[1]!.payload).toStrictEqual({ work_type: "bug" });
  });
  it("чужая правка, пришедшая снимком до отправки, не перетирается молча: уходит ревизия открытия", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    await view.reload([task({ rev: 5, title: "Чужое" })]);
    view.click(view.button("Сохранить"));
    expect(view.actions.sent[0]!.expectedRev).toBe(4);
  });
  it("обрыв: «Результат не подтверждён», сама форма не повторяет и не заперта (D897)", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.click(view.button("Сохранить"));
    await view.drop();
    expect(view.outcome()).toBe("Результат не подтверждён");
    expect(view.actions.sent).toHaveLength(1);
    expect(view.button("Сохранить").getAttribute("aria-disabled")).toBe("false");
  });
  it("фокус на первом поле; Escape и «Отмена» возвращают на кнопку меню, также когда фокус ушёл на страницу", async () => {
    const view = await show();
    await view.open("Изменить…");
    expect(document.activeElement).toBe(view.one('input[name="title"]'));
    act(() => (document.activeElement as HTMLElement).blur());
    view.press("Escape");
    expect(view.dialog()).toBeNull();
    expect(document.activeElement).toBe(view.menuButton());
    act(() => view.one('input[type="search"]').focus());
    await view.open("Изменить…");
    view.click(view.button("Отмена"));
    expect(view.dialog()).toBeNull();
    expect(document.activeElement).toBe(view.menuButton());
    expect(view.opened).toEqual([]);
  });
  it("фокус вне окна: его клавиши окно не забирает", async () => {
    const view = await show();
    await view.open("Изменить…");
    act(() => view.one('input[type="search"]').focus());
    view.press("Escape");
    view.press("Tab");
    expect(view.dialog()).not.toBeNull();
    expect(document.activeElement).toBe(view.one('input[type="search"]'));
  });
  it("F6 оставляет фокус в окне на месте", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.press("F6");
    expect(document.activeElement).toBe(view.one('input[name="title"]'));
  });
  it("Tab ходит по кругу внутри окна", async () => {
    const view = await show();
    await view.open("Изменить…");
    view.press("Tab", { shiftKey: true });
    expect(document.activeElement?.textContent).toBe("Сохранить");
    view.press("Tab");
    expect(document.activeElement).toBe(view.one('input[name="title"]'));
  });
});

describe("вид работы (D372)", () => {
  const TYPES: readonly WorkTypeChoice[] = [{ key: "bug", title: "Ошибка в продукте" }];
  it.each([["bug", { work_type: "bug" }], ["", {}]])("выбрано «%s»", async (value, extra) => {
    const view = await show({ workTypes: TYPES });
    await view.open("Изменить…");
    view.type("Разбор 2");
    view.select('select[name="work_type"]', value);
    view.click(view.button("Сохранить"));
    expect(view.actions.sent[0]!.payload).toStrictEqual({ title: "Разбор 2", ...extra });
  });
  it("одного вида работы достаточно для отправки", async () => {
    const view = await show({ workTypes: TYPES });
    await view.open("Изменить…");
    view.select('select[name="work_type"]', "bug");
    view.click(view.button("Сохранить"));
    expect(view.actions.sent[0]!.payload).toStrictEqual({ work_type: "bug" });
  });
  it("входа нет — поля нет", async () => {
    const view = await show();
    await view.open("Изменить…");
    expect(view.all('select[name="work_type"]')).toHaveLength(0);
  });
  it("отказ work_type_unknown показан у поля", async () => {
    const view = await show({ workTypes: TYPES });
    await view.open("Изменить…");
    view.select('select[name="work_type"]', "bug");
    view.click(view.button("Сохранить"));
    await view.reply(no("work_type_unknown"));
    const field = view.one('select[name="work_type"]');
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(field.getAttribute("aria-describedby")!)?.textContent).toBe("Такого вида работы нет в справочнике");
    expect(view.outcome()).toBe("");
    expect(view.text()).not.toContain("work_type_unknown");
  });
});

describe("окно и другая карточка", () => {
  it.each(["Изменить…", "Назначить…"] as const)("%s второй карточки при открытом окне: окно и команда — о ней", async (name) => {
    const view = await show({ tasks: [task(), task({ taskId: "u", title: "Вторая", rev: 9 })] });
    await view.open(name, "t");
    await view.open(name, "u");
    if (name === "Изменить…") {
      expect(view.value()).toBe("Вторая");
      view.type("Третья");
      view.click(view.button("Сохранить"));
    } else {
      expect(view.actions.asked).toEqual(["t", "u"]);
      view.click(view.all('input[type="radio"]')[1]!);
      view.click(view.button("Назначить"));
    }
    expect(view.actions.sent).toHaveLength(1);
    expect([view.actions.sent[0]!.scope, view.actions.sent[0]!.expectedRev]).toEqual([{ task: "u" }, 9]);
  });
});

describe("(5) назначение", () => {
  it("смена исполнителя предупреждает о снятии поручения только при существующем назначении", async () => {
    const view = await show({ tasks: [task({ assignee: { profileId: "a0", name: "Писец" } })] });
    await view.open("Назначить…");
    expect(view.dialog()!.textContent).toContain("Если прежнему исполнителю поручали принимать другие задачи, это поручение снимется.");
    await view.reload([task({ rev: 5, assignee: null })]);
    view.click(view.button("Взять свежую"));
    expect(view.dialog()!.textContent).not.toContain("поручение снимется");
  });
  it("A открывает окно; выбор пары даёт команду по таблице; карточка «Сохраняется…» до снимка", async () => {
    const view = await show();
    act(() => view.card().focus());
    view.press("a");
    await settle();
    expect(view.actions.asked).toEqual(["t"]);
    expect(document.activeElement).toBe(view.all('input[type="radio"]')[0]);
    expect(view.button("Назначить").getAttribute("aria-disabled")).toBe("true");
    view.click(view.button("Назначить"));
    expect(view.actions.sent).toEqual([]);
    const second = view.all('input[type="radio"]')[1]!;
    expect(second.parentElement!.textContent).toBe("Механикус · n1 / h1");
    view.click(second);
    view.click(view.button("Назначить"));
    expect(bare(view.actions.sent)).toStrictEqual([{
      name: "task.assign", scope: { task: "t" }, expectedRev: 4,
      payload: { profile_revision_id: "r1", assignee_node_id: "n1", assignee_host_id: "h1" },
    }]);
    await view.reply(ok);
    expect(view.dialog()).toBeNull();
    expect(view.flight()).toBe("Сохраняется…");
    await view.reload([task({ rev: 5, assignee: { profileId: "a1", name: "Механикус" } })]);
    expect(view.flight()).toBe("");
    expect(view.card().textContent).toContain("Механикус");
  });
  it("conflict: выбранная пара на месте; новая ревизия — только по «Взять свежую»", async () => {
    const view = await show();
    await view.open("Назначить…");
    view.click(view.all('input[type="radio"]')[1]!);
    view.click(view.button("Назначить"));
    view.data.current = { nodes: [], tasks: [task({ rev: 5, assignee: { profileId: "a0", name: "Писец" } })] };
    await view.reply(conflict);
    expect(view.outcome()).toContain("Карточку уже изменили в другом окне");
    expect(view.dialog()!.textContent).toContain("Задачу изменили в другом месте. Исполнитель сейчас: Писец");
    view.click(view.button("Назначить"));
    expect(view.actions.sent[1]!.expectedRev).toBe(4);
    await view.reply(conflict);
    view.click(view.button("Взять свежую"));
    view.click(view.button("Назначить"));
    expect(view.actions.sent[2]!.expectedRev).toBe(5);
    expect(view.actions.sent[2]!.payload["profile_revision_id"]).toBe("r1");
  });
  it("окно, открытое клавишей, по Escape возвращает фокус карточке", async () => {
    const view = await show();
    act(() => view.card().focus());
    view.press("a");
    await settle();
    view.press("Escape");
    expect(view.dialog()).toBeNull();
    expect(document.activeElement).toBe(view.card());
  });
  it("список, пришедший поздно, не отнимает фокус у того, кто уже ушёл из окна", async () => {
    const actions = actionsDouble();
    let give: (pairs: readonly AssignOption[]) => void = () => undefined;
    const port: BoardActionsPort = { ...actions.port, assignOptions: () => new Promise((resolve) => { give = resolve; }) };
    const view = await show({ actions: { ...actions, port } });
    await view.open("Назначить…");
    expect(document.activeElement).toBe(view.button("Отмена"));
    act(() => view.one('input[type="search"]').focus());
    act(() => give(PAIRS));
    await settle();
    expect(document.activeElement).toBe(view.one('input[type="search"]'));
  });
  it("пустой список: «нет допустимых исполнителей», отправка недоступна", async () => {
    const view = await show({ pairs: [] });
    await view.open("Назначить…");
    expect(view.dialog()!.textContent).toContain("нет допустимых исполнителей");
    expect(view.button("Назначить").getAttribute("aria-disabled")).toBe("true");
    view.click(view.button("Назначить"));
    expect(view.actions.sent).toEqual([]);
  });
  it("список не получен: сказано и есть «Повторить»", async () => {
    const actions = actionsDouble();
    let fails = true;
    const port: BoardActionsPort = { ...actions.port, assignOptions: async () => { if (fails) throw new Error("boom"); return PAIRS; } };
    const view = await show({ actions: { ...actions, port } });
    await view.open("Назначить…");
    expect(view.dialog()!.textContent).toContain("Не удалось получить список исполнителей");
    fails = false;
    view.click(view.button("Повторить"));
    await settle();
    expect(view.all('input[type="radio"]')).toHaveLength(2);
  });
});

describe("(D1057) окно назначения: выбрана пара, а не строка", () => {
  const nothing = () => undefined;
  const radios = (view: ReturnType<typeof mount>) => view.all('input[type="radio"]') as HTMLInputElement[];
  const chosen = (view: ReturnType<typeof mount>) => radios(view).filter((r) => r.checked).map((r) => r.parentElement!.textContent);

  async function assign(first: readonly AssignOption[], nodes: BoardSnapshot["nodes"] = []) {
    const store = createUiStore();
    const made = (pairs: readonly AssignOption[]) => actionsDouble({ pairs });
    const window = (actions: ReturnType<typeof made>) => (
      <AssignDialog t={boardT} store={store} port={actions.port} commands={commandsOf(actions.port)} opened={task()} current={task()} nodes={nodes}
        onClose={nothing} onDone={nothing} />
    );
    const actions = made(first);
    const view = mount(window(actions));
    await settle();
    /** Тот же список читается заново и приходит другим. */
    const reread = async (next: readonly AssignOption[]) => {
      const other = made(next);
      view.render(window(other));
      await settle();
      return other;
    };
    return { ...view, reread };
  }

  it("перечитанный в другом порядке список не переставляет выбор; уходит выбранная пара", async () => {
    const view = await assign(PAIRS);
    view.click(radios(view)[1]!);
    const other = await view.reread([PAIRS[1]!, PAIRS[0]!]);
    expect(chosen(view)).toEqual(["Механикус · n1 / h1"]);
    view.click(view.button("Назначить"));
    expect(other.sent.map((command) => command.payload["profile_revision_id"])).toEqual(["r1"]);
  });

  it("выбранной пары в перечитанном списке нет — не выбрано ничего, соседняя не берётся", async () => {
    const view = await assign(PAIRS);
    view.click(radios(view)[1]!);
    const other = await view.reread([PAIRS[0]!]);
    expect(chosen(view)).toEqual([]);
    expect(view.button("Назначить").getAttribute("aria-disabled")).toBe("true");
    view.click(view.button("Назначить"));
    expect(other.sent).toEqual([]);
  });

  it("пары различаются и профилем: на одном узле и host отмечена только выбранная", async () => {
    const view = await assign([PAIRS[1]!, { ...PAIRS[1]!, profileRevisionId: "r2", profileName: "Писец" }]);
    view.click(radios(view)[1]!);
    expect(chosen(view)).toEqual(["Писец · n1 / h1"]);
  });

  it("свой узел назван словами, а не идентификатором", async () => {
    const own = { nodeId: "n1", name: null, local: true, admission: "admitted" as const, linkState: "up" as const, confirmedAt: null };
    const view = await assign(PAIRS, [own]);
    expect(radios(view)[1]!.parentElement!.textContent).toBe("Механикус · Этот сервер / h1");
  });
});

async function header(options: Doubles & { readonly store?: UiStore; readonly without?: boolean } = {}) {
  const actions = actionsDouble(options);
  const view = mount(<CreateButton store={options.store ?? createUiStore()} actions={options.without === true ? undefined : actions.port} />);
  await settle();
  const reply = async (result: Result) => {
    act(() => actions.waiting.at(-1)!.resolve(result));
    await settle();
  };
  return { ...view, actions, reply };
}

describe("(6) кнопка «Создать»", () => {
  it.each([
    ["без порта", { without: true }],
    ["allowed.create = false", { allowed: { ...ALL, create: false } }],
    ["allowed отклонён", { allowed: new Error("boom") }],
    ["некуда создавать", { targets: [] }],
  ] as const)("%s: кнопки нет", async (_name, options) => {
    const view = await header(options);
    expect(view.all("button")).toHaveLength(0);
  });
  it("обычная кнопка (Enter нажимает её сам) открывает форму; команда по таблице", async () => {
    const view = await header();
    const create = view.button("Создать");
    expect([create.tagName, (create as HTMLButtonElement).type]).toEqual(["BUTTON", "button"]);
    view.click(create);
    view.type("Разбор");
    view.click(view.one('[role="dialog"] [type="submit"]'));
    expect(bare(view.actions.sent)).toStrictEqual([{ name: "task.create", scope: { project: "p", campaign: "c" }, payload: { title: "Разбор", project_id: "p" } }]);
    expect(view.outcome()).toBe("Отправляется…");
    await view.reply(ok);
    expect(view.dialog()).toBeNull();
    expect(view.text()).toContain("Задача создана");
  });
  it("после «ok» следующую задачу можно создать сразу; прежнее «Задача создана» убрано", async () => {
    const view = await header();
    view.click(view.button("Создать"));
    view.type("Разбор");
    view.click(view.one('[role="dialog"] [type="submit"]'));
    await view.reply(ok);
    view.click(view.button("Создать"));
    expect(view.text()).not.toContain("Задача создана");
    expect(view.value()).toBe("");
    view.type("Вторая");
    view.click(view.one('[role="dialog"] [type="submit"]'));
    expect(view.actions.sent).toHaveLength(2);
  });
  it("фокус на первом поле; Escape возвращает на «Создать»", async () => {
    const view = await header();
    view.click(view.button("Создать"));
    expect(document.activeElement).toBe(view.one('input[name="title"]'));
    escapeFromField(view);
    expect(view.dialog()).toBeNull();
    expect(document.activeElement).toBe(view.button("Создать"));
  });
  it("несколько целей: выбранный на доске проект подставлен, выбор меняет scope", async () => {
    const store = createUiStore();
    store.selectProject("q");
    const view = await header({
      store,
      targets: [...TARGETS, { projectId: "q", projectName: "api", campaignId: "d", campaignTitle: "Шина" }],
    });
    view.click(view.button("Создать"));
    expect(view.one('select[name="target"] option:checked').textContent).toBe("api · Шина");
    view.select('select[name="target"]', "p\nc");
    view.type("Разбор");
    view.click(view.one('[role="dialog"] [type="submit"]'));
    expect(view.actions.sent[0]!.scope).toEqual({ project: "p", campaign: "c" });
  });
  it("вид работы при создании", async () => {
    const actions = actionsDouble();
    const view = mount(<CreateButton store={createUiStore()} actions={actions.port} workTypes={[{ key: "bug", title: "Ошибка в продукте" }]} />);
    await settle();
    view.click(view.button("Создать"));
    view.type("Разбор");
    view.select('select[name="work_type"]', "bug");
    view.click(view.one('[role="dialog"] [type="submit"]'));
    expect(actions.sent[0]!.payload).toStrictEqual({ title: "Разбор", project_id: "p", work_type: "bug" });
  });
  it("окно открыто заново, пока команда в пути: видно, что отправлено, и второй раз не уходит", async () => {
    const view = await header();
    view.click(view.button("Создать"));
    view.type("Разбор");
    view.click(view.one('[role="dialog"] [type="submit"]'));
    escapeFromField(view);
    view.click(view.button("Создать"));
    expect(view.outcome()).toBe("Отправляется…");
    view.type("Разбор");
    view.click(view.one('[role="dialog"] [type="submit"]'));
    expect(view.actions.sent).toHaveLength(1);
    expect(view.outcome()).toBe("Отправляется…");
  });
  it("связь потеряна: не отправлено, введённое на месте", async () => {
    const store = createUiStore();
    store.setConnection({ state: "lost", lastConfirmedAt: null });
    const view = await header({ store });
    view.click(view.button("Создать"));
    view.type("Разбор");
    view.click(view.one('[role="dialog"] [type="submit"]'));
    expect(view.actions.sent).toEqual([]);
    expect(view.outcome()).toContain("Нет связи с сервером: изменение не отправлено");
    expect(view.value()).toBe("Разбор");
  });
});

it("К7: даже когда сервер допускает переход, карточку нельзя переносить мышью или через меню", async () => {
  const view = await show();
  expect(view.card().draggable).toBe(false);
  expect(view.all("[data-drop-phase]")).toEqual([]);
  view.click(view.menuButton());
  expect(view.items()).toEqual(["Назначить…", "Изменить…"]);
  expect(view.actions.sent).toEqual([]);
});

describe("защиты отдельных задач при редактировании без переноса",()=>{
 function setup(){
   const {port,waiting}=actionsDouble();
   const commands=commandsOf(port);
   const send=(key="t",title="А")=>commands.send({key,row:task({taskId:key}),command:{name:"task.update",scope:{task:key},expectedRev:4,payload:{title}},reconnects:0,link:null});
   const answer=async(index:number,result:Result)=>{waiting[index]!.resolve(result);await settle()};
   return {commands,send,answer};
 }
 it("успешная другая правка не скрывает первый отказ",async()=>{
   const {commands,send,answer}=setup();
   send();await answer(0,no("permission_denied"));send("t","Б");await answer(1,ok);
   expect(commands.state().problems.get("t")?.command.payload).toEqual({title:"А"});
 });
 it("поздний отказ после переподключения не решает судьбу следующей команды",async()=>{
   const {commands,send,answer}=setup();
   send();commands.see({nodes:[],tasks:[task({rev:5})]},stamp(),1);
   send("t","Б");await answer(0,no("permission_denied"));
   expect(commands.state().moves.get("t")?.verdict).toBe("sending");
   await answer(1,ok);expect(commands.state().moves.get("t")?.verdict).toBe("done");
 });
 it("отказы разных карточек сохраняются отдельно",async()=>{
   const {commands,send,answer}=setup();
   send();send("b");await answer(0,no("permission_denied"));await answer(1,no("storage_busy"));
   expect([...commands.state().problems.keys()]).toEqual(["t","b"]);
 });
 it("сообщение открытого окна не дублируется доской",async()=>{
   const {commands,send,answer}=setup();
   send();await answer(0,no("permission_denied"));
   const reports=(open:string|null)=><Reports ledger={commands.state()} commands={commands} open={open} t={boardT} retryOf={()=>undefined} reopenOf={()=>undefined}/>;
   const view=mount(reports("t"));expect(view.all("[data-part=notice]")).toHaveLength(0);
   view.render(reports(null));expect(view.all("[data-part=notice]")).toHaveLength(1);
 });
 it("снимок до ответа не снимает отметку о сохранении",async()=>{
   const {commands,send,answer}=setup();
   send();const before=stamp();await answer(0,pending);
   const data={nodes:[],tasks:[task({rev:5})]};
   commands.see(data,before,0);expect(commands.state().moves.get("t")?.overlay.edits).toHaveLength(1);
   commands.see(data,stamp(),0);expect(commands.state().moves.get("t")?.overlay.edits).toHaveLength(0);
 });
});
