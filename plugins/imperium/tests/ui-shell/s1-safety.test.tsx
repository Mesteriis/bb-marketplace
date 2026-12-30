// @vitest-environment jsdom
// T1524, P4-14 (9)(в), (10), (11), (12): «Заморозить запуски» в шапке и блок «Удержание» раздела «Диагностика» (T1531).
// Литералы — из карточки; порты — двойники.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Result } from "../../src/core/application/result.ts";
import { NotSent } from "../../src/ui/not-sent.ts";
import type { CampaignFreeze, LaunchFreeze, ProjectsPort, RosterPort, S1Port, SafetyPort, TeamView } from "../../src/ui/ports.ts";
import { hearConfirm, resetConfirm } from "../../src/ui/owner/confirm-mode.ts";
import { HeaderStatus } from "../../src/ui/s1/header-status.tsx";
import { safetyCommandsOf } from "../../src/ui/s1/safety-commands.ts";
import { HoldSection } from "../../src/ui/s1/safety-slice.tsx";
import { createUiStore, type UiStore } from "../../src/ui/state/view-state.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const RISK = "Исполнитель технически не ограничен своей рабочей копией: процесс агента идёт от пользователя владельца и может читать и изменять файлы за её пределами; в режиме accept-edits правки файлов выполняются без вопроса. Империум этого не предотвращает и не обнаруживает: режим среды — П, «не гарантировано», изоляция не доказана. Поручение уходит исполнителю в момент создания треда — проверка через 120 секунд это не отменяет. Владелец подтверждает, что выделенный проект лежит в отдельной папке без рабочих данных и что он готов наблюдать тред и остановить его.";

const TEAM: TeamView = {
  executors: { limit: 1, live: 0 }, reviewers: { limit: 1, live: null }, invalid: [],
  launch: { permissionMode: "accept-edits", allowedProjects: ["bbp1"], attestedProviders: ["claude-code"] },
};
const START = { outcome: "ready", reason: null, journal: "ok", reconciled: true, mode: "normal", modeReason: null, storageSafeMode: null, bootId: "b1" };
const HOLD = { held: true, pending: 0, unknown: 0, heldIds: [] as string[], heldHash: "h0", heldCount: 0, unreadable: [] as string[], stopRequests: 0 };
const ENVIRONMENT = [
  { hostId: "h1", envMode: "accept-edits", isolation: "advisory", topologyChecked: false, method: null, evidenceLevel: null, at: 1, current: true },
  { hostId: "h-old", envMode: "accept-edits", isolation: "advisory", topologyChecked: true, method: null, evidenceLevel: null, at: 0, current: false },
];
const diagnostics = (over: Record<string, unknown> = {}) =>
  ({ start: START, hold: HOLD, node: { nodeId: "n1", admitted: true }, ownerProofEnabled: true, environment: ENVIRONMENT, ...over });
const CAMPAIGN: CampaignFreeze = { campaignId: "c1", title: "Прогон S1", frozen: false };

const ok: Result = { status: "ok", entity_refs: [], event_id: "e1" };
const refused: Result = { status: "rejected", entity_refs: [], event_id: null, error: { code: "campaign_not_found", i18n_key: "error.campaign_not_found", params: { id: "c1" }, retryable: false } };

function doubles() {
  const now = { diagnostics: diagnostics() as unknown, campaigns: [CAMPAIGN] as readonly LaunchFreeze[] | Error, team: TEAM as unknown, agents: undefined as unknown, projects: undefined as unknown };
  const sent: { name: "freeze" | "thaw" | "release"; input: unknown; commandId: string }[] = [];
  const waiting: { resolve: (result: Result) => void; reject: (error: Error) => void }[] = [];
  const command = (name: "freeze" | "thaw" | "release", input: unknown, commandId: string) => {
    sent.push({ name, input, commandId });
    return new Promise<Result>((resolve, reject) => waiting.push({ resolve, reject }));
  };
  const port: S1Port = {
    team: async () => now.team as TeamView,
    setTeam: async () => ok,
    setLaunch: async () => ok,
    diagnostics: async () => {
      if (now.diagnostics instanceof Error) throw now.diagnostics;
      return now.diagnostics;
    },
    launchGate: async () => ({ allowed: true, reason: null }),
    workspace: async () => ({ spend: null }),
  };
  const safety: SafetyPort = {
    campaigns: async () => {
      if (now.campaigns instanceof Error) throw now.campaigns;
      return now.campaigns;
    },
    freeze: (campaignId, commandId) => command("freeze", campaignId, commandId),
    thaw: (scope, commandId) => command("thaw", scope, commandId),
    release: (input, commandId) => command("release", input, commandId),
  };
  const roster: Pick<RosterPort, "agents"> = {
    agents: async () => (now.agents !== undefined ? (now.agents as never) : [{
      profileId: "pf1", profileRev: 2, name: "Механик-1", slug: "p-1", department: "mechanicus", kind: "specialist", archived: false,
      publishedRevId: "rv1", revisions: [{ id: "rv1", revNo: 1, state: "published" }],
      current: { roleId: "r1", model: { providerId: "claude-code", modelId: "claude-sonnet-5-6" }, tools: [] },
    }]),
  };
  const binding = (bindingId: string, bbProjectId: string, state: "active" | "unbound") =>
    ({ bindingId, rev: 1, nodeId: "n1", bbProjectId, state, refState: "ok" as const, repository: null });
  const projects: Pick<ProjectsPort, "list"> = {
    list: async () => {
      if (now.projects instanceof Error) throw now.projects;
      return now.projects !== undefined ? (now.projects as never) : {
        nodes: [], projects: [
          { projectId: "p1", name: "web", rev: 1, bindings: [binding("b1", "bbp1", "active")] },
          { projectId: "p9", name: "old", rev: 1, bindings: [binding("b9", "bbp2", "unbound")] },
        ],
      };
    },
  };
  return { now, sent, waiting, port, safety, roster, projects };
}

const roots: Array<{ root: Root; host: HTMLElement }> = [];
beforeEach(() => window.localStorage.clear());
afterEach(() => {
  for (const { root, host } of roots.splice(0)) {
    act(() => root.unmount());
    host.remove();
  }
});
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));

const inProject = () => {
  const store = createUiStore();
  store.selectProject("p1");
  store.selectTask("t1");
  return store;
};

async function show(double = doubles(), store: UiStore = inProject()) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  act(() => root.render(<HeaderStatus store={store} port={double.port} safety={double.safety} projects={double.projects} />));
  await settle();
  const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
  const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
  const button = (name: string) => all("button").find((b) => b.textContent === name)!;
  const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
  const inDialog = (name: string) => Array.from(dialog()!.querySelectorAll<HTMLElement>("button")).find((b) => b.textContent === name)!;
  const click = async (target: HTMLElement) => {
    act(() => target.click());
    await settle();
  };
  const reply = async (result: Result) => {
    act(() => double.waiting.at(-1)!.resolve(result));
    await settle();
  };
  const fail = async (error: Error) => {
    act(() => double.waiting.at(-1)!.reject(error));
    await settle();
  };
  return { ...double, store, all, text, button, dialog, inDialog, click, reply, fail };
}

const FREEZE = "Заморозить запуски";
const FROZEN = "Запуски заморожены";
const RELEASE = "Снять удержание";
const UUID7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("«Заморозить запуски»", () => {
  const free = () => {
    const double = doubles();
    double.now.diagnostics = diagnostics({ hold: { ...HOLD, held: false } });
    return double;
  };
  const confirm = async (view: Awaited<ReturnType<typeof show>>) => {
    await view.click(view.button(FREEZE));
    await view.click(view.inDialog("Заморозить"));
  };

  it("после заморозки кнопка исчезает — фокус на строке состояния, а не на странице (T1537)", async () => {
    const view = await show(free());
    await confirm(view);
    view.now.campaigns = [{ ...CAMPAIGN, frozen: true }];
    await view.reply(ok);
    expect(view.button(FREEZE)).toBeUndefined();
    expect(document.activeElement).toBe(view.all('[data-part="verdict"]')[0]);
    expect(document.activeElement?.textContent).toBe(FROZEN);
  });

  it("отказ заморозки кнопку не убирает — фокус остаётся на ней (T1537)", async () => {
    const view = await show(free());
    await confirm(view);
    await view.reply(refused);
    expect(document.activeElement).toBe(view.button(FREEZE));
  });

  it("до подтверждения команд нет; текст называет кампанию и снятие заморозки; отмена — команд нет", async () => {
    const view = await show(free());
    await view.click(view.button(FREEZE));
    expect(view.dialog()!.textContent).toContain("Новые запуски в кампании «Прогон S1» приостановятся. Идущие попытки продолжатся. Снять заморозку можно здесь же.");
    expect(document.activeElement?.textContent).toBe("Отмена");
    await view.click(view.inDialog("Отмена"));
    expect(view.dialog()).toBeNull();
    expect(view.sent).toEqual([]);
    expect(document.activeElement).toBe(view.button(FREEZE));
  });

  it("одна команда на кампанию; замороженность — из чтения: тогда вместо состояния запуска сказано о заморозке", async () => {
    const view = await show(free());
    await confirm(view);
    expect(view.sent).toEqual([{ name: "freeze", input: "c1", commandId: expect.stringMatching(UUID7) }]);
    expect(view.text()).toContain("Отправляется…");
    expect(view.text()).not.toContain(FROZEN);
    view.now.campaigns = [{ ...CAMPAIGN, frozen: true }];
    act(() => view.store.setRevision(2, false));
    await view.reply(ok);
    expect(view.all('[data-part="verdict"]').map((part) => part.textContent)).toEqual([FROZEN]);
    expect(view.button(FREEZE)).toBeUndefined();
    await view.click(view.button("Разморозить"));
    await view.click(view.inDialog("Разморозить"));
    expect(view.sent[1]).toEqual({ name: "thaw", input: { campaign: "c1" }, commandId: expect.stringMatching(UUID7) });
    view.now.campaigns = [CAMPAIGN];
    await view.reply(ok);
    expect(view.button(FREEZE)).toBeTruthy();
  });

  it.each([
    [{ node: "n1" }, "n1", "Узел «n1»"],
    [{ project: "p1" }, "web", "Проект «web»"],
  ] as const)("заморозка %j видна без выбора задачи и без своей заморозки кампании", async (scope, title, label) => {
    const double = free();
    double.now.campaigns = [CAMPAIGN, { scope, title, frozen: true }];
    const store = createUiStore();
    store.selectProject("p1");
    const view = await show(double, store);
    expect(view.all('[data-part="verdict"]').map(el => el.textContent)).toEqual([FROZEN]);
    expect(view.all('[data-part="thaw"]').map(el => el.textContent)).toEqual([label + " Разморозить"]);
    await view.click(view.button("Разморозить"));
    expect(view.dialog()?.textContent).toContain(label);
    await view.click(view.inDialog("Разморозить"));
    expect(view.sent).toEqual([{ name: "thaw", input: scope, commandId: expect.stringMatching(UUID7) }]);
    view.now.campaigns = [CAMPAIGN];
    await view.reply(ok);
    expect(view.all('[data-part="verdict"]')[0]?.textContent).toBe("Запуск: выберите задачу");
  });

  it("снятие заморозки кампании оставляет видимой заморозку узла", async () => {
    const double = free();
    const node = { scope: { node: "n1" }, title: "n1", frozen: true } as const;
    double.now.campaigns = [{ ...CAMPAIGN, frozen: true }, node];
    const view = await show(double);
    expect(view.all('[data-part="thaw"]')).toHaveLength(2);
    await view.click(view.button("Разморозить"));
    await view.click(view.inDialog("Разморозить"));
    view.now.campaigns = [CAMPAIGN, node];
    await view.reply(ok);
    expect(view.all('[data-part="verdict"]')[0]?.textContent).toBe(FROZEN);
    expect(view.all('[data-part="thaw"]').map(el => el.textContent)).toEqual(["Узел «n1» Разморозить"]);
  });

  it("заморожена одна кампания — видно какая, свободную можно заморозить", async () => {
    const double = free();
    double.now.campaigns = [{ ...CAMPAIGN, frozen: true }, { campaignId: "c2", title: "Вторая", frozen: false }];
    const view = await show(double);
    expect(view.text()).toContain(FROZEN);
    expect(view.all('[data-part="thaw"]').map(el => el.textContent)).toEqual(["Кампания «Прогон S1» Разморозить"]);
    await confirm(view);
    expect(view.sent).toEqual([{ name: "freeze", input: "c2", commandId: expect.stringMatching(UUID7) }]);
  });

  it("замороженная кампания в первом же чтении — сказано сразу", async () => {
    const double = free();
    double.now.campaigns = [{ ...CAMPAIGN, frozen: true }];
    const view = await show(double);
    expect(view.all('[data-part="verdict"]').map((part) => part.textContent)).toEqual([FROZEN]);
    expect(view.button(FREEZE)).toBeUndefined();
  });

  it("отказ — причиной по ключу, кнопка на месте; потерянный ответ — «не подтверждён», повтор с тем же id", async () => {
    const view = await show(free());
    await confirm(view);
    await view.reply(refused);
    expect(view.text()).toContain("Команда отклонена: ");
    await confirm(view);
    expect(view.sent[1]!.commandId).not.toBe(view.sent[0]!.commandId);
    await view.fail(new Error("ECONNRESET"));
    expect(view.text()).toContain("Результат не подтверждён");
    await confirm(view);
    expect(view.sent[2]!.commandId).toBe(view.sent[1]!.commandId);
    await view.fail(new NotSent("cancelled"));
    expect(view.text()).toContain("Команда не отправлена");
    expect(view.text()).not.toContain("Результат не подтверждён");
  });

  it("доступна при закрытых операциях владельца; без выбранного проекта и без кампании её нет", async () => {
    const closed = free();
    closed.now.diagnostics = diagnostics({ ownerProofEnabled: false, hold: { ...HOLD, held: false } });
    expect((await show(closed)).button(FREEZE)).toBeDefined();
    expect((await show(free(), createUiStore())).button(FREEZE)).toBeUndefined();
    const none = free();
    none.now.campaigns = [];
    expect((await show(none)).button(FREEZE)).toBeUndefined();
  });

  it("кампании не прочитаны — сказано, кнопки нет", async () => {
    const double = free();
    double.now.campaigns = new Error("boom");
    const view = await show(double);
    expect(view.text()).toContain("Кампании не прочитаны");
    expect(view.button(FREEZE)).toBeUndefined();
  });
});

/** Блок «Удержание» раздела «Диагностика»: чтение диагностики ему подаётся, новое чтение — перерисовка. */
function showHold(double = doubles()) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push({ root, host });
  const render = () => act(() => root.render(
    <HoldSection port={double.port} safety={double.safety} roster={double.roster} projects={double.projects} diagnostics={double.now.diagnostics} />,
  ));
  render();
  const all = (selector: string) => Array.from(host.querySelectorAll<HTMLElement>(selector));
  const text = () => (host.textContent ?? "").replace(/\u00a0/g, " ");
  const button = (name: string) => all("button").find((b) => b.textContent === name)!;
  const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]');
  const inDialog = (name: string) => Array.from(dialog()!.querySelectorAll<HTMLElement>("button")).find((b) => b.textContent === name)!;
  const click = async (target: HTMLElement) => {
    act(() => target.click());
    await settle();
  };
  const reply = async (result: Result) => {
    act(() => double.waiting.at(-1)!.resolve(result));
    await settle();
  };
  return { ...double, render, all, text, button, dialog, inDialog, click, reply };
}

describe("«Удержание»", () => {
  const opened = async (double = doubles()) => {
    const view = showHold(double);
    await view.click(view.button(RELEASE));
    return view;
  };
  const submit = (view: ReturnType<typeof showHold>) => view.inDialog(RELEASE) as HTMLButtonElement;
  const agree = async (view: ReturnType<typeof showHold>) => view.click(view.dialog()!.querySelector("input")!);

  it.each([["P", "П"], ["G", "Г"]])("режим среды %s окно называет «%s», как блок «Среда» (D1155)", async (envMode, said) => {
    const double = doubles();
    double.now.diagnostics = diagnostics({ environment: [{ ...ENVIRONMENT[0]!, envMode }] });
    const view = await opened(double);
    expect(view.dialog()!.textContent).toContain(`Хост h1: режим среды ${said},`);
  });

  it("без удержания блока нет", async () => {
    const double = doubles();
    double.now.diagnostics = diagnostics({ hold: { ...HOLD, held: false } });
    const view = showHold(double);
    expect(view.text()).not.toContain("Удержание эффектов");
    expect(view.button(RELEASE)).toBeUndefined();
  });

  it("блок называет числа, весь список и отпечаток", async () => {
    const double = doubles();
    double.now.diagnostics = diagnostics({ hold: { ...HOLD, pending: 2, unknown: 1, heldIds: ["o1", "o2"], heldCount: 3 } });
    const view = showHold(double);
    const block = view.all('[data-part="hold"]')[0]!;
    for (const part of ["Удержание эффектов включено", "Ждут отправки: 2, исход неясен: 1", "Отпечаток списка: h0", "Ещё удержано режимом: 1"]) {
      expect(block.textContent).toContain(part);
    }
    expect(Array.from(block.querySelectorAll("li"), (li) => li.textContent)).toEqual(["o1", "o2"]);
  });

  it.each([
    ["узел не допущен", { node: { admitted: false } }, "Снять нельзя: узел не допущен"],
    ["раздела узла нет", { node: null }, "Снять нельзя: узел не допущен"],
    ["операции владельца закрыты", { ownerProofEnabled: false }, "Снять нельзя: операции владельца закрыты"],
  ])("%s — кнопки нет, причина названа", async (_name, over, said) => {
    const double = doubles();
    double.now.diagnostics = diagnostics(over);
    const view = showHold(double);
    expect(view.text()).toContain(said);
    expect(view.button(RELEASE)).toBeUndefined();
  });

  it("окно показывает перечитанные условия и признание риска; без флажка отправить нельзя", async () => {
    const view = await opened();
    const said = view.dialog()!.textContent!.replace(/\u00a0/g, " ");
    for (const part of [
      "Режим: правки без вопроса", "Проекты для запуска: web · bbp1", "Хост h1: режим среды accept-edits, изоляция advisory, топология не проверена",
      "Механик-1: claude-sonnet-5-6", "Удержанных строк нет", "Отпечаток списка: h0", RISK,
    ]) expect(said).toContain(part);
    expect(said).not.toContain("h-old");
    expect(submit(view).disabled).toBe(true);
    await view.click(submit(view));
    expect(view.sent).toEqual([]);
    await agree(view);
    expect(submit(view).disabled).toBe(false);
  });

  it("флажок и пустой список — одна команда с запуском и отпечатком из показанного; после ok состояние из чтения", async () => {
    const view = await opened();
    await agree(view);
    await view.click(submit(view));
    expect(view.sent).toEqual([{ name: "release", input: { bootId: "b1", pendingHash: "h0" }, commandId: expect.stringMatching(UUID7) }]);
    expect(view.dialog()).toBeNull();
    await view.reply(ok);
    expect(view.text()).toContain("Удержание эффектов включено");
    view.now.diagnostics = diagnostics({ hold: { ...HOLD, held: false } });
    view.render();
    expect(view.text()).not.toContain("Удержание эффектов");
  });

  it("окно перечитывает диагностику: подписывается отпечаток, показанный в окне, а не в блоке", async () => {
    const view = showHold();
    view.now.diagnostics = diagnostics({ hold: { ...HOLD, heldHash: "h9" }, start: { ...START, bootId: "b2" } });
    await view.click(view.button(RELEASE));
    expect(view.dialog()!.textContent).toContain("Отпечаток списка: h9");
    await agree(view);
    await view.click(submit(view));
    expect(view.sent[0]!.input).toStrictEqual({ bootId: "b2", pendingHash: "h9" });
  });

  it.each([
    ["список не пуст", { heldIds: ["o1"], heldCount: 1 }],
    ["удержано только режимом", { heldIds: [], heldCount: 2 }],
  ])("%s — снять нельзя и при отмеченном флажке", async (_name, over) => {
    const double = doubles();
    double.now.diagnostics = diagnostics({ hold: { ...HOLD, ...over } });
    const view = await opened(double);
    expect(view.dialog()!.textContent).toContain("Список удержанного не пуст: после снятия уйдут эффекты прошлых запусков. Это отдельное решение.");
    await agree(view);
    expect(submit(view).disabled).toBe(true);
  });

  it.each([
    ["диагностика не читается", new Error("boom")],
    ["раздела запуска нет", diagnostics({ start: null })],
    ["отпечатка нет", diagnostics({ hold: { ...HOLD, heldHash: null } })],
    ["раздела удержания чужая форма", diagnostics({ hold: { held: true } })],
  ])("условия не прочитаны (%s) — снять нельзя", async (_name, value) => {
    const view = showHold();
    view.now.diagnostics = value;
    await view.click(view.button(RELEASE));
    expect(view.dialog()!.textContent).toContain("Условия запуска не прочитаны");
    const checkbox = view.dialog()!.querySelector("input");
    if (checkbox !== null) await view.click(checkbox);
    expect(submit(view).disabled).toBe(true);
  });

  it("отмена закрывает окно без команды и возвращает фокус на кнопку", async () => {
    const view = await opened();
    await view.click(view.inDialog("Отмена"));
    expect(view.dialog()).toBeNull();
    expect(view.sent).toEqual([]);
    expect(document.activeElement).toBe(view.button(RELEASE));
  });

  it("отказ — причиной, состояние прежнее", async () => {
    const view = await opened();
    await agree(view);
    await view.click(submit(view));
    await view.reply(refused);
    expect(view.text()).toContain("Команда отклонена: ");
    expect(view.text()).toContain("Удержание эффектов включено");
  });
});

describe("находки ревью T1524: удержание и условия окна", () => {
  const RELEASE_OFF = "Пока есть порченые строки или их число неизвестно, снять удержание нельзя";
  const UNEXPLAINED = "Ждущее не объясняется тем, что показано: подписывать нечего";
  const UNREAD = "Условия запуска не прочитаны";
  const withHold = (over: Record<string, unknown>) => {
    const double = doubles();
    double.now.diagnostics = diagnostics({ hold: { ...HOLD, ...over } });
    return double;
  };
  const opened = async (double: ReturnType<typeof doubles>) => {
    const view = showHold(double);
    await view.click(view.button(RELEASE));
    return view;
  };
  const submit = (view: ReturnType<typeof showHold>) => view.inDialog(RELEASE) as HTMLButtonElement;
  const agree = async (view: ReturnType<typeof showHold>) => {
    const checkbox = view.dialog()!.querySelector("input");
    if (checkbox !== null) await view.click(checkbox);
  };

  it.each([
    ["список null", { heldIds: null, heldCount: 0 }],
    ["строки числами", { heldIds: [1, 2], heldCount: 2 }],
    ["pending null", { pending: null }],
    ["heldCount null", { heldCount: null }],
    ["heldCount нет", { heldCount: undefined }],
  ])("удержание не прочитано (%s): блок на месте и говорит «неизвестно», шапка не пишет 0", async (_name, over) => {
    const view = showHold(withHold(over));
    const block = view.all('[data-part="hold"]')[0]!;
    expect(block.textContent).toContain("Список удержанного не прочитан: что и сколько ждёт отправки, неизвестно");
    expect(view.button(RELEASE)).toBeUndefined();
    const header = await show(withHold(over));
    expect(header.text()).toContain("Удержание включено, список удержанного не прочитан");
    expect(header.text()).not.toContain("Удержано намерений: 0");
  });

  it.each([
    ["поля нет", { unreadable: undefined }, "Порченых строк: неизвестно"],
    ["поле чужой формы", { unreadable: 0 }, "Порченых строк: неизвестно"],
    ["есть порченые", { pending: 2, unreadable: ["x1", "x2"] }, "Порченых строк: 2"],
  ])("порченые строки (%s): названы, снять нельзя и с флажком", async (_name, over, said) => {
    const view = await opened(withHold(over));
    expect(view.all('[data-part="hold"]')[0]!.textContent).toContain(said);
    expect(view.dialog()!.textContent).toContain(RELEASE_OFF);
    await agree(view);
    expect(submit(view).disabled).toBe(true);
  });

  it.each([
    ["остановок меньше, чем ждёт", { pending: 3, stopRequests: 1 }],
    ["число остановок неизвестно", { pending: 1, stopRequests: undefined }],
  ])("ждущее не объяснено (%s): снять нельзя", async (_name, over) => {
    const view = await opened(withHold(over));
    expect(view.dialog()!.textContent).toContain(UNEXPLAINED);
    await agree(view);
    expect(submit(view).disabled).toBe(true);
  });

  it("ждут только обязательства остановки: названы, снять можно", async () => {
    const view = await opened(withHold({ pending: 2, stopRequests: 2 }));
    expect(view.dialog()!.textContent).toContain("Обязательств остановки: 2");
    expect(view.dialog()!.textContent).not.toContain(UNEXPLAINED);
    await agree(view);
    expect(submit(view).disabled).toBe(false);
  });

  const published = { profileId: "pf1", name: "М", archived: false, publishedRevId: "rv1", revisions: [{ id: "rv1", revNo: 1, state: "published" }] };
  it.each([
    ["команда без настройки пуска", (d: ReturnType<typeof doubles>) => void (d.now.team = { ...TEAM, launch: undefined })],
    ["проекты не списком", (d: ReturnType<typeof doubles>) => void (d.now.team = { ...TEAM, launch: { ...TEAM.launch, allowedProjects: "bbp1" } })],
    ["перечень негодных настроек не список", (d: ReturnType<typeof doubles>) => void (d.now.team = { ...TEAM, invalid: null })],
    ["агенты не списком", (d: ReturnType<typeof doubles>) => void (d.now.agents = { agents: [] })],
    ["агент без ревизий", (d: ReturnType<typeof doubles>) => void (d.now.agents = [{ ...published, revisions: undefined, current: null }])],
    ["агент без модели", (d: ReturnType<typeof doubles>) => void (d.now.agents = [{ ...published, current: { roleId: "r1" } }])],
    ["запись среды чужой формы", (d: ReturnType<typeof doubles>) => void (d.now.diagnostics = diagnostics({ environment: [{ hostId: 7 }] }))],
    ["запуск записи среды не назван", (d: ReturnType<typeof doubles>) => void (d.now.diagnostics = diagnostics({ environment: [{ ...ENVIRONMENT[0], current: null }] }))],
  ])("%s: окно не падает, говорит «не прочитаны», «Повторить» читает снова", async (_name, broken) => {
    const double = doubles();
    const view = showHold(double);
    broken(double);
    await view.click(view.button(RELEASE));
    expect(view.dialog()!.textContent).toContain(UNREAD);
    expect(submit(view).disabled).toBe(true);
    double.now.team = TEAM;
    double.now.agents = undefined;
    double.now.diagnostics = diagnostics();
    await view.click(view.inDialog("Повторить"));
    expect(view.dialog()!.textContent).not.toContain(UNREAD);
    expect(view.dialog()!.textContent).toContain("Отпечаток списка: h0");
  });

  it("порченый список проектов назван словами, а не «ни в одном проекте»", async () => {
    const double = doubles();
    double.now.team = { ...TEAM, launch: { ...TEAM.launch, allowedProjects: [] }, invalid: ["allowedProjects"] };
    const view = await opened(double);
    expect(view.dialog()!.textContent).toContain("Список проектов для запуска: негодное значение");
    expect(view.dialog()!.textContent).not.toContain("Запуск не разрешён ни в одном проекте");
  });

  it("узел не допущен к открытию окна: снять нельзя", async () => {
    const double = doubles();
    const view = showHold(double);
    double.now.diagnostics = diagnostics({ node: { admitted: false } });
    await view.click(view.button(RELEASE));
    expect(view.dialog()!.textContent).toContain("Снять нельзя: узел не допущен");
    await agree(view);
    expect(submit(view).disabled).toBe(true);
  });

  it("книга команд: пока команда в пути, вторая в тот же слот не уходит", async () => {
    const double = doubles();
    const commands = safetyCommandsOf(double.safety);
    const ran: string[] = [];
    const run = (id: string) => {
      ran.push(id);
      return new Promise<Result>(() => {});
    };
    commands.send("release", { bootId: "b1" }, run);
    commands.send("release", { bootId: "b2" }, run);
    commands.send("freeze:c1", "c1", run);
    expect(ran).toHaveLength(2);
  });
});

describe("проекты в окне снятия удержания названы (D1085)", () => {
  const said = async (double: ReturnType<typeof doubles>) => {
    const view = showHold(double);
    await view.click(view.button(RELEASE));
    return Array.from(view.dialog()!.querySelectorAll("p"), (p) => p.textContent).find((line) => line!.startsWith("Проекты для запуска"));
  };
  const allowed = (...ids: string[]) => {
    const double = doubles();
    double.now.team = { ...TEAM, launch: { ...TEAM.launch, allowedProjects: ids } };
    return double;
  };

  it("имя из привязки и идентификатор рядом; без действующей привязки — «имя неизвестно»", async () => {
    expect(await said(allowed("bbp1", "bbp2", "bbp3"))).toBe("Проекты для запуска: web · bbp1, bbp2 · имя неизвестно, bbp3 · имя неизвестно");
  });
  it.each([
    ["список проектов не прочитан", new Error("boom")],
    ["чужая форма списка", { projects: [{ name: "web" }] }],
    ["не объект", null],
  ])("%s — идентификатор с «имя неизвестно», окно на месте", async (_name, value) => {
    const double = allowed("bbp1");
    double.now.projects = value;
    expect(await said(double)).toBe("Проекты для запуска: bbp1 · имя неизвестно");
  });
  it("блок без порта проектов — тоже «имя неизвестно»", async () => {
    const double = doubles();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    roots.push({ root, host });
    act(() => root.render(<HoldSection port={double.port} safety={double.safety} roster={double.roster} diagnostics={double.now.diagnostics} />));
    act(() => Array.from(host.querySelectorAll("button")).find((b) => b.textContent === RELEASE)!.click());
    await settle();
    expect(host.textContent).toContain("bbp1 · имя неизвестно");
  });
});

describe("«Заморозить запуски» без ритуалов (T1548)", () => {
  afterEach(() => resetConfirm());
  it("одно обычное «Подтвердить»", async () => {
    hearConfirm({ confirm: "none" });
    const double = doubles();
    double.now.diagnostics = diagnostics({ hold: { ...HOLD, held: false } });
    const view = await show(double);
    await view.click(view.button(FREEZE));
    expect(Array.from(view.dialog()!.querySelectorAll("button"), (b) => b.textContent)).toEqual(["Отмена", "Подтвердить"]);
    expect(view.sent).toEqual([]);
    await view.click(view.inDialog("Подтвердить"));
    expect(view.sent).toEqual([{ name: "freeze", input: "c1", commandId: expect.stringMatching(UUID7) }]);
  });
});
