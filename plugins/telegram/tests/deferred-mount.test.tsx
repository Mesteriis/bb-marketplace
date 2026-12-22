// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ChatDetails } from "../src/ui/chat-details.tsx";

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
