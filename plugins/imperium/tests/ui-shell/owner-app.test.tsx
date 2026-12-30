// @vitest-environment jsdom
// P4-01c, T1558: приложение спрашивает сервер о подтверждении через `useRpc()` и, когда клиент хоста сменился, зовёт новый.
import { act, type ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, createPanel, mount, testid, unmountAll, until } from "./owner-rpc-kit.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const host = vi.hoisted(() => ({ rpc: null as { call(method: string, input?: unknown): Promise<unknown> } | null }));
vi.mock("@get-bb/plugin-sdk/app", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRealtime: () => undefined, useRealtimeConnectionState: () => "connected",
  useRpc: () => host.rpc!,
}));

beforeEach(() => vi.resetModules());
afterEach(() => {
  unmountAll();
  window.localStorage.clear();
});

describe("вопрос о подтверждении в приложении", () => {
  it("нет ответа — сказано и есть «Повторить»; повтор идёт уже новым клиентом хоста", async () => {
    const panel = createPanel();
    panel.next("owner.session.context", () => { throw new Error("offline"); });
    const first = vi.fn(panel.rpc.call);
    const second = vi.fn(panel.rpc.call);
    host.rpc = { call: first };
    const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
    let entry: { component: ComponentType<Record<string, unknown>> } | undefined;
    app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
    const Body = entry!.component;
    const view = mount(<Body />);
    await until(() => expect(testid("owner-notice")?.textContent).toContain("Не удалось спросить сервер о подтверждении"));
    expect(testid("owner-setup")).toBeNull();
    host.rpc = { call: second };
    await act(async () => view.rerender(<Body />));
    // «Повторить» есть и у сбоя чтений шапки: нужна кнопка самого сообщения.
    await click(testid("owner-notice")!.querySelector("button"));
    await until(() => expect(testid("owner-notice")).toBeNull());
    expect(second.mock.calls.map(([method]) => method)).toContain("owner.session.context");
    expect(first.mock.calls.filter(([method]) => method === "owner.session.context")).toHaveLength(1);
  });

  it.each([["пока режим не прочитан", true], ["в режиме none", false]] as const)("%s в шапке нет ни слова о сессии", async (_name, hangs) => {
    const panel = createPanel();
    host.rpc = { call: (method, input) => (hangs && method === "owner.session.context" ? new Promise(() => undefined) : panel.rpc.call(method, input)) };
    const app = (await import("../../app.tsx")).default as unknown as { setup: (builder: unknown) => void };
    let entry: { component: ComponentType<Record<string, unknown>>; headerContent: ComponentType<Record<string, unknown>> } | undefined;
    app.setup({ slots: { navPanel: (given: typeof entry) => { entry = given; } } });
    const { component: Body, headerContent: Header } = entry!;
    mount(<><div data-testid="bb-header"><Header /></div><Body /></>);
    await until(() => expect(testid("imperium-root")).not.toBeNull());
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
    expect(document.body.textContent).not.toMatch(/сесси/i);
    expect(testid("owner-session")).toBeNull();
  });
});
