// @vitest-environment jsdom
// P4-06b: вкладки правой панели на настоящем порте поверх подставного RPC: загрузка, пусто, отказ с повтором, порченые
// строки числом, смена задачи во время чтения, перезапуск плагина, вопросы без кнопок ответа. Ожидания — литералы.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttentionTab } from "../../src/ui/right-pane/attention-tab.tsx";
import { EventsTab } from "../../src/ui/right-pane/events-tab.tsx";
import { TaskTab } from "../../src/ui/right-pane/task-tab.tsx";
import { rightPanePort } from "../../src/ui/rpc/right-pane.ts";
import { RPC_TIMEOUT_MS, type PanelRpc } from "../../src/ui/rpc/panel-rpc.ts";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";
import { hearConfirm, resetConfirm } from "../../src/ui/owner/confirm-mode.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const render = async (node: ReactElement) => {
  await act(async () => root.render(node));
};
const click = async (label: string) => {
  const button = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
  expect(button, `кнопка «${label}»`).toBeDefined();
  await act(async () => button!.click());
};
const buttons = () => Array.from(host.querySelectorAll("button")).map((b) => b.textContent);
const states = () => Array.from(host.querySelectorAll('[data-part="state"]')).map((s) => s.textContent);
const section = (name: string) => host.querySelector(`details[data-section="${name}"] [data-part="section-body"]`)!.textContent!;

const store = (projectId: string | null = "p1", taskId: string | null = "t1"): UiStore => {
  const created = createUiStore();
  if (projectId !== null) created.selectProject(projectId);
  created.selectTask(taskId);
  return created;
};

const ok = (value: unknown) => ({ ok: true, value });
const shown = { total: 0, truncated: false };
const row = (no: number, over: object = {}) => ({
  no, id: `e${no}`, action: "task.create", result: "ok", reason: null, actor: { kind: "owner", id: "owner-1" }, commandId: null,
  originNodeId: "n1", sourceTs: Date.parse("2026-12-24T10:00:00Z"), receivedTs: Date.parse("2026-12-24T10:00:00Z"),
  confidence: "observed", taskIds: ["t1"], attemptId: null, corrupt: false, ...over,
});
const details = (id: string, title: string, over: object = {}) => ({
  task: { id, title, rev: 1, phase: "review", availability: "active", blockReason: null, projectId: "p1", campaignId: "k1" },
  assignment: null, attempts: [], criteria: [], requirements: [], reports: [], checks: [], acceptance: [],
  events: { rows: [], nextBefore: null, corruptRows: 0 },
  totals: { attempts: shown, criteria: { ...shown, mandatory: 0 }, reports: shown, checks: shown },
  currentAttempt: null, currentCheck: null, criteriaState: null, ...over,
});
const round = (id: string, blockedTaskIds: string[], over: object = {}) => ({
  id, dedupeKey: `reconcile:n1:${id}`, rev: 41, kind: "reconcile", text: "", options: [], recommendedOptionId: null,
  blockedTaskIds, dangerous: true, source: "reconcile",
  reconcile: { intentId: id, intentKind: "spawn", openedSeq: 41, candidates: [{ nodeId: "n1", threadId: "thr-7" }], advisory: true }, ...over,
});
const queue = (...items: unknown[]) => ok({ items, total: items.length, truncated: false });

/** Ответы по имени метода; функция — ответ на каждый вызов свой. */
const rpcOf = (replies: Record<string, unknown>): PanelRpc => ({
  call: async (method, input) => {
    const reply = replies[method];
    if (reply === undefined) throw new Error("unknown method");
    return typeof reply === "function" ? (reply as (input: unknown) => unknown)(input) : reply;
  },
});

const READ_ONLY = "Ответить из окна пока нельзя: решения по сверке в этой версии не подключены. Вопрос останется в очереди.";
const SPAWN = "Нужна сверка запуска: неизвестно, создан ли тред.";

describe("вкладка «Задача»", () => {
  const FULL = details("t1", "Собрать отчёт", {
    reports: [
      { evidenceId: "ev1", result: "pass", summary: "Выгрузка готова", command: null, executor: "ag1", threadRef: null, at: Date.parse("2026-12-24T09:00:00Z"), corrupt: false },
      { evidenceId: "ev2", result: "pass", summary: null, command: null, executor: null, threadRef: null, at: Date.parse("2026-12-24T09:30:00Z"), corrupt: true },
    ],
    events: { rows: [row(1)], nextBefore: null, corruptRows: 2 },
    totals: { attempts: shown, criteria: { ...shown, mandatory: 0 }, reports: { total: 51, truncated: true }, checks: shown },
  });

  it("повреждённая очередь названа в разделе вопросов, остальная задача видна", async () => {
    const rpc = rpcOf({ "view.task": ok(FULL), "view.attention": { ok: false, code: "projection_invalid" } });
    await render(<TaskTab store={store()} port={rightPanePort(rpc)} />);
    expect(section("questions")).toBe("Очередь сверки не читается: журнал повреждён.");
    expect(section("reports")).toContain("Выгрузка готова");
  });

  it("отчёт и проверка прежней попытки помечены (T1564)", async () => {
    const before = { evidenceId: "ev0", result: "pass", summary: "Старый отчёт", command: null, executor: null, threadRef: null, at: 1000, corrupt: false, previousAttempt: true };
    const check = { evidenceId: "ck0", level: "verified_by_run", applicability: "current", result: "pass", command: "npm test", executor: "node", startedAt: 1, finishedAt: 2, previousAttempt: true };
    const answer = details("t1", "Собрать отчёт", { reports: [before], checks: [check] });
    await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": ok(answer), "view.attention": queue() }))} />);
    expect(section("reports")).toContain("Прошлая попытка");
    expect(section("checks")).toContain("Прошлая попытка");
  });

  it("confirm: none — вопрос сверки без пометки «не гарантировано» (D1193)", async () => {
    hearConfirm({ confirm: "none" });
    try {
      await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": ok(FULL), "view.attention": queue(round("i1", ["t1"])) }))} />);
      expect(section("questions")).toContain(SPAWN);
      expect(section("questions")).not.toContain("не гарантировано");
    } finally {
      resetConfirm();
    }
  });

  it("вопрос задачи показан с причиной, почему ответа нет; кнопок ответа нет", async () => {
    await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": ok(FULL), "view.attention": queue(round("i1", ["t1"])) }))} />);
    expect(section("questions")).toContain(SPAWN);
    expect(section("questions")).toContain("не гарантировано");
    expect(section("questions")).toContain("n1 / thr-7");
    expect(section("questions")).toContain(READ_ONLY);
    expect(buttons()).toEqual([]);
    expect(host.querySelectorAll("input")).toHaveLength(0);
  });

  it("отчёт исполнителя: текст, «Заявлено автором», исполнитель и время", async () => {
    await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": ok(FULL), "view.attention": queue() }))} />);
    expect(section("reports")).toContain("Выгрузка готова");
    expect(section("reports")).toContain("Заявлено автором · Исполнитель: ag1 · 24.12.2026, 10:00");
    expect(section("reports")).toContain("Текст отчёта не разбирается");
  });

  it("порченые записи названы числом, обрезанный список — отмечен", async () => {
    await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": ok(FULL), "view.attention": queue() }))} />);
    expect(host.querySelector('[data-part="corrupt"]')!.textContent).toBe("Не разобрано записей: 3");
    expect(host.querySelector('[data-part="truncated"]')!.textContent).toBe("Показаны не все записи.");
  });

  it.each([
    ["без своих записей — не «Пусто»", [round("i9", ["t9"])], []],
    ["со своей записью", [round("i1", ["t1"])], ["Нужна сверка запуска"]],
  ])("очередь обрезана, %s: раздел «Вопросы» это говорит", async (_name, items, shownTexts) => {
    const queueCut = ok({ items, total: 51, truncated: true });
    await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": ok(FULL), "view.attention": queueCut }))} />);
    expect(section("questions")).toContain("Очередь показана не целиком: вопрос этой задачи мог не попасть.");
    expect(section("questions")).not.toContain("Пусто");
    for (const text of shownTexts) expect(section("questions")).toContain(text);
  });

  it("в подробностях без содержимого нет пустых разделов", async () => {
    await render(<TaskTab compact store={store()} port={rightPanePort(rpcOf({ "view.task": ok(details("t1", "Чистая")), "view.attention": queue() }))} />);
    expect(host.textContent).toContain("Чистая");
    expect(host.querySelector('[data-section="questions"],[data-section="reports"],[data-section="checks"]')).toBeNull();
  });

  it("порченых и обрезанных нет — строк о них нет", async () => {
    await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": ok(details("t1", "Чистая")), "view.attention": queue() }))} />);
    expect(host.querySelector('[data-part="corrupt"]')).toBeNull();
    expect(host.querySelector('[data-part="truncated"]')).toBeNull();
    expect(section("questions")).toBe("Пусто");
    expect(section("reports")).toBe("Пусто");
    expect(section("history")).toBe("Пусто");
  });

  it("порядок разделов: попытка, вопросы, отчёт, проверки, история, затем остальное", async () => {
    await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": ok(FULL), "view.attention": queue() }))} />);
    expect(Array.from(host.querySelectorAll("details")).map((d) => d.getAttribute("data-section"))).toEqual(
      ["attempts", "questions", "reports", "checks", "history", "requirements", "context", "artifacts"],
    );
  });

  it("задача сменилась, пока шло чтение: поздний ответ по прежней не показан", async () => {
    let late!: (value: unknown) => void;
    const port = rightPanePort(rpcOf({
      "view.task": (input: unknown) => (input as { taskId: string }).taskId === "t1"
        ? new Promise((resolve) => { late = resolve; })
        : ok(details("t2", "Вторая")),
      "view.attention": queue(),
    }));
    const ui = store();
    await render(<TaskTab store={ui} port={port} />);
    await act(async () => ui.selectTask("t2"));
    await act(async () => late(ok(details("t1", "Первая"))));
    expect(host.querySelector("h3")!.textContent).toBe("Вторая");
    expect(host.textContent).not.toContain("Первая");
  });

  it("плагин перезапускается: отказ со словами и «Повторить», после него данные", async () => {
    let calls = 0;
    const port = rightPanePort(rpcOf({
      "view.task": () => {
        calls += 1;
        if (calls === 1) throw new Error("plugin is reloading /Users/x");
        return ok(details("t1", "После перезапуска"));
      },
      "view.attention": queue(),
    }));
    await render(<TaskTab store={store()} port={port} />);
    expect(states()).toEqual(["Не удалось загрузить: нет ответа от плагина. Возможно, он перезапускается.Повторить"]);
    expect(host.textContent).not.toContain("/Users/x");
    await click("Повторить");
    expect(host.querySelector("h3")!.textContent).toBe("После перезапуска");
    // Кнопка исчезла вместе с отказом: фокус остаётся во вкладке, а не уходит в начало страницы.
    expect(document.activeElement).toBe(host.querySelector('[data-imperium-right="task"]'));
  });

  it("«Повторить» сразу показывает «Загрузка», пока новый ответ не пришёл", async () => {
    let calls = 0;
    const port = rightPanePort(rpcOf({
      "view.task": () => (++calls === 1 ? { ok: false, code: "storage_unavailable" } : new Promise(() => undefined)),
    }));
    await render(<TaskTab store={store()} port={port} />);
    await click("Повторить");
    expect(states()).toEqual(["Загрузка…"]);
  });

  it.each([
    ["задача", <TaskTab key="t" store={store()} port={rightPanePort(rpcOf({ "view.task": ok(details("t1", "x", { reports: [{ evidenceId: "e" }] })) }))} />],
    ["очередь", <AttentionTab key="a" store={store()} port={rightPanePort(rpcOf({ "view.attention": ok({ items: [] }) }))} />],
    ["события", <EventsTab key="e" store={store()} port={rightPanePort(rpcOf({ "view.journal": ok({ rows: [], nextBefore: null }) }))} />],
  ])("чужая форма ответа (%s) — отказ со словами и «Повторить», вкладка не падает и не пишет пустоту", async (_name, tab) => {
    await render(tab);
    expect(states()).toEqual(["Не удалось загрузить: ответ плагина не разобран.Повторить"]);
  });

  it("вызов завис: «Загрузка», по тайм-ауту — отказ с повтором", async () => {
    vi.useFakeTimers();
    await render(<TaskTab store={store()} port={rightPanePort({ call: () => new Promise(() => undefined) })} />);
    expect(states()).toEqual(["Загрузка…"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(RPC_TIMEOUT_MS); });
    expect(states()).toEqual([expect.stringContaining("нет ответа от плагина.")]);
    expect(buttons()).toEqual(["Повторить"]);
  });

  it.each([
    ["not_found", "не найдено или нет доступа."],
    ["storage_unavailable", "хранилище недоступно."],
    ["что_то_новое", "отказ чтения: что_то_новое"],
  ])("отказ сервера %s назван словами", async (code, words) => {
    await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": { ok: false, code } }))} />);
    expect(states()).toEqual([expect.stringContaining(words)]);
  });
});

describe("перечитывание не стирает прочитанное (D1147)", () => {
  /** Порт, чей ответ приходит по команде теста: первое чтение — сразу. */
  function held(method: string, first: unknown) {
    const state = { calls: 0, answer: (_value: unknown): void => undefined };
    const port = rightPanePort(rpcOf({
      [method]: () => (++state.calls === 1 ? first : new Promise((resolve) => { state.answer = resolve; })),
      ...(method === "view.attention" ? {} : { "view.attention": queue() }),
    }));
    return { port, answer: (value: unknown) => act(async () => state.answer(value)) };
  }

  const TABS = [
    ["задача", "view.task", () => ok(details("t1", "Прежняя задача")), 'details[data-section="attempts"]', (port: ReturnType<typeof rightPanePort>, ui: UiStore) => <TaskTab store={ui} port={port} />],
    ["очередь", "view.attention", () => queue(round("i1", ["t1"])), '[data-part="question"]', (port: ReturnType<typeof rightPanePort>, ui: UiStore) => <AttentionTab store={ui} port={port} />],
    ["события", "view.journal", () => ok({ rows: [row(1)], nextBefore: null, corruptRows: 0 }), '[data-part="events"] > li', (port: ReturnType<typeof rightPanePort>, ui: UiStore) => <EventsTab store={ui} port={port} />],
  ] as const;

  it.each(TABS)("вкладка «%s»: новое чтение держит прежние данные на месте, сбой виден над ними", async (_name, method, first, selector, tab) => {
    const wire = held(method, first());
    const ui = store();
    await render(tab(wire.port, ui));
    const shown = host.querySelector(selector)!;
    expect(shown).not.toBeNull();
    await act(async () => ui.setRevision(1, false));
    // Ответа ещё нет: тот же узел на том же месте, «Загрузка…» не показана.
    expect([shown.isConnected, host.querySelector(selector) === shown, host.textContent!.includes("Загрузка…")]).toEqual([true, true, false]);
    await wire.answer({ ok: false, code: "storage_unavailable" });
    const alert = host.querySelector('[data-part="state"][role="alert"]')!;
    expect(alert.textContent).toBe("Не удалось загрузить: хранилище недоступно.Повторить");
    expect([shown.isConnected, Boolean(alert.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING)]).toEqual([true, true]);
    // «Повторить» над данными их не убирает.
    await click("Повторить");
    expect([shown.isConnected, host.textContent!.includes("Загрузка…")]).toEqual([true, false]);
    await wire.answer(first());
    expect([shown.isConnected, host.querySelector('[data-part="state"][role="alert"]')]).toEqual([true, null]);
  });

  it("задача: раскрытый раздел и прокрутка переживают перечитывание", async () => {
    const wire = held("view.task", ok(details("t1", "Прежняя задача")));
    const ui = store();
    await render(<TaskTab store={ui} port={wire.port} />);
    const history = host.querySelector<HTMLDetailsElement>('details[data-section="history"]')!;
    history.open = true;
    const tab = host.querySelector<HTMLElement>('[data-imperium-right="task"]')!;
    tab.scrollTop = 40;
    await act(async () => ui.setRevision(1, false));
    await wire.answer(ok(details("t1", "Новое название")));
    expect(host.querySelector("h3")!.textContent).toBe("Новое название");
    expect([history.isConnected, history.open, tab.scrollTop]).toEqual([true, true, 40]);
  });

  it("другая задача — «Загрузка…», прежняя не показана", async () => {
    const wire = held("view.task", ok(details("t1", "Прежняя задача")));
    const ui = store();
    await render(<TaskTab store={ui} port={wire.port} />);
    await act(async () => ui.selectTask("t2"));
    expect([states(), host.textContent!.includes("Прежняя задача")]).toEqual([["Загрузка…"], false]);
  });

  it("попытка с тредом без действия — «Тред создан», не «Отправляется»", async () => {
    const attempts = [{
      attemptId: "at1", attemptNo: 1, executionState: "dispatching", nodeId: "n1", hostId: "h1", assignee: null, replaced: false,
      threadRef: { nodeId: "n1", threadId: "thr-7" }, current: true,
    }];
    await render(<TaskTab store={store()} port={rightPanePort(rpcOf({ "view.task": ok(details("t1", "x", { attempts, totals: { attempts: { total: 1, truncated: false }, criteria: { ...shown, mandatory: 0 }, reports: shown, checks: shown } })), "view.attention": queue() }))} />);
    expect(section("attempts")).toContain("Тред создан, ждём первого действия исполнителя");
    expect(section("attempts")).not.toContain("Отправляется");
  });
});

describe("вкладка «Требуют решения» без решений", () => {
  const port = () => rightPanePort(rpcOf({ "view.attention": queue(round("i1", ["t1"]), round("i2", ["t2"]), round("i3", [])) }));

  const items = () => Array.from(host.querySelectorAll("article")).map((article) => article.getAttribute("data-item"));

  it("очередь всего проекта; ни кнопок, ни переключателей, причина названа", async () => {
    await render(<AttentionTab store={store()} port={port()} />);
    expect(items()).toEqual(["i1", "i2", "i3"]);
    const first = host.querySelector('article[data-item="i1"]')!.textContent!;
    expect(first).toContain(SPAWN);
    expect(first).toContain("Спрашивает: сверка");
    expect(first).toContain("n1 / thr-7");
    expect(first).toContain(READ_ONLY);
    expect(buttons()).toEqual([]);
    expect(host.querySelectorAll("input")).toHaveLength(0);
    expect(host.querySelector('[data-part="overview"]')).toBeNull();
  });

  it.each([["выбрана задача t1", "t1"], ["задача не выбрана", null]])("вопрос задачи t2 виден, когда %s", async (_name, taskId) => {
    const own = rightPanePort(rpcOf({ "view.attention": queue(round("i2", ["t2"])) }));
    await render(<AttentionTab store={store("p1", taskId)} port={own} />);
    expect(items()).toEqual(["i2"]);
    expect(states()).toEqual([]);
  });

  it("вопрос с текстом показывает его, а не подпись по виду", async () => {
    const own = rightPanePort(rpcOf({ "view.attention": queue(round("i1", ["t1"], { text: "Чей это тред?" })) }));
    await render(<AttentionTab store={store()} port={own} />);
    expect(host.querySelector('[data-part="question"]')!.textContent).toBe("Чей это тред?");
  });

  it("проект не выбран — названо, «Повторить» не предлагается", async () => {
    await render(<AttentionTab store={store(null)} port={port()} />);
    expect(states()).toEqual(["Выберите проект слева."]);
    expect(buttons()).toEqual([]);
  });

  it("«Нет решений» — только когда пуст ответ по проекту; обрезанная очередь отмечена", async () => {
    await render(<AttentionTab store={store()} port={rightPanePort(rpcOf({ "view.attention": queue() }))} />);
    expect(states()).toEqual(["Нет решений, ожидающих вас"]);
    await render(<AttentionTab key="2" store={store()} port={rightPanePort(rpcOf({ "view.attention": ok({ items: [], total: 60, truncated: true }) }))} />);
    expect(host.querySelector('[data-part="truncated"]')!.textContent).toBe("Показаны не все записи.");
  });

  it("очередь повреждена — не пустая, а отказ с повтором", async () => {
    await render(<AttentionTab store={store()} port={rightPanePort(rpcOf({ "view.attention": { ok: false, code: "projection_invalid" } }))} />);
    expect(states()).toEqual([expect.stringContaining("очередь сверки не читается: журнал повреждён.")]);
    expect(buttons()).toEqual(["Повторить"]);
  });
});

describe("вкладка «События»", () => {
  it("у двух подтверждений показаны записанные уровни, без фразы метки нет", async () => {
    const rows = [
      row(1, { action: "task.accept", ownerLevel: "advisory" }),
      row(2, { action: "task.accept", ownerLevel: "owner_secret" }),
      row(3, { action: "task.accept" }),
    ];
    const port = rightPanePort(rpcOf({ "view.journal": ok({ rows, nextBefore: null, corruptRows: 0 }) }));
    await render(<EventsTab store={store()} port={port} />);
    const mark = (seq: number) => host.querySelector(`[data-seq="${seq}"] [data-part="owner-level"]`)?.textContent ?? null;
    expect([mark(1), mark(2), mark(3)]).toEqual([
      "Подтверждение не гарантировано: программа, работающая от вашего имени на этом компьютере, может обойти его — перехватить фразу или подменить ключ в базе.",
      "Подтверждение владельца защищено границей среды",
      null,
    ]);
  });

  const journal = (rows: unknown[], nextBefore: number | null = null, corruptRows = 0) => rightPanePort(rpcOf({ "view.journal": ok({ rows, nextBefore, corruptRows }) }));

  it("строки от новых к старым; неизвестное действие — «Событие» с машинным именем", async () => {
    await render(<EventsTab store={store()} port={journal([row(1), row(2, { action: "something.new" })])} />);
    const items = Array.from(host.querySelectorAll('[data-part="events"] > li'));
    expect(items.map((li) => li.getAttribute("data-seq"))).toEqual(["2", "1"]);
    expect(items[0]!.textContent).toContain("Событие");
    expect(items[0]!.textContent).toContain("something.new");
  });

  it("порченые строки — числом, более ранние записи — отмечены", async () => {
    await render(<EventsTab store={store()} port={journal([row(2, { corrupt: true, actor: null })], 2, 4)} />);
    expect(host.querySelector('[data-part="corrupt"]')!.textContent).toBe("Не разобрано записей: 5");
    expect(host.querySelector('[data-part="more"]')!.textContent).toBe("Показаны последние записи журнала, более ранние не показаны.");
    expect(host.textContent).toContain("Автор не разобран");
  });

  it("пусто — названо", async () => {
    await render(<EventsTab store={store()} port={journal([])} />);
    expect(states()).toEqual(["Событий за выбранный период нет"]);
  });

  it("все записи порченые — число видно и при пустом списке", async () => {
    await render(<EventsTab store={store()} port={journal([], null, 3)} />);
    expect(host.querySelector('[data-part="corrupt"]')!.textContent).toBe("Не разобрано записей: 3");
  });

  it("проект не выбран — названо, чтения нет", async () => {
    const call = vi.fn(async () => ok({}));
    await render(<EventsTab store={store(null)} port={rightPanePort({ call })} />);
    expect(states()).toEqual(["Выберите проект слева."]);
    expect(call).not.toHaveBeenCalled();
  });
});

describe("вкладка «Ждут вас»: вопрос конвейера", () => {
  const item = {
    id: "pipeline:k1:t9", dedupeKey: "pipeline:k1:t9:5", rev: 3, kind: "pipeline", text: "Todo: №2 Архитектура", options: [], recommendedOptionId: null,
    blockedTaskIds: ["t9"], dangerous: false, source: "pipeline", reconcile: null,
    pipeline: { runId: "k1", cardId: "t9", reason: "thread_failed", params: {}, since: 5, actions: ["repeat", "open_thread", "stop"] },
  };

  it("причина словами, источник и куда идти отвечать; кнопок решения сверки нет", async () => {
    await render(<AttentionTab port={rightPanePort(rpcOf({ "view.attention": queue(item) }))} store={store()} />);
    const shownItem = host.querySelector('[data-item="pipeline:k1:t9"]')!;
    expect(shownItem.querySelector('[data-part="question"]')!.textContent).toBe("Todo: №2 Архитектура. Тред завершился с ошибкой");
    expect(Array.from(shownItem.querySelectorAll('[data-part="badge"], [data-part="readonly"]')).map((node) => node.textContent))
      .toEqual(["Заявка", "Ответить можно в окне заявки."]);
    expect(shownItem.textContent).toContain("конвейер");
    expect(Array.from(shownItem.querySelectorAll("button, input"))).toEqual([]);
  });
});

