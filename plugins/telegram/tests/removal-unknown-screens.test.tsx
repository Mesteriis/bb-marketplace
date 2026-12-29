// @vitest-environment jsdom
// «unknown» после удаления не выглядит успехом; где перечитка полная и доказывает факт, экран его называет.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ChatDetails } from "../src/ui/chat-details.tsx";
import { ChatInvites } from "../src/ui/chat-invites.tsx";
import { CommunityBrowser } from "../src/ui/community-browser.tsx";
import { ContactEditor } from "../src/ui/contact-editor.tsx";
import { DownloadQueue } from "../src/ui/download-queue.tsx";
import { QuickReplySettings } from "../src/ui/quick-replies.tsx";
import { ScheduledMessages } from "../src/ui/scheduled-messages.tsx";
import { ProfileStories } from "../src/ui/stories.tsx";
import { TelegramDevices } from "../src/ui/telegram-devices.tsx";

afterEach(cleanup);
const open = (summary: string) => {
  const details = screen.getByText(summary).closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
};
const press = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }));
const unknown = async () => "unknown" as never;

const contact = { id: "43", first: "Anna", last: "", shared: false };
test.each([["gone on reread", false, "Contact removed."], ["still saved", true, "Could not confirm. Check your contacts before retrying."]] as const)(
  "an unconfirmed contact removal, %s", async (_, stays, text) => {
  let removed = false;
  render(<ContactEditor chatId="42" actions={{ load: async () => ({ ...contact, saved: stays || !removed }) as never, save: async () => true,
    remove: async () => { removed = true; return "unknown" as never; } }} />);
  open("Contact");
  await press("Remove contact");
  await press("Confirm removal");
  expect(await screen.findByText(text)).toBeTruthy();
  expect(screen.queryAllByRole("status").map((node) => node.textContent)).toEqual([text]);
});

const device = { id: "2", current: false, application: "Fixture app", applicationVersion: "1", official: true, device: "Phone",
  platform: "iOS", systemVersion: "1", signedInAt: 1700000000, lastActiveAt: 1700000000, address: "", location: "", passwordPending: false };
const current = { ...device, id: "0", current: true, application: "BB", device: "Local" };
test.each([["gone on reread", [current], "Session terminated."], ["still listed", [current, device], "Could not confirm. Check the device list before retrying."]] as const)(
  "an unconfirmed session sign-out, %s", async (_, after, text) => {
  const load = vi.fn().mockResolvedValueOnce([current, device]).mockResolvedValue([...after]);
  render(<TelegramDevices initialOpen load={load} terminate={unknown} />);
  await press(/Terminate/);
  await press(/Confirm/);
  expect(await screen.findByText(text)).toBeTruthy();
});

test.each([["gone on reread", [current], "Other Telegram sessions signed out."], ["still listed", [current, device], "Could not confirm. Check the device list before retrying."]] as const)(
  "an unconfirmed sign-out of other sessions, %s", async (_, after, text) => {
  const load = vi.fn().mockResolvedValueOnce([current, device]).mockResolvedValue([...after]);
  render(<TelegramDevices initialOpen load={load} terminate={vi.fn()} terminateOthers={unknown} />);
  await press("Terminate all other sessions");
  await press(/Confirm/);
  expect(await screen.findByText(text)).toBeTruthy();
  expect(screen.queryByText("Not done: other sessions were not terminated.")).toBeNull();
});

const link = { link: "https://t.me/+fixtureinvite", name: "Old", expires: 0, limit: 0, approval: false, primary: false, joined: 0, pending: 0, revoked: true };
test.each([["gone on the full reread", [], null, "Revoked invitation deleted."],
  ["still listed", [link], null, "Could not confirm. Check the invite links before retrying."],
  ["absent from a partial page", [], { date: 1, link: "https://t.me/+other" }, "Could not confirm. Check the invite links before retrying."]] as const)(
  "an unconfirmed revoked-link deletion, %s", async (_, links, next, text) => {
  let deleted = false;
  render(<ChatInvites chatId="-42" actions={{
    load: async (_id, _cursor, revoked) => (revoked ? deleted ? { links: [...links], next } : { links: [link], next: null } : { links: [], next: null }) as never,
    create: vi.fn(), revoke: vi.fn(), deleteRevoked: async () => { deleted = true; return "unknown" as never; } }} />);
  open("Invite links");
  fireEvent.change(screen.getByLabelText("Invite list"), { target: { value: "revoked" } });
  await press("Delete revoked link");
  await press("Confirm deletion");
  expect(await screen.findByText(text)).toBeTruthy();
});

test("an unconfirmed scheduled cancellation keeps the advice while the reread list drops the row", async () => {
  const load = vi.fn().mockResolvedValueOnce([{ id: "22", text: "Fixture", at: 2100000000, revision: "1".repeat(64) }]).mockResolvedValue([]);
  render(<ScheduledMessages chatId="42" liveRevision={0} draft="" canSend={false} textOptions={false} load={load} send={vi.fn()}
    cancel={unknown} accepted={vi.fn()} />);
  await press("Scheduled messages");
  await press("Cancel scheduled message");
  await press("Confirm cancellation");
  expect(await screen.findByText("No scheduled messages.")).toBeTruthy();
  expect(screen.getByText("Could not confirm. Check the scheduled messages before retrying.")).toBeTruthy();
  expect(screen.queryByText("Scheduled message cancelled.")).toBeNull();
});

test("an unconfirmed quick reply deletion keeps the shortcut", async () => {
  render(<QuickReplySettings load={async () => [{ id: 1, name: "greeting", messageCount: 1 }]} loadMessages={vi.fn()} rename={vi.fn()}
    addText={vi.fn()} remove={unknown} reorder={vi.fn()} editText={vi.fn()} removeMessage={vi.fn()} />);
  await press("Load quick replies");
  await press("Delete /greeting");
  await press("Delete shortcut");
  expect(await screen.findByText("Could not confirm. Check your quick replies before retrying.")).toBeTruthy();
  expect(screen.queryByText("Quick reply deleted.")).toBeNull();
  expect(screen.getByRole("group", { name: "Delete /greeting" })).toBeTruthy();
});

test("an unconfirmed quick reply message deletion keeps the message", async () => {
  render(<QuickReplySettings load={async () => [{ id: 1, name: "greeting", messageCount: 2 }]}
    loadMessages={async () => [{ id: 10, text: "First fixture", deleteRevision: "1".repeat(64) }, { id: 11, text: "Second fixture" }] as never}
    rename={vi.fn()} addText={vi.fn()} remove={vi.fn()} reorder={vi.fn()} editText={vi.fn()} removeMessage={unknown} />);
  await press("Load quick replies");
  await press("Show messages /greeting");
  await press("Delete message 1");
  await press("Delete message");
  expect(await screen.findByText("Could not confirm. Check the quick reply before retrying.")).toBeTruthy();
  expect(screen.getByText("First fixture")).toBeTruthy();
});

test("an unconfirmed community deletion is not reported as deleted", async () => {
  const { container } = render(<CommunityBrowser actions={{ list: async () => [{ id: "7", name: "Fixture community", canDelete: true }],
    chats: async () => [], remove: unknown }} loadChat={vi.fn()} openChat={vi.fn()} />);
  const dialog = container.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
  await press("Communities");
  await press("Fixture community");
  await press("Delete community");
  await press("Confirm delete community");
  expect(await screen.findByText("Could not confirm. Check your communities before retrying.")).toBeTruthy();
});

test("an unconfirmed story deletion keeps the story", async () => {
  render(<ProfileStories id="42" actions={{
    profile: async () => ({ stories: [{ id: 8, date: 1700000000, pinned: true }], before: null }),
    view: async () => ({ kind: "photo", caption: "", url: "/api/v1/plugins/fixture", canDelete: true, profileVisibility: true }),
    viewing: async () => true, feed: async () => ({ groups: [], more: false }), manage: unknown,
  }} />);
  await press("Show profile stories");
  await press(/^Pinned story/);
  await press("Delete story");
  await press("Confirm deletion");
  expect(await screen.findByText("Could not confirm. Check the story before retrying.")).toBeTruthy();
  expect(screen.queryByText("No published profile stories.")).toBeNull();
});

test("an unconfirmed download clear is not reported as removed", async () => {
  render(<DownloadQueue expanded actions={{ load: async () => ({ entries: [], next: "", counts: { active: 0, paused: 0, completed: 1 } }) as never,
    change: async () => true, save: async () => true, clearCompleted: unknown }} />);
  await press("Clear completed downloads");
  expect(await screen.findByText("Could not confirm.")).toBeTruthy();
  expect(screen.queryByText("Completed downloads removed from the list.")).toBeNull();
});

test("a lost media cache cleanup is not reported as not done", async () => {
  const { container } = render(<ChatDetails chatId="42" name="Fixture" avatar={null} load={async () => false} change={vi.fn()} browse={vi.fn()}
    clearCache={vi.fn().mockRejectedValue(new Error("Connection lost"))}><button type="button">Extra</button></ChatDetails>);
  const dialog = container.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
  await press("Chat details");
  open("Chat settings");
  open("Media cache");
  await press("Clear media cache for this chat");
  expect(await screen.findByText("Could not confirm.")).toBeTruthy();
});
