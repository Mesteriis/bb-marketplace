// @vitest-environment jsdom
// T1531, D1092, D1100, T1547: действия 1, 3, 4, 8, 9, 9а и 14 листа подряд на пустой базе с настройками по умолчанию —
// только нажатиями в окне. Ручных шагов нет: ни настройки подтверждения, ни переключателя с перезагрузкой, ни допуска узла,
// ни настройки пуска, ни снятия удержания. Сервер — настоящий корень плагина, двойник только у BB (host, репозиторий,
// настройки); ни одна команда и ни одно чтение не идут мимо окна.
import { act, type ComponentType } from "react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { startImperium } from "../../src/adapters/bb/imperium-start.ts";
import { imperiumParts } from "../../src/composition/root.ts";
import { disposeStorageHosts, type StorageHost } from "../support/fake-storage-host.ts";
import { bbOfSource, OWN_HOST } from "../support/p3c-repo-facts.ts";
import { fakeSource, HEAD } from "../support/projects-kit.ts";
import { createTransportsHost, type TransportsHost } from "../support/transports-host.ts";
import { mount, unmountAll } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Клиент RPC того окна, что смонтировано: `useRpc()` отдаёт его каждому дереву этого окна. */
const bridge = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => bridge.rpc,
}));

const running: TransportsHost[] = [];
afterEach(async () => {
  unmountAll();
  for (const h of running.splice(0)) await h.unload();
  window.localStorage.clear();
});
afterAll(disposeStorageHosts);

/** BB владельца: один host и один отдельный проект из подготовки П6. */
function bbRepository() {
  const base = bbOfSource(fakeSource(), "own");
  const project = { id: "bb-s1", name: "s1-probe", sources: [{ id: "src", type: "local_path", hostId: OWN_HOST, path: "/srv/bb-s1", isDefault: true }] };
  return { ...base, sdk: { ...base.sdk, projects: { ...base.sdk.projects, list: async () => [project] as never } } };
}

async function install(storage?: StorageHost) {
  const h = createTransportsHost(storage, { repo: bbRepository() });
  running.push(h);
  const imperium = await startImperium(h.bb, imperiumParts);
  expect(imperium.status()).toMatchObject({ outcome: "ready" });
  return h;
}

const pause = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));

/** Вкладка «Империум»: свежий клиент, как после открытия или перезагрузки плагина. */
async function openTab(h: TransportsHost) {
  vi.resetModules();
  const rpc = { call: (method: string, input?: unknown) => h.callRpc(method, input) };
  bridge.rpc = rpc;
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let panel: { component: ComponentType; headerContent: ComponentType } | undefined;
  app.setup({ slots: { navPanel: (entry: typeof panel) => { panel = entry; } } });
  const Header = panel!.headerContent;
  const Body = panel!.component;
  const view = mount(<><Header /><Body /></>);
  const all = <E extends HTMLElement>(selector: string) => Array.from(view.host.querySelectorAll<E>(selector));
  const one = (selector: string) => view.host.querySelector<HTMLElement>(selector);
  const text = () => (view.host.textContent ?? "").replace(/\u00a0/g, " ");
  const block = (name: string) => (one(`[data-block="${name}"]`)?.textContent ?? "").replace(/\u00a0/g, " ");
  const button = (label: string) => all<HTMLButtonElement>("button").find((b) => b.textContent === label);
  const click = async (element: HTMLElement | null | undefined) => {
    expect(element, "элемента для нажатия нет").toBeTruthy();
    await act(async () => element!.click());
    await pause();
  };
  /** Ждёт, пока окно покажет ожидаемое; фразу никто не вводит. */
  const until = async (check: () => void) => {
    for (let at = 0; at < 600; at += 1) {
      try {
        check();
        return;
      } catch {
        await pause();
      }
    }
    check();
  };
  return { ...view, all, one, text, block, button, click, until };
}

type Tab = Awaited<ReturnType<typeof openTab>>;

/** Ввод в поле, которым управляет React. */
async function type(field: Element, value: string): Promise<void> {
  const owner = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(owner, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const section = (tab: Tab, name: string) => tab.all('[data-part="sections"] [role="tab"]').find((one) => one.textContent === name)!;
const spawned = (h: TransportsHost) => h.fake.calls.filter((call) => call.method === "threads.spawn");

describe("лист S1, действия 1–9а и 14 подряд", () => {
  it("на пустой базе проходятся нажатиями в окне без ручных шагов", { timeout: 180_000 }, async () => {
    // 1. Установить и открыть вкладку: сразу доска, первичной настройки подтверждения нет.
    const h = await install();
    const tab = await openTab(h);
    await tab.until(() => expect(section(tab, "Настройки")).toBeDefined());
    expect(tab.one('[data-testid="owner-setup"]')).toBeNull();
    await tab.click(section(tab, "Настройки"));
    await tab.until(() => expect(tab.block("start")).toContain("Номер запуска: "));
    expect(tab.block("start")).toContain("Исход: ready");
    expect(tab.block("start")).toContain("Журнал: ok");
    // Удерживать нечего — после сверки удержание снято само (D1181).
    expect(tab.block("hold")).toContain("Удержание снято");
    expect(tab.block("registration")).toContain("CLI: 1");
    expect(tab.block("registration")).toContain("HTTP: пар нет");
    expect(spawned(h)).toEqual([]);

    // 3. Два инструмента исполнителя.
    await tab.click(tab.all("summary").find((one) => one.textContent === "Список пар"));
    for (const name of ["result.report", "task.transition"]) expect(tab.block("registration")).toContain(name);

    // 4. Режим среды текущего запуска.
    await tab.until(() => expect(tab.block("environment")).toContain("режим «П»"));
    // D1193: без подтверждения пометки о нём нет.
    expect(tab.block("environment")).not.toContain("не гарантировано");
    expect(tab.block("environment")).toContain("Текущий запуск");
    expect(tab.block("environment")).toContain(OWN_HOST);

    // 8. Свой узел допущен при старте: ни пробы без подписи, ни кнопки допуска. Ключ владельца не нужен.
    await tab.until(() => expect(tab.block("node")).toContain("Идентичность: готова"));
    // D1193: без подтверждения окно о допуске не говорит; что узел допущен, отвечает сервер.
    expect(tab.block("node")).not.toContain("Итог:");
    expect(await h.callRpc("view.diagnostics", {})).toMatchObject({ value: { node: { admitted: true } } });
    expect([tab.button("Проверить отказ без подписи"), tab.button("Допустить собственный узел")]).toEqual([undefined, undefined]);
    // Без подтверждения говорить о ключе и операциях владельца нечего — блока «Владелец» нет.
    expect(tab.one('[data-block="owner"]')).toBeNull();

    // 9. Привязать проект.
    await tab.until(() => expect(tab.button("Добавить существующий проект")).toBeDefined());
    await tab.click(tab.button("Добавить существующий проект"));
    await tab.until(() => expect(tab.one('select[name="bbProject"]')?.textContent).toContain("s1-probe"));
    await tab.click(tab.one('dialog details summary'));
    const target = tab.one('input[name="newName"]') as HTMLInputElement;
    if (target.value === "") await type(target, "s1-probe");
    for (const name of ["map", "review"]) {
      const flag = tab.one(`input[name="${name}"]`) as HTMLInputElement;
      expect(flag.checked).toBe(true);
      await tab.click(flag);
    }
    await tab.click(tab.button("Добавить"));
    await tab.until(() => {
      expect(tab.one('dialog[aria-label="Добавить существующий проект"]')).toBeNull();
      expect(tab.one('[data-testid="projects-list"]')?.textContent).toContain("s1-probe");
    });

    // 9. Создать кампанию с одним требованием.
    await tab.click(section(tab, "Доска"));
    await tab.until(() => expect(tab.button("Сведения")).toBeDefined());
    await tab.click(tab.button("Сведения"));
    await tab.until(() => expect(tab.button("Создать кампанию")).toBeDefined());
    await tab.click(tab.button("Создать кампанию"));
    await tab.until(() => expect(tab.one("form[aria-label] textarea, form[aria-label] input")).not.toBeNull());
    const fields = tab.all<HTMLInputElement | HTMLTextAreaElement>("form[aria-label] input, form[aria-label] textarea");
    for (const field of fields) await type(field, field.name === "code" ? "R-1" : "Пробная кампания");
    await tab.click(tab.one('form[aria-label] button[type="submit"]'));
    await tab.until(() => expect(tab.text()).toContain("Кампания создана"));

    // 9. Слева — привязка с коммитом и одна кампания.
    expect(tab.button("Сведения")?.getAttribute("aria-expanded")).toBe("true");
    await tab.until(() => expect(tab.one('[data-part="details"]')?.textContent).toContain("— действует"));
    const details = tab.one('[data-part="details"]')!.textContent!;
    for (const part of ["Проект BB: bb-s1", "Состояние: действует", `Коммит привязки: ${HEAD}`]) expect(details).toContain(part);
    expect(tab.all('[data-part="details"] [data-part="campaign"]')).toHaveLength(1);

    // 9а. На пустой базе привязанный проект и оба поставщика разрешены, правки без вопроса (D1181, D1300).
    await tab.click(section(tab, "Настройки"));
    await tab.click(tab.one('[data-part="launch-controls"] summary'));
    await tab.until(() => {
      expect(tab.text()).toContain("Проектов для запуска: 1");
      expect(tab.text()).toContain("Разрешённые исполнители: Claude Code, Codex");
    });
    expect(tab.text()).toContain("Режим: правки без вопроса");
    await tab.until(() => expect(tab.all('[data-part="launch-form"] input[type="checkbox"]')).toHaveLength(3));
    const boxes = tab.all<HTMLInputElement>('[data-part="launch-form"] input[type="checkbox"]');
    expect(boxes.map((one) => one.checked)).toEqual([true, true, true]);

    // 14. Удерживать было нечего — удержание уже снято, кнопки снятия нет (D1181).
    await tab.click(section(tab, "Настройки"));
    await tab.until(() => expect(tab.block("hold")).toContain("Удержание снято"));
    expect(tab.block("hold")).toContain("Ждут отправки: 0, исход неясен: 0");
    expect(tab.block("hold")).toContain("Порченые строки: нет");
    expect(tab.button("Снять удержание")).toBeUndefined();
    expect([tab.one('[data-testid="owner-phrase"]'), spawned(h)]).toEqual([null, []]);
  });
});
