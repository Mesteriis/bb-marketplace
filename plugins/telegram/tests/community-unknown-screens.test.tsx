// @vitest-environment jsdom
// «unknown» по заявкам и составу сообщества не читается ни как выполненное, ни как доказанный отказ.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CommunityBrowser } from "../src/ui/community-browser.tsx";

afterEach(cleanup);
const unknown = async () => "unknown" as never;
const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }));
const advice = "Could not confirm. Check the pending requests before retrying.";
const row = (chat: string, title: string) => ({ chat, sender: "9", date: 1700000000, hidden: false, title, senderName: "Sender", offset: "" });

async function community(actions: Record<string, unknown>) {
  const { container } = render(<CommunityBrowser actions={{ list: async () => [{ id: "7", name: "Fixture community", canManageChats: true }],
    chats: async () => [], ...actions } as never} loadChat={vi.fn()} openChat={vi.fn()} />);
  const dialog = container.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
  await press("Communities");
  await press("Fixture community");
}
const requests = async () => ({ requests: [row("-42", "First"), row("-43", "Second")], next: null, complete: true });

test("an unconfirmed request decision is not reported as approved", async () => {
  await community({ requests, decide: unknown });
  await press("Show pending requests");
  await press("Approve First");
  await press("Confirm approval");
  expect(await screen.findByText(advice)).toBeTruthy();
  expect(screen.queryByText("Request approved.")).toBeNull();
});

test("an unconfirmed decision on all requests is not reported as approved", async () => {
  await community({ requests, decideAll: unknown });
  await press("Show my pending requests");
  await press("Approve all pending requests");
  await press("Confirm approval of all requests");
  expect(await screen.findByText(advice)).toBeTruthy();
  expect(screen.queryByText("Pending requests approved.")).toBeNull();
});

test("an unconfirmed chat list change is not reported as done", async () => {
  await community({ changeChat: unknown, candidates: async () => [],
    chats: async () => [{ id: "-43", title: "Listed", hidden: false }] });
  await press(/Remove .*Listed|Remove from community/);
  await press("Confirm remove chat");
  expect(await screen.findByText("Could not confirm. Check the chat list before retrying.")).toBeTruthy();
});

test("keeps the load error when the queue cannot be read again after an unconfirmed decision", async () => {
  const load = vi.fn().mockImplementationOnce(requests).mockRejectedValue(new Error("Connection lost"));
  await community({ requests: load, decide: unknown });
  await press("Show pending requests");
  await press("Approve First");
  await press("Confirm approval");
  expect(await screen.findByText("Could not load pending requests.")).toBeTruthy();
  expect(screen.getByText(advice)).toBeTruthy();
});
