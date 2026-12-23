// @vitest-environment jsdom
// Срез 14: чат открывается по нажатию основной кнопки мыши и подтверждается отпусканием.
import { act, fireEvent, render, renderHook, waitFor } from "@testing-library/react";
import { loadPluginApp, renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { createRef, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HistoryPage } from "../src/core/contract.ts";
import { CacheSettings } from "../src/ui/cache-settings.tsx";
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

// Уход из чата пересоздаёт его панели. Нажатие, которое можно отменить, не должно их трогать: чат откроется щелчком.
const composerActions = (view: ReturnType<typeof render>, name: string) => {
  const direct = view.queryByRole("button", { name });
  if (direct) return direct;
  const trigger = view.queryByRole("button", { name: "Attachments and actions" });
  if (trigger?.getAttribute("aria-expanded") === "false") fireEvent.click(trigger);
  const advanced = view.queryByRole("group", { name: "Composer actions" })?.querySelector("details");
  if (advanced && !advanced.open) fireEvent.click(advanced.querySelector("summary")!);
  return view.getByRole("button", { name });
};

class Recorder {
  static isTypeSupported() { return true; }
  state = "inactive";
  onstop?: () => void;
  ondataavailable?: (event: { data: Blob }) => void;
  start() { this.state = "recording"; }
  stop() { this.state = "inactive"; this.ondataavailable?.({ data: new Blob(["voice"]) }); this.onstop?.(); }
}

async function withOpenChat() {
  vi.stubGlobal("MediaRecorder", Recorder);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true,
    value: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) } });
  const state = await firstOpen({
    sendDocument: vi.fn(), sendPhoto: vi.fn(), sendPoll: vi.fn(), copySelectedText: vi.fn(async () => null),
    postingPermissions: async () => ({ text: true, photo: true, document: true, video: true, poll: true, voice: true }),
    mediaComposer: () => ({ choices: async () => [], sendChoice: vi.fn(), sendVoice: vi.fn(),
      sendAlbum: () => new Promise<never>(() => {}) }),
  });
  const { view, press, release, current } = state;
  await settle();
  /** Нажатие не открывает, состояние на месте; щелчок открывает. */
  const waitsForClick = async (kept: () => unknown) => {
    await press("Second");
    expect(current()).toBe("First");
    expect(kept()).toBeTruthy();
    await release("Second");
    expect(current()).toBe("Second");
  };
  const act_ = async (run: () => void) => { await act(async () => run()); await settle(); };
  const chooseAlbum = async () => {
    fireEvent.click(composerActions(view, "Photo album"));
  await settle();
    const files = ["one.jpg", "two.jpg"].map((name) => new File(["fixture"], name, { type: "image/jpeg" }));
    await act_(() => fireEvent.change(view.getByLabelText("Choose album photos"), { target: { files } }));
  };
  return { ...state, waitsForClick, act_, chooseAlbum };
}

afterEach(() => { delete (navigator as { mediaDevices?: unknown }).mediaDevices; });

test("a poll being written keeps its chat until a click", async () => {
  const { view, act_, waitsForClick } = await withOpenChat();
  fireEvent.click(composerActions(view, "Create poll"));
  await settle();
  await act_(() => fireEvent.change(view.getByRole("textbox", { name: "Question" }), { target: { value: "Fixture question" } }));
  await waitsForClick(() => view.queryByDisplayValue("Fixture question"));
});

test("a chosen album with its caption keeps its chat until a click", async () => {
  const { view, chooseAlbum, waitsForClick } = await withOpenChat();
  await chooseAlbum();
  await waitsForClick(() => view.queryByRole("list", { name: "Album photo order" }));
});

test("a recorded voice note waiting to be sent keeps its chat until a click", async () => {
  const { view, act_, waitsForClick } = await withOpenChat();
  fireEvent.click(composerActions(view, "Voice"));
  await settle();
  await act_(() => fireEvent.click(view.getByRole("button", { name: "Record voice" })));
  await act_(() => fireEvent.click(view.getByRole("button", { name: "Stop recording" })));
  await waitsForClick(() => view.queryByRole("button", { name: "Send voice note" }));
});

test("a note being recorded keeps its chat until a click", async () => {
  const { view, act_, waitsForClick } = await withOpenChat();
  fireEvent.click(composerActions(view, "Voice"));
  await settle();
  await act_(() => fireEvent.click(view.getByRole("button", { name: "Record voice" })));
  await waitsForClick(() => view.queryByRole("button", { name: "Stop recording" }));
});

test("an album being sent keeps its chat until a click", async () => {
  const { view, act_, chooseAlbum, waitsForClick } = await withOpenChat();
  await chooseAlbum();
  await act_(() => fireEvent.click(view.getByRole("button", { name: /^Send (photo )?album/ })));
  await waitsForClick(() => view.queryByRole("list", { name: "Album photo order" }));
});

test("a message selection keeps its chat until a click", async () => {
  const { view, act_, waitsForClick } = await withOpenChat();
  const dialog = document.querySelector<HTMLDialogElement>('dialog[aria-label="Chat details"]')!;
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event("close")); };
  await act_(() => fireEvent.click(view.getByRole("button", { name: "Chat details" })));
  await act_(() => fireEvent.click(view.getByRole("button", { name: "Select messages" })));
  await waitsForClick(() => view.queryByRole("group", { name: "Message selection" }));
});

// Черновик, ответ и правка живут вне переписки: нажатие открывает, отмена возвращает их как были.
test("a typed draft survives a cancelled press, so the press still opens", async () => {
  const { view, row, press, current, act_ } = await withOpenChat();
  const field = () => view.container.querySelector<HTMLTextAreaElement>(".mtg-compose-field")!;
  await act_(() => fireEvent.change(field(), { target: { value: "Fixture draft" } }));
  await press("Second");
  expect(current()).toBe("Second");
  await act_(() => fireEvent.pointerLeave(row("Second")));
  expect(current()).toBe("First");
  expect(field().value).toBe("Fixture draft");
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

// Правка и ответ лежат в состоянии страницы по чатам: уход и возврат их не трогают.
test.each(["an edit", "a reply"])("%s survives a cancelled press, so the press still opens", async (kind) => {
  const message = { id: "11", text: "First row", author: "You", time: "09:00", outgoing: true, editable: true };
  const { view, row, press, current } = await firstOpen({
    editText: vi.fn(),
    loadUnreadHistory: async (id: string) => id === "1" ? { before: null, messages: [message] } : page("Second row", "22"),
    postingPermissions: async () => ({ text: true, photo: false, document: false }),
  });
  await settle();
  fireEvent.click(view.getByRole("button", { name: kind === "an edit" ? "Edit message" : "Reply to message" }));
  await settle();
  const state = () => kind === "an edit" ? (view.queryByRole("textbox", { name: "Edit message" }) as HTMLTextAreaElement | null)?.value
    : view.queryByRole("button", { name: "Cancel reply" }) && "reply";
  const kept = state();
  expect(kept).toBeTruthy();
  await press("Second");
  expect(current()).toBe("Second");
  await act(async () => { fireEvent.pointerLeave(row("Second")); });
  await settle();
  expect(current()).toBe("First");
  expect(state()).toBe(kept);
});

test("anything else typed into the conversation keeps its chat until a click", async () => {
  const { view, press, release, current } = await firstOpen({ searchMessages: async () => ({ messages: [], next: null }) as never });
  // Поиск по переписке пересоздаётся при возврате вместе с набранным.
  fireEvent.click(view.getByRole("button", { name: "Search conversation" }));
  await settle();
  const field = view.container.querySelector<HTMLInputElement>('.mtg-conversation input[type="search"]')!;
  fireEvent.change(field, { target: { value: "Fixture" } });
  await press("Second");
  expect(current()).toBe("First");
  await release("Second");
  expect(current()).toBe("Second");
});

// Уход из чата обрывает то, что в нём слушают; беззвучное автопроигрывание не в счёт.
test.each([
  ["a voice note being listened to", { paused: false, muted: false }, "First"],
  ["a muted autoplay", { paused: false, muted: true }, "Second"],
  ["a paused player", { paused: true, muted: false }, "Second"],
])("%s: a press leaves %s", async (_name, player, open) => {
  const { view, press, current } = await firstOpen();
  const media = view.container.querySelector(".mtg-conversation")!.appendChild(document.createElement("audio"));
  Object.defineProperties(media, { paused: { value: player.paused }, muted: { value: player.muted } });
  await press("Second");
  expect(current()).toBe(open);
});
