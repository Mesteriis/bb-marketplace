// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TelegramPage } from "../src/ui/telegram-page.tsx";

const allowed = { text: true, photo: true, document: true };
const denied = { text: false, photo: false, document: false };
const cannotSend = "Your account cannot send messages in this chat.";

// jsdom has no layout: the composer parts report the heights a browser gives them.
// Extra height of a draft that runs over several lines: it makes the field and the card around it taller.
let draftLines = 0;
const heights = (element: Element) => element.classList.contains("mtg-compose-field") ? 38 + draftLines
  : element.classList.contains("mtg-composer-card") ? 62 + draftLines
  : element.classList.contains("mtg-composer-media") ? 12 : element.hasAttribute("data-posting") ? 17
  // the archive picker has no height of its own, only the 6px margin the stylesheet gives it
  : element.classList.contains("mtg-archive-attachment") ? 6 : 0;

beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return heights(this); } });
});
afterEach(() => {
  delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight;
  localStorage.clear();
  draftLines = 0;
  vi.useRealTimers();
});

// A frame and the task after it: what the page does once the chat has been painted.
const painted = () => act(() => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve))));

function page() {
  const pending: Array<(permissions: typeof allowed) => void> = [];
  const postingPermissions = vi.fn((_id: string) => new Promise<typeof allowed>((resolve) => { pending.push(resolve); }));
  const sendText = vi.fn(async (_id: string, _text: string) => ({ state: "failed" as const }));
  const chat = (id: string, name: string, subtitle: "Group" | "Direct message" | "Channel") => ({ id, name, initials: "F", color: "#246dbd", subtitle, messages: [] });
  const live = {
    chats: [chat("-100", "Fixture group", "Group"), chat("-200", "Other group", "Group"), chat("42", "Fixture friend", "Direct message"),
      chat("-300", "Fixture channel", "Channel")],
    folders: [], list: "main" as const, selectList: () => {}, refresh: () => {}, loading: false, error: "", liveRevision: 0,
    findChats: async () => [], loadHistory: async () => ({ before: null, messages: [] }), sendText, postingPermissions,
  };
  const view = render(<TelegramPage connectionScope="account-1" live={live} />);
  const open = async (name: RegExp) => {
    await act(async () => { fireEvent.click(within(screen.getByRole("list", { name: "Telegram chats" })).getByRole("button", { name })); });
  };
  const answer = async (permissions: typeof allowed) => {
    await act(async () => { pending.splice(0).forEach((resolve) => resolve(permissions)); });
    await painted();
  };
  const visit = async (name: RegExp, permissions: typeof allowed) => { await open(name); await answer(permissions); };
  return { view, live, open, answer, visit, sendText, postingPermissions };
}

const field = () => screen.queryByRole<HTMLTextAreaElement>("textbox", { name: "Write a message" });
const room = () => document.querySelector<HTMLElement>(".mtg-composer-room");
const send = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Send message" });

test("a first visit holds the composer's place instead of saying the chat is read-only", async () => {
  const stand = page();
  await stand.open(/Fixture group/);

  expect(screen.queryByText(cannotSend)).toBeNull();
  expect(document.querySelector("[data-posting]")).toBeNull();
  expect(room()).not.toBeNull();
  expect(field()).toBeNull();

  await stand.answer(allowed);

  expect(room()).toBeNull();
  expect(field()).not.toBeNull();
});

test("another group's first visit holds the height of the composer last seen", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Other group/);

  expect(room()?.style.blockSize).toBe("62px");
});

test("a return to a group shows the field at once, with the same place around it", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);

  expect(field()).not.toBeNull();
  expect(send()?.disabled).toBe(true);
  // the fixture renders a field and no bars around it, so there is nothing more to reserve
  expect(room()?.style.blockSize ?? "0px").toBe("0px");
});

test("a remembered field sends nothing until current rights arrive, then shows the refusal", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);

  fireEvent.change(field()!, { target: { value: "Draft while waiting" } });
  fireEvent.keyDown(field()!, { key: "Enter" });
  fireEvent.click(send()!);
  fireEvent.submit(field()!.closest("form")!);
  await act(async () => {});

  expect(field()?.value).toBe("Draft while waiting");
  expect(stand.sendText).not.toHaveBeenCalled();

  await stand.answer(denied);

  expect(screen.getByText(cannotSend)).toBeTruthy();
  expect(field()).toBeNull();
  expect(stand.sendText).not.toHaveBeenCalled();
});

test("the field keeps its text and focus when current rights arrive, and then sends", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);
  const before = field()!;
  before.focus();
  fireEvent.change(before, { target: { value: "Fixture message" } });

  await stand.answer(allowed);

  expect(field()).toBe(before);
  expect(document.activeElement).toBe(before);
  await act(async () => { fireEvent.click(send()!); });
  expect(stand.sendText.mock.calls.map(([id, text]) => [id, text])).toEqual([["-100", "Fixture message"]]);
});

test("a group that was read-only takes a message once the rights have arrived", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, denied);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);

  expect(screen.queryByText(cannotSend)).toBeNull();
  expect(field()).toBeNull();
  expect(room()?.style.blockSize).toBe("17px");

  await stand.answer(allowed);
  fireEvent.change(field()!, { target: { value: "Now allowed" } });
  await act(async () => { fireEvent.click(send()!); });

  expect(stand.sendText.mock.calls.map(([id, text]) => [id, text])).toEqual([["-100", "Now allowed"]]);
});

test("rights from before another chat was open are not taken for current ones", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  // the friend's answer never arrives
  await stand.open(/Fixture friend/);
  await stand.open(/Fixture group/);

  fireEvent.change(field()!, { target: { value: "Too early" } });
  fireEvent.keyDown(field()!, { key: "Enter" });
  await act(async () => {});

  expect(send()?.disabled).toBe(true);
  expect(stand.sendText).not.toHaveBeenCalled();
});

test("another account or a reconnection starts with nothing remembered", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);

  stand.view.rerender(<TelegramPage connectionScope="account-2" live={stand.live} />);
  await stand.open(/Fixture group/);

  expect(field()).toBeNull();
  expect(screen.queryByText(cannotSend)).toBeNull();
});

test("remembered chat rights open no topic composer before current rights arrive", async () => {
  const stand = page();
  const sendTopicText = vi.fn(async () => ({ state: "failed" as const }));
  stand.view.rerender(<TelegramPage connectionScope="account-1" live={{ ...stand.live, sendTopicText,
    loadForumTopics: async () => [{ id: 17, name: "Fixture topic", closed: false }],
    loadTopicHistory: async () => ({ before: null, messages: [{ id: "20", text: "Topic message", author: "Fixture", time: "" }] }) }} />);
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);
  await act(async () => { fireEvent.click(await screen.findByRole("button", { name: "Topics" })); });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Fixture topic" })); });
  await screen.findByText("Topic message");

  const topicField = () => screen.queryByRole("textbox", { name: "Write a topic message" });
  expect(topicField()).toBeNull();
  // the chat's own field, remembered, is not offered inside a topic either
  expect(field()).toBeNull();

  await stand.answer(allowed);

  expect(topicField()).not.toBeNull();
  expect(sendTopicText).not.toHaveBeenCalled();
});

// The composer's parts are flex items with a gap between them: the place held for them has one item
// where they are several.
test("the place held for a composer with bars counts the gaps between them", async () => {
  const stand = page();
  const mediaComposer = () => ({ choices: async () => [], sendChoice: async () => "sent" as const,
    sendAlbum: async () => "sent" as const, sendVoice: async () => "sent" as const });
  stand.view.rerender(<TelegramPage connectionScope="account-1" live={{ ...stand.live, mediaComposer,
    scheduledMessages: async () => [], cancelScheduledMessage: async () => true,
    sendDocument: async () => ({ state: "failed" as const }) }} />);
  // as in the stylesheet: the wrapper of the region is `display: contents`, the column is above it
  const wrapper = () => document.querySelector<HTMLElement>(".mtg-compose-region")!.parentElement!;
  await stand.open(/Fixture friend/);
  wrapper().style.display = "contents";
  wrapper().parentElement!.style.rowGap = "6px";
  await stand.answer(allowed);
  expect(document.querySelectorAll(".mtg-compose-region > .mtg-composer-media")).toHaveLength(2);

  expect(document.querySelector(".mtg-compose-region > .mtg-archive-attachment")).not.toBeNull();
  // a group not visited yet takes what a personal chat showed: 6 + 12 + 12 + 62 and four gaps of 6
  await stand.open(/Fixture group/);
  expect(room()?.style.blockSize).toBe("110px");

  await stand.answer(allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture group/);
  // beside the field, which keeps its own gap, the three other parts and theirs
  expect(room()?.style.blockSize).toBe("42px");
});

const held = () => document.querySelector<HTMLElement>(".mtg-compose-region > [data-posting]");

// Most channels cannot be written to: a first visit holds the refusal line, not a composer.
test("a channel's first visit holds the height of the refusal line", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture channel/);

  expect(screen.queryByText(cannotSend)).toBeNull();
  expect(room()).toBeNull();
  expect(held()?.classList.contains("mtg-send-status")).toBe(true);

  await stand.answer(denied);
  expect(screen.getByText(cannotSend).classList.contains("mtg-send-status")).toBe(true);
});

test("a return to a read-only channel holds the refusal line again", async () => {
  const stand = page();
  await stand.visit(/Fixture channel/, denied);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture channel/);

  expect(screen.queryByText(cannotSend)).toBeNull();
  expect(room()?.style.blockSize).toBe("17px");
});

test("a channel that can be written to gets its field with the answer, and at once on return", async () => {
  const stand = page();
  await stand.open(/Fixture channel/);
  expect(field()).toBeNull();
  await stand.answer(allowed);
  expect(field()).not.toBeNull();

  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  await stand.open(/Fixture channel/);
  expect(field()).not.toBeNull();
  expect(send()?.disabled).toBe(true);
});

test("a multi-line draft does not set the height held in another chat", async () => {
  const stand = page();
  await stand.open(/Fixture friend/);
  draftLines = 80;
  field()!.style.minHeight = "38px";
  await stand.answer(allowed);
  await stand.open(/Fixture group/);

  expect(room()?.style.blockSize).toBe("62px");
});

test("a hidden composer is not measured", async () => {
  const stand = page();
  await stand.open(/Fixture friend/);
  // as while messages are being selected
  document.querySelector<HTMLElement>(".mtg-compose-region")!.hidden = true;
  await stand.answer(allowed);
  await stand.open(/Fixture group/);

  expect(room()?.style.blockSize).toBe("");
});

const checking = () => screen.getByText("Checking posting permission…");
const after = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });

test("a slow answer says after two seconds why the composer is not there yet", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stand = page();
  await stand.open(/Fixture group/);

  await after(1999);
  expect(checking().classList.contains("mtg-visually-hidden")).toBe(true);
  await after(1);
  expect(checking().classList.contains("mtg-send-status")).toBe(true);
  expect(checking().classList.contains("mtg-visually-hidden")).toBe(false);
});

test("a slow answer says by the send button why nothing can be sent", async () => {
  const stand = page();
  await stand.visit(/Fixture group/, allowed);
  await stand.open(/Fixture friend/);
  await stand.answer(allowed);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await stand.open(/Fixture group/);

  expect(checking().classList.contains("mtg-visually-hidden")).toBe(true);
  await after(2000);
  // laid over the composer, so that its height stays
  expect(checking().classList.contains("mtg-composer-checking")).toBe(true);
  expect(checking().closest(".mtg-composer-card")).not.toBeNull();
});

test("a slow channel says it in the line held for the refusal", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const stand = page();
  await stand.open(/Fixture channel/);

  await after(2000);
  expect(checking().classList.contains("mtg-visually-hidden")).toBe(false);
  expect(checking().closest("[data-posting]")?.textContent).toBe("Checking posting permission…");
});
