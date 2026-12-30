// @vitest-environment jsdom
// T1550, D1188: цепочка «Запустить» оборвалась, вкладку перезагрузили — памяти в браузере нет, а задача на доске доводится
// до пуска своей кнопкой шага. Настоящее окно (`app.tsx`) поверх настоящего корня.
import { act, type ComponentType } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nodeIdentity } from "../../src/composition/node-local.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { booted, unloadWorlds, type World } from "../support/root-world.ts";
import { click, mount, testid, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useBbNavigate: () => ({ toThread: vi.fn() }),
  experimental_useSidebarThreads: () => ({ threads: [] }),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
}));

afterAll(() => disposeStorageHosts());
beforeEach(() => vi.resetModules());
afterEach(async () => {
  unmountAll();
  window.localStorage.clear();
  await unloadWorlds();
});

type Input = Record<string, unknown> & { payload?: { to?: string } };
type Broken = (method: string, input: Input) => boolean;

/** Настоящий корень; `broken` — команда, которая один раз не доходит до сервера. */
async function world(broken: Broken) {
  const t: World = await booted(undefined, [{ id: "bbp1", name: "web" }], { ownerKey: true });
  // Узел допущен и удержание снято при старте, умолчания пуска готовы (T1547): ручной подготовки нет.
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  await vi.waitFor(() => expect(t.imperium.status().held).toBe(false));
  let armed = true;
  host.rpc = {
    call: async (method, input) => {
      const body = JSON.parse(JSON.stringify(input ?? {})) as Input;
      if (armed && broken(method, body)) {
        armed = false;
        throw new Error("offline");
      }
      return t.h.rpc[method]!(body, { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal });
    },
  };
  return { t };
}

async function open() {
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let entry: { component: ComponentType; headerContent: ComponentType } | undefined;
  app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
  const { component: Body, headerContent: Header } = entry!;
  mount(<Header />);
  mount(<Body />);
}

const enabled = (b: HTMLButtonElement) => !b.disabled && b.getAttribute("aria-disabled") !== "true";
const button = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.startsWith(label) && enabled(b));
const step = () => document.querySelector<HTMLButtonElement>('button[data-part="step"]');
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

const type = (element: HTMLInputElement | HTMLTextAreaElement, value: string) => act(() => {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
});

/** Фразу спрашивают по пути (на этой базе команды подписываются) — вводится, пока не готов исход. */
async function signing(done: () => boolean) {
  await vi.waitFor(async () => {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(done(), document.body.textContent ?? "").toBe(true);
  }, { timeout: 30_000, interval: 20 });
}

/** «Новая задача → Запустить» до названного шага, на котором цепочка встала. */
async function stopped(at: string) {
  await open();
  await until(() => expect(button("Отдельные задачи")).toBeDefined());
  await click(button("Отдельные задачи"));
  await until(() => expect(button("Новая задача")).toBeDefined());
  await click(button("Новая задача"));
  await until(() => expect(dialog()?.querySelector('select[name="project"] option')).not.toBeNull());
  act(() => {
    const project = dialog()!.querySelector<HTMLSelectElement>('select[name="project"]')!;
    project.value = "bbp1";
    project.dispatchEvent(new Event("change", { bubbles: true }));
  });
  type(dialog()!.querySelector<HTMLTextAreaElement>('textarea[name="text"]')!, "Выгрузить отчёт");
  await click(button("Запустить"));
  await signing(() => (dialog()?.querySelector('[role="alert"]')?.textContent ?? "").startsWith(`Остановилось на шаге «${at}»`));
}

/** Как после перезагрузки вкладки: всё, что окно помнило, забыто. */
async function reload() {
  unmountAll();
  window.localStorage.clear();
  vi.resetModules();
  await open();
  await until(() => expect(button("Отдельные задачи")).toBeDefined());
  await click(button("Отдельные задачи"));
  await until(() => expect(document.querySelector("[data-task-id]")).not.toBeNull());
  await click(document.querySelector<HTMLElement>("[data-task-id]"));
}

/** Что заполнить в окне, которое открыла кнопка шага: критерий — текстом и файлом, назначение — выбором пары. */
async function fill() {
  const form = dialog()?.querySelector("form");
  if (!form) return false;
  const [text, ...rest] = Array.from(form.querySelectorAll("input:not([type])")) as HTMLInputElement[];
  if (text) type(text, "Отчёт есть");
  for (const field of rest) type(field, "REPORT.md");
  const pair = form.querySelector<HTMLInputElement>('input[type="radio"]');
  if (pair !== null) await click(pair);
  const submit = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  if (!enabled(submit)) return false;
  await click(submit);
  return true;
}

/** Нажимает кнопку шага, пока не появится попытка; возвращает её подписи по порядку. */
async function byStepButton(w: Awaited<ReturnType<typeof world>>): Promise<string[]> {
  const attempted = () => w.t.port.all("SELECT 1 FROM execution_attempt").length === 1;
  const pressed: string[] = [];
  while (!attempted() && pressed.length < 6) {
    await signing(() => step() !== null && enabled(step()!) && step()!.textContent !== pressed.at(-1));
    pressed.push(step()!.textContent!);
    const before = w.t.port.get<{ rev: number }>("SELECT rev FROM task")!.rev;
    await click(step());
    await until(async () => expect(attempted() || (await fill()) || w.t.port.get<{ rev: number }>("SELECT rev FROM task")!.rev > before).toBe(true));
    await signing(() => attempted() || w.t.port.get<{ rev: number }>("SELECT rev FROM task")!.rev > before);
  }
  return pressed;
}

const to = (phase: string): Broken => (method, input) => method === "task.transition" && input.payload?.to === phase;
const command = (name: string): Broken => (method) => method === name;

describe("после перезагрузки задача доводится своей кнопкой шага (D1188)", () => {
  it.each<[string, Broken, readonly string[]]>([
    ["перевод в анализ", to("analysis"), ["В анализ", "Готово к работе", "Назначить", "Запустить"]],
    ["перевод в «Готово к работе»", to("ready"), ["Готово к работе", "Назначить", "Запустить"]],
    ["назначение", command("task.assign"), ["Назначить", "Запустить"]],
    ["запуск", command("attempt.start"), ["Запустить"]],
  ])("обрыв на шаге «%s»", async (at, broken, buttons) => {
    const w = await world(broken);
    await stopped(at);
    await reload();
    // Без T1551 в «Анализе» кнопка сперва просит критерий; с ней этого нажатия нет.
    expect((await byStepButton(w)).filter((label) => label !== "Задать критерий")).toEqual(buttons);
    for (const table of ["task", "execution_attempt", "campaign", "agent_profile"]) expect(w.t.port.all(`SELECT 1 FROM ${table}`), table).toHaveLength(1);
  }, 90_000);
});

it("открывает доску заявок через настоящие чтения К8 и оставляет отдельные задачи доступными", async () => {
  await world(() => false);
  const calls = vi.spyOn(host.rpc!, "call");
  await open();
  await until(() => expect(document.querySelector(".if-flow")).not.toBeNull());
  await click(button("Список заявок"));
  await until(() => expect(document.querySelector(".ip-table")).not.toBeNull());
  expect(calls.mock.calls.map(([method]) => method)).toEqual(expect.arrayContaining(["view.changes", "view.runs", "view.cards"]));
  expect(document.querySelector(".ip-table")?.closest("[hidden]")).toBeNull();
  expect(document.querySelector(".ip-table")?.textContent).toContain("Заявок пока нет");
  await click(button("Отдельные задачи"));
  expect(document.querySelector(".ip-table")?.closest("[hidden]")).not.toBeNull();
  expect(button("Новая задача")?.closest("[hidden]")).toBeNull();
});

it("«Создать» в шапке открывает заявку с другой вкладки и не подменяет её отдельной задачей", async () => {
  await world(() => false);
  const original = host.rpc!.call;
  host.rpc!.call = async (method, input) => method === "view.pipelines"
    ? {ok:true,value:{pipelines:[{pipelineId:"development",name:"Разработка",state:"active",version:1}],builtin:null}}
    : original(method,input);
  await open();
  await until(() => expect(button("Отдельные задачи")).toBeDefined());
  await click(button("Отдельные задачи"));
  await click(button("Создать"));
  await until(() => expect(document.querySelector("dialog")?.textContent).toContain("Сразу в работу"));
  expect(document.querySelector("dialog")?.textContent).toContain("Разработка");
  expect(document.querySelector("dialog")?.textContent).toContain("В бэклог");
  expect(document.querySelector("dialog")?.closest("[hidden]")).toBeNull();
});

it("шапка объясняет отсутствие каталога, повтор открывает форму заявки", async () => {
  await world(() => false);
  const original = host.rpc!.call;
  let available = false;
  host.rpc!.call = async (method, input) => method === "view.pipelines"
    ? available ? {ok:true,value:{pipelines:[{pipelineId:"development",name:"Разработка",state:"active",version:1}],builtin:null}}
      : {ok:false,code:"no_reply"}
    : original(method,input);
  await open();
  await until(() => expect(document.querySelector(".if-flow")).not.toBeNull());
  await click(button("Создать"));
  await until(() => expect(document.querySelector("dialog")?.textContent).toContain("Не удалось загрузить список конвейеров"));
  available = true;
  await click(Array.from(document.querySelectorAll<HTMLButtonElement>("dialog button")).find(b => b.textContent === "Повторить"));
  await until(() => expect(document.querySelector("dialog")?.textContent).toContain("Разработка"));
  expect(document.querySelector("dialog")?.textContent).toContain("Сразу в работу");
});
