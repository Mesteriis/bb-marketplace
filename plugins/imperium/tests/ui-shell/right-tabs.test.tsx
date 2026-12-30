// @vitest-environment jsdom
// P4-06: вкладки «Задача», «Требуют решения» (с обзором) и «События» на двойнике порта. Ожидания — литералы карточки.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import setup from "../../app.tsx";
import { AttentionTab } from "../../src/ui/right-pane/attention-tab.tsx";
import { EventsTab } from "../../src/ui/right-pane/events-tab.tsx";
import { RightTabs } from "../../src/ui/right-pane/panel.tsx";
import { ImperiumShell } from "../../src/ui/shell/imperium-app.tsx";
import type { AttentionItem, EventRow, Overview, RightPanePort, TaskDetails } from "../../src/ui/right-pane/ports.ts";
import { TaskTab } from "../../src/ui/right-pane/task-tab.tsx";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The panel app.tsx registers asks its host for `useRpc()` (P4-01c); here the host never answers.
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: () => new Promise(() => undefined) }),
}));

const attemptRow = (no: number, over: Partial<TaskDetails["attempts"][number]> = {}): TaskDetails["attempts"][number] =>
  ({ attemptId: `a${no}`, attemptNo: no, executionState: "running", assignee: { profileId: `p${no}`, name: `Агент ${no}` }, nodeId: "n1", hostId: "h1", replaced: false, threadRef: null, ...over });

const TASK: TaskDetails = {
  taskId: "t1", rev: 2, title: "Добавить платформу",
  attempts: [attemptRow(1, { executionState: "failed_infra" }), attemptRow(3, { threadRef: { nodeId: "n1", threadId: "thr-3" } }), attemptRow(2, { replaced: true, executionState: "lost" })],
  questions: [],
  questionsCut: false,
  reports: null,
  requirements: [{ id: "R04-05", title: "Платформа добавлена", note: "проверено запуском" }],
  context: [],
  history: null,
  checks: [{ id: "c1", title: "Сборка", note: null }],
  artifacts: null,
  corrupt: 0,
  truncated: false,
};

const base = { options: [], recommendedOptionId: null, blockedTaskIds: [], dangerous: false, source: "Механикус", reconcile: null } as const;
const question = (id: string, over: Partial<AttentionItem> = {}): AttentionItem => ({
  ...base, id, dedupeKey: id, rev: 4, kind: "question", text: `Вопрос ${id}?`,
  options: [{ id: "a", label: "Вариант А", consequence: "Сроки сдвинутся" }, { id: "b", label: "Вариант Б", consequence: "Расход вырастет" }],
  recommendedOptionId: "a", blockedTaskIds: ["t1", "t2"], ...over,
});
const reconcile = (over: Partial<AttentionItem> = {}, intentKind: "spawn" | "send" = "spawn"): AttentionItem => ({
  ...base, id: "r1", dedupeKey: "k2", rev: 1, kind: "reconcile", text: "Ответ хоста потерян", dangerous: true,
  reconcile: { intentId: "i1", intentKind, openedSeq: 41, candidates: [{ nodeId: "n1", threadId: "t1" }], advisory: true }, ...over,
});
/** Очередь сквозного литерала: q2 и q1 с ключом k1, опасная r1. */
const QUEUE: AttentionItem[] = [question("q2", { dedupeKey: "k1", rev: 3 }), question("q1", { dedupeKey: "k1", rev: 4 }), reconcile()];

const page = (items: AttentionItem[]) => ({ items, more: false });

const event = (seq: number, over: Partial<EventRow> = {}): EventRow => ({
  seq, originNodeId: "n1", clustered: false, actor: { kind: "user", id: "owner" }, action: "task.create", reason: null,
  sourceTs: Date.parse("2026-12-24T10:00:00Z"), receivedTs: Date.parse("2026-12-24T10:05:00Z"), confidence: "observed", ...over,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, no) => { resolve = ok; reject = no; });
  return { promise, resolve, reject };
}

function fakePort(data: { task?: TaskDetails; attention?: AttentionItem[]; overview?: Overview; events?: EventRow[] } = {}) {
  const fake = {
    task: vi.fn(async (_taskId: string) => data.task ?? TASK),
    attention: vi.fn(async (_projectId: string | null) => ({ items: data.attention ?? QUEUE, more: false })),
    overview: vi.fn(async (_projectId: string | null) => data.overview ?? { confirmed: 2, total: 3, blockers: [] }),
    events: vi.fn(async (_projectId: string | null) => ({ rows: data.events ?? [], corrupt: 0, more: false })),
    answer: vi.fn<NonNullable<RightPanePort["answer"]>>(async () => ({ ok: true })),
    resolve: vi.fn<NonNullable<RightPanePort["resolve"]>>(async () => ({ ok: true })),
  };
  return fake satisfies RightPanePort;
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
  vi.useRealTimers();
});
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

function storeWith(taskId: string | null = "t1"): UiStore {
  const store = createUiStore();
  store.selectProject("p1");
  store.selectTask(taskId);
  store.setRevision(5, false);
  return store;
}

function mount(element: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  act(() => root.render(element));
  const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
  const one = (selector: string) => host.querySelector<HTMLElement>(selector)!;
  const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
  const button = (name: string, within: string = "button") => all(within).find((b) => b.textContent === name) as HTMLButtonElement;
  return {
    host, all, one, text, button,
    unmount: () => act(() => root.unmount()),
    click: (target: HTMLElement) => act(() => target.click()),
    key: (key: string, init: KeyboardEventInit = {}) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); }),
    items: () => all("[data-item]").map((el) => el.dataset["item"]),
    item: (id: string) => one(`[data-item="${id}"]`),
    decisions: (id: string) => all(`[data-item="${id}"] [data-decision]`).map((el) => el.dataset["decision"]),
    decision: (id: string, name: string) => one(`[data-item="${id}"] [data-decision="${name}"]`) as HTMLButtonElement,
    choose: (id: string, value: string) => act(() => (one(`[data-item="${id}"] input[type="radio"][value="${value}"]`) as HTMLInputElement).click()),
    dialog: () => host.querySelector<HTMLElement>('[role="dialog"]'),
    state: () => all('[data-part="state"]').map((el) => el.textContent),
  };
}

const TABS = { task: TaskTab, attention: AttentionTab, events: EventsTab } as const;
async function open(tab: keyof typeof TABS, port: ReturnType<typeof fakePort> | undefined, store: UiStore = storeWith()) {
  const Tab = TABS[tab];
  const view = mount(<Tab store={store} port={port} />);
  await settle();
  return view;
}

describe("таблица состояний вкладки (7)", () => {
  it.each(["task", "attention", "events"] as const)("строка 1: %s без порта — «Источник не подключён», кнопок нет", async (tab) => {
    const view = await open(tab, undefined);
    expect(view.text()).toContain("Источник не подключён");
    expect(view.all("button")).toHaveLength(0);
  });

  it("строка 2: задача не выбрана — «Выберите задачу на доске», чтения нет", async () => {
    const port = fakePort();
    const view = await open("task", port, storeWith(null));
    expect(view.state()).toEqual(["Выберите задачу на доске"]);
    expect(port.task).not.toHaveBeenCalled();
  });

  it("строка 3: пока чтение идёт — «Загрузка»", async () => {
    const port = fakePort();
    port.task.mockReturnValue(deferred<TaskDetails>().promise);
    const view = await open("task", port);
    expect(view.text()).toContain("Загрузка");
    expect(view.all("button")).toHaveLength(0);
  });

  it.each(["task", "attention", "events"] as const)("строка 4: %s — отказ чтения: текст ошибки и «Повторить», кнопок действий нет", async (tab) => {
    const port = fakePort();
    port[tab].mockRejectedValueOnce(new Error("ECONNRESET"));
    if (tab === "attention") port.overview.mockRejectedValueOnce(new Error("ECONNRESET"));
    const view = await open(tab, port);
    expect(view.text()).toContain("ECONNRESET");
    expect(view.all("button").map((b) => b.textContent)).toEqual(["Повторить"]);
    view.click(view.button("Повторить"));
    await settle();
    expect(port[tab]).toHaveBeenCalledTimes(2);
    expect(view.text()).not.toContain("ECONNRESET");
  });

  it("строка 5: ответ по прежней задаче, пришедший после смены выбора, не показан", async () => {
    const port = fakePort();
    const late = deferred<TaskDetails>();
    port.task.mockReturnValueOnce(late.promise).mockResolvedValue({ ...TASK, taskId: "t2", title: "Вторая задача", attempts: [] });
    const store = storeWith("t1");
    const view = await open("task", port, store);
    act(() => store.selectTask("t2"));
    await settle();
    late.resolve(TASK);
    await settle();
    expect(view.text()).toContain("Вторая задача");
    expect(view.text()).not.toContain("Добавить платформу");
  });

  it("строка 5: ответ по прежней ревизии после смены revision отброшен, показана «Загрузка» нового ключа", async () => {
    const port = fakePort();
    const old = deferred<TaskDetails>();
    port.task.mockReturnValueOnce(old.promise).mockReturnValueOnce(deferred<TaskDetails>().promise);
    const store = storeWith("t1");
    const view = await open("task", port, store);
    act(() => store.setRevision(6, false));
    old.resolve(TASK);
    await settle();
    expect(view.text()).toContain("Загрузка");
    expect(view.text()).not.toContain("Добавить платформу");
  });

  it("строка 3: после смены задачи прежние данные не показаны, пока нет ответа по новой", async () => {
    const port = fakePort();
    port.task.mockResolvedValueOnce(TASK).mockReturnValueOnce(deferred<TaskDetails>().promise);
    const store = storeWith("t1");
    const view = await open("task", port, store);
    expect(view.text()).toContain("Добавить платформу");
    act(() => store.selectTask("t2"));
    await settle();
    expect(view.text()).toContain("Загрузка");
    expect(view.text()).not.toContain("Добавить платформу");
  });

  it("строка 6: пустые списки названы", async () => {
    const attention = await open("attention", fakePort({ attention: [] }));
    expect(attention.state()).toContain("Нет решений, ожидающих вас");
    const events = await open("events", fakePort({ events: [] }));
    expect(events.state()).toEqual(["Событий за выбранный период нет"]);
  });

  it("ключ чтения: revision, reconnects, проект и задача — каждая смена даёт новое чтение", async () => {
    const port = fakePort();
    const store = storeWith("t1");
    const view = await open("task", port, store);
    act(() => store.setRevision(6, false));
    await settle();
    act(() => store.setRevision(6, true));
    await settle();
    // Другой проект снимает выбранную задачу (D1036): задачу прежнего проекта под новым не читают.
    act(() => void store.selectProject("p2"));
    await settle();
    expect(view.state()).toEqual(["Выберите задачу на доске"]);
    act(() => store.selectTask("t2"));
    await settle();
    expect(port.task.mock.calls).toEqual([["t1"], ["t1"], ["t1"], ["t2"]]);
  });

  it("очередь и события читают текущий проект; «все проекты» — null", async () => {
    const port = fakePort();
    const store = storeWith();
    await open("attention", port, store);
    await open("events", port, store);
    act(() => void store.selectProject(null));
    await settle();
    expect(port.attention.mock.calls).toEqual([["p1"], [null]]);
    expect(port.overview.mock.calls).toEqual([["p1"], [null]]);
    expect(port.events.mock.calls).toEqual([["p1"], [null]]);
  });
});

describe("(1) карточка задачи: попытки и разделы", () => {
  it("в прежней попытке разделяет поручение, каталог BB и подтверждение агента", async () => {
    const old = attemptRow(1, { roleObservation: {
      delivery: "sent", requested: { providerId: "codex", model: "gpt-6" }, observed: null,
      recommendations: [{ index: 1, kind: "server", pluginId: "a", serverId: "db" }],
      catalog: { at: 1, source: "bb", skills: null, servers: [{ pluginId: "a", serverId: "db", state: "disabled" }] },
      reported: [{ index: 1, status: "skipped" }], reportedAt: 2,
    } });
    const view = await open("task", fakePort({ task: { ...TASK, attempts: [attemptRow(2), old] } }));
    const row = view.one('[data-attempt="a1"]');
    expect(row.textContent).toContain("В поручении");
    expect(row.textContent).toContain("Передано");
    expect(row.textContent).toContain("В каталоге при запуске");
    expect(row.textContent).toContain("Каталог BB");
    expect(row.textContent).toContain("Нет сведений");
    expect(row.textContent).toContain("По отчёту агента");
    expect(row.textContent).toContain("Пропущено по ограничению");
  });
  it("текущая попытка — с наибольшим номером, прежние по убыванию, заменённый помечен", async () => {
    const view = await open("task", fakePort());
    expect(view.all("[data-attempt]").map((el) => el.dataset["attempt"])).toEqual(["a3", "a2", "a1"]);
    expect(view.one('[data-part="current-attempt"] [data-attempt]').dataset["attempt"]).toBe("a3");
    expect(view.text()).toContain("Текущая попытка");
    expect(view.text()).toContain("Прежние попытки");
    expect(view.one('[data-attempt="a2"]').textContent).toContain("заменён");
    expect(view.one('[data-attempt="a3"]').textContent).not.toContain("заменён");
    expect(view.one('[data-attempt="a1"]').textContent).not.toContain("заменён");
    expect(view.one('[data-attempt="a3"]').textContent).toContain("thr-3");
  });

  it("разделы — раскрываемые, в порядке прототипа; null — «Нет данных», пустой список — «Пусто»", async () => {
    const view = await open("task", fakePort());
    // Порядок P4-14, п. 7: попытка, вопросы, отчёт, проверки, события; затем прежние разделы.
    expect(view.all("details > summary").map((el) => el.firstChild!.textContent)).toEqual(["Попытка и тред", "Вопросы", "Отчёт", "Проверки", "История", "Требования", "Контекст", "Артефакты"]);
    const body = (name: string) => view.one(`details[data-section="${name}"] [data-part="section-body"]`).textContent;
    expect(body("history")).toBe("Нет данных");
    expect(body("artifacts")).toBe("Нет данных");
    expect(body("context")).toBe("Пусто");
    expect(body("requirements")).toContain("Платформа добавлена");
    expect(body("requirements")).toContain("проверено запуском");
    expect(view.all("details[open]").map((el) => el.dataset["section"])).toEqual(["attempts", "questions", "reports", "checks"]);
  });

  it("попыток нет — сказано прямо", async () => {
    const view = await open("task", fakePort({ task: { ...TASK, attempts: [] } }));
    expect(view.text()).toContain("Попыток нет. Тред не создавался.");
    expect(view.all("[data-attempt]")).toHaveLength(0);
  });
});

describe("(2) очередь внимания", () => {
  it("вопрос показывает текст, варианты, рекомендацию, последствия и блокируемые задачи; дубли слиты", async () => {
    const view = await open("attention", fakePort());
    expect(view.items()).toEqual(["r1", "q1"]);
    const item = view.item("q1").textContent!;
    for (const part of ["Вопрос q1?", "Вариант А", "Вариант Б", "Сроки сдвинутся", "Расход вырастет", "Рекомендация", "Блокирует: t1, t2", "Механикус", "По таймауту ничего не выбирается"]) {
      expect(item).toContain(part);
    }
    expect(view.button("Ответить", '[data-item="q1"] button').disabled).toBe(true);
    expect((view.item("q1").querySelector('input[type="radio"]:checked'))).toBeNull();
  });

  it("обычный вопрос: выбор и «Ответить» — один вызов answer с ревизией записи; двойной щелчок не повторяет", async () => {
    const port = fakePort({ attention: [question("q1")] });
    const pending = deferred<{ ok: true }>();
    port.answer.mockReturnValue(pending.promise);
    const view = await open("attention", port);
    view.choose("q1", "b");
    const send = view.button("Ответить", '[data-item="q1"] button');
    view.click(send);
    view.click(send);
    expect(view.dialog()).toBeNull();
    expect(port.answer.mock.calls).toEqual([["q1", "b", 4]]);
    expect(view.item("q1").textContent).toContain("Отправляется…");
    pending.resolve({ ok: true });
    await settle();
    expect(view.text()).toContain("Сохранено");
    expect(port.attention).toHaveBeenCalledTimes(2);
  });

  it("иной код отказа — текст ошибки, запись остаётся, повторная отправка возможна", async () => {
    const port = fakePort({ attention: [question("q1")] });
    port.answer.mockResolvedValue({ ok: false, code: "stale_revision" });
    const view = await open("attention", port);
    view.choose("q1", "a");
    view.click(view.button("Ответить", '[data-item="q1"] button'));
    await settle();
    expect(view.item("q1").textContent).toContain("Не выполнено: stale_revision");
    expect(view.text()).not.toContain("Сохранено");
    expect(port.attention).toHaveBeenCalledTimes(1);
    expect(view.button("Ответить", '[data-item="q1"] button').disabled).toBe(false);
  });

  it("брошенная ошибка команды — тоже отказ с текстом", async () => {
    const port = fakePort({ attention: [question("q1")] });
    port.answer.mockRejectedValue(new Error("ECONNRESET"));
    const view = await open("attention", port);
    view.choose("q1", "a");
    view.click(view.button("Ответить", '[data-item="q1"] button'));
    await settle();
    expect(view.item("q1").textContent).toContain("ECONNRESET");
  });
});

describe("фокус после команды не теряется", () => {
  async function answered(dangerous: boolean) {
    const port = fakePort({ attention: [question("q1", { dangerous })] });
    const pending = deferred<{ ok: true }>();
    port.answer.mockReturnValue(pending.promise);
    const view = await open("attention", port);
    view.choose("q1", "a");
    const send = view.button("Ответить", '[data-item="q1"] button');
    act(() => send.focus());
    view.click(send);
    if (dangerous) view.click(view.button("Подтвердить", '[role="dialog"] button'));
    return { port, view, pending };
  }

  it.each([false, true])("пока ответа нет, фокус на записи (опасная: %s)", async (dangerous) => {
    const { view } = await answered(dangerous);
    expect(document.activeElement).toBe(view.item("q1"));
  });

  it("запись ушла из очереди — фокус на «Сохранено»", async () => {
    const { port, view, pending } = await answered(false);
    port.attention.mockResolvedValue(page([]));
    pending.resolve({ ok: true });
    await settle();
    expect(document.activeElement!.textContent).toBe("Сохранено");
  });
});

describe("(3) обзор", () => {
  it("«подтверждено N из M требований» с пояснением; процента и полосы нет; задачи с причиной названы", async () => {
    const view = await open("attention", fakePort({ overview: { confirmed: 2, total: 3, blockers: [{ taskId: "t9", title: "Ждёт ключ", blockReason: "dependency_open" }] } }));
    const overview = view.one('[data-part="overview"]').textContent!.replace(/\u00a0/g, " ");
    expect(overview).toContain("подтверждено 2 из 3 требований");
    expect(overview).toContain("Считается только проверка запуском");
    expect(overview).toContain("Что мешает: 1 задача с причиной");
    for (const part of ["t9", "Ждёт ключ", "Не завершена зависимость"]) expect(overview).toContain(part);
    expect(overview).not.toContain("%");
    expect(view.all("progress, meter, [role=\"progressbar\"]")).toHaveLength(0);
  });

  it("M = 0 — «требований нет»", async () => {
    const view = await open("attention", fakePort({ overview: { confirmed: 0, total: 0, blockers: [] } }));
    const overview = view.one('[data-part="overview"]').textContent!;
    expect(overview).toContain("требований нет");
    expect(overview).not.toContain("подтверждено");
    expect(overview).toContain("Задач с причиной нет");
  });
});

describe("(4) события", () => {
  it("порядок — по локальному seq по убыванию, время источника не влияет", async () => {
    const view = await open("events", fakePort({ events: [
      event(11, { sourceTs: Date.parse("2026-12-24T12:00:00Z") }), event(12, { sourceTs: Date.parse("2026-12-24T09:00:00Z") }),
    ] }));
    expect(view.all("[data-seq]").map((el) => el.dataset["seq"])).toEqual(["12", "11"]);
  });

  it("actor, действие подписью, причина; кластерное событие — узел и оба времени в поясе вида; нет времени — «нет данных»", async () => {
    const store = storeWith();
    store.setTimeZone("Asia/Tokyo");
    const view = await open("events", fakePort({ events: [
      event(3, { reason: "по заявке владельца" }),
      event(2, { clustered: true, originNodeId: "n7", actor: { kind: "system", id: "orchestration" } }),
      event(1, { sourceTs: null, receivedTs: null, clustered: true }),
    ] }), store);
    const row = (seq: number) => view.one(`[data-seq="${seq}"]`).textContent!.replace(/\u00a0/g, " ");
    expect(row(3)).toContain("Задача создана");
    expect(row(3)).toContain("Пользователь owner");
    expect(row(3)).toContain("Причина: по заявке владельца");
    expect(row(3)).toContain("24.12.2026, 19:00");
    expect(row(3)).not.toContain("Узел");
    expect(row(2)).toContain("Империум orchestration");
    expect(row(2)).toContain("Узел n7");
    expect(row(2)).toContain("источник: 24.12.2026, 19:00");
    expect(row(2)).toContain("получено: 24.12.2026, 19:05");
    expect(row(1)).toContain("источник: нет данных");
    expect(row(1)).toContain("получено: нет данных");
  });

  it("неизвестное действие — «Событие» и машинное имя второй строкой (D853)", async () => {
    const view = await open("events", fakePort({ events: [event(1, { action: "dispatch.thread_candidate", actor: { kind: "robot", id: "r2" } })] }));
    const row = view.one('[data-seq="1"]');
    expect(row.querySelector('[data-part="action"]')!.textContent).toBe("Событие");
    expect(row.querySelector('[data-part="machine-name"]')!.textContent).toBe("dispatch.thread_candidate");
    expect(row.textContent).toContain("robot r2");
  });
});

describe("T380: решение по вопросу сверки", () => {
  it("кнопки по виду намерения; метка «не гарантировано»; bind недоступен без кандидата", async () => {
    const spawn = await open("attention", fakePort({ attention: [reconcile()] }));
    expect(spawn.decisions("r1")).toEqual(["bind", "forged", "cancel"]);
    expect(spawn.decision("r1", "bind").disabled).toBe(true);
    expect(spawn.decision("r1", "forged").disabled).toBe(false);
    expect(spawn.item("r1").textContent).toContain("не гарантировано");
    const send = await open("attention", fakePort({ attention: [reconcile({}, "send")] }));
    expect(send.decisions("r1")).toEqual(["retry", "delivered", "cancel"]);
    const sure = reconcile();
    const sureView = await open("attention", fakePort({ attention: [{ ...sure, reconcile: { ...sure.reconcile!, advisory: false } }] }));
    expect(sureView.item("r1").textContent).not.toContain("не гарантировано");
  });

  it("(6) сквозной литерал: кандидат, окно, один вызов resolve; «Уже решено» и новое чтение без выбора", async () => {
    const port = fakePort();
    port.resolve.mockResolvedValue({ ok: false, code: "reconcile_closed" });
    const view = await open("attention", port);
    expect(view.items()).toEqual(["r1", "q1"]);
    view.choose("r1", "n1/t1");
    view.click(view.decision("r1", "bind"));
    expect(port.resolve).not.toHaveBeenCalled();
    const confirm = view.button("Подтвердить", '[role="dialog"] button');
    view.click(confirm);
    view.click(confirm);
    view.click(view.decision("r1", "bind"));
    await settle();
    expect(port.resolve.mock.calls).toEqual([[41, { intent_id: "i1", decision: "bind", thread_ref: { nodeId: "n1", threadId: "t1" } }]]);
    expect(view.text()).toContain("Уже решено");
    expect(port.attention).toHaveBeenCalledTimes(2);
    expect(view.item("r1").querySelector("input:checked")).toBeNull();
    expect(view.decision("r1", "bind").disabled).toBe(true);
  });

  it("окно привязки называет выбранный тред", async () => {
    const view = await open("attention", fakePort({ attention: [reconcile()] }));
    view.choose("r1", "n1/t1");
    view.click(view.decision("r1", "bind"));
    expect(view.dialog()!.textContent).toContain("Привязать тред: n1 / t1");
  });

  it("forged — без thread_ref, даже если кандидат выбран", async () => {
    const port = fakePort({ attention: [reconcile()] });
    const view = await open("attention", port);
    view.choose("r1", "n1/t1");
    view.click(view.decision("r1", "forged"));
    view.click(view.button("Подтвердить", '[role="dialog"] button'));
    await settle();
    expect(port.resolve.mock.calls).toEqual([[41, { intent_id: "i1", decision: "forged" }]]);
  });

  it("неопасный вопрос сверки уходит без окна", async () => {
    const port = fakePort({ attention: [reconcile({ dangerous: false }, "send")] });
    const view = await open("attention", port);
    view.click(view.decision("r1", "delivered"));
    await settle();
    expect(view.dialog()).toBeNull();
    expect(port.resolve.mock.calls).toEqual([[41, { intent_id: "i1", decision: "delivered" }]]);
  });
});

describe("опасное решение: только явный выбор", () => {
  const dangerous = () => fakePort({ attention: [question("q1", { dangerous: true })] });
  async function asked(port: ReturnType<typeof fakePort>) {
    const view = await open("attention", port);
    view.choose("q1", "b");
    view.click(view.button("Ответить", '[data-item="q1"] button'));
    return view;
  }

  it("окно называет последствия, фокус на «Отмена»; «Подтвердить» шлёт команду", async () => {
    const port = dangerous();
    const view = await asked(port);
    expect(view.dialog()!.textContent).toContain("Расход вырастет");
    expect(document.activeElement!.textContent).toBe("Отмена");
    expect(port.answer).not.toHaveBeenCalled();
    view.click(view.button("Подтвердить", '[role="dialog"] button'));
    await settle();
    expect(port.answer.mock.calls).toEqual([["q1", "b", 4]]);
    expect(view.dialog()).toBeNull();
  });

  it("окно в скрытой области клавиш не ловит (T1532-r1)", async () => {
    const port = dangerous();
    const area = document.createElement("div");
    const view = await asked(port);
    view.host.replaceWith(area);
    area.append(view.host);
    document.body.append(area);
    area.setAttribute("inert", "");
    (document.activeElement as HTMLElement).blur();
    const events = ["Tab", "F6", "Escape"].map((key) => new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    for (const event of events) act(() => void document.body.dispatchEvent(event));
    expect(events.map((event) => event.defaultPrevented)).toEqual([false, false, false]);
    expect(view.dialog()).not.toBeNull();
    area.removeAttribute("inert");
    view.key("Escape");
    expect(view.dialog()).toBeNull();
    area.remove();
  });

  it.each(["Отмена", "Escape", "фон"])("закрытие окна (%s) команду не шлёт, по прошествии любого времени — тоже", async (how) => {
    const port = dangerous();
    const view = await asked(port);
    vi.useFakeTimers();
    await act(async () => { await vi.advanceTimersByTimeAsync(24 * 3_600_000); });
    expect(view.dialog()).not.toBeNull();
    if (how === "Отмена") view.click(view.button("Отмена", '[role="dialog"] button'));
    else if (how === "Escape") view.key("Escape");
    else view.click(view.one('[data-part="backdrop"]'));
    await act(async () => { await vi.advanceTimersByTimeAsync(24 * 3_600_000); });
    expect(view.dialog()).toBeNull();
    expect(port.answer).not.toHaveBeenCalled();
    expect(port.resolve).not.toHaveBeenCalled();
  });

  it("Tab остаётся внутри окна", async () => {
    const view = await asked(dangerous());
    view.key("Tab");
    expect(document.activeElement!.textContent).toBe("Подтвердить");
    view.key("Tab");
    expect(document.activeElement!.textContent).toBe("Отмена");
  });
});

/** Переход на «События» и обратно: вкладка «Требуют решения» монтируется заново. */
async function thereAndBack(view: ReturnType<typeof mount>) {
  const tab = (name: string) => view.all('[role="tab"]').find((el) => el.textContent === name)!;
  view.click(tab("События"));
  await settle();
  view.click(tab("Требуют решения"));
  await settle();
}
async function openTabs(port: ReturnType<typeof fakePort>) {
  const view = mount(<RightTabs store={storeWith()} port={port} />);
  view.click(view.all('[role="tab"]')[1]!);
  await settle();
  return view;
}
const answerButton = (view: ReturnType<typeof mount>, id = "q1") => view.one(`[data-item="${id}"] [data-part="actions"]:last-of-type button`) as HTMLButtonElement;
const confirmButton = (view: ReturnType<typeof mount>) => view.button("Подтвердить", '[role="dialog"] button');

describe("ревью T1465: одна команда не уходит дважды", () => {
  it("неопасное решение в пути: уход на другую вкладку и обратно не снимает запрет", async () => {
    const port = fakePort({ attention: [reconcile({ dangerous: false }, "send")] });
    port.resolve.mockReturnValue(deferred<{ ok: true }>().promise);
    const view = await openTabs(port);
    view.click(view.decision("r1", "retry"));
    await thereAndBack(view);
    expect(view.decision("r1", "retry").disabled).toBe(true);
    expect(view.item("r1").textContent).toContain("Отправляется…");
    view.click(view.decision("r1", "retry"));
    expect(port.resolve).toHaveBeenCalledTimes(1);
  });

  it("опасное решение в пути: после возврата на вкладку окно не открывается и второго вызова нет", async () => {
    const port = fakePort({ attention: [reconcile()] });
    port.resolve.mockReturnValue(deferred<{ ok: true }>().promise);
    const view = await openTabs(port);
    view.click(view.decision("r1", "cancel"));
    view.click(confirmButton(view));
    await thereAndBack(view);
    view.click(view.decision("r1", "cancel"));
    expect(view.dialog()).toBeNull();
    expect(port.resolve).toHaveBeenCalledTimes(1);
  });

  it("ответ пришёл, пока вкладка другая: после возврата — новое чтение после ответа, запись открыта по нему", async () => {
    const port = fakePort({ attention: [question("q1")] });
    const pending = deferred<{ ok: true }>();
    port.answer.mockReturnValue(pending.promise);
    const view = await openTabs(port);
    view.choose("q1", "a");
    view.click(answerButton(view));
    await thereAndBack(view);
    const reads = port.attention.mock.calls.length;
    pending.resolve({ ok: true });
    await settle();
    expect(port.attention.mock.calls.length).toBe(reads + 1);
    expect(view.text()).toContain("Сохранено");
    expect(view.item("q1").querySelector("input:checked")).toBeNull();
  });

  it.each([[{ ok: true as const }], [{ ok: false as const, code: "reconcile_closed" }]])("после ответа %j запись закрыта, пока не пришло новое чтение", async (reply) => {
    const port = fakePort({ attention: [question("q1")] });
    port.answer.mockResolvedValue(reply);
    const view = await open("attention", port);
    const next = deferred<ReturnType<typeof page>>();
    port.attention.mockReturnValue(next.promise);
    view.choose("q1", "a");
    view.click(answerButton(view));
    await settle();
    expect(answerButton(view).disabled).toBe(true);
    expect((view.one('[data-item="q1"] input') as HTMLInputElement).closest("fieldset")!.disabled).toBe(true);
    view.click(answerButton(view));
    expect(port.answer).toHaveBeenCalledTimes(1);
    next.resolve(page([question("q1")]));
    await settle();
    expect((view.one('[data-item="q1"] input') as HTMLInputElement).closest("fieldset")!.disabled).toBe(false);
  });

  it("то же для опасного: окно для повтора не открывается, пока новая очередь не пришла", async () => {
    const port = fakePort({ attention: [reconcile()] });
    const view = await open("attention", port);
    port.attention.mockReturnValue(deferred<ReturnType<typeof page>>().promise);
    view.click(view.decision("r1", "forged"));
    view.click(confirmButton(view));
    await settle();
    expect(view.decision("r1", "forged").disabled).toBe(true);
    view.click(view.decision("r1", "forged"));
    expect(view.dialog()).toBeNull();
    expect(port.resolve).toHaveBeenCalledTimes(1);
  });

  it("два нажатия в одном тике — один вызов (до перерисовки кнопка ещё не заблокирована)", async () => {
    const port = fakePort({ attention: [question("q1")] });
    port.answer.mockReturnValue(deferred<{ ok: true }>().promise);
    const view = await open("attention", port);
    view.choose("q1", "a");
    const send = answerButton(view);
    act(() => { send.click(); send.click(); });
    expect(port.answer).toHaveBeenCalledTimes(1);
  });

  it("два «Подтвердить» в одном тике — один вызов", async () => {
    const port = fakePort({ attention: [reconcile()] });
    port.resolve.mockReturnValue(deferred<{ ok: true }>().promise);
    const view = await open("attention", port);
    view.click(view.decision("r1", "forged"));
    const confirm = confirmButton(view);
    act(() => { confirm.click(); confirm.click(); });
    expect(port.resolve).toHaveBeenCalledTimes(1);
  });
});

describe("ревью T1465: окно, открытое в другом экземпляре вкладки", () => {
  it("запись решена из соседней вкладки — «Подтвердить» в старом окне второй команды не шлёт", async () => {
    const port = fakePort({ attention: [reconcile()] });
    const first = await open("attention", port);
    const second = await open("attention", port);
    first.click(first.decision("r1", "forged"));
    second.click(second.decision("r1", "forged"));
    port.attention.mockReturnValue(deferred<ReturnType<typeof page>>().promise);
    second.click(confirmButton(second));
    await settle();
    first.click(confirmButton(first));
    expect(port.resolve).toHaveBeenCalledTimes(1);
    expect(first.dialog()).toBeNull();
  });
});

describe("ревью T1465: выбор и окно привязаны к ревизии записи", () => {
  const next = () => question("q1", { rev: 5, text: "Другой вопрос?", options: [{ id: "a", label: "Иное А", consequence: "Иное" }] });
  async function revised(port: ReturnType<typeof fakePort>, store: UiStore) {
    port.attention.mockResolvedValue(page([next()]));
    act(() => store.setRevision(6, false));
    await settle();
  }

  it("новая ревизия вопроса: прежний выбор снят, «Ответить» недоступна", async () => {
    const port = fakePort({ attention: [question("q1")] });
    const store = storeWith();
    const view = await open("attention", port, store);
    view.choose("q1", "a");
    await revised(port, store);
    expect(view.item("q1").textContent).toContain("Другой вопрос?");
    expect(view.item("q1").querySelector("input:checked")).toBeNull();
    expect(answerButton(view).disabled).toBe(true);
  });

  it("новая ревизия при открытом окне закрывает его без отправки", async () => {
    const port = fakePort({ attention: [question("q1", { dangerous: true })] });
    const store = storeWith();
    const view = await open("attention", port, store);
    view.choose("q1", "a");
    view.click(answerButton(view));
    port.attention.mockResolvedValue(page([{ ...next(), dangerous: true }]));
    act(() => store.setRevision(6, false));
    await settle();
    expect(view.dialog()).toBeNull();
    expect(port.answer).not.toHaveBeenCalled();
  });

  it("очередь перечитана тем же ключом с новой ревизией — окно тоже закрыто", async () => {
    const port = fakePort({ attention: [question("q1", { dangerous: true }), question("q2")] });
    const view = await open("attention", port);
    view.choose("q2", "a");
    view.choose("q1", "a");
    const pending = deferred<{ ok: true }>();
    port.answer.mockReturnValue(pending.promise);
    view.click(answerButton(view, "q2"));
    view.click(answerButton(view, "q1"));
    port.attention.mockResolvedValue(page([{ ...next(), dangerous: true }]));
    pending.resolve({ ok: true });
    await settle();
    expect(view.dialog()).toBeNull();
    expect(port.answer).toHaveBeenCalledTimes(1);
  });
});

describe("ревью T1465: клавиатура окна", () => {
  async function asked() {
    const port = fakePort({ attention: [question("q1", { dangerous: true })] });
    const view = await open("attention", port);
    view.choose("q1", "a");
    view.click(answerButton(view));
    return { port, view };
  }

  it("фокус ушёл на body — Escape всё равно закрывает окно без отправки", async () => {
    const { port, view } = await asked();
    act(() => (document.activeElement as HTMLElement).blur());
    view.key("Escape");
    expect(view.dialog()).toBeNull();
    expect(port.answer).not.toHaveBeenCalled();
  });

  it("окно принимает фокус само: щелчок по его тексту не уводит фокус наружу", async () => {
    const { view } = await asked();
    expect(view.dialog()!.getAttribute("tabindex")).toBe("-1");
  });

  it("Tab с body возвращает в окно", async () => {
    const { view } = await asked();
    act(() => (document.activeElement as HTMLElement).blur());
    view.key("Tab");
    expect(view.dialog()!.contains(document.activeElement)).toBe(true);
  });

  it("F6 в оболочке не уводит фокус за открытое окно", async () => {
    const port = fakePort({ attention: [question("q1", { dangerous: true })] });
    const view = mount(
      <ImperiumShell slots={{ right: <RightTabs store={storeWith()} port={port} /> }} status={{ projects: { kind: "ready" }, board: { kind: "ready" }, right: { kind: "ready" } }} connection={null} viewportWidth={1600} />,
    );
    view.click(view.all('[role="tab"]')[1]!);
    await settle();
    view.choose("q1", "a");
    view.click(answerButton(view));
    view.key("F6");
    expect(view.dialog()!.contains(document.activeElement)).toBe(true);
  });

  it("после закрытия окна F6 снова ходит по областям", async () => {
    const port = fakePort({ attention: [question("q1", { dangerous: true })] });
    const view = mount(
      <ImperiumShell slots={{ right: <RightTabs store={storeWith()} port={port} /> }} status={{ projects: { kind: "ready" }, board: { kind: "ready" }, right: { kind: "ready" } }} connection={null} viewportWidth={1600} />,
    );
    view.click(view.all('[role="tab"]')[1]!);
    await settle();
    view.choose("q1", "a");
    view.click(answerButton(view));
    view.key("Escape");
    act(() => view.one('[data-testid="right-pane"]').focus());
    view.key("F6");
    expect(document.activeElement).toBe(view.one('[data-testid="projects-pane"]'));
  });
});

describe("ревью T1465: ответ порта не по контракту — отказ, не успех", () => {
  async function sent(reply: () => unknown) {
    const port = fakePort({ attention: [question("q1")] });
    port.answer.mockImplementation(reply as never);
    const view = await open("attention", port);
    view.choose("q1", "a");
    view.click(answerButton(view));
    await settle();
    return { port, view };
  }

  it.each([["undefined", undefined], ["null", null], ["пустой объект", {}], ["ok строкой", { ok: "yes" }], ["отказ без кода", { ok: false }], ["строка", "ok"]])(
    "%s — «Не выполнено», запись открыта для повтора",
    async (_name, value) => {
      const { port, view } = await sent(async () => value);
      expect(view.item("q1").textContent).toContain("Не выполнено: источник ответил не по контракту");
      expect(view.text()).not.toContain("Сохранено");
      expect(port.attention).toHaveBeenCalledTimes(1);
      expect(answerButton(view).disabled).toBe(false);
    },
  );

  it("повторная отправка убирает прежнюю ошибку, пока ждёт ответа", async () => {
    const { port, view } = await sent(async () => ({ ok: false, code: "stale_revision" }));
    expect(view.item("q1").textContent).toContain("Не выполнено: stale_revision");
    port.answer.mockReturnValue(deferred<{ ok: true }>().promise);
    view.click(answerButton(view));
    expect(view.item("q1").textContent).not.toContain("Не выполнено");
  });

  it("синхронное исключение команды — отказ с текстом, кнопка снова доступна", async () => {
    const { view } = await sent(() => { throw new Error("boom"); });
    expect(view.item("q1").textContent).toContain("Не выполнено: boom");
    expect(answerButton(view).disabled).toBe(false);
  });

  it.each(["task", "events"] as const)("синхронное исключение чтения %s — состояние ошибки с «Повторить»", async (tab) => {
    const port = fakePort();
    port[tab].mockImplementationOnce(() => { throw new Error("boom"); });
    const view = await open(tab, port);
    expect(view.text()).toContain("boom");
    expect(view.all("button").map((b) => b.textContent)).toEqual(["Повторить"]);
  });
});

describe("(5) закрытие и повторное открытие панели команд не шлют", () => {
  it("вызовов команд 0", async () => {
    const port = fakePort();
    const store = storeWith();
    const first = await open("attention", port, store);
    first.choose("q1", "a");
    first.unmount();
    await open("attention", port, store);
    expect(port.answer).not.toHaveBeenCalled();
    expect(port.resolve).not.toHaveBeenCalled();
  });
});

describe("запасной режим: вкладки внутри оболочки", () => {
  it("три вкладки без служебных пояснений, стрелки переключают", async () => {
    const view = mount(<RightTabs store={storeWith()} port={fakePort()} />);
    await settle();
    const tabs = view.all('[role="tab"]');
    expect(tabs.map((el) => el.textContent)).toEqual(["Задача", "Требуют решения", "События"]);
    expect(view.text()).not.toContain("не поддерживает");
    expect(tabs.map((el) => el.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);
    expect(tabs.map((el) => el.tabIndex)).toEqual([0, -1, -1]);
    act(() => tabs[0]!.focus());
    view.key("ArrowRight");
    await settle();
    expect(document.activeElement!.textContent).toBe("Требуют решения");
    expect(view.items()).toEqual(["r1", "q1"]);
    view.key("ArrowLeft");
    view.key("ArrowLeft");
    expect(document.activeElement!.textContent).toBe("События");
    view.click(view.all('[role="tab"]')[0]!);
    await settle();
    expect(view.text()).toContain("Добавить платформу");
    expect(view.one('[role="tabpanel"]').getAttribute("aria-labelledby")).toBe(view.all('[role="tab"]')[0]!.id);
  });
});

describe("регистрация у BB (ADR-0004 §3.2а)", () => {
  type Registration = Record<string, unknown> & { component: () => ReactElement };
  function register(tab?: (reg: Registration) => void) {
    const nav: Registration[] = [];
    const slots = { navPanel: (reg: Registration) => void nav.push(reg), ...(tab === undefined ? {} : { experimental_tab: tab }) };
    (setup as unknown as { setup: (a: unknown) => void }).setup({ slots });
    return nav[0]!;
  }

  it("с experimental_tab: три вкладки с литералами, в оболочке правой области нет", async () => {
    const tabs: Registration[] = [];
    const nav = register((reg) => void tabs.push(reg));
    const context = { kind: "nav-panel", panelId: "imperium" };
    expect(tabs.map(({ component: _component, ...rest }) => rest)).toEqual([
      { id: "imperium-task", title: "Задача", tooltip: "Задача", icon: "ListTodo", context, availability: "action" },
      { id: "imperium-attention", title: "Требуют решения", tooltip: "Требуют решения", icon: "MessageQuestion", context, availability: "action" },
      { id: "imperium-events", title: "События", tooltip: "События", icon: "Clock", context, availability: "action" },
    ]);
    const Panel = nav.component;
    const view = mount(<Panel />);
    await settle();
    expect(view.host.querySelector('[data-testid="right-pane"]')).toBeNull();
    // С P4-06b порт подставлен: вкладка говорит, чего не выбрано, а не что источника нет.
    const said: string[] = [];
    for (const registration of tabs) {
      const Tab = registration.component;
      const tab = mount(<Tab />);
      await settle();
      said.push(...tab.state());
    }
    expect(said).toEqual(["Выберите задачу на доске", "Выберите проект слева.", "Выберите проект слева."]);
  });

  it("без метода: вызовов нет, правая область с пометкой «ограничена» показывает три вкладки", async () => {
    const Panel = register().component;
    const view = mount(<Panel />);
    await settle();
    const right = view.one('[data-testid="right-pane"]');
    // Окно jsdom узкое: правая область при первом открытии свёрнута.
    view.click(right.querySelector<HTMLElement>('[aria-label="Развернуть правую панель"]')!);
    expect(right.querySelector('[role="note"]')!.textContent).toBe("Ограничена: показана внутри вкладки Империума, а не вкладками BB");
    expect(right.textContent).not.toContain("не поддерживает");
    expect(right.querySelectorAll('[role="tab"]')).toHaveLength(3);
    expect(right.querySelector('[data-part="content"]')!.hasAttribute("hidden")).toBe(false);
  });

  it("второй вызов бросает — setup бросает ту же ошибку, вызовов 2", () => {
    const failure = new Error("slot refused");
    const tab = vi.fn().mockImplementationOnce(() => undefined).mockImplementationOnce(() => { throw failure; });
    expect(() => register(tab)).toThrow(failure);
    expect(tab).toHaveBeenCalledTimes(2);
  });
});

it("«События» подписывают создание, пуск, возврат и приёмку заявки", async () => {
  const view = await open("events", fakePort({ events: [
    event(1, { action: "pipeline.run.create" }), event(2, { action: "pipeline.run.start" }),
    event(3, { action: "pipeline.run.return" }), event(4, { action: "pipeline.run.accept" }),
  ] }));
  expect(view.all('[data-part="action"]').map((row) => row.textContent)).toEqual([
    "Итог заявки принят", "Заявка возвращена на стадию", "Заявка запущена", "Создана заявка",
  ]);
});
