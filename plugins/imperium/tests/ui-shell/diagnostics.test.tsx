// @vitest-environment jsdom
// T1531, P4-14 (9), (12), (13): раздел «Диагностика». Литералы — из карточки и листа; порты — двойники.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { Result } from "../../src/core/application/result.ts";
import { DiagnosticsSection } from "../../src/ui/diagnostics/section.tsx";
import type { NodePort, RosterPort, S1Port, SafetyPort } from "../../src/ui/ports.ts";

import { hearConfirm, resetConfirm } from "../../src/ui/owner/confirm-mode.ts";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PRINT = "f".repeat(64);
const PAIRS = [
  ...Array.from({ length: 22 }, (_, i) => ({ channel: "rpc", operation: `op.${i + 1}` })),
  { channel: "tool", operation: "task.transition" }, { channel: "tool", operation: "result.report" },
];
const NODE = { nodeId: "n1", instanceUuid: "u1", identity: "ready", fingerprint: PRINT, admission: null, admitted: false };
const record = (hostId: string, current: boolean, over: object = {}) => ({
  hostId, envMode: "P", isolation: "gateway_only", topologyChecked: false, method: "unavailable", evidenceLevel: "none", at: Date.UTC(2026, 11, 25, 10, 0), current,
  reasons: current ? ["g2_unverified"] : null, unverified: current ? ["os_user_unverified"] : null, ...over,
});
const diagnostics = (over: Record<string, unknown> = {}) => ({
  owner: { state: "configured" },
  start: { outcome: "ready", step: null, reason: null, journal: "ok", reconciled: true, mode: "normal", modeReason: null, storageSafeMode: null, bootId: "b1" },
  pairs: { list: PAIRS, counts: { rpc: 22, cli: 0, tool: 2 }, auxiliary: ["view.diagnostics", "owner.setup"] },
  hold: { held: true, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0, unreadable: [] },
  node: NODE, ownerProofEnabled: false, environment: [record("h1", true), record("h2", false)], environmentPending: false,
  threadsBound: 0, outboxOpen: 0, ...over,
});

const ok: Result = { status: "ok", entity_refs: [], event_id: "e1" };
const refused = (code: string, params: Record<string, string> = {}): Result =>
  ({ status: "rejected", entity_refs: [], event_id: null, error: { code, i18n_key: `error.${code}`, params, retryable: false } });
const unsigned = refused("permission_denied", { reason: "approval_required" });

const roots: Array<{ root: Root; host: HTMLElement }> = [];
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

function show(value: unknown = diagnostics(), failed = false) {
  const sent: { name: "admit" | "probe"; input: unknown }[] = [];
  const ids: string[] = [];
  const answers: ((result: Result) => void)[] = [];
  const send = (name: "admit" | "probe", input: unknown) => {
    sent.push({ name, input });
    return new Promise<Result>((resolve) => answers.push(resolve));
  };
  const node: NodePort = {
    admit: (input, id) => (ids.push(id), send("admit", input)), probeUnsigned: (input, id) => (ids.push(id), send("probe", input)),
  };
  let loads = 0;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  const render = (data: unknown, broken: boolean) => act(() => root.render(
    <DiagnosticsSection read={{ data, failed: broken, load: () => void (loads += 1) }} header={{} as S1Port} safety={{} as SafetyPort}
      roster={{} as Pick<RosterPort, "agents">} node={node} />,
  ));
  render(value, failed);
  const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
  const block = (name: string) => host.querySelector<HTMLElement>(`[data-block="${name}"]`)!;
  const said = (name: string) => (block(name).textContent ?? "").replace(/\u00a0/g, " ");
  const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
  const button = (label: string) => all("button").find((b) => b.textContent === label)!;
  const click = async (target: HTMLElement) => {
    act(() => target.click());
    await settle();
  };
  const reply = async (result: Result) => {
    act(() => answers.at(-1)!(result));
    await settle();
  };
  return { host, sent, ids, render, all, block, said, text, button, click, reply, loads: () => loads };
}

const PROBE = "Проверить отказ без подписи";
const ADMIT = "Допустить собственный узел";
const ACCEPTED = "Команда принята без подписи — остановите прогон";
const CLOSED = "Проверка отказа без подписи и допуск узла — только при открытых операциях владельца.";

it("в блоке запуска одна строка о зависшем проходе, при восстановлении она исчезает", () => {
  const alert = { cause: "pass_hung", since: 0, minutes: 5 };
  const view = show(diagnostics({ dispatcher: { alert } }));
  expect(view.text()).toContain("Диспетчер не отвечает 5 мин. Проход не завершился. Перезагрузите плагин.");
  expect(view.all("[data-part=dispatcher-notice]")).toHaveLength(1);
  view.render(diagnostics({ dispatcher: { alert: null } }), false);
  expect(view.all("[data-part=dispatcher-notice]")).toHaveLength(0);
});

it("блок регистрации показывает отказ вспомогательной регистрации", () => {
  const { pairs } = diagnostics();
  const view = show(diagnostics({ pairs: { ...pairs, warnings: ["Не удалось зарегистрировать команду bb imperium."] } }));
  expect(view.block("registration").querySelector('[role="status"]')?.textContent).toBe("Не удалось зарегистрировать команду bb imperium.");
  expect(view.said("registration")).toContain("RPC: 22");
});

describe("шесть блоков", () => {
  it("в порядке листа; «Запуск» называет исход, журнал и номер запуска", () => {
    const view = show();
    expect(view.all("[data-block] > h3").map((h) => h.textContent)).toEqual(["Запуск", "Регистрация", "Удержание", "Узел", "Владелец", "Среда"]);
    for (const part of ["Исход: ready", "Шаг: нет", "Причина: нет", "Журнал: ok", "Номер запуска: b1"]) expect(view.said("start")).toContain(part);
  });

  it("«Регистрация»: 24 пары строками, инструменты и вспомогательные вызовы отдельно, у CLI и HTTP пар нет", () => {
    const view = show();
    expect(view.all('[data-block="registration"] [data-part="pair"]')).toHaveLength(24);
    for (const part of ["RPC: 22", "Инструменты: 2", "CLI: пар нет", "HTTP: пар нет", "task.transition", "result.report", "view.diagnostics", "owner.setup"]) {
      expect(view.said("registration")).toContain(part);
    }
  });

  it("«Владелец»: состояние ключа и операции по ownerProofEnabled; органа включения в разделе нет", () => {
    const view = show(diagnostics({ owner: { state: "unconfigured" } }));
    expect(view.said("owner")).toContain("Ключ владельца: не настроен");
    expect(view.said("owner")).toContain("Операции владельца: закрыты");
    expect(view.all('[data-block="owner"] button, [data-block="owner"] input')).toEqual([]);
    view.render(diagnostics({ owner: { state: "configured" }, ownerProofEnabled: true }), false);
    expect(view.said("owner")).toContain("Ключ владельца: настроен");
    expect(view.said("owner")).toContain("Операции владельца: открыты");
    // T1547: переключателя в настройках BB нет — окно к нему не отсылает.
    expect(view.said("owner")).not.toContain("настройках плагина");
  });

  it.each([
    ["start", "start"], ["pairs", "registration"], ["hold", "hold"], ["node", "node"],
  ])("раздел %s равен null — «Источник не подключён», кнопок в блоке нет", (section, block) => {
    const view = show(diagnostics({ [section]: null, ownerProofEnabled: true }));
    expect(view.said(block)).toContain("Источник не подключён");
    expect(view.all(`[data-block="${block}"] button`)).toEqual([]);
  });

  it("отсутствующее поле — «неизвестно», а не «в порядке»", () => {
    const view = show({ owner: {}, start: { outcome: "ready" }, pairs: {}, hold: {}, node: {}, environment: "?" });
    for (const [block, part] of [
      ["start", "Журнал: неизвестно"], ["start", "Номер запуска: неизвестно"], ["start", "Шаг: неизвестно"], ["registration", "Список пар: неизвестно"],
      ["hold", "неизвестно"], ["node", "Итог: неизвестно"], ["owner", "Операции владельца: неизвестно"], ["environment", "Записи среды: неизвестно"],
    ] as const) expect(view.said(block)).toContain(part);
    expect(view.text()).not.toContain("снято");
    expect(view.all("button")).toEqual([]);
  });

  it("журнал не проверен (null) — «неизвестно», а не «нет»", () => {
    const view = show(diagnostics({ start: { outcome: "failed", step: "lock", reason: null, journal: null, bootId: "b1" } }));
    expect(view.said("start")).toContain("Журнал: неизвестно");
    expect(view.said("start")).toContain("Шаг: lock");
  });

  it("не прочитана — сказано и есть «Повторить»; не перечитана — сказано, что значения прежние", async () => {
    const view = show(null, true);
    expect(view.text()).toContain("Диагностика не прочитана");
    await view.click(view.button("Повторить"));
    expect(view.loads()).toBe(1);
    view.render(diagnostics(), true);
    expect(view.text()).toContain("Не удалось перечитать: показаны прежние значения");
    expect(view.button("Повторить")).toBeDefined();
  });
});

// Проверка среды, идентичность и старт заканчиваются без команды: перечитать, пока не кончились, больше некому.
describe("незаконченное перечитывается само", () => {
  afterEach(() => vi.useRealTimers());
  it.each<[string, number, Record<string, unknown>]>([
    ["проверка среды идёт", 1, { environmentPending: true }],
    ["идентичность узла ещё не получена", 1, { node: { ...NODE, identity: "pending", fingerprint: null } }],
    ["плагин запускается", 1, { start: { outcome: "starting", step: "lock", reason: null, journal: null, bootId: "b1" } }],
    ["всё закончено", 0, {}],
  ])("%s — чтений за две секунды: %i", (_name, expected, over) => {
    vi.useFakeTimers();
    const view = show(diagnostics(over));
    act(() => void vi.advanceTimersByTime(1_999));
    expect(view.loads()).toBe(0);
    act(() => void vi.advanceTimersByTime(1));
    expect(view.loads()).toBe(expected);
  });
});

describe("«Удержание»", () => {
  it("снятое удержание названо словами и числами", () => {
    const view = show(diagnostics({ hold: { held: false, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0, unreadable: [] } }));
    expect(view.said("hold")).toContain("Удержание снято");
    expect(view.said("hold")).toContain("Ждут отправки: 0, исход неясен: 0");
    expect(view.said("hold")).toContain("Порченые строки: нет");
  });

  it("включено ли удержание, не сказано — «неизвестно», а не «снято», хотя числа есть", () => {
    const view = show(diagnostics({ hold: { pending: 0, unknown: 0, unreadable: [] } }));
    expect(view.said("hold")).toContain("неизвестно");
    expect(view.said("hold")).not.toContain("Удержание снято");
  });

  it("включённое — прежним блоком; порченые строки названы отдельно", () => {
    const view = show(diagnostics({ hold: { held: true, pending: 1, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0, unreadable: ["o9"] } }));
    expect(view.said("hold")).toContain("Удержание эффектов включено");
    expect(view.said("hold")).toContain("Порченые строки: o9");
  });
});

describe("«Узел»", () => {
  it("идентификаторы, состояние, отпечаток, допуск и итог", () => {
    const view = show();
    for (const part of ["Идентификатор узла: n1", "Идентификатор экземпляра: u1", "Идентичность: готова", `Отпечаток ключа: ${PRINT}`, "Запись допуска: нет", "Итог: не допущен"]) {
      expect(view.said("node")).toContain(part);
    }
  });

  it("операции открыты: проба шлёт команду без подписи и называет отказ; узел остаётся недопущенным", async () => {
    const view = show(diagnostics({ ownerProofEnabled: true }));
    await view.click(view.button(PROBE));
    expect(view.sent).toEqual([{ name: "probe", input: { nodeId: "n1", fingerprint: PRINT } }]);
    // Сервер принимает только UUIDv7: другой идентификатор он называет неверно составленной командой.
    expect(view.ids).toEqual([expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)]);
    await view.reply(unsigned);
    expect(view.said("node")).toContain("Отказ без подписи: Требуется подтверждение владельца");
    expect(view.said("node")).not.toContain("Проба не удалась");
    expect(view.text()).not.toContain(ACCEPTED);
    expect(view.said("node")).toContain("Итог: не допущен");
  });

  // D1111: при закрытых операциях сервер тем же кодом отказывает и подписанной команде — проба ничего не доказывает.
  it.each([
    ["операции закрыты", { ownerProofEnabled: false }],
    ["открыты ли операции, не сказано", { ownerProofEnabled: undefined }],
  ])("%s — вместо кнопок сказано, почему их нет", (_name, over) => {
    const view = show(diagnostics(over));
    expect([view.button(PROBE), view.button(ADMIT)]).toEqual([undefined, undefined]);
    expect(view.said("node")).toContain(CLOSED);
    expect(view.said("node")).not.toContain("настройках плагина");
  });

  it.each([
    ["не настроен, операции закрыты", { owner: { state: "unconfigured" }, ownerProofEnabled: false }],
    ["не настроен, операции включены заранее", { owner: { state: "unconfigured" }, ownerProofEnabled: true }],
    ["ключ отозван", { owner: { state: "no_active_credential" }, ownerProofEnabled: true }],
    ["состояние ключа не названо", { owner: {}, ownerProofEnabled: true }],
  ])("владелец: %s — кнопок команд в «Узле» нет", (_name, over) => {
    const view = show(diagnostics(over));
    expect(view.all('[data-block="node"] button')).toEqual([]);
  });

  it("узел допущен — ни кнопок, ни слов о том, почему их нет", () => {
    const view = show(diagnostics({ node: { ...NODE, admitted: true } }));
    expect(view.all('[data-block="node"] button')).toEqual([]);
    expect(view.said("node")).not.toContain(CLOSED);
  });

  it("допущен ли узел, не сказано — кнопок допуска нет и при известном отпечатке", () => {
    const view = show(diagnostics({ ownerProofEnabled: true, node: { ...NODE, admitted: undefined } }));
    expect([view.button(PROBE), view.button(ADMIT)]).toEqual([undefined, undefined]);
    expect(view.said("node")).toContain("Итог: неизвестно");
  });

  // D1093: успех пробы — только отказ из-за подписи.
  it.each<[string, Result]>([
    ["нет права", refused("permission_denied", { reason: "not_granted" })],
    ["не тот канал", refused("permission_denied", { reason: "transport_not_allowed" })],
    ["нет среды", refused("permission_denied", { reason: "env_mode_required" })],
    ["причина не названа", refused("permission_denied")],
    ["команда составлена неверно", refused("invalid_input")],
    ["запуск не прошёл сверку", refused("not_ready")],
  ])("отказ не из-за подписи (%s) — «Проба не удалась», не успех", async (_name, answer) => {
    const view = show(diagnostics({ ownerProofEnabled: true }));
    await view.click(view.button(PROBE));
    await view.reply(answer);
    const said = view.host.querySelector('[data-block="node"] [data-part="probe-failed"]')!;
    expect(said.textContent).toContain("Проба не удалась: ");
    expect(said.getAttribute("role")).toBe("alert");
    expect(view.said("node")).not.toContain("Отказ без подписи");
    expect(view.text()).not.toContain(ACCEPTED);
  });

  it("команда без подписи принята — красная строка", async () => {
    const view = show(diagnostics({ ownerProofEnabled: true }));
    await view.click(view.button(PROBE));
    await view.reply(ok);
    expect(view.host.querySelector('[data-block="node"] [data-part="accepted"]')!.textContent).toBe(ACCEPTED);
  });

  it("операции открыты: окно показывает отпечаток, после подтверждения — одна команда допуска", async () => {
    const view = show(diagnostics({ ownerProofEnabled: true }));
    await view.click(view.button(ADMIT));
    expect(view.sent).toEqual([]);
    const dialog = view.host.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog.textContent).toContain(PRINT);
    await view.click(Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Подписать")!);
    expect(view.sent).toEqual([{ name: "admit", input: { nodeId: "n1", fingerprint: PRINT } }]);
    expect(view.host.querySelector('[role="dialog"]')).toBeNull();
    await view.reply(refused("already_admitted"));
    expect(view.said("node")).toContain("Узел уже допущен");
  });

  it("отмена окна допуска — команд нет, фокус на кнопке", async () => {
    const view = show(diagnostics({ ownerProofEnabled: true }));
    await view.click(view.button(ADMIT));
    await view.click(view.button("Отмена"));
    expect(view.sent).toEqual([]);
    expect(document.activeElement).toBe(view.button(ADMIT));
  });

  it.each([
    ["допущен", { admitted: true }], ["идентичность не готова", { identity: "pending", fingerprint: null }],
  ])("%s — кнопок допуска нет", (_name, over) => {
    const view = show(diagnostics({ ownerProofEnabled: true, node: { ...NODE, ...over } }));
    expect(view.button(ADMIT)).toBeUndefined();
    expect(view.button(PROBE)).toBeUndefined();
  });
});

describe("«Среда»", () => {
  it("текущий запуск: режим П, не гарантировано, причины и непроверенное словами, время; прошлая запись — в истории", () => {
    const view = show();
    const now = view.block("environment").querySelector('[data-part="current"]')!.textContent!.replace(/\u00a0/g, " ");
    for (const part of ["h1", "режим «П»", "не гарантировано", "Изоляция: gateway_only", "Причины: Условия режима «Г» не проверены", "Не проверено: Пользователь ОС процесса не проверен", "25.12.2026"]) {
      expect(now).toContain(part);
    }
    expect(now).not.toContain("h2");
    const history = view.block("environment").querySelector('[data-part="history"]')!.textContent!;
    expect(history).toContain("h2");
    expect(history).toContain("запись прошлого запуска, для решений не используется");
    // Причины и непроверенное — только у записи этого запуска.
    expect(history).not.toContain("Причины");
  });

  it("незнакомый код причины показан кодом; причин нет в ответе — «неизвестно»", () => {
    const view = show(diagnostics({ environment: [record("h1", true, { reasons: ["new_code", "probe_failed:files"], unverified: null })] }));
    expect(view.said("environment")).toContain("Причина с кодом new_code");
    expect(view.said("environment")).toContain("Проверка не выполнена: files");
    expect(view.said("environment")).toContain("Не проверено: неизвестно");
  });

  it.each([
    [{ environment: [], environmentPending: true }, "Проверка среды идёт"],
    [{ environment: [], environmentPending: false }, "Записи среды этого запуска нет: запуск закрыт"],
    [{ environment: [record("h2", false)], environmentPending: false }, "Записи среды этого запуска нет: запуск закрыт"],
    [{ environment: [], environmentPending: null }, "Идёт ли проверка среды: неизвестно"],
  ])("без текущих записей: %o", (over, said) => {
    expect(show(diagnostics(over)).said("environment")).toContain(said);
  });
});

describe("фокус после снятия удержания (T1537)", () => {
  const held = () => diagnostics({ ownerProofEnabled: true, node: { ...NODE, admitted: true } });
  const released = () => diagnostics({ ownerProofEnabled: true, node: { ...NODE, admitted: true }, hold: { held: false, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0, unreadable: [] } });

  it("кнопка исчезла вместе с удержанием — фокус на заголовке блока «Удержание», а не на странице", () => {
    const view = show(held());
    // Окно снятия, закрываясь, возвращает фокус на эту кнопку; потом приходит чтение без удержания.
    view.button("Снять удержание").focus();
    view.render(released(), false);
    expect(view.button("Снять удержание")).toBeUndefined();
    expect(document.activeElement).toBe(view.block("hold").querySelector("h3"));
    expect(document.activeElement!.textContent).toBe("Удержание");
  });

  it("фокус был не в блоке — перечитывание его не переносит", () => {
    const view = show(held());
    const elsewhere = view.block("registration").querySelector("summary")!;
    elsewhere.focus();
    view.render(released(), false);
    expect(document.activeElement).toBe(elsewhere);
  });
});

// T1548: сервер не спрашивает подтверждения — допуск узла и проверка отказа без подписи не нужны, ключ владельца тоже; снимать
// удержание предлагается только когда есть что удерживать.
describe("«Диагностика» без ритуалов", () => {
  beforeEach(() => hearConfirm({ confirm: "none" }));
  afterEach(() => resetConfirm());
  const open = (over: Record<string, unknown> = {}) => show(diagnostics({ ownerProofEnabled: true, ...over }));

  it("узел не допущен — кнопок допуска и проверки нет, и об операциях владельца не говорится", () => {
    const view = open({ node: { ...NODE, admitted: false } });
    expect(view.button("Допустить собственный узел")).toBeUndefined();
    expect(view.button("Проверить отказ без подписи")).toBeUndefined();
    expect(view.said("node")).not.toContain("операциях владельца");
    expect(view.host.querySelector('[data-block="owner"]')).toBeNull();
  });
  const held = (over: Record<string, unknown>) => ({ held: true, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0, unreadable: [], ...over });
  it("удержанных намерений нет — кнопки снятия нет", () => {
    expect(open({ node: { ...NODE, admitted: true }, hold: held({}) }).button("Снять удержание")).toBeUndefined();
  });
  it("есть удержанное намерение — кнопки снятия тоже нет: его продолжают на «Доске» (D1186)", () => {
    expect(open({ node: { ...NODE, admitted: true }, hold: held({ pending: 1, heldIds: ["e1"], heldCount: 1 }) }).button("Снять удержание")).toBeUndefined();
  });
});

describe("confirm: none — без слов о подписи, ключе и допуске (D1193)", () => {
  afterEach(resetConfirm);
  const RITUAL = /(^|[^а-яё])(подпис|ключ|фраз|отпечат|допущ|допуск)|не гарантирован/i;
  const held = { held: true, pending: 1, unknown: 0, heldIds: ["o1"], heldHash: "h0", heldCount: 1, unreadable: [] };

  it("узел без отпечатка, записи допуска и итога; среда без пометки; удержание без отпечатка списка", () => {
    hearConfirm({ confirm: "none" });
    const view = show(diagnostics({ ownerProofEnabled: true, hold: held }));
    expect(view.said("node")).toContain("Идентификатор узла: n1");
    expect(view.said("environment")).toContain("режим");
    for (const block of ["node", "hold", "environment"]) expect(view.said(block), block).not.toMatch(RITUAL);
    expect(view.said("hold")).toContain("Пока нельзя: этот компьютер ещё не готов");
    expect(view.all('[data-block="owner"]')).toEqual([]);
  });
});
