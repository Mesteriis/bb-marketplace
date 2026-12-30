// @vitest-environment jsdom
// P4-14, кнопка шага на карточке доски и в панели «Задача» на двойнике порта. Литералы — из карточки.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Result, ResultError } from "../../src/core/application/result.ts";
import { ExecutorLink, type ExecutorTarget } from "../../src/ui/s1/executor-advice.tsx";
import { Board } from "../../src/ui/board/board.tsx";
import type { Sent, SubmitOptions } from "../../src/ui/owner/command-sender.ts";
import type { BoardPort, BoardTask, S1Port, StepCommand, StepPort } from "../../src/ui/ports.ts";
import { hearConfirm, resetConfirm } from "../../src/ui/owner/confirm-mode.ts";
import { settingsOf } from "../../src/ui/s1/setting-commands.ts";
import type { RightPanePort, TaskDetails, UseExecutorThread } from "../../src/ui/right-pane/ports.ts";
import { TaskTab } from "../../src/ui/right-pane/task-tab.tsx";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ok: Result = { status: "ok", entity_refs: [], event_id: "e1" };
const no = (code: string, params: ResultError["params"] = {}, over: { status?: "rejected" | "conflict"; retryable?: boolean } = {}): Result => ({
  status: over.status ?? "rejected", entity_refs: [], event_id: null,
  error: { code, i18n_key: `error.${code}`, params, retryable: over.retryable ?? false },
});

interface Seen {
  phase: string;
  rev: number;
  assignment: { hostId: string | null } | null;
  criteria: number;
  criteriaState: unknown;
  currentCheck: object | null;
  checkRun: unknown;
  reviewComplete: boolean | null;
  attempt: string | null;
  attention?: "silent" | "failed";
  reports: object[];
  /** Ответ не о той задаче, что спрошена. */
  otherId?: string;
  refused?: boolean;
  proven?: boolean;
  thread?: boolean;
  withdrawn?: boolean;
  acceptance?: object[];
  blockReason?: string;
}
const seen = (over: Partial<Seen> = {}): Seen =>
  ({ phase: "review", rev: 7, assignment: { hostId: "h1" }, criteria: 1, criteriaState: null, currentCheck: null, checkRun: null, reviewComplete: false, attempt: "running", reports: [], ...over });
const run = (runNo: number | null, complete: boolean, passed: boolean) => ({ runNo, complete, criteria: [{ criterionId: "k1", version: 1, passed }] });
const passed = { criteriaState: run(1, true, true), currentCheck: { evidenceId: "e1" } };

const details = (taskId: string, of: Seen) => ({
  task: { id: of.otherId ?? taskId, title: "Выгрузка", phase: of.phase, rev: of.rev, projectId: "p1", campaignId: "c1", blockReason: of.blockReason ?? null },
  assignment: of.assignment, criteria: of.criteria === 0 ? [] : [{ id: "k1", text: "Отчёт есть" }], totals: { criteria: { mandatory: of.criteria } },
  currentCheck: of.currentCheck, criteriaState: of.criteriaState, checkRun: of.checkRun, reviewComplete: of.reviewComplete,
  currentAttempt: of.attempt === null ? null : { attemptId: "at1", executionState: of.attempt, attention: of.attention, threadRef: of.thread === false ? null : { nodeId: "n1", threadId: "thr_7" }, stopProven: of.proven ?? false, withdrawn: of.withdrawn ?? false },
  reports: of.reports, stopRefused: of.refused ?? false, acceptance: of.acceptance ?? [],
});

const READY_WITHOUT_HOLD = { owner: { state: "configured" }, ownerProofEnabled: true };
const READY = { ...READY_WITHOUT_HOLD, hold: { held: false } };

function portDouble(first: Seen = seen()) {
  const now = {
    tasks: { t1: first } as Record<string, Seen>,
    diagnostics: READY as unknown,
    gate: { allowed: true, reason: null } as { allowed: boolean; reason: string | null } | null,
    unreadable: false,
    /** Set: the next reads of the task do not answer until released. */
    held: null as null | (() => void)[],
  };
  const sent: StepCommand[] = [];
  const waiting: { resolve: (sent: Sent) => void; reject: (error: Error) => void }[] = [];
  const options: SubmitOptions[] = [];
  const asked = { gate: 0, task: 0 };
  const port: StepPort = {
    task: async (taskId) => {
      asked.task += 1;
      if (now.unreadable) throw new Error("ECONNRESET");
      if (now.held !== null) await new Promise<void>((release) => now.held!.push(release));
      return details(taskId, now.tasks[taskId]!);
    },
    diagnostics: async () => {
      if (now.diagnostics instanceof Error) throw now.diagnostics;
      return now.diagnostics;
    },
    launchGate: async () => {
      asked.gate += 1;
      return now.gate;
    },
    assignOptions: async () => Object.assign([{ profileRevisionId: "pr1", profileName: "Механикус", nodeId: "n1", hostId: "h1" }], {
      nodes: [{ nodeId: "n1", name: "mini", local: false, admission: "admitted" as const, linkState: "up" as const, confirmedAt: null }],
    }),
    submit: (command, given) => {
      sent.push(command);
      options.push(given);
      return new Promise<Sent>((resolve, reject) => waiting.push({ resolve, reject }));
    },
  };
  return { port, now, sent, waiting, asked, options };
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];
// Кнопки этого листа — при известной фразе (D1193): без ответа `context` режим неизвестен и необратимое спрашивает «Подтвердить».
beforeEach(() => hearConfirm({ confirm: "phrase" }));
afterEach(() => resetConfirm());
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = async () => {
  for (let at = 0; at < 3; at++) await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
};

function mount(element: ReactElement) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  act(() => root.render(element));
  const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
  const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
  const button = (name: string) => all("button").find((b) => b.textContent === name)!;
  const steps = () => all('button[data-part="step"]').map((b) => b.textContent);
  const click = async (target: HTMLElement) => {
    act(() => target.click());
    await settle();
  };
  const type = (label: string, value: string) => {
    const field = all("label").find((l) => l.textContent!.startsWith(label))!.querySelector<HTMLInputElement | HTMLSelectElement>("input, select")!;
    const proto = field instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    act(() => {
      Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event(field instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
    });
  };
  const submitForm = async () => {
    act(() => { host.querySelector("form")!.requestSubmit(); });
    await settle();
  };
  return { host, root, all, text, button, steps, click, type, submitForm, unmount: () => act(() => root.unmount()) };
}

function answers(double: ReturnType<typeof portDouble>) {
  return {
    reply: async (result: Result) => {
      act(() => double.waiting.at(-1)!.resolve({ kind: "answer", result }));
      await settle();
    },
    notSent: async (reason: Extract<Sent, { kind: "not_sent" }>["reason"]) => {
      act(() => double.waiting.at(-1)!.resolve({ kind: "not_sent", reason }));
      await settle();
    },
    drop: async () => {
      act(() => double.waiting.at(-1)!.reject(new Error("ECONNRESET")));
      await settle();
    },
  };
}

async function panel(double = portDouble(), store: UiStore = createUiStore(), useThread?: UseExecutorThread) {
  act(() => store.selectTask("t1"));
  const view = mount(<TaskTab store={store} steps={double.port} useThread={useThread} />);
  await settle();
  return { ...view, ...double, ...answers(double), store };
}

const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("кнопка шага в панели «Задача»", () => {
  it.each([
    ["inbox", {}, "В анализ", "task.transition", { task: "t1" }, { to: "analysis" }],
    ["analysis", {}, "Готово к работе", "task.transition", { task: "t1" }, { to: "ready" }],
    ["ready", {}, "Запустить", "attempt.start", { task: "t1" }, {}],
    ["review", {}, "Проверить", "check.run", { task: "t1" }, {}],
    ["review", passed, "Подтвердить проверку", "review.verify", { task: "t1" }, { result: "pass" }],
    ["review", { ...passed, reviewComplete: true }, "Принять", "task.accept", { task: "t1", project: "p1", campaign: "c1" }, {}],
  ] as const)("%s %#: «%s» отправляет %s с увиденной ревизией", async (phase, over, label, name, scope, payload) => {
    const view = await panel(portDouble(seen({ phase, ...over })));
    expect(view.steps()).toStrictEqual([label]);
    await view.click(view.button(label));
    expect(view.sent).toStrictEqual([{ commandId: expect.stringMatching(UUID7), name, scope, expectedRev: 7, payload }]);
  });

  it("проверяется: до ответа кнопка недоступна и второе нажатие не шлёт команду; отправлено — после ответа, до нового чтения", async () => {
    const view = await panel();
    await view.click(view.button("Проверить"));
    expect(view.button("Проверить").getAttribute("aria-disabled")).toBe("true");
    expect(view.text()).toContain("Проверяется…");
    await view.click(view.button("Проверить"));
    expect(view.sent).toHaveLength(1);
    view.now.tasks["t1"] = seen({ rev: 8, ...passed });
    view.now.held = [];
    await view.reply(ok);
    expect(view.text()).toContain("Отправлено");
    const release = view.now.held.splice(0);
    view.now.held = null;
    await act(async () => release.forEach((go) => go()));
    await settle();
    // Перечитанная задача говорит сама: под следующей кнопкой прежнего «Отправлено» нет.
    expect(view.text()).not.toContain("Отправлено");
    expect(view.steps()).toStrictEqual(["Подтвердить проверку"]);
    expect(view.button("Подтвердить проверку").getAttribute("aria-disabled")).toBe("false");
  });

  it("два нажатия до перерисовки — одна команда", async () => {
    const view = await panel();
    const button = view.button("Проверить");
    act(() => {
      button.click();
      button.click();
    });
    await settle();
    expect(view.sent).toHaveLength(1);
  });

  it("после ответа и до нового чтения кнопка не принимает нажатие", async () => {
    const view = await panel();
    await view.click(view.button("Проверить"));
    view.now.held = [];
    await view.reply(ok);
    expect(view.button("Проверить").getAttribute("aria-disabled")).toBe("true");
    await view.click(view.button("Проверить"));
    expect(view.sent).toHaveLength(1);
    view.now.tasks["t1"] = seen({ rev: 8, ...passed });
    const held = view.now.held;
    view.now.held = null;
    act(() => held.forEach((release) => release()));
    await settle();
    expect(view.button("Подтвердить проверку").getAttribute("aria-disabled")).toBe("false");
  });

  it("принято в обработку — сказано, что команда ждёт выполнения", async () => {
    const view = await panel(portDouble(seen({ phase: "ready" })));
    await view.click(view.button("Запустить"));
    await view.reply({ status: "accepted_pending", entity_refs: [], event_id: "e1" });
    expect(view.text()).toContain("Отправлено, ждёт выполнения");
  });

  it("конфликт ревизии: сказано, задача перечитана, команда сама не повторяется; следующее нажатие — новая команда", async () => {
    const view = await panel();
    await view.click(view.button("Проверить"));
    view.now.tasks["t1"] = seen({ rev: 9 });
    await view.reply(no("rev_conflict", {}, { status: "conflict" }));
    expect(view.text()).toContain("Задача изменилась: команда не выполнена. Проверьте и нажмите ещё раз");
    expect(view.sent).toHaveLength(1);
    await view.click(view.button("Проверить"));
    expect(view.sent[1]!.expectedRev).toBe(9);
    expect(view.sent[1]!.commandId).not.toBe(view.sent[0]!.commandId);
  });

  const UNPROVEN = { criteria_json: '[{"id":"k1","reason":"failed"}]', failed: 1, unchecked: 0, changed: 0 };

  it.each([
    ["acceptance_requires_criteria", {}, "у задачи нет обязательных критериев приёмки"],
    ["acceptance_requires_review", {}, "последняя проверка не подтверждена"],
    ["acceptance_open_subtask", {}, "есть непринятая подзадача"],
    ["acceptance_not_permitted", { reason: "snapshot_unavailable" }, "данные для приёмки сейчас не прочитаны"],
    ["permission_denied", { reason: "not_granted" }, "право на это действие не выдано"],
    ["self_acceptance_denied", { task: "t1" }, "автор"],
    ["no_such_code", {}, "сервер отклонил команду"],
  ])("отказ %s %j — причиной; кнопка остаётся", async (code, params, reason) => {
    const view = await panel(portDouble(seen({ ...passed, reviewComplete: true })));
    await view.click(view.button("Принять"));
    await view.reply(no(code, params));
    const said = view.host.querySelector('[role="alert"]')!.textContent!;
    expect(said.startsWith("Команда отклонена: ")).toBe(true);
    expect(said.toLowerCase()).toContain(reason);
    expect(view.button("Принять").getAttribute("aria-disabled")).toBe("false");
  });

  // Прежний запуск приёмке не годится, а таблица после запуска кнопки «Проверить» не даёт: без неё выхода нет.
  it.each([
    ["acceptance_candidate_changed", {}, "файлы изменились после проверки"],
    ["acceptance_requires_evidence", UNPROVEN, "не пройдено: 1, не проверено: 0"],
  ])("отказ %s — причина и кнопка «Проверить снова»; после новой проверки снова идёт таблица", async (code, params, reason) => {
    const view = await panel(portDouble(seen({ ...passed, reviewComplete: true })));
    await view.click(view.button("Принять"));
    await view.reply(no(code, params));
    expect(view.host.querySelector('[role="alert"]')!.textContent!.toLowerCase()).toContain(reason);
    expect(view.steps()).toStrictEqual(["Проверить снова"]);
    await view.click(view.button("Проверить снова"));
    expect(view.sent[1]).toMatchObject({ name: "check.run", expectedRev: 7, payload: {} });
    // Пока проверка идёт, кнопка та же.
    expect(view.steps()).toStrictEqual(["Проверить снова"]);
    view.now.tasks["t1"] = seen({ ...passed, rev: 8 });
    await view.reply(ok);
    expect(view.steps()).toStrictEqual(["Подтвердить проверку"]);
  });

  it("новая проверка не удалась — кнопка «Проверить снова» остаётся", async () => {
    const view = await panel(portDouble(seen({ ...passed, reviewComplete: true })));
    await view.click(view.button("Принять"));
    await view.reply(no("acceptance_candidate_changed"));
    await view.click(view.button("Проверить снова"));
    await view.reply(no("check_not_prepared", {}, { retryable: true }));
    expect(view.steps()).toStrictEqual(["Проверить снова"]);
  });

  it("потерянный ответ: сказано, повторное нажатие шлёт ту же команду под тем же command_id", async () => {
    const view = await panel();
    await view.click(view.button("Проверить"));
    await view.drop();
    expect(view.text()).toContain("Ответ не получен: команда могла выполниться. Повторное нажатие отправит ту же команду");
    await view.click(view.button("Проверить"));
    expect(view.sent[1]).toStrictEqual(view.sent[0]);
  });

  it("временный отказ id не тратит, окончательный — тратит (D914)", async () => {
    const view = await panel();
    await view.click(view.button("Проверить"));
    await view.reply(no("storage_busy", {}, { retryable: true }));
    await view.click(view.button("Проверить"));
    await view.reply(no("task_not_in_review"));
    await view.click(view.button("Проверить"));
    const ids = view.sent.map((command) => command.commandId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
  });

  it("command_id держит форма: уход с вкладки и возвращение не открывают отправленную команду заново", async () => {
    const double = portDouble();
    const first = await panel(double);
    await first.click(first.button("Проверить"));
    first.unmount();
    const second = await panel(double);
    expect(second.button("Проверить").getAttribute("aria-disabled")).toBe("true");
    await second.click(second.button("Проверить"));
    expect(second.sent).toHaveLength(1);
  });

  it.each([
    ["операции владельца закрыты", { owner: { state: "configured" }, ownerProofEnabled: false }],
    ["диагностика без владельца", {}],
  ])("%s — кнопок шага нет", async (_name, diagnostics) => {
    const double = portDouble();
    double.now.diagnostics = diagnostics;
    expect((await panel(double)).steps()).toStrictEqual([]);
  });

  it.each([
    ["пуск закрыт сервером", { assignment: { hostId: "h1" } }, { allowed: false, reason: "attempt_active" }, "Запуск закрыт: "],
    ["пуск не подключён", { assignment: { hostId: "h1" } }, null, "Запуск: источник не подключён"],
    ["host не сохранён", { assignment: { hostId: null } }, { allowed: true, reason: null }, "Хост назначения не сохранён, запуск закрыт"],
  ])("ready, %s — кнопки нет, причина названа", async (_name, over, gate, reason) => {
    const double = portDouble(seen({ phase: "ready", ...over }));
    double.now.gate = gate;
    const view = await panel(double);
    expect(view.steps()).toStrictEqual([]);
    expect(view.text()).toContain(reason);
  });

  it("причина закрытого пуска — словами каталога, а пуск спрашивается только в ready", async () => {
    const double = portDouble(seen({ phase: "ready" }));
    double.now.gate = { allowed: false, reason: "launch_limit_reached" };
    const view = await panel(double);
    expect(view.text()).not.toContain("launch_limit_reached");
    expect(view.text()).toMatch(/Запуск закрыт: (?!причина не названа)/);
    const review = await panel();
    expect(review.asked.gate).toBe(0);
  });

  it("work с идущей попыткой — подпись без кнопки; accepted — ни кнопки, ни подписи", async () => {
    expect((await panel(portDouble(seen({ phase: "work" })))).text()).toContain("Исполнитель работает");
    const accepted = await panel(portDouble(seen({ phase: "accepted" })));
    expect(accepted.steps()).toStrictEqual([]);
    expect(accepted.text()).not.toContain("Исполнитель работает");
  });

  it("задача не прочитана — кнопки нет, есть повтор", async () => {
    const double = portDouble();
    double.now.unreadable = true;
    const view = await panel(double);
    expect(view.steps()).toStrictEqual([]);
    expect(view.text()).toContain("Шаг не определён: задача не прочитана");
    double.now.unreadable = false;
    await view.click(view.button("Повторить"));
    expect(view.steps()).toStrictEqual(["Проверить"]);
  });
});

describe("состояние критериев у шага приёмки (D741)", () => {
  const section = (view: { host: HTMLElement }) => view.host.querySelector('[data-section="criteria"]')!.textContent!;
  const reason = (view: { host: HTMLElement }) => view.host.querySelector('[data-part="step-reason"]')?.textContent;

  it.each([
    ["не пройден", run(1, true, false), "не пройден", "Обязательный критерий не пройден"],
    ["пройден", run(1, true, true), "пройден", undefined],
    ["не проверено", run(null, false, false), "не проверено", "Проверка не запускалась"],
  ])("критерий %s", async (_name, criteriaState, state, why) => {
    const view = await panel(portDouble(seen({ criteriaState, reviewComplete: true })));
    expect(section(view)).toContain("Отчёт есть");
    expect(view.host.querySelector('[data-section="criteria"] [data-part="criterion-state"]')!.textContent).toBe(state);
    expect(reason(view)).toBe(why);
  });

  it("источник не подключён: так и сказано, кнопка не скрыта", async () => {
    const view = await panel(portDouble(seen({ criteriaState: null, currentCheck: { evidenceId: "e1" }, reviewComplete: true })));
    expect(section(view)).toContain("Состояние критериев: неизвестно, источник не подключён");
    expect(reason(view)).toBe("Состояние критериев: неизвестно, источник не подключён");
    expect(view.steps()).toStrictEqual(["Принять"]);
  });

  it("причина называется только на проверке", async () => {
    const view = await panel(portDouble(seen({ phase: "ready", criteriaState: run(null, false, false) })));
    expect(reason(view)).toBeUndefined();
  });
});

describe("провалившаяся и прерванная проверка (D1042)", () => {
  const item = (command: string, result: string, reason: string | null) => ({ criterionId: "k1", command, result, reason });
  const report = (view: { host: HTMLElement }) => view.host.querySelector('[data-part="check-report"]');

  it.each([
    ["не пройдена", run(3, true, false), true, "fail", "text_missing", "Проверка № 3 не пройдена", "нужного текста нет"],
    ["прервана", run(3, false, false), false, "inconclusive", "read_failed", "Проверка № 3 прервана", "файл не прочитан"],
  ])("проверка %s: сразу «Проверить снова», рядом команда и причина", async (_name, criteriaState, complete, result, reason, head, why) => {
    const checkRun = { runNo: 3, complete, items: [item("file-check contains REPORT.md", result, reason), item("file-check exists LOG.md", "pass", null)] };
    const view = await panel(portDouble(seen({ criteriaState, checkRun, reviewComplete: true })));
    expect(view.steps()).toStrictEqual(["Проверить снова"]);
    expect(report(view)!.textContent).toContain(head);
    expect(Array.from(report(view)!.querySelectorAll("li")).map((li) => li.textContent)).toStrictEqual([`file-check contains REPORT.md — ${why}`]);
    // Про запуск уже сказано: «не запускалась» было бы неправдой.
    expect(view.text()).not.toContain("Проверка не запускалась");
    await view.click(view.button("Проверить снова"));
    expect(view.sent[0]).toMatchObject({ name: "check.run", expectedRev: 7, payload: {} });
  });

  it("незнакомая причина показана кодом, команды без пути — идентификатором критерия", async () => {
    const checkRun = { runNo: 1, complete: true, items: [{ criterionId: "k1", command: null, result: "fail", reason: "something_new" }] };
    const view = await panel(portDouble(seen({ criteriaState: run(1, true, false), checkRun })));
    expect(report(view)!.querySelector("li")!.textContent).toBe("k1 — something_new");
  });

  it("запуска нет — «Проверить» и отчёта нет; пройдена — отчёта нет и идёт таблица", async () => {
    const none = await panel(portDouble(seen({ criteriaState: run(null, false, false) })));
    expect([none.steps(), report(none)]).toStrictEqual([["Проверить"], null]);
    const done = await panel(portDouble(seen({ criteriaState: run(1, true, true), checkRun: { runNo: 1, complete: true, items: [] } })));
    expect([done.steps(), report(done)]).toStrictEqual([["Подтвердить проверку"], null]);
  });

  it("на карточке доски результат и команда рядом с кнопкой", async () => {
    const double = portDouble();
    const checkRun = { runNo: 1, complete: true, items: [item("file-check contains REPORT.md", "fail", "file_missing")] };
    double.now.tasks = { t1: seen({ criteriaState: run(1, true, false), checkRun }) };
    const view = await board([boardTask("t1", "review")], double);
    expect(view.card("t1").querySelector('[data-part="step"]')!.textContent).toBe("Проверить снова");
    expect(view.card("t1").querySelector('[data-part="check-report"] li')!.textContent).toBe("file-check contains REPORT.md — файла нет");
  });
});

describe("потерянный ответ на выполненную команду", () => {
  const LOST = "Ответ не получен, задача перечитана: проверьте состояние";

  it.each([
    ["Подтвердить проверку", seen(passed), seen({ ...passed, reviewComplete: true }), "Принять"],
    ["Готово к работе", seen({ phase: "analysis" }), seen({ phase: "ready", rev: 8 }), "Запустить"],
  ])("«%s»: кнопка уже следующая — повтор той же команды не обещан", async (label, before, after, next) => {
    const view = await panel(portDouble(before));
    await view.click(view.button(label));
    view.now.tasks["t1"] = after;
    await view.drop();
    expect(view.steps()).toStrictEqual([next]);
    expect(view.text()).toContain(LOST);
    expect(view.text()).not.toContain("Повторное нажатие");
  });

  it("на карточке у «Принять» повтор не обещан никогда: нажатие открывает задачу", async () => {
    const double = portDouble(seen({ ...passed, reviewComplete: true }));
    const view = await board([boardTask("t1", "review")], double);
    const store = createUiStore();
    const other = await panel(double, store);
    await other.click(other.button("Принять"));
    await other.drop();
    await settle();
    expect(view.card("t1").textContent).toContain(LOST);
  });
});

describe("не отправлено (P4-01c)", () => {
  it.each([
    ["cancelled", "Подтверждение отменено"],
    ["changed", "Задача изменилась"],
    ["unreachable", "Нет ответа сервера"],
  ] as const)("%s — сказано, что команда не уходила; следующее нажатие — та же команда", async (reason, said) => {
    const view = await panel();
    await view.click(view.button("Проверить"));
    await view.notSent(reason);
    const alert = view.host.querySelector('[data-part="step-block"] [role="alert"]')!.textContent!;
    expect(alert).toContain("Команда не отправлена");
    expect(alert).toContain(said);
    expect(view.text()).not.toContain("могла выполниться");
    await view.click(view.button("Проверить"));
    expect(view.sent[1]!.commandId).toBe(view.sent[0]!.commandId);
  });

  it("отправитель получает нынешнюю ревизию задачи и способ перечитать её", async () => {
    const view = await panel();
    await view.click(view.button("Проверить"));
    expect(view.options[0]!.current()).toBe(7);
    view.now.tasks["t1"] = seen({ rev: 9 });
    const reads = view.asked.task;
    act(() => view.options[0]!.reload());
    await settle();
    expect(view.asked.task).toBeGreaterThan(reads);
    expect(view.options[0]!.current()).toBe(9);
  });
});

describe("фаза «работа» без действующей попытки (D1046)", () => {
  it.each([
    ["failed_infra", "Попытка: Ошибка инфраструктуры"], ["unknown", "Исход неясен"], ["lost", "Попытка: Связь потеряна"],
  ])("попытка %s: состояние словами, без «работает», «Запустить снова» той же attempt.start", async (attempt, words) => {
    const view = await panel(portDouble(seen({ phase: "work", attempt })));
    expect(view.text()).toContain(words);
    expect(view.text()).not.toContain("Исполнитель работает");
    await view.click(view.button("Запустить снова"));
    expect(view.sent[0]).toMatchObject({ name: "attempt.start", scope: { task: "t1" }, expectedRev: 7, payload: {} });
  });

  it("пуск закрыт — состояние и причина, кнопки пуска нет", async () => {
    const double = portDouble(seen({ phase: "work", attempt: "failed_agent" }));
    double.now.gate = { allowed: false, reason: "launch_limit_reached" };
    const view = await panel(double);
    expect(view.steps()).toStrictEqual([]);
    expect(view.text()).toContain("Попытка: Ошибка агента");
    expect(view.text()).toMatch(/Запуск закрыт: /);
  });

  it("остановка запрошена — сказано, кнопки нет", async () => {
    const view = await panel(portDouble(seen({ phase: "work", attempt: "stop_requested" })));
    expect([view.steps(), view.text().includes("Остановка запрошена, BB её ещё не подтвердил"), view.text().includes("Исполнитель работает")]).toStrictEqual([[], true, false]);
  });

  it("ожидающая попытка возврата: допуск открыт — «Запустить снова», «работает» не сказано", async () => {
    const view = await panel(portDouble(seen({ phase: "work", attempt: "queued" })));
    expect(view.steps()).toStrictEqual(["Запустить снова"]);
    expect(view.text()).toContain("Попытка: В очереди");
    expect(view.text()).not.toContain("Исполнитель работает");
    await view.click(view.button("Запустить снова"));
    expect(view.sent[0]).toMatchObject({ name: "attempt.start", scope: { task: "t1" }, expectedRev: 7, payload: {} });
  });

  it("пуск уже отправлен — «Запуск отправлен», без «работает» и без отказа", async () => {
    const double = portDouble(seen({ phase: "work", attempt: "queued" }));
    double.now.gate = { allowed: false, reason: "attempt_exists" };
    const view = await panel(double);
    expect(view.steps()).toStrictEqual([]);
    expect(view.text()).toContain("Запуск отправлен");
    expect(view.text()).not.toContain("Исполнитель работает");
    expect(view.text()).not.toContain("Запуск закрыт");
  });

  it("на карточке то же: «Запустить снова» и состояние попытки", async () => {
    const double = portDouble(seen({ phase: "work", attempt: "failed_infra" }));
    const view = await board([boardTask("t1", "work")], double);
    expect(view.card("t1").querySelector('[data-part="step"]')!.textContent).toBe("Запустить снова");
    expect(view.card("t1").textContent).toContain("Попытка: Ошибка инфраструктуры");
  });
});

describe("приёмка только там, где видно, что принимают (D1046)", () => {
  const ready = { ...passed, reviewComplete: true, reports: [{ summary: "Выгрузка готова", corrupt: false }] };

  it("окно приёмки называет задачу по имени, без внутреннего номера", async () => {
    const view = await board([boardTask("t1", "review")], portDouble(seen(ready)));
    await view.click(view.button("Принять"));
    const title = view.host.querySelector<HTMLElement>('[role="dialog"] h4')!;
    expect(title.textContent).toBe("Принять задачу?");
    const window = title.closest("dialog")!;
    expect(window.querySelector("bdi")?.textContent).toBe("Выгрузка");
    expect(window.textContent).not.toContain("t1");
    expect(window.querySelector("form")!.firstElementChild?.getAttribute("data-part")).toBe("claim");
  });

  it("«Принять» на карточке показывает то, что принимают, там же; команда уходит только из этого окна", async () => {
    const view = await board([boardTask("t1", "review")], portDouble(seen(ready)));
    await view.click(view.button("Принять"));
    const dialog = () => view.host.querySelector<HTMLElement>('[role="dialog"]');
    for (const said of ["Отчёт есть — пройден", "Проверка № 1 пройдена", "Отчёт исполнителя: Выгрузка готова"]) expect(dialog()!.textContent).toContain(said);
    expect([view.opened, view.sent]).toStrictEqual([[], []]);
    await view.click(Array.from(dialog()!.querySelectorAll("button")).find((b) => b.textContent === "Отмена")!);
    expect([dialog(), view.sent]).toStrictEqual([null, []]);
    await view.click(view.button("Принять"));
    await view.submitForm();
    expect(view.sent).toStrictEqual([expect.objectContaining({ name: "task.accept", scope: { task: "t1", project: "p1", campaign: "c1" }, expectedRev: 7 })]);
    expect(dialog()).toBeNull();
  });

  it("в панели видны критерии с состоянием, номер запуска и отчёт исполнителя — и команда уходит", async () => {
    const view = await panel(portDouble(seen(ready)));
    expect(view.host.querySelector('[data-section="criteria"]')!.textContent).toContain("Отчёт есть — пройден");
    expect(view.text()).toContain("Проверка № 1 пройдена");
    expect(view.text()).toContain("Отчёт исполнителя: Выгрузка готова");
    await view.click(view.button("Принять"));
    expect(view.sent[0]).toMatchObject({ name: "task.accept" });
  });

  it.each([
    [[], "Исполнитель сдал без отчёта"],
    [[{ summary: null, corrupt: false }], "Отчёт исполнителя без текста"],
    [[{ summary: null, corrupt: true }], "Отчёт исполнителя не читается"],
  ])("отчёт %j — сказано «%s»", async (reports, said) => {
    expect((await panel(portDouble(seen({ ...ready, reports })))).text()).toContain(said);
  });
});

describe("непрочитанное не выглядит готовым", () => {
  it.each([
    ["ответ о другой задаче", { otherId: "t2" }],
    ["перечень короче числа обязательных", { criteriaState: { runNo: 1, complete: true, criteria: [] } }],
  ])("%s — «задача не прочитана», кнопки нет", async (_name, over) => {
    const view = await panel(portDouble(seen({ ...passed, reviewComplete: true, ...over })));
    expect(view.steps()).toStrictEqual([]);
    expect(view.text()).toContain("Шаг не определён: задача не прочитана");
    expect(view.text()).not.toContain("Обязательных критериев нет");
  });

  it("сбой повторного чтения прячет кнопку", async () => {
    const view = await panel();
    view.now.unreadable = true;
    act(() => view.store.setRevision(2, false));
    await settle();
    expect(view.steps()).toStrictEqual([]);
    expect(view.text()).toContain("Шаг не определён: задача не прочитана");
  });

  it("поздний ответ о прежней задаче и её данные другой задаче не показываются", async () => {
    const double = portDouble();
    double.now.tasks["t2"] = seen({ phase: "inbox" });
    const view = await panel(double);
    double.now.held = [];
    act(() => view.store.setRevision(2, false));
    await settle();
    const late = double.now.held;
    double.now.held = [];
    act(() => view.store.selectTask("t2"));
    await settle();
    expect(view.steps()).toStrictEqual([]);
    const fresh = double.now.held;
    double.now.held = null;
    act(() => fresh.forEach((release) => release()));
    await settle();
    act(() => late.forEach((release) => release()));
    await settle();
    expect(view.steps()).toStrictEqual(["В анализ"]);
  });

  it("launchGate без ответа по форме — «источник не подключён», а не падение", async () => {
    const double = portDouble(seen({ phase: "ready" }));
    double.now.gate = undefined as never;
    expect((await panel(double)).text()).toContain("Запуск: источник не подключён");
  });
});

describe("«Повторить» и перечитывание после команд шапки (D1046)", () => {
  it.each([
    ["пуск закрыт", { allowed: false, reason: "launch_limit_reached" }],
    ["пуск не подключён", null],
  ])("%s: «Повторить» перечитывает допуск", async (_name, gate) => {
    const double = portDouble(seen({ phase: "ready" }));
    double.now.gate = gate;
    const view = await panel(double);
    double.now.gate = { allowed: true, reason: null };
    await view.click(view.button("Повторить"));
    expect(view.steps()).toStrictEqual(["Запустить"]);
  });

  it("заморозка названа без кнопки повтора", async () => {
    const double = portDouble(seen({ phase: "ready" }));
    double.now.gate = { allowed: false, reason: "frozen" };
    const view = await panel(double);
    expect(view.text()).toContain("новые назначения в этой области заморожены");
    expect(view.text()).not.toContain("Повторить");
  });

  it("диагностика не прочиталась — сказано и есть «Повторить»", async () => {
    const double = portDouble();
    double.now.diagnostics = new Error("ECONNRESET");
    const view = await panel(double);
    expect(view.text()).toContain("Шаг не определён: состояние владельца не прочитано");
    double.now.diagnostics = { owner: { state: "configured" }, ownerProofEnabled: true };
    await view.click(view.button("Повторить"));
    expect(view.steps()).toStrictEqual(["Проверить"]);
  });

  it("ответ на команду шапки перечитывает владельца и допуск", async () => {
    const double = portDouble(seen({ phase: "ready" }));
    double.now.gate = { allowed: false, reason: "launch_limit_reached" };
    const view = await panel(double);
    double.now.gate = { allowed: true, reason: null };
    const header = settingsOf({} as S1Port);
    act(() => header.send("team", { expected: { executors: 1, reviewers: 1 } }, "team_limits_conflict", async () => ok));
    await settle();
    expect(view.steps()).toStrictEqual(["Запустить"]);
  });

  it("владелец настроен командой шапки: кнопка появляется без нового монтажа", async () => {
    const double = portDouble(seen({ phase: "inbox" }));
    double.now.diagnostics = { owner: { state: "unconfigured" }, ownerProofEnabled: false };
    const view = await panel(double);
    expect(view.steps()).toStrictEqual([]);
    double.now.diagnostics = READY;
    const header = settingsOf({} as S1Port);
    act(() => header.send("team", { expected: { executors: 1, reviewers: 1 } }, "team_limits_conflict", async () => ok));
    await settle();
    expect(view.steps()).toStrictEqual(["В анализ"]);
  });
});

describe("«Отправлено» не остаётся под следующей кнопкой (T1528-qa)", () => {
  it.each([ok, { status: "accepted_pending", entity_refs: [], event_id: "e1" } as Result])("перечитанная задача сменила ревизию — прежний исход убран", async (reply) => {
    const double = portDouble(seen({ phase: "ready", assignment: null }));
    const view = await panel(double);
    await view.click(view.button("Назначить"));
    await view.click(view.host.querySelector<HTMLInputElement>('input[type="radio"]')!);
    await view.submitForm();
    double.now.tasks["t1"] = seen({ phase: "ready", rev: 8 });
    await view.reply(reply);
    expect(view.steps()).toStrictEqual(["Запустить"]);
    expect(view.text()).not.toContain("Отправлено");
  });
});

describe("«Отправлено» живёт, пока та же кнопка, попытка и состояние (T1528-r2)", () => {
  const stop = (view: { host: HTMLElement }) => view.host.querySelector<HTMLButtonElement>('button[data-part="stop"]');
  const work = (over: Partial<Seen> = {}) => seen({ phase: "work", attempt: "running", ...over });

  it("проверка не меняет ревизию — под следующей кнопкой «Отправлено» нет", async () => {
    const double = portDouble();
    const view = await panel(double);
    await view.click(view.button("Проверить"));
    double.now.tasks["t1"] = seen(passed);
    await view.reply(ok);
    expect(view.steps()).toStrictEqual(["Подтвердить проверку"]);
    expect(view.text()).not.toContain("Отправлено");
  });

  it.each([
    ["остановка запрошена", { attempt: "stop_requested" }],
    ["хост отказал", { attempt: "stop_requested", refused: true }],
    ["остановлена, подтверждено", { attempt: "stopped", proven: true }],
  ])("%s: ревизия и фаза те же, а «Отправлено» убрано", async (_name, after) => {
    const double = portDouble(work());
    const view = await panel(double);
    await view.click(stop(view)!);
    double.now.tasks["t1"] = work(after);
    await view.reply(ok);
    expect(view.text()).not.toContain("Отправлено");
  });

  it("пуск под удержанием → остановка → удержание снято: под «Запустить снова» прошлого «Отправлено» нет", async () => {
    const double = portDouble(work({ attempt: "dispatching", thread: false }));
    double.now.diagnostics = { ...READY, hold: { held: true } };
    const view = await panel(double);
    await view.click(stop(view)!);
    double.now.tasks["t1"] = work({ attempt: "failed_infra", thread: false, withdrawn: true });
    await view.reply(ok);
    double.now.diagnostics = READY;
    act(() => view.store.setRevision(2, false));
    await settle();
    expect(view.steps()).toStrictEqual(["Запустить снова"]);
    expect(view.text()).not.toContain("Отправлено");
  });
});

describe("остановка не оставляет «Отправлено» (D1142)", () => {
  const work = (over: Partial<Seen> = {}) => seen({ phase: "work", attempt: "stop_requested", refused: true, ...over });
  const pending: Result = { status: "accepted_pending", entity_refs: [], event_id: "e1" };

  it.each([ok, pending])("отказ → повторная остановка → снова отказ: под «Хост отказал» ничего не висит", async (reply) => {
    const double = portDouble(work());
    const view = await panel(double);
    await view.click(view.host.querySelector<HTMLButtonElement>('button[data-part="stop"]')!);
    await view.reply(reply);
    expect(view.text()).toContain("Хост отказал в остановке");
    expect(view.text()).not.toContain("Отправлено");
  });
});

describe("принимают только то, что видели (D1142)", () => {
  const ready = (summary: string, over: Partial<Seen> = {}) => seen({ ...passed, reviewComplete: true, reports: [{ summary }], ...over });
  const changed = "Критерии, проверка или отчёт изменились после показа. Посмотрите новое: принять можно следующим нажатием";
  const unread = "Не удалось перечитать задачу, приёмка не отправлена";
  const closed = "Сейчас принять нельзя: состояние задачи изменилось";
  const accept = { name: "task.accept", expectedRev: 7 };

  async function inWindow() {
    const double = portDouble();
    double.now.tasks = { t1: ready("Первый отчёт") };
    const view = await board([boardTask("t1", "review")], double);
    await view.click(view.button("Принять"));
    const dialog = () => view.host.querySelector<HTMLElement>('[role="dialog"]')!;
    return { ...view, dialog };
  }

  it("окно: новый отчёт без «Обновить» — нажатие не отправляет, показывает новый и говорит об этом; следующее отправляет", async () => {
    const view = await inWindow();
    view.now.tasks["t1"] = ready("Второй отчёт");
    await view.submitForm();
    expect(view.sent).toStrictEqual([]);
    expect(view.dialog().textContent).toContain("Второй отчёт");
    expect(view.dialog().textContent).not.toContain("Первый отчёт");
    expect(view.dialog().textContent).toContain(changed);
    await view.submitForm();
    expect(view.sent).toMatchObject([accept]);
    expect(view.dialog()).toBeNull();
  });

  it("окно: «Обновить» показывает новый отчёт и говорит, что он изменился, до нажатия", async () => {
    const double = portDouble();
    double.now.tasks = { t1: ready("Первый отчёт") };
    const store = createUiStore();
    const view = mount(<Board store={store} port={{ load: async () => ({ nodes: [], tasks: [boardTask("t1", "review")] }) }} onOpenTask={() => undefined} steps={double.port} />);
    await settle();
    await view.click(view.button("Принять"));
    const dialog = () => view.host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog().textContent).not.toContain(changed);
    double.now.tasks["t1"] = ready("Второй отчёт");
    act(() => store.setRevision(2, false));
    await settle();
    expect(dialog().textContent).toContain("Второй отчёт");
    expect(dialog().textContent).toContain(changed);
    expect(double.sent).toStrictEqual([]);
    await view.submitForm();
    expect(double.sent).toMatchObject([accept]);
  });

  it("окно: критерий перестал проходить — принять из окна нельзя", async () => {
    const view = await inWindow();
    view.now.tasks["t1"] = ready("Первый отчёт", { criteriaState: run(1, true, false) });
    await view.submitForm();
    expect(view.sent).toStrictEqual([]);
    expect(view.dialog().textContent).toContain(closed);
    expect(Array.from(view.dialog().querySelectorAll("button"), (b) => b.textContent)).toStrictEqual(["Отмена"]);
  });

  it("окно: задачу не перечитать — не отправлено и сказано; после восстановления уходит", async () => {
    const view = await inWindow();
    view.now.unreadable = true;
    await view.submitForm();
    expect(view.sent).toStrictEqual([]);
    expect(view.dialog().textContent).toContain(unread);
    view.now.unreadable = false;
    await view.submitForm();
    expect(view.sent).toMatchObject([accept]);
  });

  it("окно: «Отмена», пока задача перечитывается, — ничего не отправлено", async () => {
    const view = await inWindow();
    view.now.held = [];
    await view.submitForm();
    await view.click(view.button("Отмена"));
    const held = view.now.held;
    view.now.held = null;
    act(() => held.forEach((release) => release()));
    await settle();
    expect(view.sent).toStrictEqual([]);
  });

  it("окно: второе нажатие, пока задача перечитывается, не отправляет дважды", async () => {
    const view = await inWindow();
    view.now.held = [];
    await view.submitForm();
    await view.submitForm();
    const held = view.now.held;
    view.now.held = null;
    act(() => held.forEach((release) => release()));
    await settle();
    expect(view.sent).toHaveLength(1);
  });

  it("панель «Задача»: новый отчёт — нажатие не отправляет и показывает новый; следующее отправляет", async () => {
    const double = portDouble(ready("Первый отчёт"));
    const view = await panel(double);
    double.now.tasks["t1"] = ready("Второй отчёт");
    await view.click(view.button("Принять"));
    expect(view.sent).toStrictEqual([]);
    expect(view.text()).toContain("Отчёт исполнителя: Второй отчёт");
    expect(view.text()).toContain(changed);
    await view.click(view.button("Принять"));
    expect(view.sent).toMatchObject([accept]);
    expect(view.text()).not.toContain(changed);
  });

  it("панель «Задача»: задачу не перечитать — не отправлено и сказано", async () => {
    const double = portDouble(ready("Первый отчёт"));
    const view = await panel(double);
    double.now.unreadable = true;
    await view.click(view.button("Принять"));
    expect(view.sent).toStrictEqual([]);
    expect(view.text()).toContain(unread);
  });
});

describe("слова там, где прежние обманывали (T1528-r2)", () => {
  const work = (over: Partial<Seen> = {}) => seen({ phase: "work", ...over });

  it("ответ на создание треда потерян: тред мог появиться, что делать — без «идущей попытки» и «Повторить»", async () => {
    const double = portDouble(work({ attempt: "unknown", thread: false }));
    double.now.gate = { allowed: false, reason: "attempt_exists" };
    const view = await panel(double);
    expect(view.text()).toContain("Исход неясен");
    expect(view.text()).toContain("Ответ на создание треда потерян: тред мог появиться. Проверьте треды проекта в BB, затем нажмите «Обновить»");
    expect(view.text()).not.toContain("идущая попытка");
    expect([view.steps(), view.text().includes("Повторить"), view.host.querySelector('button[data-part="stop"]')]).toStrictEqual([[], false, null]);
  });

  it("остановка не подтверждена в «Работе»: следующий шаг назван, «Повторить» и пуска нет", async () => {
    const double = portDouble(work({ attempt: "stopped" }));
    double.now.gate = { allowed: false, reason: "task_not_ready" };
    const view = await panel(double);
    expect(view.text()).toContain("Остановка не подтверждена BB: тред может ещё работать");
    expect(view.text()).toContain("Эту задачу снова не запустить: заведите новую кнопкой «Создать»");
    expect([view.steps(), view.text().includes("Повторить"), view.text().includes("Запуск закрыт")]).toStrictEqual([[], false, false]);
  });

  it("остановка подтверждена в «Работе»: та же кнопка «Запустить снова», новую задачу не советуют (T1561)", async () => {
    const view = await panel(portDouble(work({ attempt: "stopped", proven: true })));
    expect(view.text()).toContain("Остановлена, подтверждено BB");
    expect(view.text()).not.toContain("заведите новую");
    expect(view.steps()).toStrictEqual(["Запустить снова"]);
  });

  it("пуск, снятый владельцем до отправки, не назван ошибкой инфраструктуры", async () => {
    const view = await panel(portDouble(work({ attempt: "failed_infra", thread: false, withdrawn: true })));
    expect(view.text()).toContain("Пуск снят до отправки");
    expect(view.text()).not.toContain("Ошибка инфраструктуры");
    expect(view.steps()).toStrictEqual(["Запустить снова"]);
  });
});

describe("после приёмки на месте кнопки сказано «Принято»", () => {
  const note = (within: ParentNode) => Array.from(within.querySelectorAll('[data-part="step-block"] [data-part="step-note"]'), (p) => p.textContent);

  it("панель «Задача»: даже когда последняя попытка остановлена", async () => {
    const view = await panel(portDouble(seen({ phase: "accepted", attempt: "stopped", proven: true })));
    expect([note(view.host), view.steps()]).toStrictEqual([["Принято"], []]);
  });

  it("карточка доски: принятая задача не читается, статус не дублируется под карточкой", async () => {
    const view = await board([boardTask("t4", "accepted")], portDouble());
    expect([note(view.card("t4")), view.steps(), view.asked.task]).toStrictEqual([[], [], 0]);
  });
});

describe("«Анализ» без критерия: дальше можно, критерий необязателен (D1187)", () => {
  const analysis = (criteria = 0) => seen({ phase: "analysis", criteria });
  const optional = (within: ParentNode) => Array.from(within.querySelectorAll('button[data-part="step-optional"]'), (b) => b.textContent);

  it("панель: главная «Готово к работе», рядом «Задать критерий»; главная шлёт переход", async () => {
    const view = await panel(portDouble(analysis()));
    expect([view.steps(), optional(view.host)]).toStrictEqual([["Готово к работе"], ["Задать критерий"]]);
    await view.click(view.button("Готово к работе"));
    expect(view.sent).toMatchObject([{ name: "task.transition", payload: { to: "ready" } }]);
  });

  it("панель: «Задать критерий» открывает форму и команды сама не шлёт", async () => {
    const view = await panel(portDouble(analysis()));
    await view.click(view.button("Задать критерий"));
    expect([view.host.querySelector('[role="dialog"] h4')?.textContent !== undefined, view.sent]).toStrictEqual([true, []]);
  });

  it("карточка доски: те же две кнопки", async () => {
    const double = portDouble();
    double.now.tasks = { t1: analysis() };
    const view = await board([boardTask("t1", "analysis")], double);
    expect([view.card("t1").querySelector('[data-part="step"]')!.textContent, optional(view.card("t1"))]).toStrictEqual(["Готово к работе", ["Задать критерий"]]);
    await view.click(view.button("Задать критерий"));
    expect([view.host.querySelector('[role="dialog"]') !== null, view.opened, view.sent]).toStrictEqual([true, [], []]);
  });

  it("критерий уже есть — второй кнопки нет", async () => {
    const view = await panel(portDouble(analysis(1)));
    expect([view.steps(), optional(view.host)]).toStrictEqual([["Готово к работе"], []]);
  });
});

describe("«Вернуть на доработку» под «Принять» в панели (T1552)", () => {
  const onReview = () => seen({ ...passed, reviewComplete: true });
  const back = (host: ParentNode) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Вернуть на доработку");
  const note = (host: ParentNode, value: string) => {
    const field = host.querySelector<HTMLTextAreaElement>('textarea[name="note"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };

  it("замечание уходит командой review.reject с увиденной ревизией; после ответа задача перечитана", async () => {
    const view = await panel(portDouble(onReview()));
    await view.click(back(view.host)!);
    note(view.host, "Добавь итоги за декабрь");
    await view.submitForm();
    expect(view.sent).toStrictEqual([{ commandId: expect.stringMatching(UUID7), name: "review.reject", scope: { task: "t1" }, expectedRev: 7, payload: { comment: "Добавь итоги за декабрь" } }]);
    view.now.tasks["t1"] = seen({ phase: "work", rev: 8, attempt: "queued" });
    await view.reply(ok);
    expect([back(view.host), view.text().includes("Отправлено")]).toStrictEqual([undefined, false]);
  });

  it.each(["analysis", "ready", "work", "accepted"])("вне проверки (%s) кнопки возврата нет", async (phase) => {
    const view = await panel(portDouble(seen({ phase })));
    expect(back(view.host)).toBeUndefined();
  });

  it("операции владельца закрыты — кнопки возврата нет", async () => {
    const double = portDouble(onReview());
    double.now.diagnostics = { owner: { state: "configured" }, ownerProofEnabled: false };
    const view = await panel(double);
    expect(back(view.host)).toBeUndefined();
  });
});

describe("задача без критерия: принимают по отчёту (D1184)", () => {
  const unchecked = () => seen({ criteria: 0, criteriaState: { runNo: null, complete: false, criteria: [] }, reports: [{ summary: "Сделано как просили" }] });
  const words = "Обязательных критериев нет: приёмка без автоматической проверки";

  it("панель «Задача»: одна кнопка «Принять», отчёт виден, про проверку сказано; нажатие шлёт task.accept", async () => {
    const view = await panel(portDouble(unchecked()));
    expect(view.steps()).toStrictEqual(["Принять"]);
    expect([view.text().includes(words), view.text().includes("Отчёт исполнителя: Сделано как просили"), view.text().includes("Проверка не запускалась")]).toStrictEqual([true, true, false]);
    await view.click(view.button("Принять"));
    expect(view.sent).toMatchObject([{ name: "task.accept", expectedRev: 7, payload: {} }]);
  });

  it("карточка доски: окно приёмки с отчётом и теми же словами", async () => {
    const double = portDouble();
    double.now.tasks = { t1: unchecked() };
    const view = await board([boardTask("t1", "review", { withoutCheck: true })], double);
    expect(view.card("t1").querySelector('[data-part="step"]')!.textContent).toBe("Принять");
    await view.click(view.button("Принять"));
    const dialog = view.host.querySelector('[role="dialog"]')!.textContent;
    expect([dialog?.includes(words), dialog?.includes("Сделано как просили")]).toStrictEqual([true, true]);
    await view.submitForm();
    expect(view.sent).toMatchObject([{ name: "task.accept" }]);
  });

  it.each([
    [true, "Принято без автоматической проверки"], [false, "Принято"],
  ])("принятая в панели, запись withoutCheck=%s: «%s»", async (withoutCheck, said) => {
    const view = await panel(portDouble(seen({ phase: "accepted", acceptance: [{ result: "pass", withoutCheck }] })));
    expect(Array.from(view.host.querySelectorAll('[data-part="step-block"] [data-part="step-note"]'), (p) => p.textContent)).toStrictEqual([said]);
  });
});

describe("исход не переживает смену фазы", () => {
  it("отказ не остаётся у принятой задачи", async () => {
    const view = await panel(portDouble(seen({ ...passed, reviewComplete: true })));
    await view.click(view.button("Принять"));
    await view.reply(no("acceptance_requires_review"));
    view.now.tasks["t1"] = seen({ phase: "accepted", rev: 8 });
    act(() => view.store.setRevision(2, false));
    await settle();
    expect(view.text()).not.toContain("Команда отклонена");
  });

  it("«Отправлено» не остаётся, когда фаза сменилась", async () => {
    const view = await panel(portDouble(seen({ phase: "inbox" })));
    await view.click(view.button("В анализ"));
    view.now.tasks["t1"] = seen({ phase: "analysis", rev: 8 });
    await view.reply(ok);
    expect(view.text()).not.toContain("Отправлено");
  });
});

describe("формы критерия и назначения", () => {
  it("уходит ревизия, которую владелец видел при открытии формы", async () => {
    const view = await panel(portDouble(seen({ phase: "analysis", criteria: 0 })));
    await view.click(view.button("Задать критерий"));
    view.now.tasks["t1"] = seen({ phase: "analysis", criteria: 0, rev: 11 });
    act(() => view.store.setRevision(2, false));
    await settle();
    view.type("Что должно быть сделано", "Отчёт есть");
    view.type("Файл в рабочей копии", "REPORT.md");
    await view.submitForm();
    expect(view.sent[0]!.expectedRev).toBe(7);
  });

  it("форма критерия говорит, что исполнитель не увидит ожидаемое значение (D1044)", async () => {
    const view = await panel(portDouble(seen({ phase: "analysis", criteria: 0 })));
    await view.click(view.button("Задать критерий"));
    expect(view.host.querySelector('[role="dialog"]')!.textContent).toContain(
      "Исполнителю называют путь и вид проверки, но не ожидаемое значение. Опишите требование в тексте критерия");
  });

  it("критерий: отмена не шлёт команды и возвращает фокус; отправка несёт текст, файл и ожидание", async () => {
    const view = await panel(portDouble(seen({ phase: "analysis", criteria: 0 })));
    await view.click(view.button("Задать критерий"));
    await view.click(view.button("Отмена"));
    expect(view.sent).toStrictEqual([]);
    expect(document.activeElement).toBe(view.button("Задать критерий"));
    await view.click(view.button("Задать критерий"));
    await view.submitForm();
    expect(view.sent).toStrictEqual([]);
    view.type("Что должно быть сделано", "Отчёт есть");
    view.type("Файл в рабочей копии", "REPORT.md");
    view.type("Что проверить", "contains");
    view.type("Ожидаемое значение", "Готово");
    await view.submitForm();
    expect(view.sent).toStrictEqual([{
      commandId: expect.stringMatching(UUID7), name: "criteria.modify", scope: { task: "t1" }, expectedRev: 7,
      payload: { change: "add", text: "Отчёт есть", check: { path: "REPORT.md", expect: { kind: "contains", value: "Готово" } } },
    }]);
  });

  it("критерий «файл есть» уходит без значения; после потерянного ответа те же значения идут под тем же id", async () => {
    const view = await panel(portDouble(seen({ phase: "analysis", criteria: 0 })));
    await view.click(view.button("Задать критерий"));
    view.type("Что должно быть сделано", "Отчёт есть");
    view.type("Файл в рабочей копии", "REPORT.md");
    await view.submitForm();
    expect((view.sent[0]!.payload as { check: object }).check).toStrictEqual({ path: "REPORT.md", expect: { kind: "exists" } });
    await view.drop();
    await view.click(view.button("Задать критерий"));
    await view.submitForm();
    expect(view.sent[1]).toStrictEqual(view.sent[0]);
  });

  it("свой узел в паре — словами, а не идентификатором", async () => {
    const double = portDouble(seen({ phase: "ready", assignment: null }));
    const pairs = Object.assign([{ profileRevisionId: "pr1", profileName: "Писец", nodeId: "n1", hostId: "h1" }], {
      nodes: [{ nodeId: "n1", name: null, local: true, admission: "admitted" as const, linkState: "up" as const, confirmedAt: null }],
    });
    const view = await panel({ ...double, port: { ...double.port, assignOptions: async () => pairs } });
    await view.click(view.button("Назначить"));
    expect(view.host.querySelector("fieldset label")!.textContent).toBe("Писец · Этот сервер / h1");
  });

  it("назначение: пара из порта уходит телом task.assign", async () => {
    const view = await panel(portDouble(seen({ phase: "ready", assignment: null })));
    await view.click(view.button("Назначить"));
    await view.submitForm();
    expect(view.sent).toStrictEqual([]);
    expect(view.host.querySelector("fieldset label")!.textContent).toBe("Механикус · mini / h1");
    await view.click(view.host.querySelector<HTMLInputElement>('input[type="radio"]')!);
    await view.submitForm();
    expect(view.sent).toStrictEqual([{
      commandId: expect.stringMatching(UUID7), name: "task.assign", scope: { task: "t1" }, expectedRev: 7,
      payload: { profile_revision_id: "pr1", assignee_node_id: "n1", assignee_host_id: "h1" },
    }]);
  });
});

const SECTIONS: TaskDetails = {
  taskId: "t1", rev: 7, title: "Выгрузка без потерь", attempts: [], questions: [], questionsCut: false, reports: [], requirements: [],
  context: [], history: { rows: [], corrupt: 0, more: false }, checks: [], artifacts: [], corrupt: 0, truncated: false,
};

describe("шаг вместе с разделами задачи", () => {
  async function both(first: Seen) {
    const double = portDouble(first);
    const reads: ((value: TaskDetails) => void)[] = [];
    const sections = { task: () => new Promise<TaskDetails>((resolve) => reads.push(resolve)) } as unknown as RightPanePort;
    const store = createUiStore();
    act(() => store.selectTask("t1"));
    const view = mount(<TaskTab store={store} port={sections} steps={double.port} />);
    await settle();
    const arrive = async () => {
      act(() => reads.at(-1)!(SECTIONS));
      await settle();
    };
    return { ...view, ...double, ...answers(double), reads, arrive };
  }

  it("заголовок, затем шаг, критерий и разделы", async () => {
    const view = await both(seen());
    await view.arrive();
    const order = view.all('h3, button[data-part="step"], [data-section="criteria"], [data-section="checks"]')
      .map((el) => el.dataset["section"] ?? el.dataset["part"] ?? el.tagName);
    expect(order).toStrictEqual(["H3", "step", "criteria", "checks"]);
  });

  it("открытая форма переживает приход разделов вместе с набранным", async () => {
    const view = await both(seen({ phase: "analysis", criteria: 0 }));
    await view.click(view.button("Задать критерий"));
    view.type("Что должно быть сделано", "Отчёт есть");
    const field = view.host.querySelector("form input");
    await view.arrive();
    expect(view.host.querySelector("form input")).toBe(field);
    expect((field as HTMLInputElement).value).toBe("Отчёт есть");
  });

  it("после ответа на команду разделы читаются заново", async () => {
    const view = await both(seen());
    await view.arrive();
    await view.click(view.button("Проверить"));
    expect(view.reads).toHaveLength(1);
    await view.reply(ok);
    expect(view.reads).toHaveLength(2);
    expect(view.text()).toContain("Выгрузка без потерь");
  });
});

describe("остановить попытку (D1047)", () => {
  const stop = (view: { host: HTMLElement }) => view.host.querySelector<HTMLButtonElement>('button[data-part="stop"]');
  const work = (over: Partial<Seen> = {}) => seen({ phase: "work", attempt: "running", ...over });

  it("молчаливая попытка показывает четыре действия и готовит перепуск именно этой попытки", async () => {
    const opened: string[] = [];
    const view = await panel(portDouble(work({ attention: "silent" })), createUiStore(), (id) => ({
      waits: false, open: () => { opened.push(id); },
    }));
    expect(view.text()).toContain("Закончил без отчёта");
    expect(view.text()).not.toContain("Исполнитель работает");
    expect(view.button("Вернуть на доработку")).toBeTruthy();
    expect(view.button("Остановить попытку")).toBeTruthy();
    await view.click(view.button("Открыть тред"));
    expect(opened).toEqual(["thr_7"]);
    await view.click(view.button("Подготовить повторный запуск"));
    expect(view.sent).toEqual([{ commandId: expect.stringMatching(UUID7), name: "review.reject", scope: { task: "t1" }, expectedRev: 7, payload: { attempt_id: "at1" } }]);
  });

  it("действующая попытка: кнопка в панели шлёт request_stop с номером попытки и увиденной ревизией", async () => {
    const view = await panel(portDouble(work()));
    expect(stop(view)!.textContent).toBe("Остановить попытку");
    await view.click(stop(view)!);
    expect(view.sent).toStrictEqual([{ commandId: expect.stringMatching(UUID7), name: "request_stop", scope: { task: "t1" }, expectedRev: 7, payload: { attempt_id: "at1" } }]);
    await view.reply(ok);
    // D1142: о ходе остановки говорит её состояние, а не «Отправлено».
    expect(view.text()).not.toContain("Отправлено");
  });

  it("confirm: \"unread\" — режим неизвестен: остановка только через «Подтвердить» (D1195)", async () => {
    hearConfirm({ confirm: "unread" });
    const view = await panel(portDouble(work()));
    await view.click(stop(view)!);
    expect(view.sent).toStrictEqual([]);
    expect(Array.from(view.host.querySelectorAll('[role="dialog"] button'), (b) => b.textContent)).toContain("Подтвердить");
  });

  it("пока ответ не перечитан, второе нажатие не шлёт остановку ещё раз", async () => {
    const double = portDouble(work());
    const view = await panel(double);
    await view.click(stop(view)!);
    double.now.held = [];
    await view.reply(ok);
    await view.click(stop(view)!);
    expect(view.sent).toHaveLength(1);
  });

  it("на карточке доски остановки нет", async () => {
    const view = await board([boardTask("t1", "work")], portDouble(work()));
    expect(view.card("t1").textContent).not.toContain("Остановить попытку");
  });

  it.each([
    [{ attempt: "stop_requested" }, "Остановка запрошена, BB её ещё не подтвердил", false],
    [{ attempt: "stop_requested", refused: true }, "Хост отказал в остановке", true],
    [{ attempt: "unknown" }, "Исход неясен", false],
    [{ attempt: "stopped", proven: true }, "Остановлена, подтверждено BB", false],
    [{ attempt: "stopped" }, "Остановка не подтверждена BB: тред может ещё работать", false],
  ])("%o: %s", async (over, words, again) => {
    const view = await panel(portDouble(work(over)));
    expect(view.text()).toContain(words);
    expect(view.text()).not.toContain("Попытка: Остановка запрошена");
    expect(stop(view) !== null).toBe(again);
  });

  it("без доказательства остановки «подтверждено» не сказано, а тред назван, чтобы остановить его в BB", async () => {
    const view = await panel(portDouble(work({ attempt: "stopped" })));
    expect(view.text()).not.toContain("подтверждено BB");
    expect(view.text()).toContain("Остановите тред thr_7 в BB");
    expect(stop(view)).toBeNull();
    const proven = await panel(portDouble(work({ attempt: "stopped", proven: true })));
    expect(proven.text()).not.toContain("Остановите тред");
  });

  it("попытка сменилась — сказано словами остановки, повтора сама не делает", async () => {
    const view = await panel(portDouble(work()));
    await view.click(stop(view)!);
    await view.reply(no("scope_mismatch"));
    expect(view.text()).toContain("Попытка сменилась, обновите задачу");
    expect(view.sent).toHaveLength(1);
  });

  it("попытка уже закрыта — отказ nothing_to_stop сказан словами", async () => {
    const view = await panel(portDouble(work()));
    await view.click(stop(view)!);
    await view.reply(no("nothing_to_stop", { state: "finished" }));
    expect(view.text()).toContain("Команда отклонена: останавливать нечего: попытка уже закрыта");
  });

  it("конфликт ревизии — перечитано, команда сама не повторяется", async () => {
    const view = await panel(portDouble(work()));
    const reads = view.asked.task;
    await view.click(stop(view)!);
    await view.reply(no("rev_conflict", { expected: 7, actual: 8 }, { status: "conflict" }));
    expect(view.asked.task).toBeGreaterThan(reads);
    expect(view.text()).toContain("Задача изменилась");
    expect(view.sent).toHaveLength(1);
  });

  it("операции владельца закрыты — кнопки остановки нет", async () => {
    const double = portDouble(work());
    double.now.diagnostics = { owner: { state: "configured" }, ownerProofEnabled: false };
    expect(stop(await panel(double))).toBeNull();
  });
});

describe("удержание эффектов (D1123)", () => {
  const HELD = "Запуски удержаны: снимите удержание в «Настройках»";
  const held = (of: Partial<Seen>, diagnostics: unknown = { ...READY, hold: { held: true } }) => {
    const double = portDouble(seen(of));
    double.now.diagnostics = diagnostics;
    return double;
  };

  it.each([
    ["готова", { phase: "ready" }],
    ["работа без действующей попытки", { phase: "work", attempt: "failed_infra" }],
  ])("%s: кнопки пуска нет, сказано почему", async (_name, of) => {
    const view = await panel(held(of));
    expect(view.steps()).toStrictEqual([]);
    expect(view.text()).toContain(HELD);
  });

  it.each([
    ["раздела удержания нет", READY_WITHOUT_HOLD],
    ["раздел не той формы", { ...READY, hold: null }],
  ])("удержание не прочитано (%s) — пуска тоже нет", async (_name, diagnostics) => {
    const view = await panel(held({ phase: "ready" }, diagnostics));
    expect(view.steps()).toStrictEqual([]);
    expect(view.text()).toContain(HELD);
  });

  it("кнопка «Открыть «Настройки»» просит окно показать раздел", async () => {
    const view = await panel(held({ phase: "ready" }));
    const before = view.store.get().diagnosticsAsked;
    await view.click(view.button("Открыть «Настройки»"));
    expect(view.store.get().diagnosticsAsked).toBe(before + 1);
  });

  it("пуск отправлен, треда нет — «Запуск отправлен»; при удержании — «остановите попытку», и остановить есть чем", async () => {
    const sent = { phase: "work", attempt: "dispatching", thread: false };
    const free = await panel(portDouble(seen(sent)));
    expect(free.text()).toContain("Запуск отправлен");
    expect(free.text()).not.toContain("Исполнитель работает");
    const view = await panel(held(sent));
    expect(view.text()).toContain("Запуск удержан: остановите попытку");
    expect(view.text()).not.toContain("Исполнитель работает");
    expect(view.host.querySelector('button[data-part="stop"]')).not.toBeNull();
  });

  it("D1147: тред есть, действия ещё нет — только «Тред создан»; ни «работает», ни «Отправляется»; остановить есть чем", async () => {
    const view = await panel(portDouble(seen({ phase: "work", attempt: "dispatching" })));
    expect(view.text()).toContain("Тред создан, ждём первого действия исполнителя");
    expect(view.text()).not.toContain("Исполнитель работает");
    expect(view.text()).not.toContain("Отправляется");
    expect(view.host.querySelector('button[data-part="stop"]')).not.toBeNull();
  });
});

const boardTask = (taskId: string, phase: BoardTask["phase"], over: Partial<BoardTask> = {}): BoardTask => ({
  taskId, rev: 7, title: `Задача ${taskId}`, priority: 0, project: { id: "p1", name: "web" }, campaign: { id: "c1", title: "Выпуск" },
  phase, stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null, reviewComplete: false,
  evidenceComplete: false, lastEvent: null, requirementCodes: [], ...over,
});

async function board(tasks: BoardTask[], double: ReturnType<typeof portDouble>, navigate: ((target: ExecutorTarget) => void) | null = null) {
  const store = createUiStore();
  const opened: string[] = [];
  const loaded = { count: 0, tasks };
  const port: BoardPort = {
    load: async () => {
      loaded.count += 1;
      return { nodes: [], tasks: loaded.tasks };
    },
  };
  const view = mount(<ExecutorLink.Provider value={navigate}><Board store={store} port={port} onOpenTask={(id) => opened.push(id)} steps={double.port} /></ExecutorLink.Provider>);
  await settle();
  const card = (id: string) => view.host.querySelector<HTMLElement>(`[data-task-id="${id}"]`)!;
  return { ...view, ...double, ...answers(double), opened, loaded, card };
}

const keydown = (key: string) => act(() => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
});

describe("кнопка шага на карточке доски", () => {
  it("ожидание первого действия указано в статусе, без повтора под исполнителем", async () => {
    const double = portDouble(seen({ phase: "work", attempt: "dispatching" }));
    const attempt = { attemptNo: 1, executionState: "dispatching" as const, awaitingAction: true, nodeId: "n1", hostId: null };
    const view = await board([boardTask("t1", "work", { attempt })], double);
    const card = view.card("t1");
    expect(card.querySelector('[data-part="status"]')!.textContent).toContain("Тред создан, ждём первого действия исполнителя");
    expect(card.querySelector('[data-part="card-actions"]')!.textContent).not.toContain("Тред создан");
    expect((await panel(double)).host.querySelector('button[data-part="stop"]')).not.toBeNull();
  });

  it("по одной кнопке на карточку по её состоянию; принятая задача не читается", async () => {
    const double = portDouble();
    double.now.tasks = { t1: seen({ phase: "inbox" }), t2: seen(passed), t3: seen({ phase: "work" }) };
    const view = await board([boardTask("t1", "inbox"), boardTask("t2", "review"), boardTask("t3", "work"), boardTask("t4", "accepted")], double);
    expect(view.card("t1").querySelector('[data-part="step"]')!.textContent).toBe("В анализ");
    expect(view.card("t2").querySelector('[data-part="step"]')!.textContent).toBe("Подтвердить проверку");
    expect(view.card("t3").textContent).toContain("Исполнитель работает");
    expect(view.all('[data-task-id="t3"] button[data-part="step"], [data-task-id="t4"] button[data-part="step"]')).toStrictEqual([]);
    expect(view.asked.task).toBe(3);
  });

  it("нажатие и Enter на кнопке не открывают задачу; после ответа доска перечитана и фокус на карточке", async () => {
    const double = portDouble();
    double.now.tasks = { t1: seen({ phase: "inbox" }) };
    const view = await board([boardTask("t1", "inbox")], double);
    const button = view.card("t1").querySelector<HTMLButtonElement>('[data-part="step"]')!;
    act(() => button.focus());
    keydown("Enter");
    keydown("ArrowDown");
    await view.click(button);
    expect(view.opened).toStrictEqual([]);
    expect(document.activeElement).toBe(view.card("t1"));
    expect(view.sent).toHaveLength(1);
    double.now.tasks["t1"] = seen({ phase: "analysis", rev: 8 });
    view.loaded.tasks = [boardTask("t1", "analysis", { rev: 8 })];
    const reads = view.loaded.count;
    await view.reply(ok);
    expect(view.loaded.count).toBeGreaterThan(reads);
    expect(view.card("t1").closest("[data-column]")!.getAttribute("data-column")).toBe("new");
    expect(view.card("t1").getAttribute("data-phase")).toBe("analysis");
    expect(view.card("t1").querySelector('[data-part="step"]')!.textContent).toBe("Готово к работе");
    expect(document.activeElement).toBe(view.card("t1"));
  });

  it("отказ — причина на карточке, карточка в прежнем столбце", async () => {
    const double = portDouble();
    double.now.tasks = { t1: seen({ phase: "inbox" }) };
    const view = await board([boardTask("t1", "inbox")], double);
    await view.click(view.button("В анализ"));
    await view.reply(no("transition_denied", { from: "inbox", to: "analysis" }));
    expect(view.card("t1").querySelector('[role="alert"]')!.textContent).toContain("Команда отклонена: ");
    expect(view.card("t1").closest("[data-column]")!.getAttribute("data-column")).toBe("new");
    expect(view.card("t1").getAttribute("data-phase")).toBe("inbox");
  });

  it("быстрый второй Enter после шага не открывает задачу; позже Enter открывает как обычно", async () => {
    const double = portDouble();
    double.now.tasks = { t1: seen({ phase: "inbox" }) };
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const view = await board([boardTask("t1", "inbox")], double);
    await view.click(view.button("В анализ"));
    expect(document.activeElement).toBe(view.card("t1"));
    clock.mockReturnValue(1_000_400);
    keydown("Enter");
    expect(view.opened).toStrictEqual([]);
    clock.mockReturnValue(1_001_200);
    keydown("Enter");
    expect(view.opened).toStrictEqual(["t1"]);
    clock.mockRestore();
  });

  it("кнопка стоит в обходе клавишей Tab только у той карточки, до которой доходит Tab", async () => {
    const double = portDouble();
    double.now.tasks = { t1: seen({ phase: "inbox" }), t2: seen({ phase: "inbox" }) };
    const view = await board([boardTask("t1", "inbox"), boardTask("t2", "inbox")], double);
    expect(view.all('[data-part="step"]').map((b) => b.tabIndex)).toStrictEqual([0, -1]);
  });

  it("форма критерия открывается вне карточки; отмена возвращает фокус на кнопку", async () => {
    const double = portDouble();
    double.now.tasks = { t1: seen({ phase: "analysis", criteria: 0 }) };
    const view = await board([boardTask("t1", "analysis")], double);
    await view.click(view.button("Задать критерий"));
    const dialog = view.host.querySelector('[role="dialog"]')!;
    expect(dialog.closest("[data-task-id]")).toBeNull();
    await view.click(view.button("Отмена"));
    expect(document.activeElement).toBe(view.button("Задать критерий"));
  });

  it("владелец не готов — на карточках нет кнопок и задачи не читаются", async () => {
    const double = portDouble();
    double.now.diagnostics = { owner: { state: "configured" }, ownerProofEnabled: false };
    const view = await board([boardTask("t1", "inbox")], double);
    expect(view.steps()).toStrictEqual([]);
    expect(view.asked.task).toBe(0);
  });

  it("без порта шага доска прежняя", async () => {
    const store = createUiStore();
    const load = vi.fn(async () => ({ nodes: [], tasks: [boardTask("t1", "inbox")] }));
    const view = mount(<Board store={store} port={{ load }} onOpenTask={() => undefined} />);
    await settle();
    expect(view.all("[data-task-id] button")).toStrictEqual([]);
  });
});

// T1548 (D1181): сервер ничего не спрашивает при подтверждении. Владелец не настроен — кнопки всё равно есть; у необратимого
// одно обычное «Подтвердить».
describe("без ритуалов", () => {
  const FREE = { ...READY, owner: { state: "unconfigured" } };
  const free = (of: Seen) => {
    const double = portDouble(of);
    double.now.diagnostics = FREE;
    return double;
  };
  const dialog = (view: { host: HTMLElement }) => view.host.querySelector<HTMLElement>('[role="dialog"]');
  const inDialog = (view: { host: HTMLElement }, name: string) => Array.from(dialog(view)!.querySelectorAll("button")).find((b) => b.textContent === name)!;
  beforeEach(() => hearConfirm({ confirm: "none" }));
  afterEach(() => resetConfirm());

  it("владелец не настроен — кнопка шага есть и шлёт команду сразу", async () => {
    const view = await panel(free(seen({ phase: "inbox" })));
    await view.click(view.button("В анализ"));
    expect(view.sent).toHaveLength(1);
    expect(dialog(view)).toBeNull();
  });
  it("прежний режим: тот же ответ диагностики кнопок не даёт", async () => {
    resetConfirm();
    const view = await panel(free(seen({ phase: "inbox" })));
    expect(view.steps()).toStrictEqual([]);
  });
  it("«Принять» в панели — одно окно «Принять»: до нажатия ничего не уходит, отмена не отправляет", async () => {
    const view = await panel(free(seen({ ...passed, reviewComplete: true })));
    await view.click(view.button("Принять"));
    expect(view.sent).toStrictEqual([]);
    await view.click(inDialog(view, "Отмена"));
    expect([dialog(view), view.sent]).toStrictEqual([null, []]);
    await view.click(view.button("Принять"));
    expect(Array.from(dialog(view)!.querySelectorAll("button"), (b) => b.textContent)).toStrictEqual(["Отмена", "Принять"]);
    await view.submitForm();
    expect(view.sent).toStrictEqual([expect.objectContaining({ name: "task.accept" })]);
    expect(dialog(view)).toBeNull();
  });
  it("окно приёмки на карточке — тоже «Принять»", async () => {
    const view = await board([boardTask("t1", "review")], free(seen({ ...passed, reviewComplete: true })));
    await view.click(view.button("Принять"));
    expect(Array.from(dialog(view)!.querySelectorAll("button"), (b) => b.textContent)).toStrictEqual(["Отмена", "Принять"]);
  });
  it("«Остановить попытку» — сначала «Подтвердить»", async () => {
    const view = await panel(free(seen({ phase: "work", attempt: "running" })));
    await view.click(view.button("Остановить попытку"));
    expect(view.sent).toStrictEqual([]);
    expect(dialog(view)!.textContent).toContain("Остановить попытку?");
    await view.click(inDialog(view, "Отмена"));
    expect([dialog(view), view.sent]).toStrictEqual([null, []]);
    await view.click(view.button("Остановить попытку"));
    await view.click(inDialog(view, "Подтвердить"));
    expect(view.sent).toStrictEqual([expect.objectContaining({ name: "request_stop", payload: { attempt_id: "at1" } })]);
    expect(dialog(view)).toBeNull();
  });
});

describe("отчёт прежней попытки не выдаётся за отчёт нынешней (T1564)", () => {
  const previous = { summary: "Старый отчёт", corrupt: false, previousAttempt: true };
  const review = { ...passed, reviewComplete: true };
  const said = (view: { host: HTMLElement }, part: string) => view.host.querySelector(`[data-part="${part}"]`)?.textContent ?? null;

  it("нынешняя сдала без отчёта: это сказано, прежний — отдельно с пометкой", async () => {
    const view = await panel(portDouble(seen({ ...review, reports: [previous] })));
    expect(said(view, "claim")).toBe("Исполнитель сдал без отчёта");
    expect(said(view, "claim-previous")).toBe("Прошлая попытка — Отчёт исполнителя: Старый отчёт");
  });

  it("у нынешней есть отчёт: прежний не показан", async () => {
    const view = await panel(portDouble(seen({ ...review, reports: [{ summary: "Новый", corrupt: false }, previous] })));
    expect([said(view, "claim"), said(view, "claim-previous")]).toStrictEqual(["Отчёт исполнителя: Новый", null]);
  });
});

describe("задача ждёт решения, которое принять нечем (T1565)", () => {
  const blocked = async (over: Partial<Seen>) => {
    const double = portDouble(seen({ phase: "work", blockReason: "decision_pending", ...over }));
    double.now.gate = { allowed: false, reason: "task_blocked" };
    return panel(double);
  };
  const EXIT = "Задача ждёт решения, а принять его в этом окне нечем. Отмените задачу («Отменить» в меню карточки) и заведите новую";

  it.each(["queued", "stopped"])("застрявшая (%s): назван выход, «Повторить» и «устраните причину» нет", async (attempt) => {
    const view = await blocked({ attempt, proven: true, thread: false });
    expect(view.text()).toContain(EXIT);
    expect([view.text().includes("Повторить"), view.text().includes("устраните причину")]).toStrictEqual([false, false]);
  });

  it("потерянная, которую не останавливали: свои два выхода, без «Повторить»", async () => {
    const view = await blocked({ attempt: "lost" });
    expect(view.text()).toContain("«Остановить попытку»");
    expect([view.text().includes("заведите новую"), view.text().includes("Повторить")]).toStrictEqual([false, false]);
  });

  it("другая причина: как было, с «Повторить»", async () => {
    const view = await blocked({ attempt: "queued", thread: false, blockReason: "dependency_open" });
    expect(view.text()).not.toContain(EXIT);
    expect(view.text()).toContain("Повторить");
  });
});

it.each([
  ["other", "Модель этого агента пока не умеет сдавать работу в Империуме. Выберите для агента модель поддерживаемого поставщика"],
  ["claude-code", "Подтвердите Claude Code в настройках запуска задач"],
  [undefined, "Проверьте модель агента и настройки запуска задач"],
] as const)("отказ исполнителю %s на карточке без бесполезного повтора", async (provider, words) => {
  const double = portDouble(seen({ phase: "ready" }));
  const gate = { allowed: false, reason: "executor_not_attested", provider, profileId: "pf2" };
  double.now.gate = gate;
  const navigate = vi.fn();
  const view = await board([boardTask("t1", "ready")], double, navigate);
  expect(view.text()).toContain(words);
  expect(view.text()).not.toContain("Повторить");
  if (provider === undefined) {
    expect(view.text()).not.toContain("Открыть агента");
    expect(view.text()).not.toContain("Открыть настройки запуска");
    await view.click(view.button("Открыть агентов"));
    expect(navigate.mock.calls).toEqual([[{ kind: "agents" }]]);
  } else {
    await view.click(view.button(provider === "other" ? "Открыть агента" : "Открыть настройки запуска"));
    expect(navigate.mock.calls).toEqual([[provider === "other" ? { kind: "agent", profileId: "pf2" } : { kind: "launch" }]]);
  }
});

describe("задача закреплена за прежней версией агента", () => {
  const pinned = (canReassign: boolean, hostId?: string) => {
    const double = portDouble(seen({ phase: "ready", attempt: null }));
    const gate = { allowed: false, reason: "executor_not_attested", provider: "other", profileId: "pf2",
      newer: { revisionId: "revision-2", nodeId: "node-7", hostId, canReassign } };
    double.now.gate = gate;
    return double;
  };
  const action = "Взять новую версию агента";
  it("карточка берёт показанную версию один раз, после перечитывания предлагает запустить", async () => {
    const view = await board([boardTask("t1", "ready")], pinned(true, "host-5"));
    expect(view.text()).toContain("Задача закреплена за прежней версией агента");
    expect(view.text()).not.toContain("Выберите для агента модель поддерживаемого поставщика");
    expect(view.text()).toContain("Если агенту поручали принимать другие задачи, при смене версии это поручение снимется.");
    await view.click(view.button(action));
    await view.click(view.button(action));
    expect(view.sent).toEqual([{ name: "task.assign", scope: { task: "t1" }, expectedRev: 7, commandId: expect.any(String),
      payload: { profile_revision_id: "revision-2", assignee_node_id: "node-7", assignee_host_id: "host-5" } }]);
    view.now.gate = { allowed: true, reason: null };
    await view.reply(ok);
    expect(view.button("Запустить")).toBeTruthy();
    expect(view.text()).not.toContain(action);
  });
  it("в подробностях при потере ответа повторяет тот же запрос без выдуманного хоста", async () => {
    const view = await panel(pinned(true));
    expect(view.text()).toContain("Если агенту поручали принимать другие задачи, при смене версии это поручение снимется.");
    await view.click(view.button(action));
    expect(view.sent[0]?.payload).toStrictEqual({ profile_revision_id: "revision-2", assignee_node_id: "node-7" });
    await view.drop();
    await view.click(view.button(action));
    expect(view.sent[1]).toStrictEqual(view.sent[0]);
  });
  it("после попытки вместо переназначения предлагает создать новую задачу", async () => {
    const double = pinned(false);
    double.now.tasks["t1"] = seen({ phase: "work", attempt: "failed_agent" });
    const view = await panel(double);
    expect(view.text()).toContain("Задача закреплена за прежней версией агента");
    expect(view.text()).toContain("Создайте новую задачу");
    expect(view.text()).not.toContain("Если агенту поручали принимать другие задачи, при смене версии это поручение снимется.");
    expect(view.text()).not.toContain(action);
    expect(view.sent).toEqual([]);
  });
});
