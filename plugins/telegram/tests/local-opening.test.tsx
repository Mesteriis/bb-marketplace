// @vitest-environment jsdom
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { expect, test, vi } from "vitest";
import type { HistoryPage, MessagesDeleted } from "../src/core/contract.ts";
import { TelegramPage } from "../src/ui/telegram-page.tsx";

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
    expect(page.queryByText("Offline 1")).toBeNull();
    expect(page.getByText("Offline 33")).toBeTruthy();
    expect(page.queryByText("Offline 32")).toBeNull();
    await act(async () => frames.splice(0).forEach(callback => callback(10)));
    await act(async () => frames.splice(0).forEach(callback => callback(30)));
    await page.findByText("Offline 1");
    expect(page.getAllByText("Offline 50")).toHaveLength(1);
    expect(local).toHaveBeenCalledTimes(1);
  } finally { frame.mockRestore(); vi.unstubAllGlobals(); page.unmount(); }
});
