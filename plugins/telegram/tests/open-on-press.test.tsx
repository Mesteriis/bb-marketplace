// @vitest-environment jsdom
// Срез 14: чат открывается по нажатию основной кнопки мыши и подтверждается отпусканием.
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { createRef, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HistoryPage } from "../src/core/contract.ts";
import { CacheSettings } from "../src/ui/cache-settings.tsx";
import { useNoteCapture } from "../src/ui/note-recorder.tsx";
import { TelegramPage } from "../src/ui/telegram-page.tsx";
import { OpeningUnconfirmed } from "../src/ui/unconfirmed-opening.ts";
import { useVisibleHistoryRead } from "../src/ui/visible-history-read.ts";
import { useViewedChat } from "../src/ui/viewed-chat.ts";
import { layout } from "./history-layout.ts";

await import("../app.tsx");

const chat = (id: string, name: string, subtitle = "Direct message") =>
  ({ id, name, initials: "C", color: "#246dbd", subtitle, messages: [], unread: 1 });
const page = (text: string, id: string): HistoryPage => ({ before: null, messages: [{ id, text, author: "Test", time: "09:00" }] });

let restoreLayout = () => {};
beforeEach(() => { localStorage.clear(); restoreLayout = layout(); });
afterEach(() => { restoreLayout(); vi.restoreAllMocks(); });

const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 80)));

type Extra = Partial<NonNullable<NonNullable<ComponentProps<typeof TelegramPage>>["live"]>>;

function setup(extra: Extra = {}) {
  const markHistoryRead = vi.fn(async () => true);
  const setViewedChat = vi.fn();
  const loadUnreadHistory = vi.fn(async (id: string) => id === "1" ? page("First row", "11") : page("Second row", "22"));
  const loadLocalHistory = vi.fn(async () => null);
  const live = {
    chats: [chat("1", "First"), chat("2", "Second")], list: "main" as const, folders: [], loading: false, error: "",
    selectList: vi.fn(), refresh: vi.fn(), liveRevision: 0, findChats: async () => [], sendText: async () => ({ state: "failed" as const }),
    loadHistory: loadUnreadHistory, loadUnreadHistory, loadLocalHistory, markHistoryRead, setViewedChat, ...extra,
  };
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const view = render(<TelegramPage live={live} connectionScope="one" navigation={{ scope: "scope", restore: async () => null }} />);
  const row = (name: string) => view.getByText(name, { selector: ".mtg-row strong" }).closest("button")!;
  const pointer = (type: string, target: Element, init: MouseEventInit = {}, pointerType = "mouse") => {
    // jsdom has MouseEvent but no PointerEvent constructor.
    const event = new MouseEvent(type, { bubbles: true, button: 0, ...init });
    Object.defineProperty(event, "pointerType", { value: pointerType });
    fireEvent(target, event);
  };
  const press = async (name: string, init: MouseEventInit = {}, pointerType = "mouse") => {
    pointer("pointerdown", row(name), init, pointerType);
    await settle();
  };
  const release = async (name: string) => {
    pointer("pointerup", row(name));
    fireEvent.click(row(name), { detail: 1 });
    await settle();
  };
  const current = () => view.container.querySelector('.mtg-row[aria-current="true"] strong')?.textContent ?? null;
  const shows = (text: string) => !!view.queryByText(text, { selector: ".mtg-history *" });
  const read = (id: string) => (markHistoryRead.mock.calls as unknown as string[][]).filter((call) => call[0] === id).length;
  const viewed = (id: string) => setViewedChat.mock.calls.filter((call) => call[1] === id).length;
  const remembered = () => JSON.parse(localStorage.getItem("makosh.telegram.conversation.scope") ?? "null")?.id ?? null;
  return { view, live, row, pointer, press, release, current, shows, read, viewed, remembered, loadUnreadHistory, loadLocalHistory };
}

async function firstOpen(extra: Extra = {}) {
  const state = setup(extra);
  await act(async () => { fireEvent.click(state.row("First")); });
  await settle();
  return state;
}

test("a primary mouse press opens the chat, and marks it read only after the release", async () => {
  const { press, release, current, shows, read, viewed, remembered, loadUnreadHistory } = await firstOpen();
  await press("Second");
  expect(current()).toBe("Second");
  expect(shows("Second row")).toBe(true);
  expect(read("2")).toBe(0);
  expect(viewed("2")).toBe(0);
  expect(remembered()).toBe("1");
  await release("Second");
  expect(read("2")).toBe(1);
  expect(viewed("2")).toBe(1);
  expect(remembered()).toBe("2");
  expect(loadUnreadHistory.mock.calls.filter(([id]) => id === "2")).toHaveLength(1);
});

test.each(["pointer leaves the row", "pointer is cancelled", "row drag starts", "window loses focus"])(
  "returns to the previous chat and marks nothing when the %s", async (reason) => {
    const { row, press, current, shows, read, viewed, remembered, pointer } = await firstOpen();
    await press("Second");
    await act(async () => {
      if (reason === "pointer leaves the row") fireEvent.pointerLeave(row("Second"));
      if (reason === "pointer is cancelled") fireEvent.pointerCancel(row("Second"));
      if (reason === "row drag starts") fireEvent.dragStart(row("Second"));
      if (reason === "window loses focus") fireEvent.blur(window);
    });
    await settle();
    expect(current()).toBe("First");
    expect(shows("First row")).toBe(true);
    expect(shows("Second row")).toBe(false);
    // A release somewhere else confirms nothing.
    await act(async () => { pointer("pointerup", document.body); });
    await settle();
    expect(read("2")).toBe(0);
    expect(viewed("2")).toBe(0);
    expect(remembered()).toBe("1");
  });

test("a cancelled press with no chat open before leaves the empty state", async () => {
  const { view, row, press, current, read, remembered } = setup();
  await press("Second");
  expect(current()).toBe("Second");
  await act(async () => { fireEvent.pointerLeave(row("Second")); });
  await settle();
  expect(current()).toBeNull();
  expect(view.container.querySelector(".mtg-layout")?.getAttribute("data-conversation")).toBe("false");
  expect(read("2")).toBe(0);
  expect(remembered()).toBeNull();
});

test("after an abandoned press the previous chat is the last confirmed one", async () => {
  const { row, press, current, read } = await firstOpen({ chats: [chat("1", "First"), chat("2", "Second"), chat("3", "Third")] });
  await press("Second");
  await act(async () => { fireEvent.pointerLeave(row("Second")); });
  await press("Third");
  await act(async () => { fireEvent.pointerLeave(row("Third")); });
  await settle();
  expect(current()).toBe("First");
  expect(read("2")).toBe(0);
  expect(read("3")).toBe(0);
});

test("a click without a press opens and confirms at once", async () => {
  const { row, current, read, remembered } = await firstOpen();
  await act(async () => { fireEvent.click(row("Second"), { detail: 0 }); });
  await settle();
  expect(current()).toBe("Second");
  expect(read("2")).toBe(1);
  expect(remembered()).toBe("2");
});

test.each([
  ["a right button press", { button: 2 }, "mouse"],
  ["a Control press", { ctrlKey: true }, "mouse"],
  ["a Command press", { metaKey: true }, "mouse"],
  ["a Shift press", { shiftKey: true }, "mouse"],
  ["an Alt press", { altKey: true }, "mouse"],
  ["a touch", {}, "touch"],
  ["a pen", {}, "pen"],
] as const)("%s does not open the chat", async (_name, init, pointerType) => {
  const { press, current, loadUnreadHistory } = await firstOpen();
  await press("Second", init, pointerType);
  expect(current()).toBe("First");
  expect(loadUnreadHistory.mock.calls.filter(([id]) => id === "2")).toHaveLength(0);
});

test("a press on the open chat changes nothing", async () => {
  const { press, row, current, shows, read, loadUnreadHistory } = await firstOpen();
  const loads = loadUnreadHistory.mock.calls.length;
  await press("First");
  await act(async () => { fireEvent.pointerLeave(row("First")); });
  await settle();
  expect(current()).toBe("First");
  expect(shows("First row")).toBe(true);
  expect(loadUnreadHistory.mock.calls).toHaveLength(loads);
  expect(read("1")).toBe(1);
});

test("with the setting off a press only warms the local page", async () => {
  const { press, current, loadUnreadHistory, loadLocalHistory } = await firstOpen({ openOnPress: false });
  loadLocalHistory.mockClear();
  await press("Second");
  expect(current()).toBe("First");
  expect(loadLocalHistory.mock.calls).toEqual([["2"]]);
  expect(loadUnreadHistory.mock.calls.filter(([id]) => id === "2")).toHaveLength(0);
});

test("a layout that hides the list for the conversation waits for the click", async () => {
  const { view, press, release, current } = setup();
  // Narrow layouts hide the pane until a chat is chosen, and then hide the list under the pointer.
  view.container.querySelector<HTMLElement>(".mtg-conversation")!.style.display = "none";
  await press("Second");
  expect(current()).toBeNull();
  await release("Second");
  expect(current()).toBe("Second");
});

test("a forum group pressed but not released marks neither its history nor a topic", async () => {
  const markForumTopicRead = vi.fn(async () => true);
  const { press, read } = await firstOpen({
    chats: [chat("1", "First"), chat("2", "Second", "Group")], markForumTopicRead,
    loadForumTopics: async () => [{ id: 17, name: "Topic", closed: false, unread: 3 }],
    loadTopicHistory: async () => page("Topic row", "1700"),
  });
  await press("Second");
  expect(read("2")).toBe(0);
  expect(markForumTopicRead).toHaveBeenCalledTimes(0);
});

// The main history, forum topics and a channel's direct messages all mark through this hook.
test.each(["main history", "forum topic", "channel direct messages"])(
  "the visible-row marker of %s stays silent while the opening is unconfirmed", async () => {
    const mark = vi.fn(async () => true);
    const onVisible = vi.fn();
    const list = createRef<HTMLOListElement>() as { current: HTMLOListElement | null };
    list.current = document.body.appendChild(document.createElement("ol"));
    list.current.className = "mtg-history";
    list.current.innerHTML = '<li data-message-id="11">Row</li>';
    let unconfirmed = true;
    const view = renderHook(() => useVisibleHistoryRead({ list, chatId: "1", messageIds: "11", enabled: true, mark, onVisible }), {
      wrapper: ({ children }: { children: ReactNode }) => <OpeningUnconfirmed.Provider value={unconfirmed}>{children}</OpeningUnconfirmed.Provider>,
    });
    await settle();
    expect(mark).toHaveBeenCalledTimes(0);
    expect(onVisible).toHaveBeenCalledTimes(0);
    unconfirmed = false;
    view.rerender();
    await settle();
    expect(mark).toHaveBeenCalledTimes(1);
    view.unmount();
    list.current.remove();
  });

test("a topic's viewed report waits for the confirmation", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const report = vi.fn();
  let unconfirmed = true;
  const view = renderHook(() => useViewedChat("1", report, 17), {
    wrapper: ({ children }: { children: ReactNode }) => <OpeningUnconfirmed.Provider value={unconfirmed}>{children}</OpeningUnconfirmed.Provider>,
  });
  expect(report).toHaveBeenCalledTimes(0);
  unconfirmed = false;
  view.rerender();
  expect(report).toHaveBeenCalledTimes(1);
  view.unmount();
});

// Место прокрутки прежнего чата: прочитал выше конца, нажал другой и увёл указатель.
test("a cancelled press returns a scrolled-up chat to the same row and offset", async () => {
  const rows = Array.from({ length: 30 }, (_, index) => page("Line " + (index + 1), String(index + 1)).messages[0]!);
  const { view, press, row } = await firstOpen({
    loadUnreadHistory: async (id: string) => id === "1" ? { before: null, messages: rows } : page("Second row", "99"),
  });
  const list = () => view.container.querySelector<HTMLOListElement>(".mtg-history")!;
  await act(async () => { list().scrollTop = 100000; fireEvent.scroll(list()); });
  await act(async () => { list().scrollTop = 410; fireEvent.wheel(list(), { deltaY: -100 }); fireEvent.scroll(list()); });
  await settle();
  await press("Second");
  await act(async () => { fireEvent.pointerLeave(row("Second")); });
  await settle();
  expect(list().scrollTop).toBe(410);
});

test("the chat gestures settings switch opening on press off", async () => {
  const setOpenOnPress = vi.fn();
  const info = async () => ({ bytes: 0, limitMiB: 512 });
  const view = render(<CacheSettings read={info} clear={info} setLimit={info} chatGestures={{
    doubleClick: "reply", setDoubleClick: vi.fn(), openOnPress: true, setOpenOnPress,
  }} workspace={{ back: () => {}, agents: null, desktopAlerts: null, language: null }} />);
  fireEvent.click(view.getByRole("button", { name: "Interface" }));
  fireEvent.click(view.getByText("Chat gestures"));
  const box = view.getByRole("checkbox", { name: "Open a chat as the mouse button goes down" }) as HTMLInputElement;
  expect(box.checked).toBe(true);
  fireEvent.click(box);
  expect(setOpenOnPress).toHaveBeenCalledExactlyOnceWith(false);
});

test.each([
  ["nothing is stored", null, true],
  ["the stored choice is off", "off", false],
])("the app opens a chat on press when %s: %s", async (_name, stored, opens) => {
  if (stored) localStorage.setItem("makosh.telegram.openOnPress", stored);
  const app = await loadPluginApp(() => import("../app.tsx"));
  const panel = app.navPanels.find((item) => item.id === "telegram")!;
  const view = renderSlot(panel, { subPath: "" }, { rpc: {
    status: () => ({ state: "ready", connectionId: "a7fd7e15-288a-428b-a9e1-4f4aaeb68637", draftScope: "c32bbe57-676d-4c36-ab33-e1df8d658440" }),
    sessionRpc: (input: unknown) => {
      switch ((input as { method: string }).method) {
        case "folderLayout": return { folders: [], mainPosition: 0 };
        case "localChatPage": return { chats: [chat("1", "Saved row")], nextOffset: null };
        case "chatPage": return { chats: [chat("1", "Saved row")], nextOffset: null };
        default: throw new Error("Unused action");
      }
    },
  } });
  try {
    const row = (await waitFor(() => view.getByText("Saved row", { selector: ".mtg-row strong" }))).closest("button")!;
    const event = new MouseEvent("pointerdown", { bubbles: true, button: 0 });
    Object.defineProperty(event, "pointerType", { value: "mouse" });
    fireEvent(row, event);
    await settle();
    expect(row.getAttribute("aria-current") === "true").toBe(opens);
  } finally { view.lifecycle.unmount(); }
}, 20000);

// Переключение чата выбрасывает начатую запись: нажатие, которое можно отменить, не должно её терять.
test("a press does not open another chat while a note is being captured", async () => {
  vi.stubGlobal("MediaRecorder", class { static isTypeSupported() { return true; } });
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: () => new Promise(() => {}) } });
  const capture = renderHook(() => useNoteCapture());
  try {
    const { press, current } = await firstOpen();
    await act(async () => { void capture.result.current.record("voice", () => {}, () => {}); });
    await press("Second");
    expect(current()).toBe("First");
    capture.unmount();
    await press("Second");
    expect(current()).toBe("Second");
  } finally { delete (navigator as { mediaDevices?: unknown }).mediaDevices; }
});
