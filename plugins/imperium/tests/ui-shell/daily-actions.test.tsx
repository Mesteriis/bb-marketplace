// @vitest-environment jsdom
// T1552: пункты меню карточки по состоянию задачи, окно замечания и отмена; порты — двойники.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Result } from "../../src/core/application/result.ts";
import { Board } from "../../src/ui/board/board.tsx";
import { rejectDraft, ReturnToWork } from "../../src/ui/board/return-action.tsx";
import { hearConfirm, resetConfirm } from "../../src/ui/owner/confirm-mode.ts";
import type { BoardActionsPort, BoardAllowed, BoardCommand, BoardPort, BoardTask, CancelAnswer } from "../../src/ui/ports.ts";
import { createUiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function task(over: Partial<BoardTask> = {}): BoardTask {
  return {
    taskId: "t", rev: 4, title: "Разбор", priority: 0, project: { id: "p", name: "web" }, campaign: { id: "c", title: "Запуск" },
    phase: "ready", stageName: null, availability: "runnable", blockReason: null, assignee: null, attempt: null,
    reviewComplete: false, evidenceComplete: false, lastEvent: null, requirementCodes: [], ...over,
  };
}

const MANAGE: BoardAllowed = { create: true, update: true, transition: false, assign: false, manage: true };
const ok: Result = { status: "ok", entity_refs: [], new_rev: 5, event_id: "e1" };

const roots: Array<{ root: Root; host: HTMLElement }> = [];
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  resetConfirm();
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
const all = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector));
const items = () => all('[role="menuitem"]').map((el) => el.textContent);
const click = (el: Element | null | undefined) => act(async () => (el as HTMLElement).click());
const button = (name: string) => all("button").find((el) => el.textContent === name);
const type = (el: HTMLTextAreaElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});

async function boardWith(row: BoardTask, over: { allowed?: BoardAllowed; cancel?: (taskId: string, stopping?: () => void) => Promise<CancelAnswer> } = {}) {
  const sent: BoardCommand[] = [];
  const cancelled: string[] = [];
  const actions: BoardActionsPort = {
    submit: async (command) => (sent.push(command), ok),
    allowed: async () => over.allowed ?? MANAGE,
    createTargets: async () => [],
    assignOptions: async () => [],
    cancel: over.cancel ?? (async (taskId) => (cancelled.push(taskId), { kind: "cancelled" })),
  };
  const port: BoardPort = { load: async () => ({ nodes: [], tasks: [row] }) };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  act(() => root.render(<Board store={createUiStore()} port={port} actions={actions} onOpenTask={() => undefined} />));
  await settle();
  const open = () => click(document.querySelector('[data-part="menu-button"]'));
  const choose = async (name: string) => {
    await open();
    await click(all('[role="menuitem"]').find((el) => el.textContent === name));
    await settle();
  };
  return { sent, cancelled, open, choose };
}

describe("меню карточки: ежедневные действия", () => {
  it.each([
    [{ phase: "ready" }, ["Изменить…", "Отменить"]],
    [{ phase: "review" }, ["Изменить…", "Вернуть на доработку…", "Отменить"]],
    [{ phase: "accepted" }, ["Изменить…", "В архив"]],
  ] as const)("%j — %j", async (over, expected) => {
    const view = await boardWith(task(over as Partial<BoardTask>));
    await view.open();
    expect(items()).toEqual(expected);
  });

  it("без разрешения новых пунктов нет", async () => {
    const view = await boardWith(task({ phase: "review" }), { allowed: { create: true, update: true, transition: false, assign: false } });
    await view.open();
    expect(items()).toEqual(["Изменить…"]);
  });

  it("«В архив» шлёт одну команду с увиденной ревизией", async () => {
    const view = await boardWith(task({ phase: "accepted" }));
    await view.choose("В архив");
    await click(button("Подтвердить"));
    await settle();
    expect(view.sent).toMatchObject([{ name: "task.archive", scope: { task: "t" }, expectedRev: 4, payload: {} }]);
    expect(view.sent).toHaveLength(1);
  });

  it("возврат: без замечания не уходит, с замечанием уходит оно же", async () => {
    const view = await boardWith(task({ phase: "review" }));
    await view.choose("Вернуть на доработку…");
    await click(button("Вернуть"));
    expect(view.sent).toEqual([]);
    await type(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!, "  Нет теста пустого списка ");
    await click(button("Вернуть"));
    await settle();
    expect(view.sent).toMatchObject([{ name: "review.reject", scope: { task: "t" }, expectedRev: 4, payload: { comment: "Нет теста пустого списка" } }]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("пока ждём остановку, сказано это и что будет, если закрыть окно", async () => {
    const view = await boardWith(task({ phase: "work" }), { cancel: (_id, stopping) => (stopping!(), new Promise(() => undefined)) });
    await view.choose("Отменить");
    await click(button("Подтвердить"));
    expect(document.querySelector('[data-testid="board"]')!.textContent).toContain("Останавливаем исполнителя… Если закрыть окно, задача останется остановленной, но не отменённой.");
    expect(document.querySelector('[data-part="menu-button"]')!.getAttribute("aria-disabled")).toBe("true");
  });

  it("«Отменить» зовёт отмену порта; пока она идёт, это видно и меню закрыто", async () => {
    let finish!: (answer: CancelAnswer) => void;
    const view = await boardWith(task({ phase: "work" }), { cancel: () => new Promise((resolve) => (finish = resolve)) });
    await view.choose("Отменить");
    await click(button("Подтвердить"));
    expect(document.querySelector('[data-testid="board"]')!.textContent).toContain("Отменяется…");
    expect(document.querySelector('[data-part="menu-button"]')!.getAttribute("aria-disabled")).toBe("true");
    await act(async () => finish({ kind: "cancelled" }));
    await settle();
    expect(document.querySelector('[data-testid="board"]')!.textContent).not.toContain("Отменяется");
  });

  it("остановка не подтверждена — сказано, что задача не отменена; сообщение закрывается", async () => {
    const view = await boardWith(task({ phase: "work" }), { cancel: async () => ({ kind: "notStopped" }) });
    await view.choose("Отменить");
    await click(button("Подтвердить"));
    const alert = () => all('[role="alert"]').map((el) => el.textContent).join(" ");
    expect(alert()).toContain("BB не подтвердил остановку — задача не отменена");
    await click(button("Закрыть"));
    expect(alert()).not.toContain("не отменена");
  });

  it("отказ отмены называет причину", async () => {
    const error = { code: "rev_conflict", i18n_key: "error.rev_conflict", params: {}, retryable: false };
    const view = await boardWith(task({ phase: "work" }), { cancel: async () => ({ kind: "refused", error }) });
    await view.choose("Отменить");
    await click(button("Подтвердить"));
    expect(all('[role="alert"]').map((el) => el.textContent).join(" ")).toContain("Задача не отменена:");
  });
});

describe("необратимое — всегда с одним «Подтвердить» (T1552-r1, D1228)", () => {
  const dialog = () => document.querySelector('[role="dialog"]');

  it("«Отменить»: окно, «Отмена» ничего не шлёт, «Подтвердить» отменяет один раз", async () => {
    hearConfirm({ confirm: "none" });
    const view = await boardWith(task({ phase: "work" }));
    await view.choose("Отменить");
    expect(dialog()!.textContent).toContain("Отменить задачу?");
    await click(button("Отмена"));
    expect([dialog(), view.cancelled]).toEqual([null, []]);
    await view.choose("Отменить");
    await click(button("Подтвердить"));
    await settle();
    expect([dialog(), view.cancelled]).toEqual([null, ["t"]]);
  });

  it("«В архив»: сказано, что вернуть нельзя; команда уходит после «Подтвердить»", async () => {
    hearConfirm({ confirm: "none" });
    const view = await boardWith(task({ phase: "accepted" }));
    await view.choose("В архив");
    expect(dialog()!.textContent).toContain("Вернуть её из архива нельзя");
    expect(view.sent).toEqual([]);
    await click(button("Подтвердить"));
    await settle();
    expect(view.sent).toMatchObject([{ name: "task.archive", scope: { task: "t" }, expectedRev: 4 }]);
    expect(view.sent).toHaveLength(1);
  });

  // D1228: режим мог быть ещё не прочитан (первый ответ потерян) — одно нажатие не отменяет и не убирает задачу.
  it.each([
    ["режим не прочитан", () => {}],
    ["с фразой", () => hearConfirm({ confirm: "phrase" })],
  ] as const)("%s: окно стоит перед обоими действиями", async (_name, mode) => {
    mode();
    const work = await boardWith(task({ phase: "work" }));
    await work.choose("Отменить");
    expect(dialog()!.textContent).toContain("Отменить задачу?");
    expect(work.cancelled).toEqual([]);
    await click(button("Подтвердить"));
    await settle();
    expect(work.cancelled).toEqual(["t"]);
  });

  it("режим не прочитан: «В архив» без «Подтвердить» ничего не шлёт", async () => {
    const view = await boardWith(task({ phase: "accepted" }));
    await view.choose("В архив");
    expect([dialog()!.textContent!.includes("Вернуть её из архива нельзя"), view.sent]).toEqual([true, []]);
    await click(button("Подтвердить"));
    await settle();
    expect(view.sent).toMatchObject([{ name: "task.archive" }]);
  });
});

describe("кнопка возврата для панели задачи (T1551)", () => {
  it("открывает окно замечания и отдаёт текст; занятая — не открывается", async () => {
    const notes: string[] = [];
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push({ root, host });
    act(() => root.render(<ReturnToWork taskId="t" busy onSend={(note) => void notes.push(note)} />));
    await click(button("Вернуть на доработку"));
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    act(() => root.render(<ReturnToWork taskId="t" busy={false} onSend={(note) => void notes.push(note)} />));
    await click(button("Вернуть на доработку"));
    await type(document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')!, "Поправить заголовок");
    await click(button("Вернуть"));
    expect(notes).toEqual(["Поправить заголовок"]);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("команда возврата — задача, увиденная ревизия, замечание", () => {
    expect(rejectDraft({ id: "t1", projectId: "p1", campaignId: "c1", rev: 7 }, "Ещё раз")).toEqual({
      name: "review.reject", scope: { task: "t1" }, expectedRev: 7, payload: { comment: "Ещё раз" },
    });
  });
});
