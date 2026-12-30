// @vitest-environment jsdom
// T1558 (D1219): окно под режимы подтверждения поверх настоящего корня — смена режима портом окна и приёмка нажатиями.
// Программа присутствия подставная: системное окно macOS здесь не вызывается.
import { act, type ComponentType } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnerPresence, PresenceAnswer, PresenceAvailability } from "../../src/adapters/bb/owner-presence.ts";
import { ownerConfirmPort } from "../../src/ui/rpc/owner-confirm.ts";
import { sql, unloadAll } from "../support/adapter-bb-kit.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { checked, installed, taskRow } from "../support/installed-world.ts";
import { click, mount, testid, unmountAll, until, showPaneOf } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
  useBbNavigate: () => ({ toThread: () => undefined }),
  experimental_useSidebarThreads: () => ({ status: "ready", threads: [] }),
}));

afterAll(() => disposeStorageHosts());
beforeEach(() => vi.resetModules());
afterEach(async () => {
  unmountAll();
  window.localStorage.clear();
  await unloadAll();
});

/** Подставная проверка присутствия: ответы по очереди; `held` — окно открыто, ответа ещё нет. */
function presence() {
  const state = { available: { available: true } as PresenceAvailability, answers: [] as PresenceAnswer[], asked: [] as string[], held: null as ((answer: PresenceAnswer) => void) | null, hold: false };
  const port: OwnerPresence = {
    available: async () => state.available,
    confirm: (reason) => {
      state.asked.push(reason);
      if (state.hold) return new Promise((resolve) => void (state.held = resolve));
      return Promise.resolve(state.answers.shift() ?? "declined");
    },
  };
  return { state, parts: { presence: port } };
}

/** Задача на проверке, осталась приёмка; окно говорит с настоящим корнем. */
async function world() {
  const touch = presence();
  const w = await installed(false, touch.parts);
  const work = await checked(w);
  const rpc = { call: (method: string, input?: unknown) => w.h.callRpc(method, JSON.parse(JSON.stringify(input ?? {}))) };
  host.rpc = rpc;
  const phase = () => taskRow(w.h, work.mine).phase;
  return { ...w, work, rpc, phase, touch: touch.state, confirm: ownerConfirmPort(rpc) };
}
type Stand = Awaited<ReturnType<typeof world>>;

/** Окно приложения с выбранной задачей в панели справа. */
async function open(w: Stand) {
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let entry: { component: ComponentType; headerContent: ComponentType } | undefined;
  app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
  const { component: Body, headerContent: Header } = entry!;
  mount(<Header />);
  mount(<Body />);
  const card = () => document.querySelector<HTMLElement>(`[data-task-id="${w.work.mine}"]`);
  await until(() => expect(card()).not.toBeNull());
  await click(Array.from(document.querySelectorAll("button")).find(b => b.textContent === "Отдельные задачи"));
  await click(card());
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const find = (where: ParentNode | null, label: string) => Array.from(where?.querySelectorAll("button") ?? [])
    .find((b) => b.textContent === label && b.getAttribute("aria-disabled") !== "true");
  const press = async (where: () => ParentNode | null, label: string) => {
    await until(() => expect(find(where(), label), `${label}: ${where()?.textContent?.slice(0, 200)}`).toBeDefined());
    await showPaneOf(where());
    await click(find(where(), label));
  };
  const pane = () => testid("right-pane");
  const field = () => document.querySelector<HTMLInputElement>('[data-testid="owner-phrase"] input');
  const say = async (phrase: string) => {
    await until(() => expect(field()).not.toBeNull());
    field()!.value = phrase;
    await click(testid("owner-phrase")!.querySelector<HTMLButtonElement>('button[type="submit"]'));
  };
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 200)));
  return { card, dialog, pane, press, say, field, settle };
}

describe("порт режима подтверждения", () => {
  it("читает режим и доступность отпечатка; задаёт фразу, меняет её и выключает только нынешней фразой", async () => {
    const w = await world();
    expect(await w.confirm.read()).toEqual({ ok: true, mode: "none", has_phrase: false, system: { available: true } });
    expect(await w.confirm.set({ mode: "phrase", phrase: " а1 " })).toEqual({ ok: false, code: "phrase_too_short" });
    expect(await w.confirm.set({ mode: "phrase", phrase: "кот семь" })).toEqual({ ok: true, mode: "phrase" });
    expect(await w.confirm.read()).toMatchObject({ mode: "phrase", has_phrase: true });
    expect(await w.confirm.set({ mode: "none" })).toEqual({ ok: false, code: "confirmation_required", method: "phrase" });
    expect(await w.confirm.set({ mode: "none", current: "не та" })).toMatchObject({ ok: false, code: "bad_signature" });
    expect(await w.confirm.set({ mode: "phrase", phrase: "новая фраза", current: "кот семь" })).toEqual({ ok: true, mode: "phrase" });
    expect(await w.confirm.set({ mode: "none", current: "новая фраза" })).toEqual({ ok: true, mode: "none" });
    expect(w.touch.asked).toEqual([]);
  }, 60_000);

  it("забытую фразу сбрасывает окно Mac; отпечаток включают, только когда он есть", async () => {
    const w = await world();
    await w.confirm.set({ mode: "phrase", phrase: "кот семь" });
    expect(await w.confirm.set({ mode: "none", forgot: true })).toEqual({ ok: false, code: "confirmation_declined" });
    w.touch.answers.push("confirmed");
    expect(await w.confirm.set({ mode: "none", forgot: true })).toEqual({ ok: true, mode: "none" });
    w.touch.available = { available: false, reason: "no_device" };
    expect(await w.confirm.set({ mode: "touchid" })).toEqual({ ok: false, code: "presence_unavailable", reason: "no_device" });
    expect(await w.confirm.read()).toMatchObject({ mode: "none", system: { available: false, reason: "no_device" } });
  }, 60_000);
});

describe("повтор смены режима после потерянного ответа (D1228)", () => {
  /** Порт, у которого одна отправка обрывается: до сервера или после записи на нём. */
  async function lossy() {
    const w = await world();
    let drop: "before" | "after" | null = null;
    const sent: unknown[] = [];
    const confirm = ownerConfirmPort({
      call: async (method, input) => {
        if (method !== "owner.confirm.set") return w.rpc.call(method, input);
        sent.push((input as { command_id: string }).command_id);
        const when = drop;
        drop = null;
        if (when === "before") throw new Error("обрыв");
        const answer = await w.rpc.call(method, input);
        if (when === "after") throw new Error("обрыв");
        return answer;
      },
    });
    return { confirm, sent, drop: (when: "before" | "after") => { drop = when; } };
  }

  it("записанная смена фразы: та же просьба уходит тем же command_id и получает ok", async () => {
    const { confirm, sent, drop } = await lossy();
    await confirm.set({ mode: "phrase", phrase: "кот семь" });
    drop("after");
    const change = { mode: "phrase", phrase: "новая фраза", current: "кот семь" } as const;
    expect(await confirm.set(change)).toEqual({ ok: false, code: "unreachable" });
    expect(await confirm.set(change)).toEqual({ ok: true, mode: "phrase" });
    expect(sent[2]).toBe(sent[1]);
    // Ответ получен: следующая смена — новая команда.
    expect(await confirm.set({ mode: "none", current: "новая фраза" })).toEqual({ ok: true, mode: "none" });
    expect(sent[3]).not.toBe(sent[2]);
  }, 60_000);

  it("не дошедшая смена повторяется тем же command_id с подписью нынешней просьбы", async () => {
    const { confirm, sent, drop } = await lossy();
    await confirm.set({ mode: "phrase", phrase: "кот семь" });
    drop("before");
    expect(await confirm.set({ mode: "phrase", phrase: "новая фраза", current: "не та" })).toEqual({ ok: false, code: "unreachable" });
    expect(await confirm.set({ mode: "phrase", phrase: "новая фраза", current: "кот семь" })).toEqual({ ok: true, mode: "phrase" });
    expect(sent[2]).toBe(sent[1]);
  }, 60_000);

  it("другая просьба после потерянного ответа — новая команда", async () => {
    const { confirm, sent, drop } = await lossy();
    await confirm.set({ mode: "phrase", phrase: "кот семь" });
    drop("after");
    await confirm.set({ mode: "phrase", phrase: "новая фраза", current: "кот семь" });
    expect(await confirm.set({ mode: "phrase", phrase: "третья фраза", current: "новая фраза" })).toEqual({ ok: true, mode: "phrase" });
    expect(sent[2]).not.toBe(sent[1]);
  }, 60_000);
});

describe("приёмка в режиме своей фразы", () => {
  it("одно окно «Принять задачу?» с одним полем: неверная фраза — ещё раз, отмена не принимает, верная принимает", async () => {
    const w = await world();
    await w.confirm.set({ mode: "phrase", phrase: "кот семь" });
    const view = await open(w);
    await view.press(view.pane, "Принять");
    await until(() => expect(view.field()).not.toBeNull());
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(view.dialog()!.querySelectorAll("input")).toHaveLength(1);
    expect(view.dialog()!.querySelector("h2, h3, h4")!.textContent).toBe("Принять задачу?");
    await view.press(view.dialog, "Отмена");
    await view.settle();
    expect([view.dialog(), w.phase()]).toEqual([null, "review"]);
    await view.press(view.pane, "Принять");
    await view.say("не та");
    await until(() => expect(view.dialog()?.textContent).toContain("Фраза неверна"));
    expect(w.phase()).toBe("review");
    await view.say("кот семь");
    await until(() => expect(w.phase()).toBe("accepted"));
    expect(w.touch.asked).toEqual([]);
  }, 60_000);

  it("«Остановить попытку» и прочие команды фразу не спрашивают: остановка — через «Подтвердить»", async () => {
    const w = await world();
    await w.confirm.set({ mode: "phrase", phrase: "кот семь" });
    const attempt = () => sql(w.h).get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt WHERE task_id = ?", [w.work.mine])!.execution_state;
    const view = await open(w);
    const before = attempt();
    await view.press(view.pane, "Остановить попытку");
    await view.settle();
    expect([attempt(), view.field()]).toEqual([before, null]);
    await view.press(view.dialog, "Подтвердить");
    await until(() => expect(attempt()).toBe("stop_requested"));
  }, 60_000);
});

describe("приёмка отпечатком", () => {
  async function inTouch() {
    const w = await world();
    expect(await w.confirm.set({ mode: "touchid" })).toEqual({ ok: true, mode: "touchid" });
    return w;
  }

  it("новый отчёт при той же ревизии требует нового нажатия и подтверждения", async () => {
    const w = await inTouch();
    let changed = false;
    host.rpc = { call: async (method, input) => {
      const answer = await w.rpc.call(method, input);
      if (changed && method === "view.task") {
        const reply = answer as { value: { reports: unknown[] } };
        return { ...reply, value: { ...reply.value, reports: [{ summary: "Изменённый отчёт", corrupt: false }] } };
      }
      return answer;
    } };
    w.touch.answers.push("declined", "confirmed");
    const view = await open(w);
    await view.press(view.card, "Принять");
    await view.press(view.dialog, "Принять");
    changed = true;
    await view.press(view.dialog, "Повторить");
    expect(w.touch.asked).toHaveLength(1);
    await until(() => expect(view.dialog()?.textContent).toContain("Изменённый отчёт"));
    expect(view.dialog()?.textContent).toContain("Отчёт обновился, посмотрите ещё раз");
    expect(w.phase()).toBe("review");
    await view.press(view.dialog, "Принять");
    await until(() => expect(w.phase()).toBe("accepted"));
    expect(w.touch.asked).toHaveLength(2);
  }, 60_000);

  it("закрытое ожидание возвращается с карточки без второго запроса", async () => {
    const w = await inTouch();
    w.touch.hold = true;
    const view = await open(w);
    await view.press(view.pane, "Принять");
    await view.press(view.dialog, "Принять");
    await until(() => expect(w.touch.held).not.toBeNull());
    await view.press(view.dialog, "Закрыть");
    expect(view.dialog()).toBeNull();
    await view.press(view.card, "Принять");
    await until(() => expect(view.dialog()?.textContent).toContain("Подтвердите пальцем или паролем на Mac"));
    expect(w.touch.asked).toHaveLength(1);
    expect(view.dialog()?.querySelector("[data-part=accept-project]")?.textContent).toBe("Проект");
    await view.press(view.dialog, "Закрыть");
    await act(async () => w.touch.held!("confirmed"));
    await until(() => expect(w.phase()).toBe("accepted"));
  }, 60_000);

  it("пока окно Mac открыто, окно Империума ждёт; «да» на Mac принимает", async () => {
    const w = await inTouch();
    w.touch.hold = true;
    const view = await open(w);
    await view.press(view.pane, "Принять");
    await view.press(view.dialog, "Принять");
    await until(() => expect(document.body.textContent).toContain("Подтвердите пальцем или паролем на Mac"));
    expect([view.field(), w.phase()]).toEqual([null, "review"]);
    await act(async () => w.touch.held!("confirmed"));
    await until(() => expect(w.phase()).toBe("accepted"));
    await until(() => expect(document.body.textContent).not.toContain("Подтвердите пальцем или паролем на Mac"));
  }, 60_000);

  it("пока окно Mac занято приёмкой, смене режима названо, о чём оно спрашивает", async () => {
    const w = await inTouch();
    w.touch.hold = true;
    const view = await open(w);
    await view.press(view.pane, "Принять");
    await view.press(view.dialog, "Принять");
    await until(() => expect(w.touch.held).not.toBeNull());
    expect(await w.confirm.set({ mode: "none" })).toEqual({ ok: false, code: "confirmation_busy", asking: w.touch.asked[0] });
    await act(async () => w.touch.held!("declined"));
  }, 60_000);

  it.each([
    ["declined", "отклонено, задача осталась на проверке"],
    ["failed", "кно на Mac не ответило или вызов отменён. Повторите"],
  ] as const)("отказ на Mac (%s) назван, задача на проверке", async (answer, words) => {
    const w = await inTouch();
    w.touch.answers.push(answer);
    const view = await open(w);
    await view.press(view.pane, "Принять");
    await view.press(view.dialog, "Принять");
    await until(() => expect(view.dialog()?.textContent).toContain("Задача осталась на проверке"));
    await view.press(view.dialog, "Закрыть");
    await until(() => expect(view.pane()!.textContent).toContain(words));
    expect(w.phase()).toBe("review");
  }, 60_000);

  it("Touch ID пропал — предложена фраза", async () => {
    const w = await inTouch();
    w.touch.answers.push("unavailable");
    const view = await open(w);
    w.touch.available = { available: false, reason: "no_device" };
    await view.press(view.pane, "Принять");
    await view.press(view.dialog, "Принять");
    await until(() => expect(document.body.textContent).toContain("Нет Touch ID — используйте фразу"));
    expect(w.phase()).toBe("review");
  }, 60_000);
});

describe("первая фраза до отправки из панели", () => {
  async function duringRead() {
    const w = await world();
    await w.confirm.set({ mode: "phrase", phrase: "кот семь" });
    const view = await open(w);
    await view.press(view.pane, "Принять");
    await until(() => expect(view.field()).not.toBeNull());
    const send = vi.fn();
    let answer: "changed" | "invalid" | "slow" | "same" = "same";
    let release!: () => void;
    const slow = new Promise<void>(resolve => { release = resolve; });
    host.rpc = { call: async (method, input) => {
      if (method === "task.accept") send();
      const reply = await w.rpc.call(method, input);
      if (method !== "view.task" || answer === "same") return reply;
      if (answer === "invalid") return { ok: true, value: { task: {} } };
      if (answer === "slow") { answer = "same"; await slow; return reply; }
      const result = reply as { value: object };
      return { ...result, value: { ...result.value, reports: [{ summary: "Новый итог", corrupt: false }] } };
    } };
    return { view, send, release, phase: w.phase, read: (next: typeof answer) => { answer = next; } };
  }

  it("отчёт сменился без новой ревизии — ни одной отправки", async () => {
    const { view, send, read, phase } = await duringRead();
    read("changed");
    await view.say("кот семь");
    await until(() => expect(view.dialog()?.textContent).toContain("Новый итог"));
    expect(view.dialog()?.textContent).toContain("Отчёт обновился, посмотрите ещё раз");
    expect(send).not.toHaveBeenCalled();
    expect(phase()).toBe("review");
  }, 60_000);

  it("негодный ответ чтения можно перечитать, принимать по нему нельзя", async () => {
    const { view, send, read, phase } = await duringRead();
    read("invalid");
    await view.say("кот семь");
    await until(() => expect(view.dialog()?.textContent).toContain("Не удалось перечитать задачу"));
    expect(send).not.toHaveBeenCalled();
    expect(phase()).toBe("review");
    read("same");
    await view.press(view.dialog, "Повторить");
    await until(() => expect(phase()).toBe("accepted"));
    expect(send).toHaveBeenCalledOnce();
  }, 60_000);

  it("закрытие сверки исключает отправку после позднего ответа", async () => {
    const { view, send, read, phase, release } = await duringRead();
    read("slow");
    try {
      await view.say("кот семь");
      await until(() => expect(view.dialog()?.textContent).toContain("Проверяем, не изменился ли отчёт…"));
      expect(view.field()).toBeNull();
      await view.press(view.dialog, "Закрыть");
      expect(view.dialog()).toBeNull();
      await until(() => expect(view.pane()?.querySelector('[data-part=step]')?.getAttribute("aria-disabled")).toBe("false"));
    } finally { release(); }
    await view.settle();
    expect(send).not.toHaveBeenCalled();
    expect(phase()).toBe("review");
  }, 60_000);
});
