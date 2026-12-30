// @vitest-environment jsdom
// T1553 (D1184, D1193): тред исполнителя из панели задачи и события словами. Порт правой панели настоящий, поверх подставного
// RPC; сторона BB (открыть тред, «ждёт ответа») — подставной хук.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import setup from "../../app.tsx";
import { AttentionTab } from "../../src/ui/right-pane/attention-tab.tsx";
import { EventsTab } from "../../src/ui/right-pane/events-tab.tsx";
import { TaskTab } from "../../src/ui/right-pane/task-tab.tsx";
import { rightPanePort } from "../../src/ui/rpc/right-pane.ts";
import type { PanelRpc } from "../../src/ui/rpc/panel-rpc.ts";
import { appStore } from "../../src/ui/shell/app-store.ts";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Что отвечает подставной BB панели: RPC, переходы и треды боковой панели. */
const bb = vi.hoisted(() => ({
  opened: [] as [string, unknown][],
  threads: [] as { id: string; hasPendingInteraction: boolean }[],
  rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null,
}));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => bb.rpc,
  useBbNavigate: () => ({ toThread: (id: string, options: unknown) => void bb.opened.push([id, options]) }),
  experimental_useSidebarThreads: () => ({ status: "ready", threads: bb.threads }),
}));

const ok = (value: unknown) => ({ ok: true, value });
const shown = { total: 0, truncated: false };
const at = Date.parse("2026-12-24T10:00:00Z");
const row = (no: number, action: string, over: object = {}) => ({
  no, id: `e${no}`, action, result: "ok", reason: null, actor: { kind: "system", id: "imperium" }, commandId: null,
  originNodeId: "n1", sourceTs: at, receivedTs: at, confidence: "observed", taskIds: ["t1"], attemptId: null, corrupt: false, ...over,
});
const journal = (...rows: unknown[]) => ok({ rows, nextBefore: null, corruptRows: 0 });
const attempt = (no: number, threadId: string | null) => ({
  attemptId: `a${no}`, attemptNo: no, executionState: "running", nodeId: "n1", hostId: "h1",
  threadRef: threadId === null ? null : { nodeId: null, threadId }, current: true,
});
const details = (attempts: unknown[]) => ok({
  task: { id: "t1", title: "Задача", rev: 1, phase: "work", availability: "active", blockReason: null, projectId: "p1", campaignId: "k1" },
  assignment: null, attempts, criteria: [], requirements: [], reports: [], checks: [], acceptance: [],
  events: { rows: [], nextBefore: null, corruptRows: 0 },
  totals: { attempts: shown, criteria: { ...shown, mandatory: 0 }, reports: shown, checks: shown },
  currentAttempt: null, currentCheck: null, criteriaState: null,
});
const EMPTY_QUEUE = ok({ items: [], total: 0, truncated: false });
const OWN_NODE = ok({ node: { nodeId: "n1" } });
const rpcOf = (replies: Record<string, unknown>): PanelRpc => ({
  call: async (method) => {
    if (replies[method] === undefined) throw new Error("unknown method");
    return replies[method];
  },
});

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  bb.opened.length = 0;
  bb.threads = [];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = async (node: ReactElement) => {
  await act(async () => root.render(node));
  await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 0)));
};
const store = (): UiStore => {
  const created = createUiStore();
  created.selectProject("p1");
  created.selectTask("t1");
  return created;
};
const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
const named = (label: string) => Array.from(host.querySelectorAll("button")).filter((b) => b.textContent === label);
const press = async (button: HTMLButtonElement) => act(async () => button.click());

const OPEN = "Открыть тред исполнителя";
const WAITS = "Исполнитель ждёт вашего ответа в треде";
const thread = (waiting: readonly string[], opened: string[]) =>
  (threadId: string) => ({ waits: waiting.includes(threadId), open: () => void opened.push(threadId) });

describe("тред исполнителя в панели задачи", () => {
  const port = (...attempts: unknown[]) =>
    rightPanePort(rpcOf({ "view.task": details(attempts), "view.attention": EMPTY_QUEUE, "view.diagnostics": OWN_NODE }));

  it("кнопка открывает тред своей попытки; прежние попытки — свои треды", async () => {
    const opened: string[] = [];
    await render(<TaskTab store={store()} port={port(attempt(1, "thr-old"), attempt(2, "thr-now"))} useThread={thread([], opened)} />);
    expect(named(OPEN)).toHaveLength(2);
    await press(named(OPEN)[0]!);
    await press(named(OPEN)[1]!);
    expect(opened).toEqual(["thr-now", "thr-old"]);
    expect(text()).not.toContain(WAITS);
  });

  it("исполнитель ждёт ответа — это сказано у его попытки", async () => {
    await render(<TaskTab store={store()} port={port(attempt(1, "thr-now"))} useThread={thread(["thr-now"], [])} />);
    expect(host.querySelector('[data-part="current-attempt"]')!.textContent).toContain(WAITS);
  });

  it.each([
    ["треда ещё нет", null, thread([], [])],
    ["BB не дал способа открыть тред", "thr-now", undefined],
  ])("%s — кнопки нет", async (_name, threadId, useThread) => {
    await render(<TaskTab store={store()} port={port(attempt(1, threadId))} useThread={useThread} />);
    expect(named(OPEN)).toEqual([]);
  });

  it("тред другого узла — ни кнопки, ни «ждёт ответа»; узел и тред названы в сведениях", async () => {
    const foreign = { ...attempt(1, "thr-there"), threadRef: { nodeId: "n2", threadId: "thr-there" } };
    await render(<TaskTab store={store()} port={port(foreign)} useThread={thread(["thr-there"], [])} />);
    expect(named(OPEN)).toEqual([]);
    expect(text()).not.toContain(WAITS);
    expect(text()).toContain("n2 / thr-there");
  });

  it("свой узел не прочитан — кнопки нет: чей тред, неизвестно", async () => {
    const unread = rightPanePort(rpcOf({ "view.task": details([attempt(1, "thr-now")]), "view.attention": EMPTY_QUEUE }));
    await render(<TaskTab store={store()} port={unread} useThread={thread([], [])} />);
    expect(text()).toContain("n1 / thr-now");
    expect(named(OPEN)).toEqual([]);
  });
});

describe("«События» словами", () => {
  it.each([
    ["campaign.create", "Создана кампания"], ["criteria.modify", "Изменены критерии"], ["check.run", "Запущена проверка"],
    ["attempt.start", "Запрошен запуск исполнителя"], ["effects.release", "Снято удержание эффектов"],
    ["dispatch.spawning", "Создаётся тред исполнителя"], ["dispatch.bound", "Тред привязан к попытке"],
    ["dispatch.model_verified", "Модель исполнителя подтверждена"], ["dispatch.model_mismatch", "Исполнитель работает не на назначенной модели"],
    ["result.report", "Исполнитель прислал отчёт"], ["review.verify", "Проверка подтверждена"], ["task.accept", "Задача принята"],
    ["request_stop", "Запрошена остановка"], ["context.request", "Исполнитель просит недостающее"],
  ])("%s — «%s», машинное имя под словами", async (action, words) => {
    await render(<EventsTab store={store()} port={rightPanePort(rpcOf({ "view.journal": journal(row(1, action)) }))} />);
    expect(host.querySelector('[data-part="events"] [data-part="action"]')!.textContent).toBe(words);
    expect(host.querySelector('[data-part="machine-name"]')!.textContent).toBe(action);
  });

  it("незнакомое действие — по-прежнему «Событие» с машинным именем", async () => {
    await render(<EventsTab store={store()} port={rightPanePort(rpcOf({ "view.journal": journal(row(1, "something.new")) }))} />);
    expect(host.querySelector('[data-part="events"] [data-part="action"]')!.textContent).toBe("Событие");
    expect(host.querySelector('[data-part="machine-name"]')!.textContent).toBe("something.new");
  });
});

describe("в продукте", () => {
  const mounted = async (threads: typeof bb.threads) => {
    bb.rpc = rpcOf({ "view.task": details([attempt(1, "thr-now")]), "view.attention": EMPTY_QUEUE, "view.diagnostics": OWN_NODE });
    bb.threads = threads;
    const tabs: { id?: string; component: () => ReactElement }[] = [];
    (setup as unknown as { setup: (a: unknown) => void }).setup({ slots: { navPanel: () => undefined, experimental_tab: (tab: (typeof tabs)[number]) => void tabs.push(tab) } });
    act(() => {
      appStore.selectProject("p1");
      appStore.selectTask("t1");
    });
    const Tab = tabs[0]!.component;
    await render(<Tab />);
  };
  afterEach(() => act(() => {
    appStore.selectTask(null);
    appStore.selectProject(null);
  }));

  it("вкладка «Задача» BB открывает тред рядом и берёт «ждёт ответа» из списка тредов", async () => {
    await mounted([{ id: "thr-now", hasPendingInteraction: true }]);
    expect(text()).toContain(WAITS);
    await press(named(OPEN)[0]!);
    expect(bb.opened).toEqual([["thr-now", { split: true }]]);
  });

  it.each([
    ["ждёт чужой тред", [{ id: "thr-other", hasPendingInteraction: true }, { id: "thr-now", hasPendingInteraction: false }]],
    ["свой тред есть в списке и не ждёт", [{ id: "thr-now", hasPendingInteraction: false }]],
  ])("%s — «ждёт ответа» не сказано", async (_name, threads) => {
    await mounted(threads);
    expect(named(OPEN)).toHaveLength(1);
    expect(text()).not.toContain(WAITS);
  });
});

describe("«Требуют решения» без запросов исполнителя (D1193)", () => {
  it("журнал не читается: раздела нет, пока у исполнителя нет способа просить", async () => {
    const called: string[] = [];
    const asked = journal(row(1, "context.request"));
    const port = rightPanePort({
      call: async (method) => {
        called.push(method);
        return method === "view.journal" ? asked : EMPTY_QUEUE;
      },
    });
    await render(<AttentionTab store={store()} port={port} />);
    expect(called).toEqual(["view.attention"]);
    expect(text()).not.toContain("Исполнитель просил недостающее");
    expect(text()).toContain("Нет решений, ожидающих вас");
  });
});
