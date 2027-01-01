// @vitest-environment jsdom
// Настоящие app.tsx, корень, чтения К8/К10, команды и Git во временном проекте.
import { experimental_createHostEntryHarness } from "@get-bb/plugin-sdk/testing/host";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import entry from "../../host.ts";
import { createSandbox, type Sandbox } from "../support/p3c-repo-facts.ts";
import { booted, seed, unloadWorlds } from "../support/root-world.ts";
import { act, type ComponentType } from "react";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { nodeIdentity } from "../../src/composition/node-local.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { click, mount, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ toThread: vi.fn(), rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useBbNavigate: () => ({ toThread: host.toThread }),
  experimental_useSidebarThreads: () => ({ threads: [] }),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
}));

const MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5"];
let s: Sandbox | undefined;
afterAll(() => disposeStorageHosts());
afterEach(async () => {
  host.toThread.mockClear();
  unmountAll();
  window.localStorage.clear();
  await unloadWorlds();
  s?.close();
  vi.unstubAllEnvs();
});

async function world() {
  s = createSandbox();
  const repo = await s.repo("web");
  s.write(join(repo, "README.txt"), "проект\n");
  await s.commit(repo, "начало");
  const data = s.path("data");
  mkdirSync(data);
  vi.stubEnv("HOME", s.path());
  const harness = experimental_createHostEntryHarness(entry, { experimental_paths: { dataDir: data, tempDir: s.path() } });
  const card = s.path("card");
  const listed = [{ id: "bbp1", name: "web", sources: [{ id: "src", type: "local_path", hostId: "h1", path: repo, isDefault: true }] }];
  const t = await booted(undefined, undefined, undefined, {
    hosts: { experimental_client: () => ({ call: (method: string, input: unknown) => harness.experimental_call(method as never, input as never) }) },
    projects: { list: async () => listed, get: async () => listed[0] },
    environments: { get: async () => ({ hostId: "h1", path: card, branchName: "card/need" }) },
    executionOptions: async () => ({
      providers: [{ id: "claude-code", available: true }], modelLoadError: null, models: MODELS.map((model) => ({ id: model, model })),
    }),
  });
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT id FROM pipeline ORDER BY id")).toEqual([{ id: "development" }, { id: "existing-project" }, { id: "new-project" }, { id: "project-scheme" }]));
  const createCalls = vi.fn();
  host.rpc = {
    call: async (method, input) => {
      if (method === "pipeline.run.create") createCalls();
      return t.h.rpc[method]!(JSON.parse(JSON.stringify(input ?? {})), {
        experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal,
      });
    },
  };
  return { t, createCalls };
}

async function open() {
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let entry: { component: ComponentType; headerContent: ComponentType } | undefined;
  app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
  const { component: Body, headerContent: Header } = entry!;
  mount(<Header />);
  mount(<Body />);
}

const type = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
});

const button = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(".ip button"))
  .find((b) => b.textContent?.trim() === label && !b.disabled && !b.closest("[hidden]"));
const alerts = () => Array.from(document.querySelectorAll(".ip [role=alert]")).map(a => a.textContent).join(" ");

it.each(["доска и бэклог", "шапка и сразу в работу", "бэклог с промтом", "предел промта", "конфликт ревизии"])("Разработка: %s → первая карточка", async (path) => {
  const { t, createCalls } = await world();
  await open();
  await until(() => expect(button("＋ Создать заявку"), alerts()).toBeDefined());
  const backlog = path !== "шапка и сразу в работу";
  const prompt = path === "предел промта" ? "я".repeat(8000) : path === "конфликт ревизии" ? "Начни с API" : path === "бэклог с промтом" ? " Сначала контракт API.\nЗатем интерфейс. " : null;
  await click(backlog ? button("＋ Создать заявку") : document.querySelector<HTMLButtonElement>('[data-part="imperium-header"] button'));
  await until(() => expect(document.querySelector('dialog select[name=project] option[value=p1]')).not.toBeNull());
  expect(document.querySelector("dialog")?.textContent).toContain("Разработка");
  const pipeline = Array.from(document.querySelectorAll<HTMLSelectElement>("dialog select"))
    .find(select => select.closest("label")?.textContent?.startsWith("Конвейер"));
  expect(Array.from(pipeline?.options ?? []).map(({ value, textContent }) => [value, textContent?.trim()]))
    .toEqual([["development", "Разработка · Версия 1"]]);
  act(() => {
    const project = document.querySelector<HTMLSelectElement>("dialog select[name=project]")!;
    project.value = "p1";
    project.dispatchEvent(new Event("change", { bubbles: true }));
  });
  type(document.querySelector<HTMLTextAreaElement>("dialog textarea")!, "Список задач на Go и React");
  if (backlog) {
    await click(button("В бэклог"));
    await until(() => expect(button("В работу"), alerts()).toBeDefined());
    expect(t.port.get("SELECT state FROM pipeline_run")).toMatchObject({ state: "backlog" });
    await click(button("В работу"));
    expect(document.querySelector(".if-prompt textarea")).not.toBeNull();
    const field = document.querySelector<HTMLTextAreaElement>(".if-prompt textarea")!;
    if (path === "предел промта") {
      type(field, "я".repeat(8001));
      expect(document.querySelector<HTMLButtonElement>(".if-prompt .ip-primary")?.disabled).toBe(true);
      expect(document.querySelector(".if-prompt small")?.textContent).toBe("8001 / 8000");
    }
    if (prompt) type(field, prompt);
    if (path === "конфликт ревизии") {
      // Другая вкладка успела изменить идею в локальной базе стенда.
      t.port.run("UPDATE campaign SET goal = 'Уточнённые требования' WHERE id IN (SELECT campaign_id FROM pipeline_run)");
      t.port.run("UPDATE pipeline_run SET rev = rev + 1");
      await click(button("В работу"));
      await until(() => expect(alerts()).toContain("Заявка обновилась"));
      expect(document.querySelector<HTMLTextAreaElement>(".if-prompt textarea")?.value).toBe("Начни с API");
      expect(t.port.get("SELECT state, prompt FROM pipeline_run")).toMatchObject({state:"backlog",prompt:null});
      await until(() => expect(document.querySelector(".if-request")?.textContent).toBe("Уточнённые требования"));
      expect(document.querySelector(".if-prompt [role=status]")?.textContent).toContain("Заявка изменилась");
    }
    await click(button("В работу"));
  } else {
    await click(button("Сразу в работу"));
  }
  await until(() => expect(t.port.get("SELECT state FROM pipeline_run"), alerts()).toMatchObject({ state: "running" }));
  await vi.waitFor(async () => {
    await act(async () => { await t.imperium.tick(); });
    expect(t.port.all("SELECT task_id FROM pipeline_card WHERE kind = 'work'")).toHaveLength(1);
  }, { timeout: 10000, interval: 200 });
  // У двойника BB нет доставки realtime. При возврате фокуса окно само читает view.changes и view.run.
  act(() => { window.dispatchEvent(new Event("focus")); });
  await until(() => expect(document.querySelector(".ip [data-pipe-card]"), alerts()).not.toBeNull());
  expect(document.querySelector(".ip h2")?.textContent).toBe("Список задач на Go и React");
  const card = t.port.get<{ task_id: string }>("SELECT task_id FROM pipeline_card WHERE kind = 'work'");
  expect(document.querySelector(".ip [data-pipe-card]")?.getAttribute("data-pipe-card")).toBe(card!.task_id);
  expect(document.querySelector(".ip [data-pipe-card]")?.textContent).toContain("Требования");
  expect(document.querySelector(".ip [data-pipe-card]")?.closest("[hidden]")).toBeNull();
  await until(() => expect(button("Тред заявки"), alerts()).toBeDefined());
  const main = t.port.get<{main_thread:string}>("SELECT main_thread FROM pipeline_run")!;
  expect(main.main_thread).toBeTruthy();
  await click(button("Тред заявки"));
  expect(host.toThread).toHaveBeenCalledWith(main.main_thread, {split:true});
  if (prompt) {
    expect(document.querySelector(".ip-bar details p")?.textContent).toBe(prompt);
    const first = t.h.fake.calls.find(call => call.method === "threads.spawn");
    expect(first?.args).toMatchObject({prompt, pluginMetadata:{imperium:{kind:"main"}}});
  } else {
    expect(document.querySelector(".ip-bar details p")).toBeNull();
    expect(t.port.get("SELECT prompt FROM pipeline_run")).toMatchObject({prompt:null});
  }
  if (backlog) {
    await click(button("Пауза"));
    await until(() => expect(button("Продолжить"), alerts()).toBeDefined());
    const row = t.port.get<{ rev: number }>("SELECT rev FROM pipeline_run")!;
    const reply = await host.rpc!.call("view.cards", { projectId: "p1" }) as {value: {cards: object[]}};
    expect(reply).toMatchObject({ok:true, value:{
      paused:[{runTitle:"Список задач на Go и React",rev:row.rev}],
      doneTotal:0, cards:[{cardId:card!.task_id,runState:"paused",runRev:row.rev}],
    }});
    for (const field of ["blocks","what","steps"]) expect(reply.value.cards[0]).not.toHaveProperty(field);
    await click(button("‹ Все заявки"));
    await until(() => expect(document.querySelector(".if-pauses")?.textContent, alerts()).toContain("Продолжить"));
    await click(document.querySelector<HTMLButtonElement>(".if-pauses button"));
    await until(() => expect(t.port.get("SELECT state FROM pipeline_run"), alerts()).toMatchObject({state:"running"}));
    await until(() => expect(document.querySelector(".if-pauses")).toBeNull());
  }
  expect(createCalls).toHaveBeenCalledTimes(1);
  expect(t.port.all("SELECT pipeline_id FROM pipeline_run")).toEqual([{ pipeline_id: "development" }]);
}, 45000);
