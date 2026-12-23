// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramPage } from "../src/ui/telegram-page.tsx";

afterEach(() => { vi.restoreAllMocks(); localStorage.clear(); });

const row = (id: string) => ({ id, text: "Line " + id, author: "T", time: "09:00" });
const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 300, width: 300, x: 0, y: top }) as DOMRect;

/** Чат с одним непрочитанным сообщением 12: кнопка «Jump to unread» есть. */
async function unreadChat() {
  const live = {
    chats: [{ id: "1", name: "First", initials: "F", color: "#246dbd", subtitle: "Direct message" as const, messages: [] }], folders: [],
    list: "main" as const, selectList() {}, refresh() {}, loading: false, error: "", liveRevision: 0, findChats: async () => [],
    sendText: async () => ({ state: "failed" as const }), markHistoryRead: () => new Promise<boolean>(() => {}),
    loadHistory: async () => ({ before: null, messages: [row("10"), row("11"), row("12")], readInbox: 11, unreadCount: 1 }),
    loadFirstUnread: async () => null, loadMessageContext: async () => [], searchMessages: async () => ({ messages: [], next: null, total: 0 }),
  };
  const view = render(<TelegramPage live={live as never} connectionScope="a" />);
  await act(async () => { fireEvent.click(view.getByText("First", { selector: ".mtg-row strong" })); });
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Jump to unread" });
  const list = view.container.querySelector<HTMLOListElement>("ol.mtg-history")!;
  return { view, button, list };
}

test("jump to unread floats over the history and takes no place in the column", async () => {
  const { button, list } = await unreadChat();

  expect(button.parentElement?.className).toBe("mtg-history-float mtg-history-float-top");
  const frame = button.parentElement!.parentElement!;
  expect(frame.className).toBe("mtg-history-frame");
  expect(list.parentElement).toBe(frame);
  // Порядок в DOM и для клавиатуры прежний: сначала переписка, потом кнопка.
  expect(list.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("jump to unread steps below the unread divider while the divider is under it", async () => {
  const { button, list } = await unreadChat();
  let dividerTop = 0;
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this === list) return box(100, 500);
    if (this.classList.contains("mtg-unread-divider")) return box(dividerTop, 28);
    return original.call(this);
  });
  const float = button.parentElement!;

  dividerTop = 104;
  fireEvent.scroll(list);
  // Разделитель занимает 104–132 при верхе списка 100: кнопка встаёт на 4 px ниже него.
  await waitFor(() => expect(float.style.getPropertyValue("--mtg-unread-jump-top")).toBe("36px"));

  dividerTop = 300;
  fireEvent.scroll(list);
  await waitFor(() => expect(float.style.getPropertyValue("--mtg-unread-jump-top")).toBe(""));
});

test("a hidden history takes its frame with it", async () => {
  const { list } = await unreadChat();
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Search conversation" })); });

  expect(list.hidden).toBe(list.parentElement!.hidden);
});
