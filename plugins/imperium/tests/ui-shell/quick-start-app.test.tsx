// @vitest-environment jsdom
// T1550: «Новая задача → Запустить» с пустого узла — настоящее окно (`app.tsx`) поверх настоящего корня. Есть только проект BB:
// привязка, кампания, роль, исполнитель и его публикация делаются сами, по правилам настоящего сервера.
// T1547: настройки по умолчанию — ни подписи, ни ручного допуска узла, снятия удержания и настройки пуска.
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

const TEXT = `Выгрузить отчёт за квартал\n${"Строка с подробностями.\n".repeat(100)}Последняя строка.`;

/** Плагин как после установки: настройки не тронуты, узел не допускают, удержание не снимают, пуск не настраивают. */
async function world(ownerKey: boolean) {
  const t: World = await booted(undefined, [{ id: "bbp1", name: "web" }], { ownerKey });
  // Ожидание собственного старта плагина, не действие владельца.
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  host.rpc = {
    call: async (method, input) =>
      t.h.rpc[method]!(JSON.parse(JSON.stringify(input ?? {})), { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal }),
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

const button = (label: string) => Array.from(document.querySelectorAll("button"))
  .find((b) => b.textContent === label && !b.disabled && b.getAttribute("aria-disabled") !== "true");
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const stopped = () => dialog()?.querySelector('[role="alert"]')?.textContent ?? "";

/** Ждёт исхода цепочки; фразу спрашивать нечем и незачем. */
async function outcome(done: () => boolean) {
  await vi.waitFor(async () => {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
    expect(testid("owner-phrase")).toBeNull();
    expect(done(), document.body.textContent ?? "").toBe(true);
  }, { timeout: 30_000, interval: 20 });
}

/** «Создать» → весь текст → «Запустить». */
async function newTask() {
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
  const field = dialog()!.querySelector<HTMLTextAreaElement>('textarea[name="text"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, TEXT);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(button("Запустить"));
}

/** Дублей нет, диспетчер создаёт один тред, и исполнитель получает весь многострочный текст. */
async function delivered(t: World) {
  for (const table of ["project", "campaign", "agent_profile", "task", "execution_attempt"]) expect(t.port.all(`SELECT 1 FROM ${table}`), table).toHaveLength(1);
  const spawns = () => t.h.fake.calls.filter((call) => call.method === "threads.spawn") as unknown as { args: { prompt: string } }[];
  await vi.waitFor(async () => {
    await t.imperium.tick();
    expect(spawns()).toHaveLength(1);
  });
  expect(spawns()[0]!.args.prompt).toContain(`# Поручение: ${TEXT}`);
}

describe("«Новая задача → Запустить» на настоящем корне", () => {
  it.each([["новая база без ключа владельца", false], ["база с настроенным ключом владельца", true]])(
    "%s: с пустого узла цепочка сама доходит до пуска, без фразы и «Продолжить»", async (_name, ownerKey) => {
      const { t } = await world(ownerKey);
      await newTask();
      await outcome(() => dialog() === null || stopped().startsWith("Остановилось на шаге"));
      expect(stopped()).toBe("");
      await delivered(t);
      expect(t.port.all("SELECT 1 FROM approval")).toEqual([]);
      expect(t.port.all("SELECT key FROM meta WHERE key >= 'launch.' AND key < 'launch/'")).toEqual([]);
    }, 90_000);

  it("владелец оставил перечень подтверждённых пустым: цепочка называет, почему пуск закрыт, и продолжается после исправления", async () => {
    const { t } = await world(false);
    t.port.run("INSERT INTO meta (key, value, created_at, updated_at, created_by) VALUES ('launch.attested_providers', '[]', 1, 1, 'seed')");
    await newTask();
    await outcome(() => stopped().startsWith("Остановилось на шаге"));
    expect(stopped()).toBe("Остановилось на шаге «исполнитель». Не нашлось модели разрешённого поставщика. Проверьте настройки пуска и каталог моделей в BB, затем нажмите «Продолжить».");
    expect(t.port.all("SELECT title, phase FROM task")).toEqual([]);

    t.port.run("UPDATE meta SET value = '[\"claude-code\"]' WHERE key = 'launch.attested_providers'");
    await click(button("Продолжить"));
    await outcome(() => dialog() === null);
    await delivered(t);
  }, 90_000);
});
