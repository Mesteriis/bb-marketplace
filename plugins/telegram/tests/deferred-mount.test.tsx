// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { expect, test, vi } from "vitest";

import { ChatDetails } from "../src/ui/chat-details.tsx";
import { MessageTranslationControl, TranslateMessageService } from "../src/ui/message-translation.tsx";

function sidePanel() {
  const target = document.body.appendChild(document.createElement("aside"));
  return { target, open: vi.fn(() => true) };
}

test("the side panel fills in after the chat is painted, never with the previous chat's details", async () => {
  const panel = sidePanel();
  const page = render(<ChatDetails key="1" chatId="1" name="Fixture group one" sidePanel={panel} />);
  const inspector = within(panel.target).getByRole("region", { name: "Telegram chat details" });

  expect(within(inspector).getByText("About this chat")).toBeTruthy();
  expect(within(inspector).queryByRole("heading", { name: "Fixture group one" })).toBeNull();
  expect(within(inspector).queryByRole("searchbox", { name: "Search settings and actions" })).toBeNull();

  expect(await screen.findByRole("heading", { name: "Fixture group one" })).toBeTruthy();
  expect(screen.getByRole("searchbox", { name: "Search settings and actions" })).toBeTruthy();

  page.rerender(<ChatDetails key="2" chatId="2" name="Fixture group two" sidePanel={panel} />);

  expect(screen.queryByRole("heading", { name: "Fixture group one" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Fixture group two" })).toBeNull();
  expect(await screen.findByRole("heading", { name: "Fixture group two" })).toBeTruthy();
  panel.target.remove();
});

test("a requested panel shows its content at once", () => {
  const panel = sidePanel();
  render(<ChatDetails chatId="1" name="Fixture group one" sidePanel={panel} openRequest={1} />);

  expect(screen.getByRole("heading", { name: "Fixture group one" })).toBeTruthy();
  panel.target.remove();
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

// Outside act, React schedules ordinary updates for later, as in the browser: there they queue behind
// the history that renders after the first paint.
test("the panel is filled in the task that follows the paint, ahead of queued rendering", () => {
  const environment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = environment.IS_REACT_ACT_ENVIRONMENT;
  const frames: FrameRequestCallback[] = [];
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  environment.IS_REACT_ACT_ENVIRONMENT = false;
  const panel = sidePanel();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    flushSync(() => root.render(<ChatDetails chatId="1" name="Fixture group one" sidePanel={panel} />));
    expect(panel.target.querySelector("h2")).toBeNull();

    for (const frame of frames.splice(0)) frame(0);
    vi.advanceTimersByTime(0);

    expect(panel.target.querySelector("h2")?.textContent).toBe("Fixture group one");
  } finally {
    flushSync(() => root.unmount());
    environment.IS_REACT_ACT_ENVIRONMENT = before;
    vi.unstubAllGlobals();
    vi.useRealTimers();
    panel.target.remove();
    host.remove();
  }
});
