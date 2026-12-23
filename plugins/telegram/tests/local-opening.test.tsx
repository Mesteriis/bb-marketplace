// @vitest-environment jsdom
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { expect, test, vi } from "vitest";
import type { HistoryPage, MessagesDeleted } from "../src/core/contract.ts";
import { TelegramPage } from "../src/ui/telegram-page.tsx";

// Transforming the whole app takes seconds on a busy machine: load it before any test's clock starts.
await import("../app.tsx");

function delayed<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const chat = (id: string, name: string) => ({ id, name, initials: "C", color: "#246dbd", subtitle: "Direct message", messages: [] });
const history = (text: string, id = "11"): HistoryPage =>
  ({ messages: [{ id, text, author: "Test", time: "09:00" }], before: id });

test("shows the stored chat list while chatPage is pending, then replaces it exactly once", async () => {
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find(item => item.id === "telegram")!;
  const request = delayed<unknown>();
  const view = renderSlot(panel, { subPath: "" }, { rpc: {
    status: () => ({ state: "ready", connectionId: "a7fd7e15-288a-428b-a9e1-4f4aaeb68637", draftScope: "c32bbe57-676d-4c36-ab33-e1df8d658440" }),
    sessionRpc: (input: unknown) => {
      switch ((input as { method: string }).method) {
        case "folderLayout": return { folders: [], mainPosition: 0 };
        case "localChatPage": return { chats: [chat("1","Saved row")], nextOffset: null };
        case "chatPage": return request.promise;
        default: throw new Error("Unused action");
      }
    },
  } });
  try {
    await waitFor(() => expect(view.queryByText("Saved row")).toBeTruthy());
    await act(async () => request.resolve({ chats: [chat("1","Updated row")], nextOffset: null }));
    await waitFor(() => expect(view.queryByText("Updated row")).toBeTruthy());
    expect(view.queryByText("Saved row")).toBeNull();
  } finally { view.lifecycle.unmount(); }
}, 20000);

function setup(unread = 0) {
  const request = delayed<HistoryPage>();
  const local = vi.fn<(id: string, before?: string) => Promise<HistoryPage | null>>().mockResolvedValue(history("Local row"));
  let remove!: (event: MessagesDeleted) => void;
  const live = {
    chats: [{ ...chat("1","First"), unread }, chat("2","Second")], list: "main" as const, folders: [], loading: false,
    error: "", selectList: vi.fn(), refresh: vi.fn(), liveRevision: 0, findChats: async () => [],
    sendText: async () => ({ state: "failed" as const }),
    loadHistory: vi.fn(async () => history("Network")), loadLocalHistory: local,
    loadUnreadHistory: vi.fn(() => request.promise),
    subscribeToDeletions(listener: typeof remove) { remove = listener; return () => {}; },
  };
  const page = render(<TelegramPage live={live} connectionScope="one" />);
  const open = (id: string) => fireEvent.click(page.getByText(id, { selector: ".mtg-row strong" }));
  return { live, page, request, local, open, erase: () => act(() => remove({ id: "1", messageIds: ["11"] })) };
}

test("activation without a mouse queues the local read first without blocking the live refresh", async () => {
  const { page, open, local, live, request } = setup();
  const disk = delayed<HistoryPage>();
  const started: string[] = [];
  local.mockImplementationOnce(() => { started.push("local"); return disk.promise; });
  live.loadUnreadHistory.mockImplementationOnce(() => { started.push("live"); return request.promise; });
  try {
    open("First");
    expect(started).toEqual(["local", "live"]);
    await act(async () => disk.resolve(history("On disk")));
    expect(page.getByText("On disk")).toBeTruthy();
    await act(async () => request.resolve(history("Up to date")));
    expect(page.getByText("Up to date")).toBeTruthy();
    expect(page.queryByText("On disk")).toBeNull();
  } finally { page.unmount(); }
});

test("displays local history first and replaces it with the authoritative result", async () => {
  const { page, open, request } = setup();
  try {
    open("First");
    await page.findByText("Local row");
    await act(async () => request.resolve(history("Current row")));
    expect(page.queryByText("Local row")).toBeNull();
    expect(page.getAllByText("Current row")).toHaveLength(1);
  } finally { page.unmount(); }
});

test("local rows stay readable on network failure, including previous pages", async () => {
  const { page, open, request, local, live } = setup();
  try {
    local.mockResolvedValueOnce(history("Saved latest")).mockResolvedValueOnce({ ...history("Earlier", "9"), before: null });
    live.loadHistory.mockRejectedValue(new Error("offline"));
    open("First");
    await page.findByText("Saved latest");
    await act(async () => request.reject(new Error("offline")));
    expect(page.getByText("Saved latest")).toBeTruthy();
    fireEvent.click(page.container.querySelector<HTMLButtonElement>(".mtg-history-start button")!);
    await page.findByText("Earlier");
    expect(page.getByText("Saved latest")).toBeTruthy();
  } finally { page.unmount(); }
});

test("late disk reads never overwrite a fresh result or a different chat", async () => {
  const { page, open, request, local } = setup();
  const first = delayed<HistoryPage>();
  try {
    local.mockReturnValueOnce(first.promise);
    open("First");
    await act(async () => request.resolve(history("Current")));
    expect(page.getByText("Current")).toBeTruthy();
    await act(async () => first.resolve(history("Obsolete")));
    expect(page.queryByText("Obsolete")).toBeNull();
    open("Second");
    await page.findByText("Current");
    expect(page.queryByText("Obsolete")).toBeNull();
  } finally { page.unmount(); }
});

test("does not display a cached tail at the wrong unread position or restore deleted rows", async () => {
  const { page, open, request, local, erase } = setup(3);
  try {
    open("First");
    await waitFor(() => expect(local).toHaveBeenCalled());
    expect(page.queryByText("Local row")).toBeNull();
    erase();
    await act(async () => request.resolve(history("Deleted")));
    expect(page.queryByText("Deleted")).toBeNull();
  } finally { page.unmount(); }
});

test("forum preview uses the requested topic and cannot restore a reply from a different topic", async () => {
  const { ForumTopics } = await import("../src/ui/forum-topics.tsx");
  const topic = { id: 17, name: "Fixture topic", closed: false };
  const request = delayed<HistoryPage>();
  const loadLocalHistory = async (id: string, before?: string, topicId?: number) => ({
    messages: [{ ...history("Local topic").messages[0]!, forumTopicId: 17 }, { ...history("Other topic","12").messages[0]!, forumTopicId: 18 }],
    before: id === "-42" && topicId === 17 && !before ? "11" : null,
  });
  const page = render(<ForumTopics chatId="-42" topics={[topic]} initialTopic={topic} loadForumTopics={async () => [topic]}
    loadTopicHistory={() => request.promise} sendTopicText={undefined} loadPhoto={undefined}
    messageActions={{ loadLocalHistory }} saveDocument={undefined} close={() => {}} />);
  try {
    await page.findByText("Local topic");
    expect(page.queryByText("Other topic")).toBeNull();
    expect(page.getByText("Load earlier topic messages")).toBeTruthy();
    await act(async () => request.resolve(history("Remote topic")));
    expect(page.getByText("Remote topic")).toBeTruthy();
    expect(page.queryByText("Local topic")).toBeNull();
  } finally { page.unmount(); }
});

test("never replaces the selected dialog when the previous disk read finishes late", async () => {
  const { page, open, request, local } = setup();
  const first = delayed<HistoryPage>();
  try {
    local.mockReturnValueOnce(first.promise).mockResolvedValueOnce(history("Saved second"));
    open("First");
    open("Second");
    await page.findByText("Saved second");
    await act(async () => first.resolve(history("Other dialog")));
    expect(page.getByText("Saved second")).toBeTruthy();
    expect(page.queryByText("Other dialog")).toBeNull();
    await act(async () => request.resolve(history("Remote second")));
    expect(page.getByText("Remote second")).toBeTruthy();
  } finally { page.unmount(); }
});

test("refreshing after scrolling preserves older rows but removes deleted messages from the overlapping range", async () => {
  const { page, open, request, local } = setup();
  const row = (id: string, text: string) => history(text, id).messages[0]!;
  try {
    local.mockResolvedValueOnce({ messages: [row("4","Earlier row"),row("9","Old text"),row("10","Removed"),row("11","Stale")], before:"4" });
    open("First");
    await page.findByText("Removed");
    const list = page.container.querySelector<HTMLElement>(".mtg-history:not([hidden])")!;
    Object.defineProperties(list, { scrollHeight:{value:1800},clientHeight:{value:400} });
    list.scrollTop = 1400;
    fireEvent.scroll(list);
    list.scrollTop = 750;
    fireEvent.scroll(list);
    await act(async () => request.resolve({ messages: [row("9","Edited"),row("11","Current"),row("12","New")], before:"9" }));
    expect(page.queryByText("Removed")).toBeNull();
    expect(page.getByText("Earlier row")).toBeTruthy();
    expect(page.getByText("Edited")).toBeTruthy();
    expect(page.queryByText("Old text")).toBeNull();
  } finally { page.unmount(); }
});

test("changing chat protection prevents an old memory preview on reopening", async () => {
  const { page, live, open, request } = setup();
  try {
    open("First");
    await act(async () => request.resolve(history("Private preview")));
    open("Second");
    await page.findByText("Private preview");
    page.rerender(<TelegramPage live={{ ...live, chats: [{ ...live.chats[0]!, historyRestricted:true },live.chats[1]!] }} connectionScope="one" />);
    live.loadUnreadHistory.mockImplementationOnce(() => new Promise<HistoryPage>(()=>{}));
    live.loadLocalHistory.mockResolvedValueOnce(null);
    open("First");
    expect(page.queryByText("Private preview")).toBeNull();
  } finally { page.unmount(); }
});

test("a failed refresh on a warm switch falls back to the verified disk page without a speculative disk request", async () => {
  const { page, open, live, local, request } = setup();
  const refresh = delayed<HistoryPage>();
  try {
    open("First");
    await act(async () => request.resolve(history("Warm first")));
    live.loadUnreadHistory.mockResolvedValueOnce(history("Warm second", "21"));
    open("Second");
    await page.findByText("Warm second");
    local.mockClear();
    local.mockResolvedValueOnce(history("Available offline"));
    live.loadUnreadHistory.mockReturnValueOnce(refresh.promise);
    open("First");
    expect(page.getByText("Warm first")).toBeTruthy();
    expect(local).not.toHaveBeenCalled();
    await act(async () => refresh.reject(new Error("offline")));
    await waitFor(() => expect(local).toHaveBeenCalledWith("1"));
    expect(page.getByText("Available offline")).toBeTruthy();
    expect(page.queryByText("Warm first")).toBeNull();
    expect(page.getByText("Retry")).toBeTruthy();
  } finally { page.unmount(); }
});

test.each(["disk", "cold"])("the first %s paint uses a bounded tail, then reveals all available messages", async source => {
  const { page, open, local, request } = setup();
  const saved = Array.from({ length: 50 }, (_, index) => history("Offline " + (index + 1), String(index + 1)).messages[0]!);
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  try {
    vi.stubGlobal("innerHeight", 850);
    local.mockResolvedValueOnce(source === "disk" ? { messages: saved, before: null } : null);
    open("First");
    if (source === "cold") await act(async () => request.resolve({ messages: saved, before: null }));
    await page.findByText("Offline 50");
    expect(page.container.querySelector(".mtg-history[data-text-preview]")).toBeTruthy();
    expect(page.queryByText("Offline 1")).toBeNull();
    expect(page.getByText("Offline 33")).toBeTruthy();
    expect(page.queryByText("Offline 32")).toBeNull();
    await act(async () => frames.splice(0).forEach(callback => callback(10)));
    await act(async () => frames.splice(0).forEach(callback => callback(30)));
    await page.findByText("Offline 1");
    expect(page.container.querySelector(".mtg-history[data-text-preview]")).toBeNull();
    expect(page.getAllByText("Offline 50")).toHaveLength(1);
    expect(local).toHaveBeenCalledTimes(1);
  } finally { frame.mockRestore(); vi.unstubAllGlobals(); page.unmount(); }
});

test.each([
  { scrollHeight: 900, scrolled: false, first: "40" },
  { scrollHeight: 900, scrolled: true, first: "40" },
  { scrollHeight: 764, scrolled: false, first: "1" },
])("the first network page fills its own pane before paint (height $scrollHeight, previous chat scrolled $scrolled)", async ({ scrollHeight, scrolled, first }) => {
  const { page, open, local, request, live } = setup();
  const messages = Array.from({ length: 50 }, (_, index) => history("Line " + (index + 1), String(index + 1)).messages[0]!);
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  vi.stubGlobal("innerHeight", 850);
  try {
    if (scrolled) {
      local.mockResolvedValueOnce(null);
      live.loadUnreadHistory.mockResolvedValueOnce(history("Reading earlier messages"));
      open("Second");
      await page.findByText("Reading earlier messages");
      const previous = page.container.querySelector<HTMLOListElement>(".mtg-history")!;
      Object.defineProperties(previous, { clientHeight: { value: 700 }, scrollHeight: { value: 1800 } });
      previous.scrollTop = 1100;
      fireEvent.scroll(previous);
      previous.scrollTop = 550;
      fireEvent.scroll(previous);
      local.mockClear();
    }
    local.mockResolvedValueOnce(null);
    open("First");
    const list = page.container.querySelector<HTMLOListElement>(".mtg-history")!;
    Object.defineProperties(list, { clientHeight: { value: 700 }, scrollHeight: { value: scrollHeight } });
    await act(async () => request.resolve({ before: null, messages }));
    const last = page.getByText("Line 50");
    expect(list.querySelector<HTMLElement>("[data-message-id]")?.dataset.messageId).toBe(first);
    await act(async () => frames.splice(0).forEach(callback => callback(10)));
    await act(async () => frames.splice(0).forEach(callback => callback(30)));
    expect(list.querySelectorAll("[data-message-id]")).toHaveLength(50);
    expect(page.getByText("Line 50")).toBe(last);
    expect(local).toHaveBeenCalledTimes(1);
  } finally { frame.mockRestore(); vi.unstubAllGlobals(); page.unmount(); }
});

test("scrolling through the first network preview uses the rest of the page before requesting older messages", async () => {
  const { page, open, local, live, request } = setup();
  const messages = Array.from({ length: 50 }, (_, index) => history("Line " + (index + 1), String(index + 1)).messages[0]!);
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  try {
    local.mockResolvedValue(null);
    open("First");
    const list = page.container.querySelector<HTMLOListElement>(".mtg-history")!;
    Object.defineProperties(list, { clientHeight: { value: 700 }, scrollHeight: { value: 900 } });
    await act(async () => request.resolve({ before: "1", messages }));
    list.scrollTop = 0;
    fireEvent.scroll(list);
    expect(local).toHaveBeenCalledTimes(1);
    expect(live.loadHistory).not.toHaveBeenCalled();
    expect(page.queryByText("Load earlier messages")).toBeNull();
    await act(async () => frames.splice(0).forEach(callback => callback(10)));
    await act(async () => frames.splice(0).forEach(callback => callback(30)));
    expect(list.querySelectorAll("[data-message-id]")).toHaveLength(50);
    expect(page.getByText("Load earlier messages")).toBeTruthy();
    list.scrollTop = 0;
    await act(async () => { fireEvent.keyDown(list, { key: "PageUp" }); });
    expect(local).toHaveBeenCalledTimes(2);
    expect(local).toHaveBeenLastCalledWith("1", "1");
    expect(live.loadHistory).toHaveBeenCalledTimes(1);
  } finally { frame.mockRestore(); page.unmount(); }
});

test("opening a chat does not measure an empty history while waiting for the local page", async () => {
  const { page, open, local } = setup();
  const read = delayed<HistoryPage | null>();
  const observed: Element[] = [];
  vi.stubGlobal("ResizeObserver", class {
    observe(element: Element) { observed.push(element); }
    disconnect() {}
    unobserve() {}
  });
  try {
    local.mockReturnValueOnce(read.promise);
    open("First");
    const list = page.container.querySelector(".mtg-history")!;
    expect(list).toBeTruthy();
    expect(observed).not.toContain(list);
    await act(async () => read.resolve(history("Stored row")));
    expect(page.getByText("Stored row")).toBeTruthy();
    expect(observed).toContain(list);
  } finally {
    page.unmount();
    vi.unstubAllGlobals();
  }
});

function press(row: HTMLElement, pointerType = "mouse", init: MouseEventInit = {}) {
  // jsdom has MouseEvent but no PointerEvent constructor.
  const event = new MouseEvent("pointerdown", { bubbles: true, button: 0, ...init });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  fireEvent(row, event);
}

test("a primary mouse press reads only the local page, and the click reuses it exactly once", async () => {
  const { page, local, live, request } = setup();
  const row = page.getByText("First", { selector: ".mtg-row strong" });
  try {
    press(row, "touch");
    press(row, "mouse", { button: 2 });
    press(row, "mouse", { ctrlKey: true });
    expect(local).not.toHaveBeenCalled();
    await act(async () => press(row));
    expect(local).toHaveBeenCalledWith("1");
    expect(live.loadUnreadHistory).not.toHaveBeenCalled();
    expect(live.loadHistory).not.toHaveBeenCalled();
    expect(page.queryByText("Local row")).toBeNull();
    expect(row.closest("button")?.getAttribute("aria-current")).not.toBe("true");
    fireEvent.click(row, { detail: 1 });
    await page.findByText("Local row");
    expect(local).toHaveBeenCalledTimes(1);
    expect(live.loadUnreadHistory).toHaveBeenCalledTimes(1);
    await act(async () => request.resolve(history("Current")));
    expect(page.getByText("Current")).toBeTruthy();
    press(row);
    expect(local).toHaveBeenCalledTimes(1);
  } finally { page.unmount(); }
});

test.each(["cancel", "drag", "deletion", "revision", "account", "keyboard", "other chat"])(
  "does not reuse a pressed local page after %s", async reason => {
    const { page, local, live, erase } = setup();
    local.mockResolvedValueOnce(history("Discard this")).mockResolvedValueOnce(history("Keep this", "24"));
    const row = page.getByText("First", { selector: ".mtg-row strong" });
    try {
      press(row);
      expect(local).toHaveBeenCalledTimes(1);
      if (reason === "cancel") fireEvent.pointerCancel(row);
      if (reason === "drag") fireEvent.dragStart(row);
      if (reason === "deletion") erase();
      if (reason === "revision") page.rerender(<TelegramPage live={{ ...live, liveRevision: 1 }} connectionScope="one" />);
      if (reason === "account") page.rerender(<TelegramPage live={live} connectionScope="two" />);
      const next = page.getByText(reason === "other chat" ? "Second" : "First", { selector: ".mtg-row strong" });
      fireEvent.click(next, { detail: reason === "keyboard" ? 0 : 1 });
      expect(local).toHaveBeenCalledTimes(2);
      await page.findByText("Keep this");
      expect(page.queryByText("Discard this")).toBeNull();
    } finally { page.unmount(); }
  },
);

test("a pressed local request can finish after the authoritative result without replacing it", async () => {
  const { page, local, request } = setup();
  const pending = delayed<HistoryPage>();
  const row = page.getByText("First", { selector: ".mtg-row strong" });
  try {
    local.mockReturnValueOnce(pending.promise);
    press(row);
    expect(local).toHaveBeenCalledWith("1");
    fireEvent.click(row, { detail: 1 });
    await act(async () => request.resolve(history("Current")));
    await act(async () => pending.resolve(history("Stale")));
    expect(local).toHaveBeenCalledTimes(1);
    expect(page.getByText("Current")).toBeTruthy();
    expect(page.queryByText("Stale")).toBeNull();
  } finally { page.unmount(); }
});

test("a mouse press and click skip local reads for a protected chat", async () => {
  const { page, live, local } = setup();
  try {
    page.rerender(<TelegramPage live={{ ...live, chats: [{ ...live.chats[0]!, historyRestricted: true }] }} connectionScope="one" />);
    const row = page.getByText("First", { selector: ".mtg-row strong" });
    press(row);
    fireEvent.click(row, { detail: 1 });
    expect(live.loadUnreadHistory).toHaveBeenCalledWith("1");
    expect(local).not.toHaveBeenCalled();
  } finally { page.unmount(); }
});

test("pressing a warm chat uses the existing memory preview without starting a local read", async () => {
  const { page, live, local, request, open } = setup();
  try {
    open("First");
    await act(async () => request.resolve(history("First cached")));
    live.loadUnreadHistory.mockResolvedValueOnce(history("Second cached", "23"));
    open("Second");
    await page.findByText("Second cached");
    local.mockClear();
    live.loadUnreadHistory.mockReturnValueOnce(delayed<HistoryPage>().promise);
    const row = page.getByText("First", { selector: ".mtg-row strong" });
    press(row);
    fireEvent.click(row, { detail: 1 });
    expect(page.getByText("First cached")).toBeTruthy();
    expect(local).not.toHaveBeenCalled();
  } finally { page.unmount(); }
});

const lines = (count: number) => Array.from({ length: count }, (_, index) => history("Line " + (index + 1), String(index + 1)).messages[0]!);

/** Чат «First» показан и отрисован, открыт «Second»; кадры дальше запускает только тест. */
async function leftChat() {
  const state = setup();
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  vi.stubGlobal("innerHeight", 850);
  // A frame, the task after it, and the two frames the preview waits before it expands.
  const paint = async () => {
    for (const time of [10, 30, 50]) {
      await act(async () => { frames.splice(0).forEach(callback => callback(time)); await new Promise(resolve => setTimeout(resolve)); });
    }
  };
  state.local.mockResolvedValue(null);
  state.open("First");
  await act(async () => state.request.resolve({ before: null, messages: lines(50) }));
  await paint();
  state.live.loadUnreadHistory.mockResolvedValueOnce(history("Second row", "99"));
  state.open("Second");
  await state.page.findByText("Second row");
  await paint();
  const fresh = delayed<HistoryPage>();
  state.live.loadUnreadHistory.mockReturnValueOnce(fresh.promise);
  const rows = () => Array.from(state.page.container.querySelectorAll<HTMLElement>(".mtg-history [data-message-id]"), row => row.dataset.messageId);
  const done = () => { frame.mockRestore(); vi.unstubAllGlobals(); state.page.unmount(); };
  return { ...state, fresh, paint, rows, done };
}

test("a fresh page that beats the first paint does not add rows to the first frame", async () => {
  const { open, fresh, paint, rows, done } = await leftChat();
  try {
    open("First");
    expect(rows()).toHaveLength(18);
    await act(async () => fresh.resolve({ before: null, messages: lines(51) }));
    expect(rows()).toHaveLength(18);
    expect(rows().at(-1)).toBe("51");
    await paint();
    expect(rows()).toHaveLength(51);
  } finally { done(); }
});

test("a fresh page that arrives after the first paint replaces the preview whole", async () => {
  const { open, fresh, paint, rows, done } = await leftChat();
  try {
    open("First");
    await act(async () => { await paint(); });
    await act(async () => fresh.resolve({ before: null, messages: lines(51) }));
    expect(rows()).toHaveLength(51);
  } finally { done(); }
});

test("an unread position that beats the first paint keeps every row it needs", async () => {
  const { open, fresh, rows, done } = await leftChat();
  try {
    open("First");
    await act(async () => fresh.resolve({ before: null, messages: lines(51), unreadCount: 40, readInbox: 11, openAt: "12" }));
    expect(rows()).toHaveLength(51);
  } finally { done(); }
});

test("a fresh page that beats the paint of a disk page stays as short as the disk page", async () => {
  const { page, open, local, request } = setup();
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  vi.stubGlobal("innerHeight", 850);
  try {
    local.mockResolvedValueOnce({ before: null, messages: lines(50) });
    open("First");
    await page.findByText("Line 50");
    await act(async () => request.resolve({ before: null, messages: lines(51) }));
    expect(page.container.querySelectorAll(".mtg-history [data-message-id]")).toHaveLength(18);
    expect(page.getByText("Line 51")).toBeTruthy();
  } finally { frame.mockRestore(); vi.unstubAllGlobals(); page.unmount(); }
});

// Прочитанный чат открывается по позиции чтения: `openAt` есть, непрочитанных нет.
const readAt = (openAt: string): HistoryPage => ({ before: null, messages: lines(50), openAt, unreadCount: 0 });

test.each([
  { openAt: "49", rows: 18 },
  { openAt: "12", rows: 50 },
])("a read chat opened at message $openAt of 50 paints $rows rows first", async ({ openAt, rows: first }) => {
  const { page, open, local, request } = setup();
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  vi.stubGlobal("innerHeight", 850);
  try {
    local.mockResolvedValue(null);
    open("First");
    await act(async () => request.resolve(readAt(openAt)));
    expect(page.container.querySelectorAll(".mtg-history [data-message-id]")).toHaveLength(first);
    expect(page.container.querySelector(`[data-message-id="${openAt}"]`)).toBeTruthy();
  } finally { frame.mockRestore(); vi.unstubAllGlobals(); page.unmount(); }
});

test.each([
  { openAt: "49", rows: 18 },
  { openAt: "12", rows: 0 },
])("returning to a read chat opened at message $openAt of 50 shows $rows remembered rows", async ({ openAt, rows: remembered }) => {
  const { page, open, local, live, request } = setup();
  vi.stubGlobal("innerHeight", 850);
  try {
    local.mockResolvedValue(null);
    open("First");
    await act(async () => request.resolve(readAt(openAt)));
    live.loadUnreadHistory.mockResolvedValueOnce(history("Second row", "99"));
    open("Second");
    await page.findByText("Second row");
    live.loadUnreadHistory.mockReturnValueOnce(delayed<HistoryPage>().promise);
    open("First");
    expect(page.container.querySelectorAll(".mtg-history [data-message-id]")).toHaveLength(remembered);
  } finally { vi.unstubAllGlobals(); page.unmount(); }
});

/** Разметка, которой в jsdom нет: панель 120 px, строки по 40 px, последние две по `last` px, прокрутка зажимается. */
function layout(last: number) {
  const tops = new WeakMap<Element, number>();
  const rows = (list: Element) => Array.from(list.querySelectorAll<HTMLElement>("[data-message-id]"));
  const height = (row: HTMLElement) => Number(row.dataset.messageId) >= 49 ? last : 40;
  const total = (list: Element) => rows(list).reduce((sum, row) => sum + height(row), 0);
  const isList = (element: Element) => element.classList.contains("mtg-history");
  const rect = (top: number, size: number) => ({ top, bottom: top + size, height: size, left: 0, right: 100, width: 100, x: 0, y: top }) as DOMRect;
  const define = (name: string, get: (element: HTMLElement) => number, set?: (element: HTMLElement, value: number) => void) =>
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true,
      get() { return get(this as HTMLElement); }, ...(set && { set(value: number) { set(this as HTMLElement, value); } }) });
  define("clientHeight", element => isList(element) ? 120 : 0);
  define("scrollHeight", element => isList(element) ? total(element) : 0);
  define("scrollTop", element => Math.min(tops.get(element) ?? 0, isList(element) ? Math.max(0, total(element) - 120) : 0),
    (element, value) => { tops.set(element, Math.max(0, Math.min(value, total(element) - 120))); });
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (isList(this)) return rect(0, 120);
    const list = this.closest(".mtg-history");
    if (!list || !this.dataset.messageId) return rect(0, 0);
    let top = -(list as HTMLElement).scrollTop;
    for (const row of rows(list)) {
      if (row === this) break;
      top += height(row);
    }
    return rect(top, height(this));
  };
  // Наблюдатель видимости: строка «пересекает» панель, когда пересекается с ней по разметке выше.
  vi.stubGlobal("IntersectionObserver", class {
    constructor(private report: (entries: unknown[]) => void) {}
    observe(target: HTMLElement) {
      queueMicrotask(() => {
        const box = target.getBoundingClientRect(), shown = box.bottom > 0 && box.top < 120;
        this.report([{ target, isIntersecting: shown, intersectionRatio: shown ? 1 : 0, rootBounds: null }]);
      });
    }
    unobserve() {}
    disconnect() {}
  });
  // Как в браузере: о каждом новом наблюдаемом элементе приходит первое сообщение о размере.
  vi.stubGlobal("ResizeObserver", class {
    private live = true;
    constructor(private report: (entries: unknown[]) => void) {}
    observe(target: HTMLElement) {
      queueMicrotask(() => { if (this.live) this.report([{ target, borderBoxSize: [{ blockSize: height(target) }] }]); });
    }
    unobserve() {}
    disconnect() { this.live = false; }
  });
  const original = HTMLElement.prototype as unknown as Record<string, unknown>;
  return () => {
    for (const name of ["clientHeight", "scrollHeight", "scrollTop", "getBoundingClientRect"]) delete original[name];
    vi.unstubAllGlobals();
  };
}

// Ожидаемые положения сняты и с установленной сборки f44c026e8: у неё страница рисуется целиком сразу.
test.each([
  // До низа 40 px — это «у низа»: наблюдатель размеров докручивает, как и на полной странице.
  { last: 80, preview: 80, expanded: 1960, openAtTop: -40, read: "50" },
  // До низа 280 px: читатель стоит на позиции чтения и остаётся на ней.
  { last: 200, preview: 40, expanded: 1920, openAtTop: 0, read: "49" },
])("a read position opens the same before and after expansion (last rows $last px)", async ({ last, preview, expanded, openAtTop, read }) => {
  const restore = layout(last);
  const markHistoryRead = vi.fn(async () => true);
  const request = delayed<HistoryPage>();
  const live = {
    chats: [chat("1", "First")], list: "main" as const, folders: [], loading: false, error: "", selectList: vi.fn(), refresh: vi.fn(),
    liveRevision: 0, findChats: async () => [], sendText: async () => ({ state: "failed" as const }), markHistoryRead,
    loadHistory: vi.fn(async () => history("Network")), loadLocalHistory: async () => null, loadUnreadHistory: () => request.promise,
  };
  const frames: FrameRequestCallback[] = [];
  const frame = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => frames.push(callback));
  vi.stubGlobal("innerHeight", 850);
  const page = render(<TelegramPage live={live} connectionScope="one" />);
  const paint = () => act(async () => { frames.splice(0).forEach(callback => callback(10)); await new Promise(resolve => setTimeout(resolve)); });
  try {
    fireEvent.click(page.getByText("First", { selector: ".mtg-row strong" }));
    await act(async () => request.resolve(readAt("49")));
    const list = page.container.querySelector<HTMLOListElement>(".mtg-history")!;
    const openedAt = () => page.container.querySelector<HTMLElement>('[data-message-id="49"]')!.getBoundingClientRect().top;

    expect(list.querySelectorAll("[data-message-id]")).toHaveLength(3);
    expect(list.scrollTop).toBe(preview);
    expect(markHistoryRead).not.toHaveBeenCalled();

    await paint();
    await paint();

    expect(list.querySelectorAll("[data-message-id]")).toHaveLength(50);
    expect(list.scrollTop).toBe(expanded);
    expect(openedAt()).toBe(openAtTop);
    expect(markHistoryRead).not.toHaveBeenCalled();

    await paint();
    await paint();

    expect(markHistoryRead).toHaveBeenCalledExactlyOnceWith("1", read, undefined, undefined);
  } finally { page.unmount(); frame.mockRestore(); restore(); }
});
