// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ChatDetails } from "../src/ui/chat-details.tsx";
import { HeldUntilPainted } from "../src/ui/held-until-painted.tsx";
import { TelegramPage } from "../src/ui/telegram-page.tsx";
import { MessageTranslationControl, TranslateMessageService } from "../src/ui/message-translation.tsx";

function sidePanel() {
  const target = document.body.appendChild(document.createElement("aside"));
  return { target, open: vi.fn(() => true) };
}

// Frames are held back so that the window between the click and the paint stays open in the test.
function heldFrames() {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  return async () => {
    for (const frame of frames.splice(0)) frame(0);
    await act(() => new Promise((resolve) => setTimeout(resolve)));
  };
}

function chatActions() {
  return { load: vi.fn(async (_id: string) => false), change: vi.fn(async (_id: string, value: boolean) => value),
    browse: vi.fn(), clearCache: vi.fn(async (_id: string) => ({})), exportChat: vi.fn() };
}

function details(id: string, name: string, panel: ReturnType<typeof sidePanel>, actions = chatActions(), openRequest?: number) {
  return <HeldUntilPainted id={id}><ChatDetails key={id} chatId={id} name={name} sidePanel={panel} openRequest={openRequest}
    load={actions.load} change={actions.change} browse={actions.browse} clearCache={actions.clearCache}>
    <button type="button" onClick={actions.exportChat}>Export fixture</button></ChatDetails></HeldUntilPainted>;
}

const inspector = (panel: ReturnType<typeof sidePanel>) => within(panel.target).getByRole("region", { name: "Telegram chat details" });
const title = (panel: ReturnType<typeof sidePanel>) => panel.target.querySelector("h2")?.textContent;

test("the first chat's panel is filled at once", () => {
  const panel = sidePanel();
  render(details("1", "Fixture group one", panel));

  expect(title(panel)).toBe("Fixture group one");
  panel.target.remove();
});

test("the previous chat's panel stays, out of reach, until the new chat is painted", async () => {
  const paint = heldFrames();
  const panel = sidePanel();
  const actions = chatActions();
  const page = render(details("1", "Fixture group one", panel, actions));
  await act(async () => {});
  actions.load.mockClear();

  page.rerender(details("2", "Fixture group two", panel, actions));

  expect(title(panel)).toBe("Fixture group one");
  expect(inspector(panel).hasAttribute("inert")).toBe(true);
  expect(inspector(panel).getAttribute("aria-busy")).toBe("true");
  expect(actions.load).not.toHaveBeenCalled();

  await paint();

  expect(title(panel)).toBe("Fixture group two");
  expect(inspector(panel).hasAttribute("inert")).toBe(false);
  expect(inspector(panel).hasAttribute("aria-busy")).toBe(false);
  expect(actions.load.mock.calls).toEqual([["2"]]);
  vi.unstubAllGlobals();
  panel.target.remove();
});

test("no button of the previous chat's panel does anything", async () => {
  heldFrames();
  const panel = sidePanel();
  const actions = chatActions();
  const page = render(details("1", "Fixture group one", panel, actions));
  await act(async () => {});
  actions.load.mockClear();
  page.rerender(details("2", "Fixture group two", panel, actions));

  for (const button of within(panel.target).getAllByRole("button", { hidden: true })) fireEvent.click(button);
  fireEvent.click(within(panel.target).getByRole("checkbox", { hidden: true }));
  fireEvent.keyDown(within(panel.target).getByRole("searchbox", { hidden: true }), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Chat details" }));
  await act(async () => {});

  expect(actions.change).not.toHaveBeenCalled();
  expect(actions.clearCache).not.toHaveBeenCalled();
  expect(actions.browse).not.toHaveBeenCalled();
  expect(actions.exportChat).not.toHaveBeenCalled();
  expect(actions.load).not.toHaveBeenCalled();
  expect(panel.open).not.toHaveBeenCalled();
  expect(title(panel)).toBe("Fixture group one");
  vi.unstubAllGlobals();
  panel.target.remove();
});

// A modal dialog opened from the panel is not covered by the panel's `inert`, and a choice made in
// its list arrives as a change event only.
test("a choice in a dialog of the previous chat's panel does nothing", async () => {
  heldFrames();
  const panel = sidePanel();
  const choose = vi.fn();
  const withDialog = (id: string, name: string) => <HeldUntilPainted id={id}><ChatDetails key={id} chatId={id} name={name} sidePanel={panel}>
    <dialog open aria-label="Gifts"><select aria-label="Order" defaultValue="price" onChange={(event) => choose(event.target.value)}>
      <option value="price">Price</option><option value="recent">Recent</option></select></dialog>
  </ChatDetails></HeldUntilPainted>;
  const page = render(withDialog("1", "Fixture group one"));
  page.rerender(withDialog("2", "Fixture group two"));

  fireEvent.change(within(panel.target).getByRole("combobox", { name: "Order", hidden: true }), { target: { value: "recent" } });

  expect(title(panel)).toBe("Fixture group one");
  expect(choose).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  panel.target.remove();
});

test("a requested panel shows the new chat at once", () => {
  heldFrames();
  const panel = sidePanel();
  const page = render(details("1", "Fixture group one", panel));

  page.rerender(details("2", "Fixture group two", panel, chatActions(), 1));

  expect(title(panel)).toBe("Fixture group two");
  expect(inspector(panel).hasAttribute("inert")).toBe(false);
  vi.unstubAllGlobals();
  panel.target.remove();
});

test("a chat page keeps the previous details until the next chat is painted", async () => {
  const paint = heldFrames();
  const target = document.body.appendChild(document.createElement("aside"));
  const chat = (id: string, name: string) => ({ id, name, initials: "F", color: "#246dbd", subtitle: "Direct message" as const, messages: [] });
  const page = render(<TelegramPage workspace={{ details: target, openDetails: () => true }} live={{
    chats: [chat("41", "Fixture first"), chat("42", "Fixture second")],
    folders: [], list: "main", selectList: () => {}, refresh: () => {}, loading: false, error: "", liveRevision: 0,
    sendText: vi.fn(), findChats: async () => [], loadHistory: async () => ({ before: null, messages: [] }),
  }} />);
  const chats = within(screen.getByRole("list", { name: "Telegram chats" }));
  fireEvent.click(chats.getByRole("button", { name: /Fixture first/ }));
  await paint();
  expect(target.querySelector("h2")?.textContent).toBe("Fixture first");

  fireEvent.click(chats.getByRole("button", { name: /Fixture second/ }));
  expect(target.querySelector("h2")?.textContent).toBe("Fixture first");

  await paint();
  expect(target.querySelector("h2")?.textContent).toBe("Fixture second");
  page.unmount();
  vi.unstubAllGlobals();
  target.remove();
});

const translate = vi.fn(async () => null);

function languageSelect() {
  render(<TranslateMessageService.Provider value={translate}><MessageTranslationControl chatId="1" messageId="2" /></TranslateMessageService.Provider>);
  return screen.getByRole("combobox", { name: "Translation language" }) as HTMLSelectElement;
}

test("a message carries no language list until its translation menu is reached", () => {
  const select = languageSelect();

  expect(select.options).toHaveLength(1);
  expect(select.options[0]?.textContent).toBe("Default translation language (EN)");
});

test.each([
  ["keyboard focus", (select: HTMLElement) => fireEvent.focus(select)],
  ["a pointer", (select: HTMLElement) => fireEvent.pointerDown(select)],
])("%s brings the whole language list", (_, reach) => {
  const select = languageSelect();
  reach(select);

  expect(select.options).toHaveLength(110);
  expect(screen.getByRole("option", { name: "German" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "Zulu" })).toBeTruthy();
});
