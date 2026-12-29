// @vitest-environment jsdom
// «unknown» и обрыв после изменения доступа или приватности не читаются ни как успех, ни как «не применено».
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BusinessBotSettings } from "../src/ui/business-bot.tsx";
import { ChatBusinessBot } from "../src/ui/chat-business-bot.tsx";
import { CommunityBrowser } from "../src/ui/community-browser.tsx";
import { ContactProfile } from "../src/ui/contact-profile.tsx";
import { IncomingCallSettings } from "../src/ui/incoming-call-settings.tsx";
import { PersonalChannel } from "../src/ui/personal-channel.tsx";
import { PrivacyExceptions } from "../src/ui/privacy-exceptions.tsx";
import { TelegramPrivacy } from "../src/ui/telegram-privacy.tsx";

afterEach(cleanup);
const unknown = async () => "unknown" as never;
const lost = async () => { throw new Error("Connection lost"); };
const press = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const open = (summary: string) => {
  const details = screen.getByText(summary, { selector: "summary" }).closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
};
const advice = "Could not confirm. Check the setting before retrying.";

test.each([["unknown", unknown], ["lost", lost]] as const)("a privacy setting answered %s", async (_, save) => {
  render(<TelegramPrivacy actions={{ load: async () => ({ version: "fixture", audience: "everyone", exceptions: 0 }), save,
    loadReadDate: async () => true, saveReadDate: async () => "saved" }} />);
  open("Privacy");
  fireEvent.change(await screen.findByLabelText("Default audience"), { target: { value: "nobody" } });
  await press("Save privacy");
  expect(await screen.findByText(advice)).toBeTruthy();
});

test("a lost sensitive content change", async () => {
  render(<TelegramPrivacy actions={{ load: async () => ({ version: "fixture", audience: "everyone", exceptions: 0 }),
    save: async () => "saved", loadReadDate: async () => true, saveReadDate: async () => "saved",
    sensitiveContent: { load: async () => ({ show: false, editable: true }), save: lost } }} />);
  open("Privacy");
  const toggle = await screen.findByRole<HTMLInputElement>("switch", { name: "Show 18+ Content" });
  await waitFor(() => expect(toggle.disabled).toBe(false));
  fireEvent.click(toggle);
  expect(await screen.findByText(advice)).toBeTruthy();
});

test.each([["unknown", unknown], ["lost", lost]] as const)("a Premium invitation exception answered %s", async (_, change) => {
  render(<PrivacyExceptions setting="invites" updated={vi.fn()} actions={{
    load: async () => ({ version: "a".repeat(64), editable: true, entries: [], next: null, premiumInvites: { allowed: false, editable: true } }),
    search: vi.fn(), change: vi.fn(), changePremiumInvites: change }} />);
  fireEvent.click(screen.getByText("Privacy exceptions"));
  await press("Allow invitations from Premium users");
  await press("Confirm privacy exception");
  expect(await screen.findByText(advice)).toBeTruthy();
  expect(screen.queryByText("Telegram could not apply this privacy exception.")).toBeNull();
});

test.each([["unknown", unknown], ["lost", lost]] as const)("a personal channel change answered %s", async (_, save) => {
  render(<PersonalChannel actions={{ save, load: async () => ({ selected: "-42", current: { id: "-42", title: "Old" },
    choices: [{ id: "-42", title: "Old" }, { id: "-43", title: "New" }] }) as never }} />);
  open("Personal channel");
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "-43" } });
  await press("Review personal channel");
  await press("Confirm personal channel change");
  expect(await screen.findByText(advice)).toBeTruthy();
  expect(screen.queryByText("Telegram could not change your personal channel.")).toBeNull();
});

test("a lost incoming call change", async () => {
  render(<IncomingCallSettings actions={{ load: async () => false, save: lost }} />);
  const toggle = await screen.findByRole("switch", { name: "Accept incoming calls in BB" });
  fireEvent.click(toggle);
  expect((await screen.findByRole("alert")).textContent).toContain("Telegram could not confirm the change.");
});

test("an unconfirmed chat bot removal", async () => {
  render(<ChatBusinessBot id="42" actions={{ change: unknown,
    read: async () => ({ botId: "54", identity: null, paused: false, canReply: true, revision: "a".repeat(64) }) }} />);
  await press("Business bot access");
  await press("Remove bot access");
  await press("Confirm remove bot");
  expect(await screen.findByText("Could not confirm the bot access update. Reload to check the current state.")).toBeTruthy();
});

test("an unconfirmed Business bot save", async () => {
  render(<BusinessBotSettings read={async () => ({ connection: null, identity: null, revision: "a".repeat(64) })}
    find={async () => ({ id: "54", name: "Fixture bot", username: "fixture_bot" })} save={unknown} approve={vi.fn()}
    findRecipients={async () => []} knownChats={[]} />);
  await press("Load Business bot");
  fireEvent.change(await screen.findByLabelText("Bot username"), { target: { value: "@fixture_bot" } });
  await press("Find bot");
  fireEvent.click(await screen.findByRole("checkbox", { name: "Reply to messages" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "New private chats" }));
  await press("Review bot access");
  await press("Save bot access");
  expect(await screen.findByText("Could not confirm the bot access update. Reload to check the current state.")).toBeTruthy();
});

test.each([["unknown", unknown], ["lost", lost]] as const)("an emoji status revocation answered %s", async (_, revoke) => {
  render(<ContactProfile id="54" load={async () => ({ botCanManageEmojiStatus: true, usernames: ["fixture_bot"], bio: null, birthdate: null })}
    revokeEmojiAccess={revoke} />);
  await press("Contact profile");
  await press("Revoke emoji status access");
  expect(await screen.findByText("Could not confirm. Check the bot access before retrying.")).toBeTruthy();
  expect(screen.queryByText("Emoji status access revoked.")).toBeNull();
  expect(screen.getByRole("button", { name: "Revoke emoji status access" })).toBeTruthy();
});

test.each([["unknown", unknown], ["lost", lost]] as const)("a community folder change answered %s", async (_, change) => {
  const { container } = render(<CommunityBrowser actions={{ list: async () => [{ id: "7", name: "Fixture community" }], chats: async () => [],
    folders: { change, read: async () => ({ canAdd: true, folders: [{ id: 2, title: "Fixture folder", included: false }] }) } }}
    loadChat={vi.fn()} openChat={vi.fn()} />);
  const dialog = container.querySelector("dialog")!;
  dialog.showModal = () => { dialog.open = true; };
  await press("Communities");
  await press("Fixture community");
  await press("Community folders");
  fireEvent.click(await screen.findByRole("checkbox"));
  expect(await screen.findByText("Could not confirm. Check the folder before retrying.")).toBeTruthy();
});

test.each([["unknown", unknown], ["lost", lost]] as const)("a read time privacy change answered %s", async (_, saveReadDate) => {
  render(<TelegramPrivacy actions={{ load: async () => ({ version: "fixture", audience: "everyone", exceptions: 0 }), save: async () => "saved",
    loadReadDate: async () => true, saveReadDate }} />);
  open("Privacy");
  fireEvent.click(await screen.findByRole("checkbox", { name: /Share read time/ }));
  await press("Save read time privacy");
  expect(await screen.findByText(advice)).toBeTruthy();
});
