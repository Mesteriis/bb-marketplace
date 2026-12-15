// @vitest-environment jsdom
import { act, fireEvent, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { HistoryPage, MessagesDeleted } from "../src/core/contract.ts";
import { TelegramPage } from "../src/ui/telegram-page.tsx";

function history(text: string): HistoryPage {
  return { before: null, messages: [{ id: "41", author: "Fixture", time: "", text }] };
}

function setup() {
  let notify!: (event: MessagesDeleted) => void;
  const load = vi.fn<(id: string) => Promise<HistoryPage>>()
    .mockResolvedValueOnce(history("Initial A")).mockResolvedValueOnce(history("Initial B"));
  const live = {
    chats: ["1", "2"].map(id => ({
      id, name: "Chat " + id, initials: "F", color: "#246dbd", subtitle: "Direct message", messages: [],
    })),
    folders: [], list: "main" as const, selectList: vi.fn(), refresh: vi.fn(), loading: false, error: "",
    liveRevision: 0, findChats: async () => [], sendText: async () => ({ state: "failed" as const }),
    loadHistory: vi.fn(), loadUnreadHistory: load,
    subscribeToDeletions(listener: typeof notify) { notify = listener; return () => {}; },
  };
  const page = render(<TelegramPage live={live} connectionScope="one" />);
  const select = (id: string) => fireEvent.click(page.getByText("Chat " + id, { selector: ".mtg-row strong" }));
  async function visitBoth() {
    select("1");
    await page.findByText("Initial A");
    select("2");
    await page.findByText("Initial B");
  }
  return { live, page, load, select, visitBoth, remove: () => act(() => notify({ id: "1", messageIds: ["41"] })) };
}

test("returning shows the last page synchronously and replaces it with one fresh response", async () => {
  const { page, load, select, visitBoth, live } = setup();
  try {
    await visitBoth();
    let finish!: (page: HistoryPage) => void;
    load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    select("1");
    expect(page.queryByText("Initial A")).toBeTruthy();
    expect(page.queryByText("Initial B")).toBeNull();
    expect(page.queryByText("Loading messages…")).toBeNull();
    await act(async () => finish(history("Fresh A")));
    expect(page.getByText("Fresh A")).toBeTruthy();
    expect(page.queryByText("Initial A")).toBeNull();
    expect(load).toHaveBeenCalledTimes(3);
    expect(live.loadHistory).not.toHaveBeenCalled();
  } finally { page.unmount(); }
});

test.each(["deletion", "connection", "unread"])("skips stale rows after %s", async reason => {
  const { page, load, select, visitBoth, live, remove } = setup();
  try {
    await visitBoth();
    if (reason === "deletion") remove();
    if (reason === "connection") page.rerender(<TelegramPage live={live} connectionScope="two" />);
    if (reason === "unread") page.rerender(<TelegramPage live={{ ...live, chats: [{ ...live.chats[0]!, unread: 2 }, live.chats[1]!] }} connectionScope="one" />);
    load.mockResolvedValueOnce(history("Current A"));
    select("1");
    expect(page.queryByText("Initial A")).toBeNull();
    await page.findByText("Current A");
  } finally { page.unmount(); }
});

test("a failed refresh clears the snapshot and retry fetches the latest page", async () => {
  const { page, load, select, visitBoth } = setup();
  try {
    await visitBoth();
    load.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(history("Retry A"));
    select("1");
    expect(page.queryByText("Initial A")).toBeTruthy();
    fireEvent.click(await page.findByText("Retry"));
    expect(page.queryByText("Initial A")).toBeNull();
    await page.findByText("Retry A");
  } finally { page.unmount(); }
});

test("late replies cannot replace the selected chat or resurrect a deleted preview", async () => {
  const { page, load, select, visitBoth, remove } = setup();
  try {
    await visitBoth();
    let finish!: (page: HistoryPage) => void;
    load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(history("Fresh B")).mockResolvedValueOnce(history("Fresh A"));
    select("1");
    expect(page.queryByText("Initial A")).toBeTruthy();
    remove();
    expect(page.queryByText("Initial A")).toBeNull();
    select("2");
    await page.findByText("Fresh B");
    await act(async () => finish(history("Late A")));
    expect(page.queryByText("Late A")).toBeNull();
    select("1");
    expect(page.queryByText("Late A")).toBeNull();
    expect(page.queryByText("Initial A")).toBeNull();
    await page.findByText("Fresh A");
  } finally { page.unmount(); }
});

test("limits the latest history to eight chats, fifty rows per chat and two minutes", async () => {
  const { createLatestHistory } = await import("../src/ui/latest-history.ts");
  const cache = createLatestHistory();
  for (const id of ["1","2","3","4","5","6","7","8"]) cache.remember(id, history(id), 0);
  cache.remember("1", history("Updated"), 10);
  const messages = Array.from({ length: 60 }, (_, index) => ({ id: String(index + 1), time: "", text: "Row", author: "Fixture" }));
  cache.remember("9", { before: null, messages }, 20);
  expect(cache.get("2", 30)).toBeUndefined();
  expect(cache.get("9", 30)).toHaveLength(50);
  expect(cache.get("9", 30)?.[0]?.id).toBe("11");
  expect(cache.get("1", 120009)?.[0]?.text).toBe("Updated");
  expect(cache.get("1", 120010)).toBeUndefined();
  cache.remember("9", { ...history("Unread"), after: "42" }, 40);
  expect(cache.get("9", 41)).toBeUndefined();
  cache.remember("3", { before: null, messages: [{ ...messages[0]!, oneView: "photo" }] }, 50);
  expect(cache.get("3", 51)).toBeUndefined();
});

test("previews the tail without splitting an album and restores the entire fresh page", async () => {
  const { page, load, select } = setup();
  const messages = Array.from({ length: 50 }, (_, i) => ({
    id: String(i + 1), time: "", text: "Line " + i, author: "Fixture",
    albumId: i >= 27 && i <= 39 ? "33" : undefined,
  }));
  let finish!: (value: HistoryPage) => void;
  load.mockReset().mockResolvedValueOnce({ messages, before: null }).mockResolvedValueOnce(history("Initial B"))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  try {
    select("1");
    await page.findByText("Line 0");
    select("2");
    await page.findByText("Initial B");
    select("1");
    expect(page.queryByText("Line 0")).toBeNull();
    expect(page.getByText("Line 49")).toBeTruthy();
    expect(page.getByText("Line 27")).toBeTruthy();
    expect(page.container.querySelector(".mtg-history[data-text-preview]")).toBeNull();
    await act(async () => finish({ messages, before: null }));
    expect(page.getByText("Line 0")).toBeTruthy();
  } finally { page.unmount(); }
});

test.each([
  { name: "same pane", width: 900, first: 40, scrollHeight: 765, expanded: false },
  { name: "wider pane", width: 1100, first: 33, scrollHeight: 1100, expanded: false },
  { name: "smaller text", width: 900, first: 40, scrollHeight: 700, expanded: true },
  { name: "too little room to scroll up", width: 900, first: 40, scrollHeight: 764, expanded: true },
])("fits the warm preview to the measured pane ($name)", async ({ width, first, scrollHeight, expanded }) => {
  const observations = new Map<Element, ResizeObserverCallback>();
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(element: Element) { observations.set(element, this.callback); }
    disconnect() {}
    unobserve() {}
  });
  vi.stubGlobal("innerHeight", 850);
  let paneWidth = 900;
  const mockWidth = vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => paneWidth);
  const { page, load, select } = setup();
  const messages = Array.from({ length: 50 }, (_, i) => ({
    id: String(i + 1), time: "", text: "Stored line " + (i + 1), author: "Fixture",
  }));
  let finish!: (value: HistoryPage) => void;
  load.mockReset().mockResolvedValueOnce({ messages, before: null }).mockResolvedValueOnce(history("Initial B"))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  try {
    select("1");
    await page.findByText("Stored line 1");
    const list = page.container.querySelector(".mtg-history")!;
    const box = [{ blockSize: 100, inlineSize: 900 }];
    const sizes: ResizeObserverEntry[] = Array.from(list.querySelectorAll("[data-message-id]"), target => ({
      target, borderBoxSize: box, contentBoxSize: box, devicePixelContentBoxSize: box, contentRect: new DOMRect(0, 0, 900, 100),
    }));
    act(() => observations.get(list)!(sizes, {} as ResizeObserver));
    paneWidth = width;
    select("2");
    await page.findByText("Initial B");
    select("1");
    expect(page.getByText("Stored line 50")).toBeTruthy();
    expect(page.container.querySelector(".mtg-history[data-text-preview]")).toBeTruthy();
    expect(page.container.querySelector(".mtg-history [data-message-id]")?.getAttribute("data-message-id")).toBe(String(first));
    const preview = page.container.querySelector(".mtg-history")!;
    Object.defineProperties(preview, { clientHeight: { value: 700 }, scrollHeight: { value: scrollHeight } });
    act(() => observations.get(preview)!([], {} as ResizeObserver));
    expect(!!page.queryByText("Stored line 1")).toBe(expanded);
    await act(async () => finish({ messages, before: null }));
    expect(page.getByText("Stored line 1")).toBeTruthy();
    expect(page.container.querySelector(".mtg-history[data-text-preview]")).toBeNull();
  } finally {
    page.unmount();
    mockWidth.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("the measured history pane determines the warm tail with room to scroll up", async () => {
  const { createLatestHistory } = await import("../src/ui/latest-history.ts");
  const cache = createLatestHistory();
  const messages = Array.from({ length: 50 }, (_, index) => ({
    id: String(index + 1), time: "", text: "Stored line", author: "Fixture",
  }));
  const list = document.createElement("ol");
  let height = 700;
  Object.defineProperty(list, "clientHeight", { get: () => height });
  const entries = messages.map(message => {
    const target = list.appendChild(document.createElement("li"));
    target.dataset.messageId = message.id;
    const box = [{ blockSize: 100, inlineSize: 900 }];
    return { target, borderBoxSize: box, contentBoxSize: box, devicePixelContentBoxSize: box, contentRect: new DOMRect(0, 0, 900, 100) };
  });
  vi.stubGlobal("innerHeight", 850);
  try {
    cache.remember("1", { before: null, messages }, 10);
    cache.measure("1", list, 900, entries.slice(-1));
    expect(cache.get("1", 11, 850, 900)?.[0]?.id).toBe("33");
    cache.measure("1", list, 900, entries);
    expect(cache.get("1", 12, 850, 900)?.[0]?.id).toBe("43");
    // At exactly 64px of scroll range the reader cannot leave the end yet.
    height = 736;
    cache.measure("1", list, 900, []);
    expect(cache.get("1", 13, 850, 900)?.[0]?.id).toBe("42");
    expect(cache.get("1", 14, 850, 1000)?.[0]?.id).toBe("33");
    vi.stubGlobal("innerHeight", 1000);
    expect(cache.get("1", 15, 1000, 900)?.[0]?.id).toBe("39");
    expect(cache.get("1", 16)).toHaveLength(50);
  } finally { vi.unstubAllGlobals(); }
});

test("partial measurements keep short histories intact and never split an album", async () => {
  const { historyPreview } = await import("../src/ui/latest-history.ts");
  const short = history("Only row").messages;
  expect(historyPreview(short, 850, new Map([["41", 100]]))).toBe(short);
  const rows = Array.from({ length: 50 }, (_, index) => ({
    id: String(index + 1), time: "", text: "Row", author: "Fixture",
    albumId: index >= 35 && index <= 40 ? "7" : undefined,
  }));
  expect(historyPreview(rows, 850, new Map([["50", 90]]))[0]?.id).toBe("33");
  const measured = new Map(rows.slice(41).map(row => [row.id, 100]));
  expect(historyPreview(rows, 850, measured)[0]?.id).toBe("36");
});

test("scrolling up in the warm preview reveals the cached page before the live response", async () => {
  const { page, load, select } = setup();
  const messages = Array.from({ length: 50 }, (_, i) => ({
    id: String(i + 1), time: "", text: "Cached " + (i + 1), author: "Fixture",
  }));
  let finish!: (value: HistoryPage) => void;
  load.mockReset().mockResolvedValueOnce({ messages, before: "1" }).mockResolvedValueOnce(history("Initial B"))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  try {
    select("1");
    await page.findByText("Cached 1");
    select("2");
    await page.findByText("Initial B");
    select("1");
    expect(page.queryByText("Cached 1")).toBeNull();
    const list = page.container.querySelector<HTMLElement>(".mtg-history")!;
    Object.defineProperties(list, {
      clientHeight: { value: 500 },
      scrollHeight: { get: () => list.querySelector('[data-message-id="1"]') ? 4000 : 1600 },
    });
    list.scrollTop = 1100;
    fireEvent.scroll(list);
    list.scrollTop = 800;
    fireEvent.scroll(list);
    expect(page.getByText("Cached 1")).toBeTruthy();
    expect(list.hasAttribute("data-text-preview")).toBe(false);
    expect(list.scrollTop).toBe(3200);
    expect(load).toHaveBeenCalledTimes(3);
    await act(async () => finish(history("Fresh replacement")));
    expect(page.getByText("Fresh replacement")).toBeTruthy();
    expect(page.queryByText("Cached 1")).toBeNull();
  } finally { page.unmount(); }
});

test("switching a conversation replaces its pinned message together with its timeline", async () => {
  const { page, live, select } = setup();
  const loadPinned = async (id: string) => ({
    id: "7", text: id === "1" ? "Pinned A" : "Pinned B", time: "", author: "Fixture",
  });
  try {
    page.rerender(<TelegramPage live={{ ...live, loadPinned }} connectionScope="one" />);
    select("1");
    await page.findByText("Initial A");
    await page.findByText("Pinned A");
    select("2");
    await page.findByText("Initial B");
    await page.findByText("Pinned B");
    expect(page.queryByText("Pinned A")).toBeNull();
    expect(page.container.querySelectorAll(".mtg-pinned")).toHaveLength(1);
    expect(page.queryByText("Initial A")).toBeNull();
  } finally { page.unmount(); }
});

test("a switch detaches the previous conversation as one list and refreshes the new list in place", async () => {
  const { page, load, select, visitBoth } = setup();
  const timeline = () => page.container.querySelector<HTMLOListElement>(".mtg-history")!;
  try {
    await visitBoth();
    const previous = timeline();
    const oldRow = page.getByText("Initial B");
    let finish!: (value: HistoryPage) => void;
    load.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    select("1");
    const current = timeline();
    expect(previous.isConnected).toBe(false);
    expect(previous.contains(oldRow)).toBe(true);
    expect(current.contains(page.getByText("Initial A"))).toBe(true);
    current.focus();
    await act(async () => finish(history("Fresh A")));
    expect(timeline()).toBe(current);
    expect(current.contains(page.getByText("Fresh A"))).toBe(true);
    expect(document.activeElement).toBe(current);
  } finally { page.unmount(); }
});

test("restores the reading position on a quick return while the other chat is still empty", async () => {
  const { page, live, load, select } = setup();
  const timeline = () => page.container.querySelector<HTMLOListElement>(".mtg-history")!;
  load.mockReset().mockResolvedValueOnce(history("Reading here")).mockImplementationOnce(() => new Promise(() => {}));
  live.loadHistory.mockImplementation(() => new Promise(() => {}));
  const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.matches('[data-message-id="41"]')) return new DOMRect(0, 350 - timeline().scrollTop, 200, 80);
    return new DOMRect(0, 40, 200, 200);
  });
  try {
    select("1");
    await page.findByText("Reading here");
    const first = timeline();
    Object.defineProperties(first, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 } });
    first.scrollTop = 800;
    fireEvent.scroll(first);
    first.scrollTop = 300;
    fireEvent.scroll(first);
    select("2");
    expect(page.queryByText("Reading here")).toBeNull();
    select("1");
    expect(page.getByText("Reading here")).toBeTruthy();
    expect(timeline().scrollTop).toBe(300);
  } finally { rect.mockRestore(); page.unmount(); }
});
