// @vitest-environment jsdom
// T1519, п. 4: порча и обрезка чтения названы владельцу числом, а не скрыты; потерянный host назначения — на карточке.
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Board } from "../../src/ui/board/board.tsx";
import type { AssignList, BoardActionsPort, BoardPort, BoardSnapshot, BoardTask } from "../../src/ui/ports.ts";
import { createUiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const task = (over: Partial<BoardTask> = {}): BoardTask => ({
  taskId: "t", rev: 4, title: "Разбор", priority: 0, project: { id: "p", name: "web" }, campaign: { id: "c", title: "Запуск" },
  phase: "ready", stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null,
  reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [], ...over,
});
const roots: { root: Root; host: HTMLElement }[] = [];
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

async function show(snapshot: BoardSnapshot, list?: AssignList) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  const port: BoardPort = { load: async () => snapshot };
  const actions: BoardActionsPort | undefined = list === undefined ? undefined : {
    submit: async () => ({ status: "ok", entity_refs: [], event_id: "e" }),
    allowed: async () => ({ create: true, update: false, transition: false, assign: true }),
    createTargets: async () => [],
    assignOptions: async () => list,
  };
  const element: ReactElement = <Board store={createUiStore()} port={port} actions={actions} onOpenTask={() => undefined} />;
  act(() => root.render(element));
  await settle();
  const notes = () => Array.from(host.querySelectorAll('[data-part="snapshot"] p'), (p) => p.textContent);
  return { host, notes, text: () => host.textContent ?? "" };
}

const CLEAN = { corruptTasks: 0, corruptEvents: 0, totalTasks: null };

describe("что чтение не смогло показать", () => {
  it("порча и обрезка — числами", async () => {
    const view = await show({ nodes: [], tasks: [task()], notice: { corruptTasks: 2, corruptEvents: 3, totalTasks: 5001 } });
    expect(view.notes()).toEqual([
      "Задач с повреждёнными связями: 2 — на доске их нет.",
      "Записей журнала с неразборчивыми ссылками: 3.",
      "Показано задач: 1 из 5\u00a0001.",
    ]);
  });
  it("порчи и обрезки нет — сообщения нет; у доски без задач порча всё равно видна", async () => {
    expect((await show({ nodes: [], tasks: [task()], notice: CLEAN })).notes()).toEqual([]);
    expect((await show({ nodes: [], tasks: [task()] })).notes()).toEqual([]);
    expect((await show({ nodes: [], tasks: [], notice: { ...CLEAN, corruptTasks: 1 } })).notes())
      .toEqual(["Задач с повреждёнными связями: 1 — на доске их нет."]);
  });
  it("host назначения не сохранён — сказано на карточке этой задачи, кнопки «Запустить» нет", async () => {
    const view = await show({ nodes: [], tasks: [task({ hostLost: true }), task({ taskId: "t2" })] });
    const lost = Array.from(view.host.querySelectorAll("[data-task-id]"), (card) => card.textContent!.includes("Хост назначения не сохранён, запуск закрыт"));
    expect(lost).toEqual([true, false]);
    expect(view.text()).not.toContain("Запустить");
  });
});

describe("диалог назначения", () => {
  const PAIR = { profileRevisionId: "r1", profileName: "М", nodeId: "n1", hostId: "h1" };
  const open = async (list: AssignList) => {
    const view = await show({ nodes: [], tasks: [task()] }, list);
    const card = view.host.querySelector<HTMLElement>("[data-task-id]")!;
    act(() => {
      card.focus();
      card.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", bubbles: true }));
    });
    await settle();
    return view;
  };

  it("нечитаемые профили и обрезка пар названы числами", async () => {
    const view = await open(Object.assign([PAIR], { corrupt: 2, total: 501 }));
    expect(view.text()).toContain("Профилей, которые не прочитать: 2.");
    expect(view.text()).toContain("Показано пар: 1 из 501.");
  });
  it("пар нет, но профили нечитаемы — названо и то, и другое", async () => {
    const view = await open(Object.assign([], { corrupt: 1, total: 0 }));
    expect([view.text().includes("нет допустимых исполнителей"), view.text().includes("Профилей, которые не прочитать: 1.")]).toEqual([true, true]);
  });
  it("всё читается и всё показано — лишних строк нет", async () => {
    const view = await open(Object.assign([PAIR], { corrupt: 0, total: 1 }));
    expect([view.text().includes("Профилей, которые не прочитать"), view.text().includes("Показано пар")]).toEqual([false, false]);
  });
});
