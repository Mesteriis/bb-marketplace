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
    await act(async () => finish({ messages, before: null }));
    expect(page.getByText("Line 0")).toBeTruthy();
  } finally { page.unmount(); }
});
