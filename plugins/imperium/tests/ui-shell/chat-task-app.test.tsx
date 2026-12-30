// @vitest-environment jsdom
// T1554, D1189: задача из чата через «+». Регистрация проверяется тем же сборщиком, что и в BB; окно — настоящий `app.tsx`
// поверх настоящего корня, окно Империума при этом не открыто. Поле ввода чата — подставное.
import { collectPluginAppRegistrations } from "@get-bb/plugin-sdk/internal/plugin-app-collector";
import { act, type ComponentType } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CommandEnvelope } from "../../src/core/application/envelope.ts";
import { nodeIdentity } from "../../src/composition/node-local.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { booted, unloadWorlds, type World } from "../support/root-world.ts";
import { click, mount, testid, typePhrase, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({
  rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null,
  composer: null as unknown,
  navigate: null as unknown,
}));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
  useComposer: () => host.composer,
  useBbNavigate: () => host.navigate,
}));

afterAll(() => disposeStorageHosts());
beforeEach(() => vi.resetModules());
afterEach(async () => {
  unmountAll();
  window.localStorage.clear();
  await unloadWorlds();
});

type Input = Record<string, unknown>;

/** Настоящий корень: настройки как после установки, либо с настроенным ключом и режимом «спрашивать фразу». */
async function world(options: { broken?: (method: string) => boolean; held?: { method: string; until: Promise<void> } } = {}) {
  const projects = [{ id: "bbp1", name: "web" }, { id: "bbp2", name: "docs" }];
  const t: World = await booted(undefined, projects, { ownerKey: false });
  await vi.waitFor(() => expect(nodeIdentity.state().status).toBe("ready"));
  // Свой узел плагин допускает сам (T1547) — и там, где команды владельца подтверждаются фразой.
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  host.rpc = {
    call: async (method, input) => {
      if (options.broken?.(method) === true) throw new Error("offline");
      if (options.held?.method === method) await options.held.until;
      return t.h.rpc[method]!(JSON.parse(JSON.stringify(input ?? {})) as Input, { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal });
    },
  };
  return { t };
}

/** Поле ввода чата: текст, вложения, проект; отправлять плагин не должен. */
function chatInput({ text = "", projectId = "bbp1" as string | null, attachments = 0, kind = "thread" as "thread" | "new-thread" } = {}) {
  let draft = { text, mentions: [] as unknown[], attachments: [] as unknown[] };
  const composer = {
    key: `${kind}:1`,
    scope: kind === "thread" ? { kind, threadId: "th1", projectId, environmentId: null } : { kind, projectId },
    attachmentCount: attachments,
    get text() {
      return draft.text;
    },
    replace: vi.fn((next: unknown) => {
      const value = typeof next === "function" ? (next as (current: typeof draft) => typeof draft)(draft) : (next as typeof draft);
      if (value !== draft) draft = { ...draft, ...value };
    }),
    experimental_openPopup: vi.fn(() => true),
    experimental_closePopup: vi.fn(() => true),
    submit: vi.fn(),
    insert: vi.fn(),
  };
  host.composer = composer;
  return composer;
}

interface Registered {
  composerCustomizations: { id: string; scopes?: string[]; plusMenu?: Record<string, unknown>[]; experimental_popups?: { id: string; label: string; component: ComponentType }[] }[];
  navPanels: { component: ComponentType; headerContent: ComponentType }[];
}

/** Как это делает BB: настоящий сборщик регистраций; отвергнутое он называет предупреждением. */
async function registered() {
  const warnings: string[] = [];
  const definition = (await import("../../app.tsx")).default;
  const found = collectPluginAppRegistrations(definition, (warning) => warnings.push(warning)) as unknown as Registered;
  return { ...found, warnings };
}

async function popup() {
  const navigate = { toPluginPanel: vi.fn(), toThread: vi.fn() };
  host.navigate = navigate;
  const { composerCustomizations, navPanels } = await registered();
  const Popup = composerCustomizations[0]!.experimental_popups![0]!.component;
  const shown = mount(<Popup />);
  await until(() => expect(shown.host.querySelector('select[name="project"] option')).not.toBeNull());
  const { appStore } = await import("../../src/ui/shell/app-store.ts");
  return { ...shown, navigate, store: appStore, panel: navPanels[0]!, Popup };
}

const button = (root: ParentNode, label: string) => Array.from(root.querySelectorAll("button"))
  .find((b) => b.textContent === label && !b.disabled && b.getAttribute("aria-disabled") !== "true");
const field = (root: ParentNode) => root.querySelector<HTMLTextAreaElement>('textarea[name="text"]')!;
const projectSelect = (root: ParentNode) => root.querySelector<HTMLSelectElement>('select[name="project"]')!;
const alerted = (root: ParentNode) => root.querySelector('[role="alert"]')?.textContent ?? "";
const tasks = (t: World) => t.port.all<{ title: string; phase: string }>("SELECT title, phase FROM task ORDER BY rowid");

/** Ждёт исхода; где сервер просит фразу, она вводится. */
async function outcome(done: () => boolean, phrase?: string) {
  await vi.waitFor(async () => {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    if (testid("owner-phrase") !== null) await typePhrase(phrase!);
    expect(done(), document.body.textContent ?? "").toBe(true);
  }, { timeout: 30_000, interval: 20 });
}
const said = (root: ParentNode, words: string) => () => (root.textContent ?? "").includes(words);

describe("«+» в поле ввода", () => {
  it("BB принимает регистрацию: строка «Задача Империума» с короной в чате треда и нового чата открывает своё окно", async () => {
    const { composerCustomizations, warnings } = await registered();
    expect(warnings).toEqual([]);
    expect(composerCustomizations).toHaveLength(1);
    const [own] = composerCustomizations;
    expect([own!.id, own!.scopes]).toEqual(["imperium-task", ["thread", "new-thread"]]);
    expect(own!.plusMenu!.map(({ id, label, icon }) => ({ id, label, icon }))).toEqual([{ id: "imperium-task", label: "Задача Империума", icon: "Crown" }]);
    expect(own!.experimental_popups!.map(({ id, label }) => ({ id, label }))).toEqual([{ id: "imperium-task", label: "Задача Империума" }]);
    const composer = chatInput({ text: "набранное" });
    (own!.plusMenu![0]!["run"] as (context: unknown) => void)({ composer });
    expect(composer.experimental_openPopup.mock.calls).toEqual([["imperium-task"]]);
    expect([composer.text, composer.replace.mock.calls.length, composer.submit.mock.calls.length]).toEqual(["набранное", 0, 0]);
  });
});

it("настройки выключенного Codex открываются из окна новой задачи в чате", async () => {
  const { t } = await world();
  t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.attested_providers', '[\"claude-code\"]', 1, 1, 'seed') ON CONFLICT (key) DO UPDATE SET value = excluded.value");
  const rpc = host.rpc!;
  host.rpc = {
    call: (method, input) => method === "view.agents" ? Promise.resolve({ ok: true, value: [{
      profileId: "agent-codex", profileRev: 1, name: "Автор", archived: false, publishedRevId: "rev-codex",
      current: { roleId: "role", model: { providerId: "codex", modelId: "c1" }, tools: [] },
      revisions: [{ id: "rev-codex", revNo: 1, state: "published" }],
    }] }) : rpc.call(method, input),
  };
  const composer = chatInput({ text: "Набранный текст" });
  const view = await popup();
  expect(view.host.querySelector('option[value="agent-codex"]')?.textContent).toBe("Автор · Codex выключен в настройках запуска");
  const settings = button(view.host, "Открыть настройки запуска");
  expect(settings).toBeDefined();
  await click(settings);
  expect(view.navigate.toPluginPanel.mock.calls).toEqual([["imperium"]]);
  expect(composer.experimental_closePopup.mock.calls).toEqual([[]]);
  expect(composer.text).toBe("Набранный текст");
  const Body = view.panel.component;
  const panel = mount(<Body />);
  await until(() => expect(panel.host.querySelector<HTMLDetailsElement>('[data-part="launch-controls"]')?.open).toBe(true));
});

const choose = (root: ParentNode, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(projectSelect(root), value);
  projectSelect(root).dispatchEvent(new Event("change", { bubbles: true }));
});
const type = (root: ParentNode, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(root), value);
  field(root).dispatchEvent(new Event("input", { bubbles: true }));
});
const launchLabel = (root: ParentNode) => root.querySelector('button[type="submit"]')!.textContent;

/** Новое окно той же строки «+», когда прежнее закрыто. */
async function reopened(view: Awaited<ReturnType<typeof popup>>) {
  unmountAll();
  const shown = mount(<view.Popup />);
  await until(() => expect(shown.host.querySelector('select[name="project"] option, [data-part="existing"]')).not.toBeNull());
  return shown.host;
}

describe("черновик принадлежит чату и его тексту (ревью T1554, D1209)", () => {
  it("новый текст чата — новый черновик: выбранный прежде проект не переносится", async () => {
    await world();
    chatInput({ text: "Текст А", kind: "new-thread" });
    const view = await popup();
    await choose(view.host, "bbp2");
    chatInput({ text: "Текст Б", kind: "new-thread" });
    const again = await reopened(view);
    expect([field(again).value, projectSelect(again).value, launchLabel(again)]).toEqual(["Текст Б", "bbp1", "Запустить в web"]);
  });

  it("сменён проект чата при том же тексте — выбор проекта сбрасывается, набранное в окне остаётся", async () => {
    await world();
    chatInput({ text: "Текст А", kind: "new-thread" });
    const view = await popup();
    await type(view.host, "Текст А с подробностями");
    await choose(view.host, "bbp1");
    chatInput({ text: "Текст А", projectId: "bbp2", kind: "new-thread" });
    const again = await reopened(view);
    expect([field(again).value, projectSelect(again).value, launchLabel(again)]).toEqual(["Текст А с подробностями", "bbp2", "Запустить в docs"]);
  });

  it("пустой чат ничего не заменяет: дописанное в окне остаётся", async () => {
    await world();
    chatInput({ text: "Коротко" });
    const view = await popup();
    await type(view.host, "Коротко, а здесь подробное описание");
    chatInput({ text: "" });
    const again = await reopened(view);
    expect(field(again).value).toBe("Коротко, а здесь подробное описание");
  });

  /** Задача создана, а назначение не прошло: выход из окна — «Оставить как есть». */
  async function leftAfterCreation() {
    let broken = true;
    const made = await world({ broken: (method) => method === "task.assign" && broken && !(broken = false) });
    const composer = chatInput({ text: "Выгрузить отчёт" });
    const view = await popup();
    await click(button(view.host, "Только создать"));
    await outcome(() => alerted(view.host).startsWith("Остановилось на шаге"));
    await click(button(view.host, "Оставить как есть"));
    return { ...made, composer, view };
  }

  it("задача уже создана и оставлена — окно ведёт к ней, второй такой не заводит", async () => {
    const { t, composer, view } = await leftAfterCreation();
    const task = () => t.port.get<{ id: string }>("SELECT id FROM task")!.id;
    const leads = (shown: HTMLElement) => {
      expect(shown.querySelector('[data-part="existing"]')?.textContent).toContain("Задача по этому тексту уже создана.");
      expect(shown.querySelector("textarea")).toBeNull();
    };
    leads(view.host);
    leads(await reopened(view));
    expect([tasks(t).length, composer.text, composer.replace.mock.calls.length]).toEqual([1, "Выгрузить отчёт", 0]);
    await click(button(document.body, "Открыть в Империуме"));
    expect(view.navigate.toPluginPanel.mock.calls).toEqual([["imperium"]]);
    expect(view.store.get().selectedTaskId).toBe(task());
  }, 90_000);

  it("после оставленной задачи новая заводится только явно и с пустым полем; новый текст чата — новый черновик", async () => {
    const { view } = await leftAfterCreation();
    await click(button(view.host, "Новая задача"));
    expect(field(view.host).value).toBe("");
    chatInput({ text: "Совсем другое" });
    expect(field(await reopened(view)).value).toBe("Совсем другое");
  }, 90_000);

  it("после оставленной задачи новый текст чата сразу даёт форму с ним", async () => {
    const { view } = await leftAfterCreation();
    chatInput({ text: "Другая задача" });
    expect(field(await reopened(view)).value).toBe("Другая задача");
  }, 90_000);

  it("остановка до создания задачи и новый текст чата — новая задача, а не «Продолжить» прежней", async () => {
    let broken = true;
    await world({ broken: (method) => method === "project.bind" && broken && !(broken = false) });
    chatInput({ text: "Первая" });
    const view = await popup();
    await click(button(view.host, "Только создать"));
    await outcome(() => alerted(view.host).startsWith("Остановилось на шаге"));
    chatInput({ text: "Вторая" });
    const again = await reopened(view);
    expect([field(again).value, alerted(again), button(again, "Продолжить"), button(again, "Только создать") !== undefined]).toEqual(["Вторая", "", undefined, true]);
  }, 90_000);
});

describe("окно «Новая задача» из чата, окно Империума закрыто", () => {
  it("текст и проект — из чата; «Запустить» доводит до пуска, поле ввода очищается, ссылка открывает задачу", async () => {
    const { t } = await world();
    const composer = chatInput({ text: "Выгрузить отчёт", projectId: "bbp2" });
    const view = await popup();
    expect([field(view.host).value, projectSelect(view.host).value]).toEqual(["Выгрузить отчёт", "bbp2"]);
    expect(testid("owner-phrase")).toBeNull();
    await click(button(view.host, "Запустить в docs"));
    await outcome(said(view.host, "Задача создана и запущена"));
    expect(tasks(t)).toEqual([{ title: "Выгрузить отчёт", phase: "work" }]);
    expect(t.port.all("SELECT bb_project_id FROM project_binding")).toEqual([{ bb_project_id: "bbp2" }]);
    expect([composer.text, composer.submit.mock.calls.length, composer.insert.mock.calls.length]).toEqual(["", 0, 0]);

    await click(button(view.host, "Открыть в Империуме"));
    expect(view.navigate.toPluginPanel.mock.calls).toEqual([["imperium"]]);
    expect(view.navigate.toThread.mock.calls).toEqual([]);
    expect(composer.experimental_closePopup).toHaveBeenCalled();
    const task = t.port.get<{ id: string; project_id: string }>("SELECT id, project_id FROM task")!;
    // Панель открывается уже после: выбранная задача и её проект не сбиты загрузкой вида.
    const { component: Body } = view.panel;
    mount(<Body />);
    await until(() => expect(document.querySelector(`[data-task-id="${task.id}"]`)).not.toBeNull());
    expect([view.store.get().selectedTaskId, view.store.get().view.projectId]).toEqual([task.id, task.project_id]);
  }, 90_000);

  it("в окне нового чата «Только создать»: «Задача создана», пуска нет, поле очищено", async () => {
    const { t } = await world();
    const composer = chatInput({ text: "Задача без пуска", kind: "new-thread" });
    const view = await popup();
    await click(button(view.host, "Только создать"));
    await outcome(said(view.host, "Задача создана"));
    expect(view.host.textContent).not.toContain("запущена");
    expect(tasks(t)).toEqual([{ title: "Задача без пуска", phase: "ready" }]);
    expect(t.port.all("SELECT 1 FROM execution_attempt")).toEqual([]);
    expect(composer.text).toBe("");
    await click(button(view.host, "Закрыть"));
    expect(composer.experimental_closePopup).toHaveBeenCalled();
  }, 90_000);

  it("ошибка: причина словами, набранное в поле ввода цело; вложения в задачу не переходят — об этом сказано", async () => {
    await world({ broken: (method) => method === "task.create" });
    const composer = chatInput({ text: "Выгрузить отчёт", attachments: 2 });
    const view = await popup();
    expect(view.host.textContent).toContain("Вложения чата в задачу не переходят.");
    await click(button(view.host, "Только создать"));
    await outcome(() => alerted(view.host).startsWith("Остановилось на шаге"));
    expect(alerted(view.host)).toContain("Остановилось на шаге «создание задачи». Ответ не получен");
    expect([composer.text, composer.replace.mock.calls.length]).toEqual(["Выгрузить отчёт", 0]);
  }, 90_000);

  it("смена проекта при том же тексте сохраняет повтор создания с неизвестным исходом", async () => {
    await world({ broken: (method) => method === "task.create" });
    chatInput({ text: "Выгрузить отчёт", projectId: "bbp1" });
    const view = await popup();
    await click(button(view.host, "Только создать"));
    await outcome(() => alerted(view.host).startsWith("Остановилось на шаге"));
    chatInput({ text: "Выгрузить отчёт", projectId: "bbp2" });
    const again = await reopened(view);
    expect(alerted(again)).toContain("Остановилось на шаге «создание задачи». Ответ не получен");
    expect(button(again, "Только создать")).toBeUndefined();
  }, 90_000);

  it("после потери ответа, удаления идеи и смены проекта повторяет прежнее создание", async () => {
    const { t } = await world();
    const wire = host.rpc!;
    const owner = (name: string, body: object, target: CommandEnvelope["scope"], rev?: number) => {
      const { command_id, payload, scope, correlation_id } = t.envelope(name, body, { scope: target });
      return wire.call(name, { command_id, payload, scope, correlation_id, ...(rev === undefined ? {} : { expected_rev: rev }) });
    };
    expect(await owner("project.bind", { new_project_name: "web", bb_project_id: "bbp1", node_id: t.nodeId }, {}, 0)).toMatchObject({ status: "ok" });
    const project = t.port.get<{ project_id: string }>("SELECT project_id FROM project_binding WHERE bb_project_id = 'bbp1'")!;
    expect(await owner("pipeline.run.create", { pipeline_id: "development", title: "Идея", text: "Проверить отчёт", start: false }, { project: project.project_id }))
      .toMatchObject({ status: "ok" });
    const idea = t.port.get<{ campaign_id: string; rev: number }>("SELECT campaign_id, rev FROM pipeline_run")!;

    const sent: string[] = [];
    host.rpc = {
      async call(method, input) {
        const answer = await wire.call(method, input);
        if (method === "task.create") {
          const { command_id, scope, payload } = input as Input;
          sent.push(JSON.stringify({ command_id, scope, payload }));
          if (sent.length === 1) throw new Error("Ответ на записанную команду потерян");
        }
        return answer;
      },
    };
    chatInput({ text: "Выгрузить отчёт", projectId: "bbp1" });
    const view = await popup();
    await click(button(view.host, "Только создать"));
    await outcome(() => alerted(view.host).includes("Ответ не получен"));
    expect(t.port.all("SELECT task.title, campaign.title AS campaign FROM task JOIN campaign ON campaign.id = task.campaign_id"))
      .toEqual([{ title: "Выгрузить отчёт", campaign: "Идея" }]);
    expect(await owner("pipeline.run.delete", {}, { campaign: idea.campaign_id }, idea.rev)).toMatchObject({ status: "ok" });
    expect(t.port.get("SELECT state FROM campaign WHERE title = 'Идея'")).toEqual({ state: "cancelled" });

    chatInput({ text: "Выгрузить отчёт", projectId: "bbp2" });
    const again = await reopened(view);
    await click(button(again, "Продолжить"));
    await outcome(() => sent.length === 2 && (alerted(again).startsWith("Остановилось на шаге") || said(again, "Задача создана")()));
    expect(alerted(again)).toBe("Остановилось на шаге «назначение». кампания завершена: новых задач и назначений нет");
    expect(new Set(sent).size).toBe(1);
    expect(t.port.all("SELECT title, state FROM campaign ORDER BY rowid")).toEqual([{ title: "Идея", state: "cancelled" }]);
    expect(t.port.all("SELECT task.title, task.phase, campaign.title AS campaign FROM task JOIN campaign ON campaign.id = task.campaign_id"))
      .toEqual([{ title: "Выгрузить отчёт", phase: "ready", campaign: "Идея" }]);
  }, 90_000);

  it("проекта чата здесь нет — сказано, и проект выбирается; без вложений о них ни слова", async () => {
    await world();
    chatInput({ text: "Задача", projectId: "bbp-remote" });
    const view = await popup();
    expect(view.host.textContent).toContain("Проект этого чата здесь недоступен: выберите проект.");
    expect(view.host.textContent).not.toContain("Вложения");
    expect(Array.from(projectSelect(view.host).options, (one) => one.value)).toEqual(["", "bbp2", "bbp1"]);
  });

  it("окно, открытое заново: набранное в поле ввода берётся снова, только если оно изменилось", async () => {
    await world();
    chatInput({ text: "Первый текст" });
    const view = await popup();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(view.host), "Поправил в окне");
      field(view.host).dispatchEvent(new Event("input", { bubbles: true }));
    });
    unmountAll();
    const again = mount(<view.Popup />);
    expect(field(again.host).value).toBe("Поправил в окне");
    unmountAll();
    chatInput({ text: "Новый текст в чате" });
    const third = mount(<view.Popup />);
    expect(field(third.host).value).toBe("Новый текст в чате");
  });

  it("окно закрыто, пока цепочка идёт: она доходит до конца, поле очищено, открытое заново называет задачу", async () => {
    let answer = () => {};
    const { t } = await world({ held: { method: "task.create", until: new Promise<void>((resolve) => (answer = resolve)) } });
    const composer = chatInput({ text: "Долгая задача" });
    const view = await popup();
    await click(button(view.host, "Только создать"));
    await outcome(said(view.host, "Делаю: создание задачи…"));
    unmountAll();
    expect([composer.text, tasks(t)]).toEqual(["Долгая задача", []]);
    answer();
    await outcome(() => composer.text === "");
    expect(tasks(t)).toEqual([{ title: "Долгая задача", phase: "ready" }]);
    const again = mount(<view.Popup />);
    await until(() => expect(again.host.textContent).toContain("Задача создана"));
    expect(button(again.host, "Открыть в Империуме")).toBeDefined();
    unmountAll();
    expect(field(mount(<view.Popup />).host).value).toBe("");
  }, 90_000);

  it("открытая панель Империума после окна чата по-прежнему отправляет свои команды", async () => {
    const { t } = await world();
    chatInput({ text: "Из чата" });
    host.navigate = { toPluginPanel: vi.fn(), toThread: vi.fn() };
    const { composerCustomizations, navPanels } = await registered();
    const { component: Body, headerContent: Header } = navPanels[0]!;
    mount(<Header />);
    const panel = mount(<Body />);
    const Popup = composerCustomizations[0]!.experimental_popups![0]!.component;
    const chat = mount(<Popup />);
    await until(() => expect(button(chat.host, "Только создать")).toBeDefined());
    await click(button(chat.host, "Только создать"));
    await outcome(said(chat.host, "Задача создана"));
    chat.unmount();
    await click(button(panel.host, "Отдельные задачи"));
    await until(() => expect(button(panel.host, "Новая задача")).toBeDefined());
    await click(button(panel.host, "Новая задача"));
    await until(() => expect(panel.host.querySelector('select[name="project"] option')).not.toBeNull());
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(panel.host), "Из панели");
      field(panel.host).dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(button(panel.host, "Только создать"));
    await outcome(() => tasks(t).length === 2);
    expect(tasks(t).map((one) => one.title)).toEqual(["Из чата", "Из панели"]);
  }, 90_000);
});
