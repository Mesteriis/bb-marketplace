// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { Board } from "../../src/ui/pipeline/board.tsx";
import { List } from "../../src/ui/pipeline/list.tsx";
import { CurrentPlace } from "../../src/ui/pipeline/place.ts";
import { AnswerScope } from "../../src/ui/pipeline/answer-state.ts";
import type { PipelinePort, Snapshot } from "../../src/ui/pipeline/port.ts";
import { click, mount, unmountAll } from "./owner-rpc-kit.tsx";

afterEach(unmountAll);

it.each([true, false])("после предела живой приёмки повтор доступен только при наличии стадии исправления (%s)", async available => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const send = vi.fn().mockResolvedValue(true);
  const data = { cards: [], stages: [{ key: "build", kind: "fanout", title: "Сделать", state: "current" }],
    run: { runId: "live", rev: 9, state: "waiting_owner", now: { kind: "working" }, waiting: {
      reason: "returns_exceeded", params: { cause: "live", ...(available ? { retryStage: "build" } : {}) }, actions: ["repeat", "stop"],
    } },
  } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>(".ip-wait button"));
  expect(buttons.map(button => button.textContent)).toEqual(available ? ["Повторить", "Остановить"] : ["Остановить"]);
  if (available) {
    await click(buttons[0]);
    expect(send).toHaveBeenCalledExactlyOnceWith({ name: "pipeline.run.repeat", scope: { campaign: "live" }, expectedRev: 9, payload: { stage_key: "build" } });
  }
});

it("при потерянной привязке показывает только остановку и не ищет файл вопросов", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const send = vi.fn().mockResolvedValue(true);
  const data = { cards: [], stages: [], run: { runId: "intro", pipelineId: "existing-project", rev: 9, state: "waiting_owner",
    now: { kind: "working" }, waiting: { reason: "introduction_binding_lost", params: {}, actions: ["stop"] },
  } } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  const pane = document.querySelector(".ip-wait")!;
  expect(pane.textContent).toContain("Привязка проекта изменилась. Остановите знакомство и начните его заново");
  expect(pane.textContent).not.toContain("Не удалось показать файл вопросов");
  expect(Array.from(pane.querySelectorAll("button:enabled"), button => button.textContent)).toEqual(["Остановить"]);
  await click(pane.querySelector("button"));
  await click(Array.from(document.querySelectorAll<HTMLButtonElement>("[role=dialog] button, dialog button")).find(button => button.textContent === "Остановить"));
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: "pipeline.run.stop", scope: { campaign: "intro" }, expectedRev: 9, payload: {} });
});

it("помечает несверенный итог и удерживает обе кнопки приёмки", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = { cards: [], stages: [], run: { runId: "r", rev: 9, state: "waiting_owner", now: { kind: "working" },
    waiting: { reason: "result_ready", params: { resultVerification: "pending" }, actions: ["accept_merge", "accept_keep"] },
  } } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} />);
  const pane = document.querySelector(".ip-wait")!;
  expect(pane.textContent).toContain("Итог не сверен. Дождитесь сверки с репозиторием.");
  expect(Array.from(pane.querySelectorAll("button:disabled"), button => button.textContent))
    .toEqual(["Принять и влить", "Принять, ветку оставить"]);
});

it("показывает разницу прямо при выборе приёмки, без отдельного вопроса", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const send = vi.fn();
  const data = { cards: [], stages: [], run: { runId: "r", rev: 9, state: "waiting_owner", now: { kind: "working" },
    waiting: { reason: "result_ready", params: {}, actions: ["accept_merge", "accept_keep"] },
    schemeProposal: { ids: ["block:api"], reasons: { "block:api": "Отделяем маршрутизацию" }, conflicts: [], diff: {
      blocks: { added: [], removed: [], changed: [{
        before: { key: "api", title: "Приём", purpose: "", parts: [] },
        after: { key: "api", title: "Веб-вход", purpose: "", parts: [] },
      }] }, rules: { added: [], removed: [], changed: [] },
    } },
  } } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  const pane = document.querySelector(".ip-wait")!;
  const summary = Array.from(pane.querySelectorAll("summary")).find(item => item.textContent === "Изменения архитектурной схемы");
  expect(summary).toBeDefined();
  await click(summary);
  expect(summary?.parentElement?.hasAttribute("open")).toBe(true);
  expect(Array.from(pane.querySelectorAll("li dt"), node => node.textContent)).toEqual(["Было", "Стало", "Причина"]);
  expect(Array.from(pane.querySelectorAll("li dd"), node => node.textContent)).toEqual(["Приём", "Веб-вход", "Отделяем маршрутизацию"]);
  expect(Array.from(pane.querySelectorAll("button:enabled"), button => button.textContent))
    .toEqual(["Принять и влить", "Принять, ветку оставить"]);
  expect(document.querySelector("dialog")).toBeNull();
  expect(send).not.toHaveBeenCalled();
});

it("на завершённой заявке называет блок, из-за которого принятая схема сохранилась", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = { cards: [], stages: [], run: { runId: "r", rev: 9, state: "done", result: "merged", now: { kind: "working" },
    waiting: null, schemeProposal: { ids: [], conflicts: [{ place: "block:api", title: "Веб-вход" }], diff: {
      blocks: { added: [], removed: [], changed: [] }, rules: { added: [], removed: [], changed: [] },
    } },
  } } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} />);
  const summary = Array.from(document.querySelectorAll("summary")).find(item => item.textContent === "Изменения архитектурной схемы");
  expect(summary).toBeDefined();
  await click(summary);
  expect(summary?.parentElement?.querySelector('[role="status"]')?.textContent)
    .toBe("Схема оставлена без изменений из-за конфликта · Веб-вход");
  expect(document.querySelector(".ip-wait")).toBeNull();
});

it.each([
  ["project_unbound", "Проект не привязан. Привяжите проект снова или нажмите «Остановить»."],
  ["host_unavailable", "Машина недоступна. Включите машину или нажмите «Остановить»."],
  ["commit_missing", "В репозитории нет коммита итога 12345678. Верните прежний репозиторий или ветку заявки либо нажмите «Остановить»."],
] as const)("объясняет причину несверенного итога %s и оставляет «Стоп»", (issue, message) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = { cards: [], stages: [], run: { runId: "r", rev: 9, state: "waiting_owner", now: { kind: "working" },
    resultHead: "1234567890abcdef1234567890abcdef12345678",
    waiting: { reason: "result_ready", params: { resultVerification: "pending", resultVerificationIssue: issue }, actions: ["accept_merge", "accept_keep", "stop"] },
  } } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} />);
  const pane = document.querySelector(".ip-wait")!;
  expect(pane.textContent).toContain(message);
  expect(Array.from(pane.querySelectorAll("button:enabled"), button => button.textContent)).toEqual(["Остановить"]);
});

it("отдельное действие показывает итог как есть и предупреждение видно на приёмке", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const warning = "Общая проверка не пройдена: npm test, код 7";
  const send = vi.fn();
  const run = { runId: "r", rev: 9, state: "waiting_owner", now: { kind: "working" }, waiting: null };
  const data = {
    run, stages: [], cards: [{
      cardId: "summary", no: 3, kind: "summary", title: "Итог", state: "waiting_owner", rev: 7,
      after: [], blocks: [], steps: [], returns: { used: 0, limit: 0 },
      waiting: { cardId: "summary", reason: "returns_exceeded", params: { wholeCheckWarning: warning }, actions: ["repeat", "show_as_is", "stop"] },
    }],
  } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  expect(send).not.toHaveBeenCalled();
  await click(Array.from(document.querySelectorAll("button")).find((item) => item.textContent === "Показать итог как есть"));
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 7,
    payload: { card_id: "summary", show_as_is: true } });
  await unmountAll();
  const ready = { ...data, cards: [], run: { ...run, waiting: { reason: "result_ready", params: { wholeCheckWarning: warning }, actions: ["accept_merge"] } } } as unknown as Snapshot;
  mount(<Board data={ready} busy={false} send={send} back={vi.fn()} />);
  expect(document.querySelector(".ip-wait")?.textContent).toContain(warning);
});

it.each([
  ["Разрешить эти файлы в этой заявке", "allow"],
  ["Вернуть автору", "return"],
] as const)("отправляет решение о защищённых файлах: %s", async (label, choice) => {
  const send = vi.fn();
  const data = {
    run: { runId: "r", rev: 9, state: "waiting_owner", now: { kind: "working" }, waiting: null },
    stages: [], cards: [{
      cardId: "work", no: 3, kind: "work", title: "Работа", state: "waiting_owner", rev: 7,
      after: [], blocks: [], steps: [], returns: { used: 0, limit: 3 },
      waiting: { cardId: "work", reason: "protected_paths", params: { files: '"private/one.txt"' },
        actions: ["allow_protected", "return_protected", "stop"] },
    }],
  } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  expect(document.body.textContent).toContain('"private/one.txt"');
  expect(send).not.toHaveBeenCalled();
  await click(Array.from(document.querySelectorAll("button")).find((item) => item.textContent === label));
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 7,
    payload: { card_id: "work", protected_action: choice } });
});

it("показывает вопросы разметкой и отправляет ответ на опрос", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const send = vi.fn();
  const data = {
    run: { runId: "idea", rev: 7, state: "waiting_owner", now: { kind: "waiting_owner" }, branch: "imperium/idea",
      waiting: { reason: "stage_ready", params: { questionsPath: "docs/questions.md", questions: "# Опрос\n\n1. Кто пользователь?\n2. Что важно?" }, actions: ["resume", "stop"] },
    },
    cards: [], stages: [],
  } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  const card = document.querySelector(".ip-wait")!;
  expect(card.textContent).toContain("Ответьте на вопросы");
  expect(card.querySelector("h3")?.textContent).toBe("Опрос");
  expect(Array.from(card.querySelectorAll("ol li"), (item) => item.textContent)).toEqual(["Кто пользователь?", "Что важно?"]);
  expect(card.textContent).not.toContain("docs/questions.md");
  expect(card.textContent).not.toContain("imperium/idea");
  const field = card.querySelector("textarea")!;
  expect(field.labels?.[0]?.textContent).toContain("Ответ на опрос");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "  Нужен офлайн  ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(Array.from(card.querySelectorAll("button")).find((item) => item.textContent === "Отправить ответ"));
  expect(send).toHaveBeenCalledExactlyOnceWith({ name: "pipeline.run.resume", scope: { campaign: "idea" }, expectedRev: 7, payload: { note: "Нужен офлайн" } });
});

it("карточка выбора называет рекомендацию и обозначает все восемь стадий", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = {
    run: { runId: "idea", state: "waiting_owner", now: { kind: "waiting_owner" }, branch: "imperium/idea",
      waiting: { reason: "result_ready", params: {}, actions: ["choose"] }, projectChoice: { brief: "Кандидат: Библиотека B", objections: [] } },
    cards: [], stages: ["Опрос", "План", "Поиск", "Сравнение", "Проба", "Сводка", "Спор", "Выбор"].map((title, i) => ({ key: String(i), title, state: "ahead" })),
  } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} />);
  const card = document.querySelector(".ip-wait")!;
  expect(card.textContent).toContain("Выберите, что делать с идеей");
  expect(card.textContent).toContain("Рекомендация Штаба: Библиотека B");
  expect(card.textContent).not.toContain("imperium/idea");
  expect(document.querySelector(".ip-stages")?.getAttribute("aria-label")).toBe("Стадии: 8");
  expect(Array.from(document.querySelectorAll(".ip-stages b"), (item) => item.textContent)).toEqual(["Опрос", "План", "Поиск", "Сравнение", "Проба", "Сводка", "Спор", "Выбор"]);
});

function action(host: HTMLElement, label: string) {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>(".ip-wait button")).find(b => b.textContent === label);
  expect(button, label).toBeDefined();
  return act(async () => button!.click());
}

it("после исчерпания возвратов причина видна раньше отчёта автора", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = {
    run: { runId: "r", rev: 1, title: "Заявка", state: "running" }, stages: [],
    cards: [{ cardId: "c", no: 1, title: "Требования API", state: "waiting_owner", holder: null, rev: 2,
      after: [], blocks: [], steps: [], returns: { used: 2, limit: 2 }, waiting: {
        cardId: "c", reason: "returns_exceeded", actions: ["repeat"], params: {
          cause: "plan", detail: "В разделе «Существенный выбор» нет ссылки на R9",
          authorReport: "Подготовил описание всех вариантов",
        },
      } }],
  } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()}/>);
  const question = document.querySelector(".ip-question");
  expect(question?.textContent).toMatch(/Исчерпан лимит возвратов.*Существенный выбор.*Отчёт автора.*Подготовил описание всех вариантов/s);
});

it("в вопросе после последнего захода открывается тред специалиста без текущего держателя", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const open = vi.fn();
  const useThread = (id: string) => ({ waits: false, open: () => open(id) });
  const data = {
    run: { runId: "r", rev: 1, title: "Заявка", state: "running", now: { kind: "working" } }, stages: [],
    cards: [{ cardId: "c", no: 1, title: "Подсчёт", state: "waiting_owner", holder: null, rev: 2,
      after: [], blocks: [], steps: [], returns: { used: 1, limit: 1 }, waiting: {
        cardId: "c", reason: "returns_exceeded", actions: ["repeat"], params: {
          specialist: "Официо Ассасинорум · 1 из 1", specialist_thread: "thr_assassin", tried: "Отказ проверяющего", note: "Отказ снова воспроизвёлся",
          specialist_failure: "Команды проверки не прошли", specialist_fix: "Начал с нуля", specialist_regression: "Проверил пустой список",
        },
      } }],
  } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} useThread={useThread}/>);
  expect(document.querySelector(".ip-question")?.textContent).toContain("Отказ снова воспроизвёлся");
  expect(document.querySelector(".ip-question")?.textContent).toContain("Последний отказ: Команды проверки не прошли");
  expect(document.querySelector(".ip-question")?.textContent).toContain("Что сделал специалист: Начал с нуля");
  await action(document.body, "Открыть тред специалиста");
  expect(open.mock.calls).toEqual([["thr_assassin"]]);
});

it("показывает остаток закрытой карточки и открывает её тред по сохранённому идентификатору", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const useThread = (threadId: string) => ({ waits: false, open: () => open(threadId) });
  const data = {
    run: { runId: "r", rev: 1, title: "Заявка", state: "stopped", now: { kind: "stopped" },
      leftovers: [{ cardId: "c1", no: 1, path: "/копии/первая", files: 2 }],
    },
    stages: [],
    cards: [{ cardId: "c1", no: 1, title: "Карточка", state: "cancelled", holder: null,
      threadHistory: ["archive-1"], after: [], blocks: [], steps: [], returns: { used: 0, limit: 2 } }],
  } as unknown as Snapshot;
  const click = async (label: string) => {
    const button = Array.from(host.querySelectorAll("button")).find((item) => item.textContent === label);
    expect(button, label).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    await act(async () => root.render(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} useThread={useThread} />));
    expect(host.textContent).toContain("Незакоммиченные файлы");
    expect(host.textContent).toContain("/копии/первая");
    expect(host.textContent).toContain("2 файла");
    await click("Карточка №1");
    await click("Открыть тред");
    expect(open.mock.calls).toEqual([["archive-1"]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["running", "paused", "waiting_owner"])("answers only the waiting card in %s", async (state) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn().mockResolvedValue(true);
  const view = (rev: number, cardRev = 7) => ({
    run: { runId: "r", rev, state, title: "Todo", now: { kind: "working" }, waitingCards: 2,
      waiting: state === "waiting_owner" ? { reason: "cards_waiting", actions: [] } : null },
    stages: [],
    cards: ["command_unavailable", "check_cancelled"].map((reason, i) => ({
      cardId: "c" + i, no: i + 1, title: "Работа " + i, state: "waiting_owner", rev: cardRev,
      after: [], blocks: [], steps: [], returns: { used: 0, limit: 2 },
      waiting: { cardId: "c" + i, reason, params: i ? {} : { command: "go test" }, actions: ["repeat", "stop"] },
    })),
  }) as unknown as Snapshot;
  const render = (rev: number, cardRev?: number) => act(async () => {
    root.render(<Board data={view(rev, cardRev)} busy={false} send={send} back={vi.fn()} />);
  });
  try {
    await act(async () => root.render(<List rows={[view(1).run]} pipes={[]} open={vi.fn()} port={{run:vi.fn()}} send={send}
      busy={false} create={vi.fn()} catalogFailed={false} />));
    expect(host.textContent).toContain("Ждут вас · 2");
    await render(10);
    expect(host.querySelectorAll(".ip-wait")).toHaveLength(2);
    expect(host.textContent).toContain("Не удалось запустить команду");
    expect(host.textContent).toContain("go test");
    expect(host.textContent).toContain("Проверка отменена");
    const submit = () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!;
    const reply = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".ip-question button")).find(b => b.textContent === "Ответить")!;
    expect(reply().disabled).toBe(true);
    const field = host.querySelector(".ip-question textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "  Исправить  ");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await render(11);

    await act(async () => reply().click());
    expect(send.mock.calls).toEqual([[{name:"pipeline.run.repeat",scope:{campaign:"r"},expectedRev:7,payload:{card_id:"c0",note:"Исправить"}}]]);
    await action(host, "Повторить проверку");
    expect(host.querySelector("dialog textarea")).toBeNull();
    expect(submit().textContent).toBe("Повторить проверку");
    await act(async () => submit().click());
    expect(send).toHaveBeenLastCalledWith({
      name:"pipeline.run.repeat",scope:{campaign:"r"},expectedRev:7,payload:{card_id:"c0"},
    });
    await action(host, "Повторить проверку");
    await render(12, 8);
    expect(submit().disabled).toBe(true);
    await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button")!.click());
    for (const [reason, label, explanation] of [
      ["silent", "Продолжить ждать", "Текущая попытка сохранится"],
      ["thread_failed", "Запустить заново", "Та же работа вернётся в очередь на запуск"],
    ] as const) {
      const next = view(13, 9);
      next.cards[0]!.waiting!.reason = reason;
      if (reason === "thread_failed") next.cards[0]!.waiting!.params = { launch_issue: "unreadable" };
      await act(async () => root.render(<Board data={next} busy={false} send={send} back={vi.fn()} />));
      if (reason === "thread_failed") expect(host.textContent).toContain("BB не отдаёт список тредов. Империум продолжит проверять запуск.");
      await action(host, label);
      expect(host.querySelector("dialog textarea")).toBeNull();
      expect(host.querySelector("dialog p")?.textContent).toContain(explanation);
      expect(submit().textContent).toBe(label);
      send.mockClear();
      await act(async () => submit().click());
      expect(send.mock.calls).toEqual([[{
        name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 9, payload: { card_id: "c0" },
      }]]);
    }
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each(["reason","since","rev","run"])("guards the target of repeat when changing %s", async (change) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn().mockResolvedValue(true);
  const render = (updated: boolean) => act(async () => {
    const data = {
      run: { runId:"r", state:"running", rev:22, stageKey:"a",
        waiting: change === "run" ? {reason:"plan_rejected",cardId:"c",actions:["repeat"]} : null },
      stages: [{key:"a",title:"План",state:"current"}],
      cards: [{cardId:"c",rev:updated && change === "rev" ? 6 : 5,no:1,title:"План",after:[],blocks:[],steps:[],
        state:change === "run" ? "work" : "waiting_owner",
        waiting:change === "run" ? null : { reason: updated && change === "reason" ? "silent" : "check_cancelled",
          since: updated && change === "since" ? 200 : 100, actions:["repeat"],cardId:"c" }}],
    } as unknown as Snapshot;
    root.render(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  });
  const submit = () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!;
  try {
    await render(false);
    const reply = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".ip-question button")).find(b => b.textContent === "Ответить")!;
    if (change === "run") await action(host, "Повторить стадию");
    if (change === "run") {
      await act(async () => submit().click());
      expect(send).toHaveBeenCalledWith({name:"pipeline.run.repeat",scope:{campaign:"r"},expectedRev:22,payload:{stage_key:"a"}});
      return;
    }
    const field = host.querySelector<HTMLTextAreaElement>(".ip-question textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value")!.set!.call(field,"Перепроверить");
      field.dispatchEvent(new Event("input",{bubbles:true}));
    });
    await render(true);
    await act(async () => reply().click());
    expect(send).not.toHaveBeenCalled();
    const alert = host.querySelector(".ip-question [role=alert]");
    if (change === "rev") {
      expect(field.value).toBe("Перепроверить");
      expect(alert?.textContent).toContain("Карточка изменилась");
      await act(async () => alert?.querySelector("button")?.click());
      expect(send).not.toHaveBeenCalled();
      expect(reply().disabled).toBe(false);
      await act(async () => reply().click());
      expect(send).toHaveBeenCalledExactlyOnceWith({
        name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 6, payload: { card_id: "c", note: "Перепроверить" },
      });
    } else {
      expect(host.querySelector<HTMLTextAreaElement>(".ip-question form textarea")?.value).toBe("");
      expect(host.querySelector<HTMLTextAreaElement>(".ip-question textarea[readonly]")?.value).toBe("Перепроверить");
      expect(host.querySelector(".ip-question-draft")?.textContent).toContain("Вопрос изменился. Ваш ответ не отправлен.");
      expect(reply().disabled).toBe(true);
      await editNative(host.querySelector<HTMLTextAreaElement>(".ip-question form textarea")!, "Ответ на новый вопрос");
      await act(async () => reply().click());
      expect(send).toHaveBeenCalledExactlyOnceWith({
        name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 5, payload: { card_id: "c", note: "Ответ на новый вопрос" },
      });
    }
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it.each(["copied", "blocked"])("retains a draft after the card leaves the waiting lane, clipboard %s", async (mode) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn();
  const port = {} as PipelinePort;
  const writeText = vi.fn(async () => { if (mode === "blocked") throw new Error("blocked"); });
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  const render = (waiting: boolean) => act(async () => {
    const data = {
      run: { runId: "r", state: "running", rev: 5 }, stages: [],
      cards: [{ cardId: "c", rev: 8, no: 3, title: "Тесты", after: [], blocks: [], steps: [], returns: { used: 0, limit: 2 },
        state: waiting ? "waiting_owner" : "work",
        waiting: waiting ? { reason: "silent", since: 20, actions: ["repeat"], cardId: "c" } : null }],
    } as unknown as Snapshot;
    root.render(<AnswerScope.Provider value={{ port, busy: false, send }}>
      <Board data={data} busy={false} send={send} back={vi.fn()} />
    </AnswerScope.Provider>);
  });
  const note = " Ещё раз\nпроверить ";
  try {
    await render(true);
    await click(host.querySelector<HTMLButtonElement>('article[data-pipe-card="c"] > button') ?? undefined);
    const field = host.querySelector<HTMLTextAreaElement>("dialog textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, note);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await render(false);
    expect(host.querySelector("dialog")?.textContent).toContain("Карточка больше не ждёт ответа");
    expect(host.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toBe(note);
    const button = (text: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("dialog button")).find(b => b.textContent === text);
    expect(button("Ответить")).toBeUndefined();
    await act(async () => button("Скопировать")!.click());
    expect(writeText).toHaveBeenCalledWith(note);
    expect(host.querySelector("dialog")?.textContent).toContain(mode === "copied" ? "Скопировано" : "Скопируйте текст вручную");
    expect(host.querySelector<HTMLTextAreaElement>("dialog textarea")?.value).toBe(note);
    await act(async () => button("Закрыть")!.click());
    expect(host.querySelector("dialog")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  } finally {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
    await act(async () => root.unmount());
    host.remove();
  }
});

it.each([
  ["project_not_allowed", "Запуск задач в этом проекте не разрешён"],
  ["model_unavailable", "Модель недоступна"],
  ["model_unavailable", "Модель «Модель А» для роли «Автор» недоступна.", { role: "Автор", model: "Модель А" }],
  ["machine_unavailable", "Компьютер проекта недоступен"],
  ["git_busy", "Git занят", undefined, "Git занят уже пять минут"],
  ["repo_changed_during_read", "Репозиторий изменился во время чтения", undefined, "Репозиторий продолжает меняться после пяти минут ожидания"],
  ["branch_unavailable", "Ветка недоступна"],
  ["commit_failed", "Не удалось создать коммит"],
  ["merge_failed", "Не удалось объединить ветки"],
  ["workspace_unavailable", "Рабочая копия недоступна"],
  ["project_not_bound", "У проекта нет действующей привязки"],
  ["profile_unavailable", "Нет агента"],
  ["git_disk_full", "Недостаточно места для записи Git"],
  ["git_write_failed", "Git не смог записать данные"],
  ["survey_unavailable", "Не удалось показать файл вопросов"],
  ["unrecognized_failure", "Причина неизвестна"],
  ["constructor", "Причина неизвестна"],
])("explains step_refused (%s) and retries the subject card without a new round", async (code, message, modelDetails?: { role: string; model: string }, title = "Шаг трижды подряд не выполнился") => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn().mockResolvedValue(true);
  const data = {
    run: { runId: "r", state: "running", rev: 19 }, stages: [],
    cards: [{ cardId: "subject", rev: 8, no: 3, title: "Тесты", after: [], blocks: [], steps: [],
      state: "waiting_owner", waiting: { reason: "step_refused", since: 20,
        params: { code, task: "internal-check-id", ...modelDetails }, actions: ["repeat", "open_thread", "stop"], cardId: "subject" } }],
  } as unknown as Snapshot;
  try {
    await act(async () => root.render(<Board data={data} busy={false} send={send} back={vi.fn()} />));
    const text = host.querySelector(".ip-wait")!.textContent;
    expect(text).toContain(title);
    expect(text).toContain(message);
    expect(text).not.toContain(code);
    expect(text).not.toContain("internal-check-id");
    expect(text).not.toContain("{");
    expect(text).toContain("Ответить");
    await action(host, "Попробовать снова");
    expect(host.querySelector("dialog")?.textContent).toContain("Шаг повторится в том же круге");
    const submit = host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!;
    expect(submit.textContent).toBe("Попробовать снова");
    await act(async () => submit.click());
    expect(send.mock.calls).toEqual([[{
      name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 8, payload: { card_id: "subject" },
    }]]);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("показывает явное продолжение на другой модели и передаёт пару в команду", async () => {
  const send = vi.fn().mockResolvedValue(true);
  const data = {
    run: { runId: "r", state: "running", rev: 19 }, stages: [],
    cards: [{ cardId: "subject", rev: 8, no: 3, title: "Тесты", after: [], blocks: [], steps: [],
      state: "waiting_owner", modelOffer: { providerId: "claude-code", modelId: "claude-haiku-5-5" },
      waiting: { reason: "step_refused", since: 20, params: { code: "model_unavailable" }, actions: ["repeat"], cardId: "subject" } }],
  } as unknown as Snapshot;
  const { host } = mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  expect(host.textContent).toContain("Попробовать снова");
  await action(host, "Продолжить на claude-haiku-5-5");
  expect(host.querySelector("dialog")?.textContent).toContain("модели вне закреплённой версии заявки");
  await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!.click());
  expect(send.mock.calls).toEqual([[{
    name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 8,
    payload: { card_id: "subject", model: { provider_id: "claude-code", model_id: "claude-haiku-5-5" } },
  }]]);
});

it("показывает срок и причину простоя, повтор отправляет по карточке", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(421_000);
  const send = vi.fn().mockResolvedValue(true);
  try {
    const data = {
      run: { runId: "r", state: "running", rev: 19 }, stages: [],
      cards: [{ cardId: "subject", rev: 8, no: 3, title: "Тесты", after: [], blocks: [], steps: [], state: "waiting_owner",
        waiting: { reason: "run_stalled", since: 1_000, params: { cause: "main_not_ready" }, actions: ["repeat", "stop"], cardId: "subject" } }],
    } as unknown as Snapshot;
    const { host } = mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
    expect(host.querySelector(".ip-wait")?.textContent).toContain("Стоит 7 минут: главный тред не готов к пуску карточек");
    expect(host.querySelector(".ip-wait textarea")).toBeNull();
    await action(host, "Попробовать снова");
    await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!.click());
    expect(send.mock.calls).toEqual([[{
      name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 8, payload: { card_id: "subject" },
    }]]);
  } finally { clock.mockRestore(); }
});

it.each([
  ["limit_cards", "Для карточки конфликта не хватает места", "Повтор увеличит предел карточек"],
  ["reconcile_question", "Не все обязательные критерии подтверждены", "Приёмка повторится в том же круге"],
])("retries %s for the card without changing the run-level action", async (reason, cause, hint) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn().mockResolvedValue(true);
  const data = {
    run: { runId: "r", state: "running", rev: 19 }, stages: [],
    cards: [{ cardId: "subject", rev: 8, no: 3, title: "Тесты", after: [], blocks: [], steps: [],
      state: "waiting_owner", waiting: { reason, since: 20,
        params: { reason: "acceptance_requires_evidence", task: "internal-check-id" },
        actions: ["repeat", "stop"], cardId: "subject" } }],
  } as unknown as Snapshot;
  const draw = () => act(async () => root.render(<Board data={data} busy={false} send={send} back={vi.fn()} />));
  try {
    await draw();
    const text = host.querySelector(".ip-wait")!.textContent;
    expect(text).toContain(cause);
    expect(text).not.toContain("internal-check-id");
    if (reason === "limit_cards") expect(text).toContain(hint);
    await action(host, "Повторить");
    expect(host.querySelector("dialog")?.textContent).toContain(hint);
    expect(host.querySelector("dialog textarea")).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!.click());
    expect(send.mock.calls).toEqual([[{
      name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 8, payload: { card_id: "subject" },
    }]]);
    data.run.state = "waiting_owner";
    data.run.waiting = { reason: "limit_cards", since: 21, params: {}, actions: ["resume", "stop"], cardId: null };
    await draw();
    const runQuestion = host.querySelector(".ip-wait")!.textContent;
    expect(runQuestion).toContain("Достигнут предел карточек");
    expect(runQuestion).toContain("Продолжить");
    expect(runQuestion).not.toContain("конфликта");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it.each([
  ["Вернуть на стадию", "pipeline.run.return"],
  ["Повторить стадию", "pipeline.run.repeat"],
])("готовый итог → %s: замечание получает последняя рабочая стадия", async (label, name) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const send = vi.fn().mockResolvedValue(true);
  const data = {
    run: { runId: "r", rev: 7, stageKey: "finish", state: "waiting_owner", now: { kind: "working" },
      waiting: { reason: "result_ready", cardId: null, actions: ["return", "repeat"] } },
    stages: [
      { key: "plan", kind: "plan", title: "План", state: "done" },
      { key: "approval", kind: "owner", title: "Согласование", state: "done" },
      { key: "build", kind: "fanout", title: "Исполнение", state: "done" },
      { key: "finish", kind: "owner", title: "Приёмка", state: "current" },
    ],
    cards: [],
  } as unknown as Snapshot;
  try {
    await act(async () => root.render(<Board data={data} busy={false} send={send} back={vi.fn()} />));
    await action(host, label);
    const select = host.querySelector<HTMLSelectElement>("dialog select")!;
    expect(select.value).toBe("build");
    expect(Array.from(select.options, o => o.textContent)).toEqual(["План", "Исполнение"]);
    const field = host.querySelector("dialog textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Исправить фильтры");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLButtonElement>("dialog [data-part=actions] button:last-child")!.click());
    expect(send.mock.calls).toEqual([[{
      name, scope: { campaign: "r" }, expectedRev: 7, payload: { stage_key: "build", note: "Исправить фильтры" },
    }]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("ждущая карточка называет провайдера, чей лимит держит пуски", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const card = (no: number, heldBy: string | null) => ({
    cardId: "h" + no, no, title: "Работа " + no, state: "new", rev: 1, after: [], blocks: [], steps: [], waiting: null, heldBy,
    returns: { used: 0, limit: 2 },
  });
  const data = { run: { runId: "r", rev: 1, state: "running", title: "Todo", now: { kind: "working" } }, stages: [], cards: [card(1, "claude-code"), card(2, null)] };
  try {
    await act(async () => root.render(<Board data={data as unknown as Snapshot} busy={false} send={vi.fn()} back={vi.fn()} />));
    const shown = (id: string) => host.querySelector(`[data-pipe-card="${id}"]`)!.textContent;
    expect(shown("h1")).toContain("Лимит Claude");
    expect(host.querySelector('[data-pipe-card="h1"] .if-limit')?.getAttribute("title"))
      .toBe("Лимит провайдера claude-code: новые пуски приостановлены");
    expect(host.querySelector('[data-pipe-card="h2"] .if-limit')).toBeNull();
    expect(shown("h2")).not.toContain("Лимит провайдера");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("открывает главный тред заявки и показывает очередь BB у исполнителя на доске и в Ганте", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const render = (active: boolean, waitingForMain: Snapshot["cards"][number]["waitingForMain"] = undefined) => act(async () => {
    const data = {
      now: 100, stages: [],
      run: { runId: "r", state: "running", startedAt: 1, now: { kind: "working" },
        mainThread: active ? { nodeId: "local", threadId: "main" } : null },
      cards: [{ cardId: "c", no: 1, title: "Фильтры", state: "work", round: 1, after: [], blocks: [],
        holder: { roleTitle: "Разработчик", threadRef: waitingForMain ? null : { threadId: "worker" } },
        waitingForSlot: active && !waitingForMain, waitingForMain, steps: [{kind:"author",state:"queued",startedAt:null,endedAt:null}] }],
    } as unknown as Snapshot;
    root.render(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()}
      useThread={id => ({ waits: false, open: () => open(id) })} />);
  });
  const button = (text: string) => Array.from(host.querySelectorAll(".ip-bar button"))
    .find((b): b is HTMLButtonElement => b.textContent === text);
  try {
    await render(false);
    expect(button("Тред заявки")).toBeUndefined();
    expect(host.textContent).not.toContain("Ждёт свободного места");
    await render(true);
    expect(button("Тред заявки")).toBeDefined();
    await act(async () => button("Тред заявки")!.click());
    expect(open.mock.calls).toEqual([["main"]]);
    expect(host.querySelector(".ip-card")?.textContent).toContain("Ждёт свободного места");
    expect(host.querySelector(".ip-wait")).toBeNull();
    await act(async () => button("Гант")!.click());
    expect(host.querySelector(".ig-label")?.textContent).toContain("Ждёт свободного места");
    expect(host.querySelector(".ig-row")?.getAttribute("aria-label")).toContain("Разработчик");
    await render(true, true);
    expect(host.querySelector(".ig-label")?.textContent).toContain("Не читается главный тред заявки, повторяем");
    await act(async () => button("Доска")!.click());
    expect(host.querySelector(".ip-card small[data-slot]")?.textContent).toBe("Не читается главный тред заявки, повторяем");
    await render(false, "branch_unavailable");
    expect(host.querySelector(".ip-card small[data-slot]")?.textContent).toBe("Ветка заявки недоступна, повторяем");
    await render(false, "thread_list_unavailable");
    expect(host.querySelector(".ip-card small[data-slot]")?.textContent).toBe("Не читается список тредов заявки, повторяем");
    await render(false);
    expect(host.textContent).not.toContain("Не читается главный тред заявки, повторяем");
    expect(host.textContent).not.toContain("Ждёт свободного места");
    expect(button("Тред заявки")).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("закрытый главный тред — одна причина и только продолжение и остановка в заявке",async()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement("div");
  const root=createRoot(host);
  const send=vi.fn().mockResolvedValue(true);
  const data={run:{runId:"r",title:"Todo",rev:33,state:"paused",note:"Тред не удалось создать",
    waiting:{reason:"main_thread_closed",cardId:null,since:4,params:{},actions:["resume","stop"]}},
    stages:[],cards:[]} as unknown as Snapshot;
  try{
    await act(async()=>root.render(<Board data={data} busy={false} send={send} back={vi.fn()}/>));
    expect(host.textContent).toContain("Главный тред закрыт");
    expect(host.querySelector(".ip-bar strong + small")?.textContent).toBe("Работа продолжится от последних коммитов; незакоммиченное исполнителей не сохранилось");
    expect(host.textContent).toContain("Тред не удалось создать");
    expect(Array.from(host.querySelectorAll(".ip-actions button:not([aria-pressed])"),b=>b.textContent)).toEqual(["Продолжить","Остановить"]);
    await act(async()=>host.querySelector<HTMLButtonElement>(".ip-actions button:not([aria-pressed])")!.click());
    expect(send).toHaveBeenCalledWith({name:"pipeline.run.resume",scope:{campaign:"r"},expectedRev:33,payload:{}});
  }finally{await act(async()=>root.unmount());}
});

it("окно карточки открывает тред держателя независимо от действий вопроса",async()=>{
  Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  const host=document.createElement("div");
  document.body.append(host);
  const root=createRoot(host);
  const open=vi.fn((id:string)=>[id,host.querySelector("dialog")]);
  const render=async(threadId:string|null,actions:string[]|null)=>{
    const data={run:{runId:"r",title:"Todo",state:"running",mainThread:{threadId:"main"}},stages:[],
      cards:[{cardId:"c",no:1,state:actions?"waiting_owner":"work",title:"API",round:1,after:[],blocks:[],steps:[],
        returns:{used:0,limit:2},holder:{roleTitle:"Автор",threadRef:threadId?{threadId}:null},
        waiting:actions?{cardId:"c",reason:actions.includes("open_thread")?"permission_pending":"limit_cards",params:{},actions}:null}]
    } as unknown as Snapshot;
    await act(async()=>root.render(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()}
      useThread={id=>({waits:false,open:()=>open(id)})}/>));
  };
  const links=()=>Array.from(host.querySelectorAll<HTMLButtonElement>("dialog button")).filter(b=>b.textContent==="Открыть тред");
  try{
    await render("worker",["repeat","open_thread","stop"]);
    await act(async()=>host.querySelector<HTMLButtonElement>(".ip-card>button")!.click());
    expect(links()).toHaveLength(1);
    await act(async()=>links()[0]!.click());
    expect(open.mock.calls).toEqual([["worker"]]);
    expect(open.mock.results.at(-1)?.value).toEqual(["worker",null]);
    expect(host.querySelector("dialog")).toBeNull();
    await render("other",["repeat","stop"]);
    await act(async()=>host.querySelector<HTMLButtonElement>(".ip-card>button")!.click());
    expect(links()).toHaveLength(1);
    await act(async()=>links()[0]!.click());
    expect(open.mock.calls).toEqual([["worker"],["other"]]);
    expect(open.mock.results.at(-1)?.value).toEqual(["other",null]);
    expect(host.querySelector("dialog")).toBeNull();
    await render("other",null);
    await act(async()=>host.querySelector<HTMLButtonElement>(".ip-card>button")!.click());
    expect(links()).toHaveLength(1);
    await render(null,["repeat","open_thread","stop"]);
    expect(links()).toHaveLength(0);
  }finally{await act(async()=>root.unmount());host.remove();}
});

it("показывает полный вопрос и подписанное поле ответа сразу на доске", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const send = vi.fn().mockResolvedValue(false);
  const data = {
    run: { runId: "r", rev: 18, state: "running" }, stages: [],
    cards: [{ cardId: "c", rev: 7, no: 1, title: "Сборка", state: "waiting_owner", after: [], blocks: [], steps: [],
      waiting: { cardId: "c", reason: "silent", since: 9, actions: ["repeat"], params: { text: "Сборка завершилась.\nКакой формат нужен?" } } }],
  } as unknown as Snapshot;
  mount(<Board data={data} busy={false} send={send} back={vi.fn()} />);
  const element = document.querySelector(".ip-wait")!;
  expect(element.textContent).toContain("Вопрос и ответ");
  expect(element.textContent).toContain("Сборка завершилась.\nКакой формат нужен?");
  const field = element.querySelector("textarea")!;
  expect(field.labels?.[0]?.textContent).toBe("Ваш ответ");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "  Нужен JSON  ");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await action(document.body, "Ответить");
  expect(send).toHaveBeenCalledExactlyOnceWith({
    name: "pipeline.run.repeat", scope: { campaign: "r" }, expectedRev: 7, payload: { card_id: "c", note: "Нужен JSON" },
  });
  expect(field.value).toBe("  Нужен JSON  ");
  expect(element.querySelector('[role="alert"]')?.textContent).toContain("Не удалось отправить ответ");
});

it("отвечает на встроенный вопрос и показывает сменившийся запрос разрешения", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const permission = { id: "p", kind: "approval", subject: "Запуск команды", details: ["npm test"], decisions: ["allow_once", "deny"] };
  const question = { id: "q", kind: "user_question", questions: [{ id: "format", allowFreeText: true,
    prompt: "Какой формат нужен?", required: true, multiSelect: false, options: [{ label: "JSON", value: "json" }] }] };
  const load = vi.fn().mockResolvedValueOnce([question]).mockResolvedValue([permission]);
  const answer = vi.fn().mockResolvedValue({ ok: true, already_answered: false });
  const port = { cardInteractions: load, answerInteraction: answer } as unknown as PipelinePort;
  const send = vi.fn();
  const data = {
    run: { runId: "r", rev: 18, state: "running" }, stages: [],
    cards: [{ cardId: "c", rev: 7, no: 1, title: "Сборка", state: "waiting_owner", after: [], blocks: [], steps: [],
      waiting: { cardId: "c", reason: "permission_pending", since: 9, actions: ["repeat"] } }],
  } as unknown as Snapshot;
  await act(async () => mount(<AnswerScope.Provider value={{ port, busy: false, send }}>
    <Board data={data} busy={false} send={send} back={vi.fn()} />
  </AnswerScope.Provider>));
  const field = document.querySelector<HTMLTextAreaElement>(".ip-question textarea")!;
  expect(field.labels?.[0]?.textContent).toBe("Ваш ответ");
  await act(async () => document.querySelector<HTMLInputElement>(".ip-question input")!.click());
  await action(document.body, "Ответить");
  expect(answer).toHaveBeenNthCalledWith(1, { scope: { campaign: "r" }, expected_rev: 7, payload: {
    card_id: "c", interaction_id: "q", response: { kind: "user_answer", answers: { format: { selected: ["json"] } } },
  } });
  expect(document.querySelector(".ip-question")?.textContent).toContain("npm test");
  await action(document.body, "Отклонить");
  expect(answer).toHaveBeenNthCalledWith(2, { scope: { campaign: "r" }, expected_rev: 7, payload: {
    card_id: "c", interaction_id: "p", response: { kind: "approval", decision: "deny" },
  } });
  expect(send).not.toHaveBeenCalled();
});

const nativeQuestion = (id: string, prompt: string) => ({
  id, kind: "user_question" as const, questions: [{ id: "topic", prompt, allowFreeText: true, required: true, multiSelect: false }],
});

function nativeBoard(ask = true, rev = 8): Snapshot {
  return {
    run: { runId: "run", state: "running" }, stages: [],
    cards: [{ cardId: "card", rev, no: 1, title: "Импорт", after: [], blocks: [], steps: [], returns: { used: 0, limit: 1 },
      holder: { kind: "author", threadRef: { threadId: "executor" } },
      state: ask ? "waiting_owner" : "work",
      waiting: ask ? { reason: "permission_pending", since: 12, cardId: "card", actions: ["repeat", "open_thread"] } : null }],
  } as unknown as Snapshot;
}

function editNative(field: HTMLTextAreaElement, value: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("чужой ответ сохраняет черновик с возможностью копирования", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const question = nativeQuestion("q", "Что импортировать?");
  const answerInteraction = vi.fn().mockResolvedValue({ ok: true, already_answered: true });
  const port = { cardInteractions: vi.fn().mockResolvedValueOnce([question]).mockResolvedValue([]), answerInteraction } as unknown as PipelinePort;
  const send = vi.fn();
  const writeText = vi.fn().mockResolvedValue(undefined);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    await act(async () => mount(<AnswerScope.Provider value={{ port, busy: false, send }}>
      <Board data={nativeBoard()} busy={false} send={send} back={vi.fn()} />
    </AnswerScope.Provider>));
    await editNative(document.querySelector<HTMLTextAreaElement>(".ip-question textarea")!, "Мой ответ");
    await action(document.body, "Ответить");
    expect(document.querySelector(".ip-question")?.textContent).toContain("Ваш ответ не отправлен");
    expect(document.querySelector(".ip-question")?.textContent).not.toContain("Ответ отправлен.");
    await action(document.body, "Скопировать");
    expect(writeText).toHaveBeenCalledExactlyOnceWith("Мой ответ");
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

it("при смене вопроса во время отправки новый пуст, а прежний текст можно скопировать после снятия ожидания", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let resolve!: (value: { ok: false; code: string }) => void;
  const result = new Promise<{ ok: false; code: string }>(done => { resolve = done; });
  const load = vi.fn().mockResolvedValue([nativeQuestion("old", "Какой отчёт?")]);
  const answerInteraction = vi.fn(() => result);
  const port = { cardInteractions: load, answerInteraction } as unknown as PipelinePort;
  const send = vi.fn();
  const render = (waiting: boolean, rev: number) => act(async () => root.render(
    <AnswerScope.Provider value={{ port, busy: false, send }}>
      <Board data={nativeBoard(waiting, rev)} busy={false} send={send} back={vi.fn()} />
    </AnswerScope.Provider>
  ));
  try {
    await render(true, 8);
    await click(host.querySelector<HTMLButtonElement>('article[data-pipe-card="card"] > button') ?? undefined);
    await editNative(host.querySelector<HTMLTextAreaElement>("dialog textarea")!, "Отчёт за июнь");
    await action(host, "Ответить");
    load.mockResolvedValue([nativeQuestion("new", "Какой формат?")]);
    await render(true, 9);
    expect(host.querySelector("dialog")?.textContent).toContain("Какой формат?");
    expect(host.querySelector<HTMLTextAreaElement>("dialog form textarea")?.value).toBe("");
    await act(async () => resolve({ ok: false, code: "interaction_not_pending" }));
    expect(host.querySelector("dialog")?.textContent).toContain("Ваш ответ не отправлен");
    await render(false, 10);
    expect(host.querySelector<HTMLTextAreaElement>("dialog textarea[readonly]")?.value).toBe("Отчёт за июнь");
    expect(Array.from(host.querySelectorAll("dialog button")).some(button => button.textContent === "Скопировать")).toBe(true);
    expect(answerInteraction).toHaveBeenCalledTimes(1);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("просроченный запрос показывает срок и переход в тред без продолжения ожидания", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const open = vi.fn();
  const port = { cardInteractions: vi.fn().mockResolvedValue([{ id: "q", kind: "expired" }]) } as unknown as PipelinePort;
  const send = vi.fn();
  await act(async () => mount(<AnswerScope.Provider value={{ port, busy: false, send }}>
    <Board data={nativeBoard()} busy={false} send={send} back={vi.fn()} useThread={() => ({ waits: false, open })}/>
  </AnswerScope.Provider>));
  const card = document.querySelector(".ip-question")!;
  expect(card.textContent).toContain("Срок вопроса истёк");
  expect(card.textContent).not.toContain("Продолжить ждать");
  expect(card.textContent).not.toContain("Исполнитель ждёт ответа");
  await action(document.body, "Открыть тред");
  expect(open).toHaveBeenCalledOnce();
});

it("тот же ID вопроса у нового держателя не забирает его черновик из старого треда", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const load = vi.fn().mockResolvedValue([nativeQuestion("same-id", "Что в первом треде?")]);
  const send = vi.fn();
  const port = { cardInteractions: load, answerInteraction: vi.fn() } as unknown as PipelinePort;
  const render = (threadId: string, rev: number) => act(async () => {
    const data = nativeBoard(true, rev);
    data.cards[0]!.holder!.threadRef!.threadId = threadId;
    root.render(<AnswerScope.Provider value={{ port, busy: false, send }}>
      <Board data={data} busy={false} send={send} back={vi.fn()} />
    </AnswerScope.Provider>);
  });
  const field = () => host.querySelector<HTMLTextAreaElement>(".ip-question form textarea")!;
  try {
    await render("old-thread", 8);
    await editNative(field(), "Ответ для старого треда");
    load.mockResolvedValue([nativeQuestion("same-id", "Что в новом треде?")]);
    await render("new-thread", 9);
    expect(field().value).toBe("");
    expect(host.querySelector<HTMLTextAreaElement>(".ip-question textarea[readonly]")?.value).toBe("Ответ для старого треда");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("вновь открытая карточка показывает истёкший запрос после снятия ожидания", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const open = vi.fn();
  const port = { cardInteractions: vi.fn().mockResolvedValue([{ id: "q", kind: "expired" }]) } as unknown as PipelinePort;
  const send = vi.fn();
  await act(async () => mount(<AnswerScope.Provider value={{ port, busy: false, send }}>
    <Board data={nativeBoard(false)} busy={false} send={send} back={vi.fn()} useThread={() => ({ waits: false, open })}/>
  </AnswerScope.Provider>));
  await click(document.querySelector<HTMLButtonElement>('article[data-pipe-card="card"] > button') ?? undefined);
  const card = document.querySelector("dialog .ip-question");
  expect(card?.textContent).toContain("Срок вопроса истёк");
  expect(card?.querySelector("form")).toBeNull();
  await action(document.body, "Открыть тред");
  expect(open).toHaveBeenCalledOnce();
});

it("после чтения запроса фокус с блока переходит в поле, хотя ссылка на тред уже видна", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const question = nativeQuestion("q", "Что импортировать?");
  let loaded!: (value: [typeof question]) => void;
  const reading = new Promise<[typeof question]>(done => { loaded = done; });
  const port = { cardInteractions: () => reading, answerInteraction: vi.fn() } as unknown as PipelinePort;
  const send = vi.fn();
  const open = vi.fn();
  await act(async () => mount(<CurrentPlace.Provider value={{ chosen: "card", answer: "card" }}>
    <AnswerScope.Provider value={{ port, busy: false, send }}>
      <Board data={nativeBoard()} busy={false} send={send} back={vi.fn()} useThread={() => ({ waits: false, open })}/>
    </AnswerScope.Provider>
  </CurrentPlace.Provider>));
  await act(async () => loaded([question]));
  expect(document.activeElement).toBe(document.querySelector("dialog .ip-question form textarea"));
});

it("имя constructor у необязательного вопроса не подменяет значение его ответа", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const request = nativeQuestion("q", "Что импортировать?");
  const questions = [...request.questions, { id: "constructor", prompt: "Добавить индекс?", allowFreeText: false,
    required: false, multiSelect: false, options: [{ label: "Да", value: "yes" }] }];
  const a = vi.fn().mockResolvedValue({ ok: true, already_answered: false });
  const port = { cardInteractions: vi.fn().mockResolvedValue([{ ...request, questions }]), answerInteraction: a } as unknown as PipelinePort;
  const send = vi.fn();
  await act(async () => mount(<AnswerScope.Provider value={{ port, busy: false, send }}>
    <Board data={nativeBoard()} busy={false} send={send} back={vi.fn()} />
  </AnswerScope.Provider>));
  await editNative(document.querySelector<HTMLTextAreaElement>(".ip-question form textarea")!, "Отчёт за июнь");
  await act(async () => document.querySelector<HTMLInputElement>(".ip-question input")!.click());
  await action(document.body, "Ответить");
  expect(a).toHaveBeenCalledExactlyOnceWith({ scope: { campaign: "run" }, expected_rev: 8, payload: {
    card_id: "card", interaction_id: "q", response: { kind: "user_answer",
      answers: { topic: { selected: [], free_text: "Отчёт за июнь" }, ["constructor"]: { selected: ["yes"] } },
    },
  } });
});

it("при неизвестном исходе окно продолжает проверять доставку ответа", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const question = nativeQuestion("q", "Что импортировать?");
  const load = vi.fn().mockResolvedValue([question]);
  const answerInteraction = vi.fn().mockResolvedValue({ ok: false, code: "outcome_unknown" });
  const port = { cardInteractions: load, answerInteraction } as unknown as PipelinePort;
  const send = vi.fn();
  await act(async () => mount(<AnswerScope.Provider value={{ port, busy: false, send }}>
    <Board data={nativeBoard()} busy={false} send={send} back={vi.fn()} />
  </AnswerScope.Provider>));
  await editNative(document.querySelector<HTMLTextAreaElement>(".ip-question form textarea")!, "Ответ из окна");
  let confirm!: (value: [{ kind: "answered"; id: string }]) => void;
  const verification = new Promise<[{ kind: "answered"; id: string }]>(done => { confirm = done; });
  load.mockImplementation((_run, _card, checking) => checking?.includes("q") ? verification : Promise.resolve([]));
  await action(document.body, "Ответить");
  expect(document.querySelector(".ip-question")?.textContent).toContain("Проверяем, дошёл ли ответ");
  expect(document.querySelector(".ip-question")?.textContent).not.toContain("Ваш ответ не отправлен");
  expect(document.querySelector(".ip-question textarea")?.textContent).toBe("Ответ из окна");
  expect(load).toHaveBeenLastCalledWith("run", "card", ["q"]);
  await act(async () => confirm([{ kind: "answered", id: "q" }]));
  expect(document.querySelector(".ip-question")?.textContent).toContain("На вопрос ответили. Отправка вашего ответа не подтверждена.");
  expect(document.querySelector<HTMLTextAreaElement>(".ip-question textarea[readonly]")?.value).toBe("Ответ из окна");
  expect(answerInteraction).toHaveBeenCalledTimes(1);
});

it("открывает только замечания выбранной карточки и сворачивает закрытые", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = {
    run: { runId: "r", rev: 9, state: "running", now: { kind: "working" }, waiting: null },
    stages: [], cards: [{
      cardId: "work", no: 3, kind: "work", title: "Работа", state: "work", rev: 7, round: 2,
      after: [], blocks: [], steps: [], returns: { used: 1, limit: 3 },
    }],
  } as unknown as Snapshot;
  const findings = vi.fn(async () => [
        { no: 1, round: 1, step: 0, place: "api.ts:12", problem: "Не тот код", need: "Вернуть 200", state: "fixed", note: "Исправлено в ответе" },
        { no: 3, round: 2, step: 1, place: "store.ts:8", problem: "Теряются данные", need: "Сохранить запись", state: "open", note: null },
        { no: 2, round: 1, step: 0, place: "index.ts:4", problem: "Лишний импорт", need: "Убрать", state: "withdrawn", note: "Импорт нужен" },
  ] as const);
  const { host } = mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} reviewFindings={findings} />);
  expect(findings).not.toHaveBeenCalled();
  await click(host.querySelector<HTMLButtonElement>('article[data-pipe-card="work"] > button'));
  expect(findings).toHaveBeenCalledExactlyOnceWith("r", "work");
  const detail = host.querySelector('[aria-label="Замечания ревью"]')!;
  expect(detail).not.toBeNull();
  const collapsed = detail.querySelector("details")!;
  expect(collapsed.open).toBe(false);
  expect(collapsed.querySelector("summary")?.textContent).toBe("Закрытые замечания · 2");
  expect(detail.querySelector("ul")?.textContent).toContain("№3 · Открыто");
  expect(detail.querySelector("ul")?.textContent).not.toContain("№1");
  await click(collapsed.querySelector("summary"));
  expect(collapsed.open).toBe(true);
  expect(Array.from(detail.querySelectorAll("li em"), item => item.textContent))
    .toEqual(["№3 · Открыто", "№1 · Исправлено", "№2 · Снято"]);
  expect(Array.from(detail.querySelectorAll("li code"), item => item.textContent)).toEqual(["store.ts:8", "api.ts:12", "index.ts:4"]);
  expect(detail.textContent).toContain("Сохранить запись");
  expect(detail.textContent).toContain("Импорт нужен");
  expect(Array.from(collapsed.querySelectorAll("small"), item => item.textContent))
    .toEqual(["Что исправить:", "Ответ:", "Что исправить:", "Ответ:"]);
});

it.each([
  ["preexisting", "Падало до заявки"],
  ["fail", "Проверка проекта не пройдена"],
  ["unavailable", "Проверка проекта не выполнена"],
  ["pass", "Проверка проекта пройдена"],
] as const)("на приёмке показывает исход команды проекта %s", (outcome, title) => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = { cards: [], stages: [], run: { runId: "r", rev: 9, state: "waiting_owner", now: { kind: "working" },
    waiting: { reason: "result_ready", params: {}, actions: ["accept_merge"] },
    projectCheck: { command: "make check", source: "Makefile: check", outcome,
      candidate: { head: "abc", exitCode: 7, summary: "Код 7", changedPaths: ["src/index.ts"],
        ...(outcome === "unavailable" ? { unavailable: "Нет программы" } : {}),
      },
      ...(outcome === "preexisting" ? { baseline: { head: "def", exitCode: 8, summary: "Код 8" } } : {}),
    },
  } } as unknown as Snapshot;
  const { host } = mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()}/>);
  const pane = host.querySelector(".ip-wait")!;
  expect(pane.textContent).toContain(title);
  expect(pane.textContent).toContain("make check");
  expect(pane.textContent).toContain("Команда меняет файлы: src/index.ts");
  if (outcome === "preexisting") {
    expect(Array.from(pane.querySelectorAll('section[aria-label="Проверка проекта"] dt'), row => row.textContent))
      .toEqual(["После изменений", "До заявки"]);
    expect(Array.from(pane.querySelectorAll('section[aria-label="Проверка проекта"] dd pre'), row => row.textContent))
      .toEqual(["Код 7", "Код 8"]);
  }
  if (outcome === "unavailable") expect(pane.textContent).toContain("Нет программы");
  expect(pane.querySelector(".ip-primary:enabled")?.textContent).toBe("Принять и влить");
});

it.each([
  [2, 3, "Находки вне заявки: в бэклоге 2, сверх предела 3."],
  [0, 3, "Находки вне заявки: в бэклоге 0, сверх предела 3."],
  [0, 0, null],
] as const)("в приёмке показывает находки вне заявки (%s, %s)", (created, omitted, expected) => {
  const data = { cards: [], stages: [], run: { runId: "r", rev: 9, state: "waiting_owner", now: { kind: "working" },
    waiting: { reason: "result_ready", params: {}, actions: ["accept_merge"] }, outsideReview: { created, omitted },
  } } as unknown as Snapshot;
  const { host } = mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()}/>);
  const line = Array.from(host.querySelectorAll(".ip-wait p")).find(p => p.textContent?.startsWith("Находки вне заявки"));
  expect(line?.textContent ?? null).toBe(expected);
});

it("показывает команды правил и ведёт из приёмки к сведениям нужного проекта", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const data = { cards: [], stages: [], run: { runId: "r", projectId: "p", rev: 9, state: "waiting_owner", now: { kind: "working" },
    waiting: { reason: "result_ready", params: {}, actions: ["accept_merge"] },
    ruleChecks: [{ command: "make lint", ids: ["rule-a"], source: "Правило проекта", outcome: "preexisting",
      candidate: { head: "abc", exitCode: 7, summary: "Сбой собранной версии" },
      baseline: { head: "def", exitCode: 8, summary: "Сбой исходной версии" } }],
    ruleOffers: [{ id: "rule-b", text: "Проверять работу без сети" }],
  } } as unknown as Snapshot;
  const openProjectDetails = vi.fn();
  const { host } = mount(<Board data={data} busy={false} send={vi.fn()} back={vi.fn()} openProjectDetails={openProjectDetails}/>);
  const pane = host.querySelector(".ip-wait")!;
  expect(pane.querySelector('[aria-label="Команды правил проекта"]')?.textContent).toContain("Сбой исходной версии");
  expect(pane.textContent).toContain("Предложено правило: Проверять работу без сети");
  await click(Array.from(pane.querySelectorAll("button")).find(button => button.textContent === "Сведения проекта"));
  expect(openProjectDetails).toHaveBeenCalledExactlyOnceWith("p");
});
