// @vitest-environment jsdom
// P4-01c, T1558 (D805, D891, D914, D1219): отправка команд из панели и правила клиента RPC. Отправляет то, что отправляют порты
// карточек: `panelCommands(rpc).submit(...)`. Команды уходят без подписи; спрашивают только приёмку.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newCommandId } from "../../src/ui/command-id.ts";
import { resetConfirm } from "../../src/ui/owner/confirm-mode.ts";
import type { PanelCommand } from "../../src/ui/owner/command-sender.ts";
import { createOwnerDesk, type OwnerDesk } from "../../src/ui/owner/desk.ts";
import { panelCommands } from "../../src/ui/rpc/commands.ts";
import { ownerPorts } from "../../src/ui/rpc/owner-ports.ts";
import { answered, PRESENCE_TIMEOUT_MS, RPC_TIMEOUT_MS, sendCommand } from "../../src/ui/rpc/panel-rpc.ts";
import { ImperiumApp } from "../../src/ui/shell/imperium-app.tsx";
import { createUiStore } from "../../src/ui/state/view-state.ts";
import { buttonNamed, click, conflict, createPanel, denied, mount, ok, SERVER, testid, typePhrase, unmountAll, until, type Panel } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Вывод ключа, который тест может придержать: панель закрывают заведомо во время него. */
const derivation = vi.hoisted(() => ({ hold: undefined as Promise<void> | undefined, finished: 0 }));
vi.mock("../../src/ui/owner/phrase.ts", async (original) => {
  const real = await original<typeof import("../../src/ui/owner/phrase.ts")>();
  return {
    ...real,
    phraseSeed: async (...args: Parameters<typeof real.phraseSeed>) => {
      const seed = await real.phraseSeed(...args);
      derivation.finished += 1;
      await derivation.hold;
      return seed;
    },
  };
});

import { operationError } from "../../src/core/application/errors.ts";
import { failed } from "../../src/core/application/result.ts";

const STALE = "Состояние изменилось. Проверьте его и нажмите ещё раз";

afterEach(() => {
  derivation.hold = undefined;
  unmountAll();
  resetConfirm();
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const app = (panel: Panel, desk: OwnerDesk) => mount(<ImperiumApp store={createUiStore()} owner={ownerPorts(panel.rpc)} desk={desk} />);

function start(mode: "none" | "phrase" | "touchid" = "none", desk = createOwnerDesk()) {
  const panel = createPanel();
  panel.confirm = mode;
  const view = app(panel, desk);
  return { panel, desk, view, commands: panelCommands(panel.rpc, desk) };
}

const command = (over: Partial<PanelCommand> = {}): PanelCommand =>
  ({ commandId: newCommandId(), name: "task.transition", scope: { task: "t1" }, payload: { to: "ready" }, expectedRev: 3, ...over });
const accept = (over: Partial<PanelCommand> = {}) =>
  command({ name: "task.accept", scope: { task: "t1", project: "p1", campaign: "k1" }, payload: {}, ...over });
const at = (rev: number | undefined, over: { readonly guarded?: boolean } = {}) => ({ current: () => rev, reload: vi.fn(), recheck: async () => "same" as const, ...over });

const proofs = (panel: Panel, method: string) => panel.of(method).map((body) => body.owner_proof as Record<string, unknown> | undefined);
const ids = (panel: Panel, method: string) => panel.of(method).map((body) => body.command_id);
const notice = () => testid("owner-notice")?.textContent ?? null;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const asking = () => until(() => expect(testid("owner-phrase")).not.toBeNull());
/** Первый Esc в поле только снимает фокус (D1210), второй закрывает окно. */
const escape = async () => {
  for (let press = 0; press < 2; press += 1) {
    await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  }
};

describe("команды уходят без подписи и без вопросов", () => {
  it.each(["none", "phrase", "touchid"] as const)("режим %s: тело — конверт без имени, канала и доказательства; у создания нет expected_rev", async (mode) => {
    const stand = start(mode);
    const created = command({ name: "task.create", scope: { project: "p1", campaign: "k1" }, payload: { title: "x" }, expectedRev: undefined });
    expect(await act(() => stand.commands.submit(created, at(undefined)))).toEqual({ kind: "answer", result: ok() });
    await act(() => stand.commands.submit(command(), at(3)));
    expect(Object.keys(stand.panel.of("task.create")[0]!).sort()).toEqual(["command_id", "payload", "scope"]);
    expect(Object.keys(stand.panel.of("task.transition")[0]!).sort()).toEqual(["command_id", "expected_rev", "payload", "scope"]);
    expect([dialog(), notice()]).toEqual([null, null]);
  });
});

describe("приёмка в режиме фразы", () => {
  it("после отказа сервера — поле фразы; та же команда уходит с доказательством, фраза на сервер не уходит", async () => {
    const stand = start("phrase");
    const sent = accept();
    const outcome = stand.commands.submit(sent, at(3));
    await asking();
    await typePhrase(stand.panel.phrase);
    expect(await act(() => outcome)).toEqual({ kind: "answer", result: ok() });
    expect(ids(stand.panel, "task.accept")).toEqual([sent.commandId, sent.commandId]);
    expect(proofs(stand.panel, "task.accept")[1]).toMatchObject({ kind: "primary", cluster_id: SERVER.cluster, node_id: SERVER.node });
    expect(stand.panel.wire()).not.toContain(stand.panel.phrase);
    expect(dialog()).toBeNull();
  });

  it("нажатие в расчёте на окно: фраза спрашивается до отправки, уходит одна команда", async () => {
    const stand = start("phrase");
    const outcome = stand.commands.submit(accept(), at(3, { guarded: true }));
    await asking();
    expect(stand.panel.of("task.accept")).toEqual([]);
    await typePhrase(stand.panel.phrase);
    expect(await act(() => outcome)).toEqual({ kind: "answer", result: ok() });
    expect(stand.panel.of("task.accept")).toHaveLength(1);
  });

  it("нажатие в расчёте на окно, а сервер уже не спрашивает фразу: не уходит, область перечитана", async () => {
    const stand = start("none");
    const options = at(3, { guarded: true });
    expect(await act(() => stand.commands.submit(accept(), options))).toEqual({ kind: "not_sent", reason: "changed" });
    expect([stand.panel.of("task.accept"), notice(), options.reload.mock.calls.length]).toEqual([[], expect.stringContaining(STALE), 1]);
  });

  it("неверная фраза — сказано, спрашивается снова, следующая подписывает новую команду", async () => {
    const stand = start("phrase");
    const outcome = stand.commands.submit(accept(), at(3, { guarded: true }));
    await asking();
    await typePhrase("не та фраза");
    await until(() => expect(dialog()?.textContent).toContain("Фраза неверна"));
    await typePhrase(stand.panel.phrase);
    expect(await act(() => outcome)).toEqual({ kind: "answer", result: ok() });
    const [first, second] = ids(stand.panel, "task.accept");
    expect(second).not.toBe(first);
  });

  it.each([["«Отмена»", () => click(buttonNamed("Отмена"))], ["Esc", escape]] as const)(
    "%s — не ответ на команду: подписанной отправки и уведомления нет, поле стёрто", async (_name, leave) => {
      const stand = start("phrase");
      const outcome = stand.commands.submit(accept(), at(3, { guarded: true }));
      await asking();
      const field = testid("owner-phrase")!.querySelector("input")!;
      field.value = stand.panel.phrase;
      await leave();
      expect(await act(() => outcome)).toEqual({ kind: "not_sent", reason: "cancelled" });
      expect([stand.panel.of("task.accept"), notice(), field.value]).toEqual([[], null, ""]);
    });

  it("область обновилась, пока вводили фразу: подпись не уходит", async () => {
    const stand = start("phrase");
    let rev = 3;
    const outcome = stand.commands.submit(accept(), { current: () => rev, reload: () => undefined, guarded: true });
    await asking();
    rev = 4;
    await typePhrase(stand.panel.phrase);
    expect(await act(() => outcome)).toEqual({ kind: "not_sent", reason: "changed" });
    expect([stand.panel.of("task.accept"), notice()]).toEqual([[], expect.stringContaining(STALE)]);
  });

  it("то же, когда фразу спросил отказ сервера: подписанная команда не уходит", async () => {
    const stand = start("phrase");
    let rev = 3;
    const outcome = stand.commands.submit(accept(), { current: () => rev, reload: () => undefined });
    await asking();
    rev = 4;
    await typePhrase(stand.panel.phrase);
    expect(await act(() => outcome)).toEqual({ kind: "not_sent", reason: "changed" });
    expect(proofs(stand.panel, "task.accept")).toEqual([undefined]);
  });

  it("тело, изменённое формой во время ввода фразы, не уходит: отправлено то, что было при нажатии", async () => {
    const stand = start("phrase");
    const payload: Record<string, string> = {};
    const outcome = stand.commands.submit(accept({ payload }), at(3, { guarded: true }));
    await asking();
    payload.note = "позже";
    await typePhrase(stand.panel.phrase);
    await act(() => outcome);
    expect(stand.panel.of("task.accept")[0]!.payload).toEqual({});
  });

  it.each(["во время вопроса", "во время вывода ключа"])("панель закрыта %s: подписи и отправки нет", async (when) => {
    const stand = start("phrase");
    const outcome = stand.commands.submit(accept(), at(3, { guarded: true }));
    await asking();
    let release = () => Promise.resolve();
    if (when === "во время вывода ключа") {
      let open!: () => void;
      derivation.hold = new Promise<void>((resolve) => { open = resolve; });
      const before = derivation.finished;
      await typePhrase(stand.panel.phrase);
      await until(() => expect(derivation.finished).toBe(before + 1));
      release = async () => { await act(async () => open()); };
    }
    stand.view.unmount();
    await release();
    expect(await act(() => outcome)).toEqual({ kind: "not_sent", reason: "cancelled" });
    expect(stand.panel.of("task.accept")).toEqual([]);
  });

  it("пока вопрос открыт, повторные нажатия получают тот же исход, а не вторую отправку", async () => {
    const stand = start("phrase");
    const sent = accept();
    const first = stand.commands.submit(sent, at(3, { guarded: true }));
    const second = panelCommands(stand.panel.rpc, stand.desk).submit(sent, at(3, { guarded: true }));
    await asking();
    const third = stand.commands.submit(sent, at(3, { guarded: true }));
    await typePhrase(stand.panel.phrase);
    const answers = await act(() => Promise.all([first, second, third]));
    expect(answers).toEqual([answers[0], answers[0], answers[0]]);
    expect(stand.panel.of("task.accept")).toHaveLength(1);
  });

  it("пауза после пяти неверных названа словами, входа по коду нет", async () => {
    const stand = start("phrase");
    stand.panel.next("task.accept", () => denied("owner_locked"));
    await act(() => stand.commands.submit(accept(), at(3)));
    expect(notice()).toContain("временно заблокировано");
    expect(testid("owner-unlock")).toBeNull();
  });
});

describe("прочее необратимое — «Подтвердить»", () => {
  const stop = () => command({ name: "request_stop", payload: { attempt_id: "a1" } });

  it("«Отмена» — не уходит; «Подтвердить» — уходит без доказательства", async () => {
    const stand = start("phrase");
    const first = stand.commands.submit(stop(), at(3, { guarded: true }));
    await until(() => expect(dialog()).not.toBeNull());
    expect([testid("owner-phrase"), stand.panel.of("request_stop")]).toEqual([null, []]);
    await click(buttonNamed("Отмена"));
    expect(await act(() => first)).toEqual({ kind: "not_sent", reason: "cancelled" });
    const second = stand.commands.submit(stop(), at(3, { guarded: true }));
    await until(() => expect(dialog()).not.toBeNull());
    await click(buttonNamed("Подтвердить"));
    expect(await act(() => second)).toEqual({ kind: "answer", result: ok() });
    expect(stand.panel.of("request_stop")[0]).not.toHaveProperty("owner_proof");
  });
});

describe("окно Mac", () => {
  it("пока приёмка в пути, сказано подтвердить на Mac; ответ убирает окно", async () => {
    const stand = start("touchid");
    let answer!: () => void;
    stand.panel.next("task.accept", () => new Promise((resolve) => { answer = () => resolve(ok()); }));
    await act(() => stand.commands.submit(command(), at(3)));
    const outcome = stand.commands.submit(accept(), at(3));
    await until(() => expect(dialog()?.textContent).toContain("Подтвердите пальцем или паролем на Mac"));
    expect(dialog()!.querySelectorAll("input")).toHaveLength(0);
    expect(buttonNamed("Закрыть")).toBeDefined();
    await act(async () => answer());
    expect(await act(() => outcome)).toEqual({ kind: "answer", result: ok() });
    expect(dialog()).toBeNull();
  });

  it("окно Mac недоступно — причина взята у сервера и предложена фраза", async () => {
    const stand = start("touchid");
    stand.panel.next("task.accept", () => denied("presence_unavailable"));
    stand.panel.next("owner.confirm.read", () => ({ ok: true, mode: "touchid", has_phrase: false, system: { available: false, reason: "no_device" } }));
    await act(() => stand.commands.submit(accept(), at(3)));
    await until(() => expect(notice()).toContain("Нет Touch ID — используйте фразу"));
  });
});

describe("окно Mac занято (D1220)", () => {
  it("названо, о чём оно уже спрашивает", async () => {
    const stand = start("touchid");
    stand.panel.next("task.accept", () => denied("confirmation_busy", { asking: "Империум: задать новую фразу" }));
    const refusal = stand.commands.submit(accept(), at(3));
    await until(() => expect(buttonNamed("Повторить")).toBeDefined());
    await click(buttonNamed("Закрыть"));
    await act(() => refusal);
    expect(notice()).toContain("Уже спрашиваем на Mac: Империум: задать новую фразу. Ответьте в том окне и повторите");
  });

  it("сервер просит окно Mac и на повторе — третьей отправки нет, задача перечитана", async () => {
    const stand = start("touchid");
    stand.panel.next("task.accept", () => denied("confirmation_required", { method: "touchid" }));
    stand.panel.next("task.accept", () => denied("confirmation_required", { method: "touchid" }));
    const options = at(3);
    expect(await act(() => stand.commands.submit(accept(), options))).toEqual({ kind: "answer", result: denied("confirmation_required", { method: "touchid" }) });
    expect([stand.panel.of("task.accept").length, options.reload.mock.calls.length]).toEqual([2, 1]);
  });
});

describe("режим сменили в другом месте (D1228)", () => {
  it.each([["none", "touchid", true], ["touchid", "none", false]] as const)(
    "окно помнит %s, у сервера %s: режим перечитан до приёмки",
    async (remembered, actual, waits) => {
      const stand = start(remembered);
      await act(() => stand.commands.submit(command(), at(3)));
      stand.panel.confirm = actual;
      let answer!: () => void;
      stand.panel.next("task.accept", () => new Promise((resolve) => { answer = () => resolve(ok()); }));
      const outcome = stand.commands.submit(accept(), at(3));
      await until(() => expect(stand.panel.of("task.accept")).toHaveLength(1));
      expect(dialog()?.textContent.includes("Подтвердите пальцем или паролем на Mac") ?? false).toBe(waits);
      await act(async () => answer());
      expect(await act(() => outcome)).toEqual({ kind: "answer", result: ok() });
    });

  it("вторая приёмка получила «занято» — ожидание первой остаётся", async () => {
    const stand = start("touchid");
    let answer!: () => void;
    stand.panel.next("task.accept", () => new Promise((resolve) => { answer = () => resolve(ok()); }));
    stand.panel.next("task.accept", () => denied("confirmation_busy", { asking: "Империум: принять задачу" }));
    await act(() => stand.commands.submit(command(), at(3)));
    const first = stand.commands.submit(accept(), at(3));
    await until(() => expect(stand.panel.of("task.accept")).toHaveLength(1));
    const refusal = stand.commands.submit(accept(), at(3));
    await until(() => expect(buttonNamed("Повторить")).toBeDefined());
    await click(buttonNamed("Закрыть"));
    await act(() => refusal);
    expect(dialog()?.textContent).toContain("Подтвердите пальцем или паролем на Mac");
    await act(async () => answer());
    await act(() => first);
    expect(dialog()).toBeNull();
  });
});

describe("после rev_conflict — новая команда", () => {
  it("ответ отдан как есть, текст и перечитывание; повтор идёт новым command_id", async () => {
    const stand = start();
    stand.panel.next("task.transition", () => conflict());
    const sent = command();
    const options = at(3);
    expect(await act(() => stand.commands.submit(sent, options))).toEqual({ kind: "answer", result: conflict() });
    expect([notice(), options.reload.mock.calls.length]).toEqual([expect.stringContaining(STALE), 1]);
    await act(() => stand.commands.submit(sent, at(3)));
    const [first, second] = ids(stand.panel, "task.transition");
    expect([first, second === first]).toEqual([sent.commandId, false]);
  });

  it("payload_mismatch — тем же текстом, следующая отправка новой командой", async () => {
    const stand = start();
    stand.panel.next("task.transition", () => denied("payload_mismatch"));
    const sent = command();
    await act(() => stand.commands.submit(sent, at(3)));
    expect(notice()).toContain(STALE);
    await act(() => stand.commands.submit(sent, at(3)));
    expect(ids(stand.panel, "task.transition")[1]).not.toBe(sent.commandId);
  });

  it("бросок из перечитывания не отнимает полученный ответ", async () => {
    const stand = start();
    stand.panel.next("task.transition", () => conflict());
    const options = { current: () => 3, reload: vi.fn(() => { throw new Error("форма"); }) };
    expect(await act(() => stand.commands.submit(command(), options))).toEqual({ kind: "answer", result: conflict() });
  });

  it("двойное нажатие — одна отправка; после ответа повтор идёт снова тем же id", async () => {
    const stand = start();
    const sent = command();
    await act(() => Promise.all([stand.commands.submit(sent, at(3)), stand.commands.submit(sent, at(3))]));
    expect(stand.panel.of("task.transition")).toHaveLength(1);
    await act(() => stand.commands.submit(sent, at(3)));
    expect(ids(stand.panel, "task.transition")).toEqual([sent.commandId, sent.commandId]);
  });
});

describe("клиент RPC панели", () => {
  const envelope = { command_id: "01930000-0000-7000-8000-000000000001", name: "task.pause", scope: { task: "t1" }, payload: {} };
  it("сеть: результат не подтверждён, повтор идёт с прежним command_id", async () => {
    const stand = start();
    stand.panel.next("task.transition", () => { throw new Error("offline"); });
    const sent = command();
    expect(await act(() => stand.commands.submit(sent, at(3)))).toEqual({
      kind: "answer",
      result: { status: "unknown", entity_refs: [], event_id: null, error: { code: "no_reply", i18n_key: "owner.error.no_reply", params: {}, retryable: true } },
    });
    await act(() => stand.commands.submit(sent, at(3)));
    expect(ids(stand.panel, "task.transition")).toEqual([sent.commandId, sent.commandId]);
  });
  it.each([["task.pause", RPC_TIMEOUT_MS, 30_000], ["task.accept", PRESENCE_TIMEOUT_MS, 130_000]] as const)(
    "тайм-аут %s: до него ответа нет, после него — не подтверждён", async (name, limit, literal) => {
      vi.useFakeTimers();
      const seen: unknown[] = [];
      void sendCommand({ call: () => new Promise(() => undefined) }, { ...envelope, name }, undefined).then((result) => seen.push(result));
      await vi.advanceTimersByTimeAsync(limit - 1);
      expect(seen).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(seen).toMatchObject([{ status: "unknown", error: { code: "no_reply", retryable: true } }]);
      expect(limit).toBe(literal);
    });
  it("ответ снимает таймер", async () => {
    vi.useFakeTimers();
    await sendCommand({ call: async () => ok() }, envelope, undefined);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("params и retryable отказа отдаются без изменений", async () => {
    const answer = denied("grant_expand_required", { widened_json: '["grant.expand"]', content_hash: "ab" }, true);
    expect(await sendCommand({ call: async () => structuredClone(answer) }, envelope, undefined)).toEqual(answer);
  });
  it("вспомогательный ответ без булева ok — не ответ; с ним отдаётся как есть", async () => {
    for (const answer of [undefined, null, "ok", {}, { ok: "true" }, { ok: 1 }, { status: "ok" }]) {
      await expect(answered({ call: async () => answer }, "owner.confirm.read", {}), JSON.stringify(answer)).rejects.toThrow("no_reply");
    }
    for (const answer of [{ ok: true }, { ok: false, code: "unconfigured" }]) {
      expect(await answered({ call: async () => answer }, "owner.confirm.read", {})).toEqual(answer);
    }
  });
  it("ответ не формы результата — не подтверждён", async () => {
    for (const answer of [undefined, null, "ok", { ok: true }, { status: "ok" }]) {
      expect(await sendCommand({ call: async () => answer }, envelope, undefined)).toMatchObject({ status: "unknown", error: { code: "no_reply" } });
    }
  });
});

describe("продолжение приёмки после ответа сервера", () => {
  it.each([["confirmation_declined", false], ["presence_failed", true], ["confirmation_busy", true]] as const)(
    "%s — повтор только по кнопке, потраченный id заменяется", async (reason, retryable) => {
      const stand = start("touchid");
      stand.panel.next("task.accept", () => denied(reason, {}, retryable));
      const sent = accept();
      const outcome = stand.commands.submit(sent, at(3));
      await until(() => expect(buttonNamed("Повторить")).toBeDefined());
      expect(ids(stand.panel, "task.accept")).toEqual([sent.commandId]);
      await click(buttonNamed("Повторить"));
      expect(await act(() => outcome)).toEqual({ kind: "answer", result: ok() });
      expect(ids(stand.panel, "task.accept")).toHaveLength(2);
      expect(ids(stand.panel, "task.accept")[1] === sent.commandId).toBe(retryable);
    });

  it("закрытие после отказа возвращает форме ответ сервера", async () => {
    const stand = start("touchid");
    const refusal = denied("confirmation_declined");
    stand.panel.next("task.accept", () => refusal);
    const outcome = stand.commands.submit(accept(), at(3));
    await until(() => expect(buttonNamed("Повторить")).toBeDefined());
    await click(buttonNamed("Закрыть"));
    expect(await act(() => outcome)).toEqual({ kind: "answer", result: refusal });
  });

  it.each([true, false])("после закрытия подтвердили на Mac, повторное открытие %s", async (reopen) => {
    const stand = start("touchid");
    let respond!: () => void;
    stand.panel.next("task.accept", () => new Promise(resolve => { respond = () => resolve(ok()); }));
    const sent = accept();
    const outcome = stand.commands.submit(sent, at(3));
    await until(() => expect(buttonNamed("Закрыть")).toBeDefined());
    await click(buttonNamed("Закрыть"));
    expect(dialog()).toBeNull();
    if (reopen) {
      act(() => { expect(stand.commands.submit(sent, at(3))).toBe(outcome); });
      expect(dialog()?.textContent).toContain("Подтвердите пальцем или паролем");
    }
    await act(async () => respond());
    expect(await act(() => outcome)).toEqual({ kind: "answer", result: ok() });
    expect(ids(stand.panel, "task.accept")).toEqual([sent.commandId]);
  });

  it("обрыв ответа — повтор из формы прежним id", async () => {
    const stand = start("touchid");
    stand.panel.next("task.accept", () => { throw Error("offline"); });
    const sent = accept();
    expect(await act(() => stand.commands.submit(sent, at(3)))).toMatchObject({ kind: "answer", result: { status: "unknown" } });
    expect(dialog()).toBeNull();
    await act(() => stand.commands.submit(sent, at(3)));
    expect(ids(stand.panel, "task.accept")).toEqual([sent.commandId, sent.commandId]);
  });

  it("изменённая ревизия останавливает повтор", async () => {
    const stand = start("touchid");
    let rev = 3;
    stand.panel.next("task.accept", () => denied("presence_failed"));
    const options = { ...at(3), current: () => rev };
    const outcome = stand.commands.submit(accept(), options);
    await until(() => expect(buttonNamed("Повторить")).toBeDefined());
    rev = 4;
    await click(buttonNamed("Повторить"));
    expect(await act(() => outcome)).toEqual({ kind: "not_sent", reason: "changed" });
    expect(options.reload).toHaveBeenCalledOnce();
    expect(stand.panel.of("task.accept")).toHaveLength(1);
  });

  it.each([true, false])("пауза по часам сервера, без отправки, размонтирование %s", async (unmount) => {
    const stand = start("phrase");
    const refusal = denied("owner_locked");
    stand.panel.next("task.accept", () => {
      stand.panel.next("owner.session.context", () => ({ ok: true, confirm: "phrase", value: { now: 10000 } }));
      return { ...refusal, error: { ...refusal.error, params: { reason: "owner_locked", locked_until: 11500 } } };
    });
    const outcome = stand.commands.submit(accept(), at(3));
    await until(() => expect(dialog()?.textContent).toContain("2 с"));
    if (unmount) unmountAll();
    else {
      await asking();
      expect(stand.panel.of("task.accept")).toHaveLength(1);
      await click(buttonNamed("Отмена"));
    }
    expect(await act(() => outcome)).toMatchObject({ kind: "answer", result: { status: "rejected" } });
    expect(stand.panel.of("task.accept")).toHaveLength(1);
    expect(dialog()).toBeNull();
  });
});

describe("сверка повторной приёмки", () => {
  it("отказ → повтор → обрыв → форма сохраняет A, B, B", async () => {
    const stand = start("touchid");
    stand.panel.next("task.accept", () => denied("confirmation_declined"));
    const sent = accept();
    const outcome = stand.commands.submit(sent, at(3));
    await until(() => expect(buttonNamed("Повторить")).toBeDefined());
    stand.panel.next("task.accept", () => { throw Error("offline"); });
    await click(buttonNamed("Повторить"));
    expect(await act(() => outcome)).toMatchObject({ kind: "answer", result: { status: "unknown" } });
    const second = ids(stand.panel, "task.accept")[1];
    expect(second).toEqual(expect.any(String));
    expect(second).not.toBe(sent.commandId);
    await act(() => stand.commands.submit(sent, at(3)));
    expect(ids(stand.panel, "task.accept")).toEqual([sent.commandId, second, second]);
  });

  it("панель возвращается к тому же ожиданию Mac", async () => {
    const stand = start("touchid");
    let finish!: () => void;
    stand.panel.next("task.accept", () => new Promise(resolve => { finish = () => resolve(ok()); }));
    const outcome = stand.commands.submit(accept(), at(3));
    await until(() => expect(buttonNamed("Закрыть")).toBeDefined());
    stand.view.unmount();
    app(stand.panel, stand.desk);
    expect(stand.desk.waitingFor("t1")).toBe(true);
    expect(dialog()?.textContent).toContain("Подтвердите пальцем");
    await act(async () => finish());
    expect(await act(() => outcome)).toMatchObject({ kind: "answer", result: { status: "ok" } });
    expect(dialog()).toBeNull();
  });

  it("двойное нажатие не отвечает за вторую задачу", async () => {
    const stand = start("touchid");
    const go = async (id: string) => {
      stand.panel.next("task.accept", () => denied("confirmation_declined"));
      void stand.commands.submit(accept({ scope: { task: id } }), at(3));
      await until(() => expect(ids(stand.panel, "task.accept")).toHaveLength(id === "t1" ? 1 : 2));
    };
    await go("t1");
    await go("t2");
    const retry = buttonNamed("Повторить")!;
    await act(async () => { retry.click(); retry.click(); });
    expect(ids(stand.panel, "task.accept")).toHaveLength(3);
    expect(stand.desk.state().asking?.command.scope.task).toBe("t2");
    await click(buttonNamed("Закрыть"));
  });

  it("без сравнения повтор закрыт", async () => {
    const stand = start("touchid");
    stand.panel.next("task.accept", () => denied("confirmation_declined"));
    const outcome = stand.commands.submit(accept(), { current: () => 3, reload: vi.fn() });
    await until(() => expect(buttonNamed("Повторить")).toBeDefined());
    await click(buttonNamed("Повторить"));
    expect(ids(stand.panel, "task.accept")).toHaveLength(1);
    expect(await act(() => outcome)).toMatchObject({ kind: "not_sent", reason: "changed" });
  });

  it("сбой чтения оставляет выбор и повторно сверяет до синхронной проверки ревизии", async () => {
    const stand = start("touchid");
    const order: string[] = [];
    stand.panel.next("task.accept", () => denied("presence_failed"));
    const recheck = vi.fn(async () => { order.push("чтение"); return "same" as const; }).mockRejectedValueOnce(Error("offline"));
    const outcome = stand.commands.submit(accept(), { ...at(3), recheck, current: () => { order.push("ревизия"); return 3; } });
    await until(() => expect(buttonNamed("Повторить")).toBeDefined());
    order.length = 0;
    await click(buttonNamed("Повторить"));
    expect(dialog()?.textContent).toContain("Не удалось перечитать задачу");
    expect(buttonNamed("Закрыть")).toBeDefined();
    expect(ids(stand.panel, "task.accept")).toHaveLength(1);
    stand.panel.next("task.accept", () => { order.push("отправка"); return ok(); });
    await click(buttonNamed("Повторить"));
    expect(await act(() => outcome)).toMatchObject({ kind: "answer", result: { status: "ok" } });
    expect(order.slice(-3)).toEqual(["чтение", "ревизия", "отправка"]);
  });

  it("после неверной фразы новая проверяется по свежему отчёту", async () => {
    const stand = start("phrase");
    let changed = false;
    const outcome = stand.commands.submit(accept(), { ...at(3, { guarded: true }), recheck: async () => changed ? "changed" : "same" });
    await asking();
    await typePhrase("не та фраза");
    await until(() => expect(dialog()?.textContent).toContain("Фраза неверна"));
    changed = true;
    await typePhrase(stand.panel.phrase);
    expect(await act(() => outcome)).toMatchObject({ kind: "not_sent", reason: "changed" });
    expect(ids(stand.panel, "task.accept")).toHaveLength(1);
  });
});

describe("приёмка по показанному (T1566)", () => {
  const moved = () => failed("rejected", operationError("acceptance_shown_changed"));

  it("сервер отказал «показанное изменилось»: задача перечитывается и спрашивается заново, команда не повторяется", async () => {
    const stand = start("touchid");
    stand.panel.next("task.accept", moved);
    const recheck = vi.fn(async () => "changed" as const);
    const options = { ...at(3), recheck };
    expect(await act(() => stand.commands.submit(accept(), options))).toEqual({ kind: "not_sent", reason: "changed" });
    expect(recheck).toHaveBeenCalledOnce();
    expect(options.reload).toHaveBeenCalled();
    expect(stand.panel.of("task.accept")).toHaveLength(1);
  });

  it("пятая неверная фраза: отсчёт идёт сразу, не на шестой попытке", async () => {
    const stand = start("phrase");
    const refusal = denied("bad_signature");
    stand.panel.next("task.accept", () => {
      stand.panel.next("owner.session.context", () => ({ ok: true, confirm: "phrase", value: { now: 10000 } }));
      return { ...refusal, error: { ...refusal.error, params: { reason: "bad_signature", locked_until: 11500 } } };
    });
    const outcome = stand.commands.submit(accept(), at(3, { guarded: true }));
    await asking();
    await typePhrase("не та фраза");
    await until(() => expect(dialog()?.textContent).toContain("2 с"));
    expect(stand.panel.of("task.accept")).toHaveLength(1);
    await click(buttonNamed("Закрыть"));
    expect(await act(() => outcome)).toMatchObject({ kind: "answer", result: { status: "rejected" } });
    expect(notice()).toContain("временно заблокировано");
  });
});
