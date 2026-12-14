// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { expect, test, vi } from "vitest";
import * as avatars from "../src/ui/avatar.tsx";
import * as telegram from "../src/ui/telegram-page.tsx";
import { CacheSettings } from "../src/ui/cache-settings.tsx";

const chats = ["1", "2", "3"].map(id => ({
  id, name: "Fixture " + id, initials: "F", color: "#246dbd", subtitle: "Direct message", messages: [],
}));

test("selecting a chat skips unchanged rows but updates selection and unread badges", async () => {
  const avatar = vi.spyOn(avatars, "Avatar");
  const live = { chats, folders: [], list: "main" as const, selectList: vi.fn(), refresh: vi.fn(), loading: false,
    error: "", liveRevision: 0, findChats: async () => [], sendText: async () => ({ state: "failed" as const }),
    loadHistory: async (id: string) => ({ before: null, messages: [{ id, text: "Body " + id, author: "Fixture", time: "" }] }) };
  const page = render(<telegram.TelegramPage live={live} />);
  try {
    expect(avatar.mock.calls.some(([props]) => props.chat.id === "3")).toBe(true);
    avatar.mockClear();
    for (const id of ["1", "2"]) {
      fireEvent.click(page.getByText("Fixture " + id));
      await page.findByText("Body " + id);
    }
    expect(page.getByText("Fixture 2", { selector: ".mtg-row strong" }).closest("button")?.getAttribute("aria-current")).toBe("true");
    expect(page.getByText("Fixture 1").closest("button")?.hasAttribute("aria-current")).toBe(false);
    expect(avatar.mock.calls.filter(([props]) => props.chat.id === "3")).toHaveLength(0);
    page.rerender(<telegram.TelegramPage live={{ ...live, chats: [chats[0]!, chats[1]!, { ...chats[2]!, unread: 7 }] }} />);
    expect(page.getByLabelText("7 unread")).toBeTruthy();
  } finally { page.unmount(); avatar.mockRestore(); }
});

test("closed workspace settings do not mount hidden panels during chat navigation", () => {
  const open = vi.fn();
  const view = render(<CacheSettings read={vi.fn()} setLimit={vi.fn()} clear={vi.fn()} openWorkspace={open}
    network={<span>Network fixture</span>} />);
  try {
    expect(view.queryByText("Network fixture")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Telegram settings" }));
    expect(open).toHaveBeenCalledOnce();
  } finally { view.unmount(); }
});

test("identical status and folder polls skip the page, changed folders still render", async () => {
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find(item => item.id === "telegram")!;
  const draw = vi.spyOn(telegram, "TelegramPage");
  let title = "Folder A";
  const status = vi.fn(() => ({ state: "ready" }));
  const folderLayout = vi.fn(() => ({ folders: [{ id: 17, title }], mainPosition: 0 }));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const page = renderSlot(panel, { subPath: "" }, { rpc: { status, folderLayout, chatPage: () => ({ chats, nextOffset: null }) } });
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(page.getAllByText("Folder A")[0]).toBeTruthy();
    draw.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
    expect(status.mock.calls.length).toBeGreaterThan(1);
    expect(folderLayout).toHaveBeenCalledTimes(2);
    expect(draw).not.toHaveBeenCalled();
    title = "Folder B";
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
    expect(page.getAllByText("Folder B")[0]).toBeTruthy();
  } finally { page.lifecycle.unmount(); draw.mockRestore(); vi.useRealTimers(); }
}, 20000);

test("pin replies update the banner alone and switching chats reuses the settings panel", async () => {
  const settings = vi.fn(() => <span>Settings fixture</span>);
  const pin = { id: "11", text: "Pin fixture", author: "Fixture", time: "" };
  let reply!: (message: typeof pin | null) => void;
  const live = { chats, settings, folders: [], list: "main" as const, selectList: vi.fn(), refresh: vi.fn(),
    loading: false, error: "", liveRevision: 0, findChats: async () => [], sendText: async () => ({ state: "failed" as const }),
    loadPinned: () => new Promise<typeof pin | null>(resolve => { reply = resolve; }),
    loadHistory: async (id: string) => ({ before: null, messages: [{ id, text: "Body " + id, author: "Fixture", time: "" }] }) };
  const avatar = vi.spyOn(avatars, "Avatar");
  const page = render(<telegram.TelegramPage live={live} />);
  try {
    settings.mockClear();
    fireEvent.click(page.getByText("Fixture 1"));
    await page.findByText("Body 1");
    avatar.mockClear();
    await act(async () => reply(pin));
    expect(page.getByText("Pin fixture")).toBeTruthy();
    expect(avatar).not.toHaveBeenCalled();
    fireEvent.click(page.getByText("Fixture 2"));
    await page.findByText("Body 2");
    expect(page.queryByText("Pin fixture")).toBeNull();
    avatar.mockClear();
    await act(async () => reply(null));
    expect(avatar).not.toHaveBeenCalled();
    expect(settings).not.toHaveBeenCalled();
  } finally { page.unmount(); avatar.mockRestore(); }
});
