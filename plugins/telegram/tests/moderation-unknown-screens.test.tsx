// @vitest-environment jsdom
// «unknown» после блокировки и модерации не выглядит ни успехом, ни доказанным отказом.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BlockedSenders } from "../src/ui/blocked-senders.tsx";
import { ChatMembers } from "../src/ui/chat-members.tsx";
import { SenderBlockSettings } from "../src/ui/sender-block-settings.tsx";

afterEach(cleanup);
const unknown = async () => "unknown" as never;
const open = (summary: string) => {
  const details = screen.getByText(summary).closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
};
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));

test.each([["banned", "Member banned."], ["unavailable", "Not done: member permissions were not changed."],
  ["unknown", "Could not confirm. Check the member list before retrying."]] as const)("a ban answered %s", async (answer, text) => {
  const { container } = render(<ChatMembers chatId="-42" ban={async () => answer as never}
    load={async () => ({ canBan: true as const, next: null, members: [{ id: "43", name: "Fixture member", role: "member" as const }] })} />);
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  await press("Ban");
  await press("Confirm ban");
  expect(await screen.findByText(text)).toBeTruthy();
});

test("an unconfirmed block is not shown as blocked", async () => {
  render(<SenderBlockSettings chatId="42" actions={{ load: async () => "none", change: unknown }} />);
  open("Blocking");
  await press("Block user");
  await press("Confirm block");
  expect(await screen.findByText("Could not confirm. Check the block status before retrying.")).toBeTruthy();
  expect(screen.queryByText("User is blocked.")).toBeNull();
});

test("an unconfirmed unblock keeps the advice", async () => {
  render(<BlockedSenders actions={{ load: async () => ({ entries: [{ sender: { kind: "user", id: "43" }, name: "Fixture" }], total: 1 }) as never,
    unblock: unknown, open: vi.fn() }} />);
  open("Blocked users and chats");
  // jsdom reports the toggle once more on its own; it clears a confirmation that is already open.
  await new Promise((resolve) => setTimeout(resolve));
  await press("Unblock Fixture");
  await press("Confirm unblock");
  expect(await screen.findByText("Could not confirm. Check the blocked list before retrying.")).toBeTruthy();
});
