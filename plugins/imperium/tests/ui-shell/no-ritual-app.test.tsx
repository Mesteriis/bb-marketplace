// @vitest-environment jsdom
// T1548-r1 (D1193): окно (`app.tsx` настоящий) поверх настоящего корня плагина с сервером, который подтверждения не спрашивает.
// Пока окно не знает режима или помнит прежний, необратимое одним нажатием не уходит. Двойники — только хост BB и `useRpc()`.
import { act, type ComponentType } from "react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launchPrepare } from "../../src/composition/launch.ts";
import { nodeIdentity } from "../../src/composition/node-local.ts";
import type { CommandEnvelope } from "../../src/core/application/envelope.ts";
import { disposeStorageHosts } from "../support/fake-storage-host.ts";
import { booted, seed, unloadWorlds, type World } from "../support/root-world.ts";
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
  await unloadWorlds();
});

/**
 * Ключ настроен раньше, затем владелец выбрал «Не спрашивать»; задача пущена, тред исполнителя создан. Перезагрузка стоит до
 * пуска: двойник BB тредов через неё не переносит.
 */
async function world() {
  const t: World = await booted(undefined, undefined, { ownerKey: true });
  await vi.waitFor(() => expect(nodeIdentity.diagnostics().admitted).toBe(true));
  seed(t);
  await vi.waitFor(() => expect(t.port.all("SELECT 1 FROM host_environment")).toHaveLength(1));
  const owner = (name: string, payload: unknown, over: Partial<CommandEnvelope>) => {
    const body = t.envelope(name, payload, over);
    return t.application().execute(body, t.signed(body));
  };
  const rev = (task: string) => t.port.get<{ rev: number }>("SELECT rev FROM task WHERE id = ?", [task])!.rev;
  /** Задача без критерия от создания до треда исполнителя — командами сервера. */
  const launched = async () => {
    const task = owner("task.create", { title: "Выгрузка из окна" }, { scope: { project: "p1", campaign: "c1" } }).entity_refs[0]!.id;
    for (const [name, payload] of [
      ["task.transition", { to: "analysis" }], ["task.transition", { to: "ready" }],
      ["task.assign", { profile_revision_id: "pr-live", assignee_node_id: t.nodeId, assignee_host_id: "h1" }],
    ] as const) {
      expect(owner(name, payload, { scope: { task, project: "p1", campaign: "c1" }, expected_rev: rev(task) })).toMatchObject({ status: "ok" });
    }
    const body = t.envelope("attempt.start", {}, { scope: { task }, expected_rev: rev(task) });
    expect(await launchPrepare.execute(body, t.signed(body))).toMatchObject({ status: "ok" });
    const thread = () => t.port.get<{ thread_id: string | null }>("SELECT thread_id FROM execution_attempt WHERE task_id = ?", [task])?.thread_id;
    await vi.waitFor(async () => {
      await t.imperium.tick();
      expect(thread()).toEqual(expect.any(String));
    });
    return { task, thread: thread()! };
  };
  await t.reload();
  await vi.waitFor(() => expect(nodeIdentity.state().status).toBe("ready"));
  const work = await launched();
  /** `lost` — ответы `owner.session.context` не доходят; `old` — они без поля `confirm`, как до смены настройки. */
  const net = { lost: false, old: false };
  host.rpc = {
    call: async (method, input) => {
      if (net.lost && method === "owner.session.context") throw new Error("ответ потерян");
      const answer = await t.h.rpc[method]!(JSON.parse(JSON.stringify(input ?? {})), { experimental_caller: { kind: "client" }, experimental_signal: new AbortController().signal });
      if (!net.old || method !== "owner.session.context") return answer;
      const { confirm: _, ...before } = answer as Record<string, unknown>;
      return before;
    },
  };
  const attempt = () => t.port.get<{ execution_state: string }>("SELECT execution_state FROM execution_attempt WHERE task_id = ?", [work.task])!.execution_state;
  /** Исполнитель отчитался и сдал: задача ждёт приёмки. */
  const handOver = () => {
    const executor = (name: string, payload: unknown) => t.application().execute(t.envelope(name, payload, { scope: { task: work.task } }), t.tool(work.thread));
    expect(executor("result.report", { result: "pass", summary: "Готово" })).toMatchObject({ status: "ok" });
    expect(executor("task.transition", { to: "review" })).toMatchObject({ status: "ok" });
  };
  const phase = () => t.port.get<{ phase: string }>("SELECT phase FROM task WHERE id = ?", [work.task])!.phase;
  return { t, task: work.task, net, attempt, phase, handOver };
}

type World1 = Awaited<ReturnType<typeof world>>;

/** Окно и выбранная задача в панели справа. */
async function open(w: World1) {
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let entry: { component: ComponentType; headerContent: ComponentType } | undefined;
  app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
  const { component: Body, headerContent: Header } = entry!;
  mount(<Header />);
  mount(<Body />);
  const card = () => document.querySelector<HTMLElement>(`[data-task-id="${w.task}"]`);
  await until(() => expect(card(), document.body.textContent!.slice(0, 600)).not.toBeNull());
  await click(card());
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  const find = (where: ParentNode | null, label: string) => Array.from(where?.querySelectorAll("button") ?? [])
    .find((b) => b.textContent === label && b.getAttribute("aria-disabled") !== "true");
  const press = async (where: () => ParentNode | null, label: string) => {
    await until(() => expect(find(where(), label), `${label}: ${Array.from(where()?.querySelectorAll("button, p, h3, h4, [role=alert]") ?? []).map((e) => e.textContent).join(" | ")}`).toBeDefined());
    await showPaneOf(where());
    await click(find(where(), label));
  };
  const pane = () => testid("right-pane");
  /** Дать ушедшей команде дойти: дальше проверяется, что она не уходила. */
  const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 300)));
  return { dialog, pane, press, settle };
}

describe("confirm: none — настоящий сервер", () => {
  it("первый ответ context потерян: «Остановить попытку» без «Подтвердить» не уходит", async () => {
    const w = await world();
    w.net.lost = true;
    const view = await open(w);
    const before = w.attempt();
    await view.press(view.pane, "Остановить попытку");
    await view.settle();
    expect(w.attempt()).toBe(before);
    w.net.lost = false;
    await view.press(view.dialog, "Подтвердить");
    await until(() => expect(w.attempt()).toBe("stop_requested"));
    expect(testid("owner-phrase")).toBeNull();
  }, 60_000);

  it("первый ответ context потерян: «Принять» без подтверждения не уходит", async () => {
    const w = await world();
    w.handOver();
    w.net.lost = true;
    const view = await open(w);
    await view.press(view.pane, "Принять");
    await view.settle();
    expect(w.phase()).toBe("review");
    w.net.lost = false;
    await view.press(view.dialog, "Принять");
    await until(() => expect(w.phase()).toBe("accepted"));
    expect(testid("owner-phrase")).toBeNull();
  }, 60_000);

  it("окно помнит phrase, а сервер уже не спрашивает: первое нажатие «Остановить попытку» ничего не шлёт, следующее — с «Подтвердить»", async () => {
    const w = await world();
    w.net.old = true;
    const view = await open(w);
    await view.settle();
    w.net.old = false;
    const before = w.attempt();
    await view.press(view.pane, "Остановить попытку");
    await view.settle();
    expect(w.attempt()).toBe(before);
    await view.press(view.pane, "Остановить попытку");
    await view.press(view.dialog, "Подтвердить");
    await until(() => expect(w.attempt()).toBe("stop_requested"));
  }, 60_000);

  it("окно помнит phrase, а сервер уже не спрашивает: первое нажатие «Принять» ничего не шлёт, следующее — с подтверждением", async () => {
    const w = await world();
    w.handOver();
    w.net.old = true;
    const view = await open(w);
    await view.settle();
    w.net.old = false;
    await view.press(view.pane, "Принять");
    await view.settle();
    expect(w.phase()).toBe("review");
    await view.press(view.pane, "Принять");
    await view.press(view.dialog, "Принять");
    await until(() => expect(w.phase()).toBe("accepted"));
  }, 60_000);
});
