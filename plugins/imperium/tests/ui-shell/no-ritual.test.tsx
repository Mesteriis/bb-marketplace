// @vitest-environment jsdom
// T1548 (D1181, D1183): `owner.session.context` → `confirm: "none"`. Нет первой настройки, окна фразы, пометки уровня и сессии
// в шапке; команда уходит по нажатию без доказательства; окно открывается на «Доске». `app.tsx` настоящий.
import { act, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conflict, createPanel, mount, testid, unmountAll, until, type Panel } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => ({ call: (method: string, input?: unknown) => host.rpc!.call(method, input) }),
}));

beforeEach(() => vi.resetModules());
afterEach(() => {
  unmountAll();
  window.localStorage.clear();
});

/** Умолчания, которые сервер отдаёт, пока владелец ничего не сохранял (T1547). */
const TEAM = {
  executors: { limit: 1, live: 0 }, reviewers: { limit: 1, live: null }, invalid: [],
  launch: { permissionMode: "accept-edits", allowedProjects: ["bb-1"], attestedProviders: ["claude-code"] },
};
const DIAGNOSTICS = {
  owner: { state: "unconfigured" },
  start: { outcome: "ready", reason: null, journal: "ok", reconciled: true, mode: "normal", modeReason: null, storageSafeMode: null, bootId: "b1" },
  hold: { held: false, pending: 0, unknown: 0, heldIds: [], heldHash: "h0", heldCount: 0 },
  node: { nodeId: "node-7", admitted: true }, ownerProofEnabled: true, environment: [],
};
const READS: Readonly<Record<string, unknown>> = {
  "view.board": {
    nodes: [], tasks: [], projects: [], totals: { tasks: { total: 0, truncated: false } }, corrupt: { tasks: 0, events: 0 },
    localNode: { nodeId: "node-7", admission: "admitted", linkState: "up", confirmedAt: null },
  },
  "projects.list": [], "projects.candidates": [], "view.create_targets": { targets: [], total: { total: 0, truncated: false } },
  "view.team": TEAM, "view.diagnostics": DIAGNOSTICS, "view.roles": [], "view.agents": [], "view.models": [],
};

type Entry = { component: ComponentType<Record<string, unknown>>; headerContent: ComponentType<Record<string, unknown>> };

const teamRead = () => expect(testid("imperium-root")?.querySelector('[data-part="role"] > b')?.textContent).toBe("1");

async function open(panel: Panel, ready: () => void = teamRead) {
  host.rpc = {
    call: async (method, input) => (Object.hasOwn(READS, method) ? { ok: true, value: READS[method] } : panel.rpc.call(method, input)),
  };
  const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
  let entry: Entry | undefined;
  app.setup({ slots: { navPanel: (given: Entry) => { entry = given; } } });
  const { component: Body, headerContent: Header } = entry!;
  mount(<><div data-testid="bb-header"><Header /></div><Body /></>);
  await until(ready);
}

const unasked = () => {
  const panel = createPanel({ configured: false });
  panel.confirm = "none";
  return panel;
};
const button = (name: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent === name || b.getAttribute("aria-label") === name)!;

describe("confirm: none — окно без ритуалов", () => {
  it("нет первой настройки, пометки уровня и сессии в шапке; открыта «Доска»", async () => {
    await open(unasked());
    const text = document.body.textContent!;
    expect(testid("owner-setup")).toBeNull();
    expect(testid("owner-level")).toBeNull();
    expect(text).not.toContain("Сессия");
    expect(text).not.toContain("Подтверждение не гарантировано");
    expect(testid("section-heading")!.textContent).toBe("Доска");
    expect(document.querySelector('[data-part="diagnostics"]')).toBeNull();
  });

  it("шапка не пишет о запуске красным: настройки — умолчания сервера", async () => {
    await open(unasked());
    expect(document.querySelector('[data-part="s1-header"] [data-kind="closed"]')).toBeNull();
    expect(document.querySelector('[data-part="s1-header"] [role="alert"]')).toBeNull();
  });

  it("команда уходит по нажатию: ни окна фразы, ни доказательства", async () => {
    const panel = unasked();
    await open(panel);
    await act(async () => button("Настройки").click());
    await act(async () => document.querySelector<HTMLElement>('[data-part="launch-controls"] > summary')!.click());
    await act(async () => button("Добавить исполнителя").click());
    // Обычное окно смены предела было и раньше; за ним нет ни окна фразы, ни подписи.
    await act(async () => button("Подтвердить").click());
    await until(() => expect(panel.of("team.limits.set")).toHaveLength(1));
    expect(panel.of("team.limits.set")[0]).not.toHaveProperty("owner_proof");
    expect(testid("owner-phrase")).toBeNull();
    expect(testid("owner-notice")).toBeNull();
    expect(panel.of("owner.session.open")).toEqual([]);
  });

  it("тревога о разошедшемся состоянии не просит «подтвердить»", async () => {
    const panel = unasked();
    await open(panel);
    panel.next("team.limits.set", () => conflict());
    await act(async () => button("Настройки").click());
    await act(async () => document.querySelector<HTMLElement>('[data-part="launch-controls"] > summary')!.click());
    await act(async () => button("Добавить исполнителя").click());
    await act(async () => button("Подтвердить").click());
    await until(() => expect(testid("owner-notice")).not.toBeNull());
    expect(testid("owner-notice")!.textContent).toContain("Состояние изменилось. Проверьте его и нажмите ещё раз");
    expect(testid("owner-notice")!.textContent).not.toContain("подтвердите");
  });

});

describe("что не считается «не спрашивать» (D1193)", () => {
  it("операции владельца закрыты — кнопки шага нет и без подтверждения", async () => {
    const { ownerReadyOf } = await import("../../src/ui/s1/task-facts.ts");
    expect(ownerReadyOf({ ownerProofEnabled: false, owner: { state: "configured" } }, true)).toBe(false);
    expect(ownerReadyOf({ ownerProofEnabled: true, owner: { state: "unconfigured" } }, true)).toBe(true);
  });
});

describe("confirm: none — отправитель", () => {
  it("конфликт ревизии: следующая отправка — новой командой, область перечитана", async () => {
    const panel = unasked();
    const { createOwnerDesk } = await import("../../src/ui/owner/desk.ts");
    const { panelCommands } = await import("../../src/ui/rpc/commands.ts");
    const { ownerSessionPort } = await import("../../src/ui/rpc/owner-session.ts");
    const desk = createOwnerDesk();
    const disconnect = desk.connect(ownerSessionPort(panel.rpc));
    const commands = panelCommands(panel.rpc, desk);
    let reloads = 0;
    const submit = () => commands.submit(
      { commandId: "01930000-0000-7000-8000-000000000001", name: "task.transition", scope: { task: "t-1" }, payload: { to: "ready" }, expectedRev: 3 },
      { current: () => 3, reload: () => void (reloads += 1) });
    panel.next("task.transition", () => conflict());
    await submit();
    await submit();
    const [first, second] = panel.of("task.transition") as { command_id: string }[];
    expect(second!.command_id).not.toBe(first!.command_id);
    expect(reloads).toBe(1);
    disconnect();
  });
});
