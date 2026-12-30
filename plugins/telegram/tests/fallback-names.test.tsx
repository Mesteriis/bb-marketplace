// @vitest-environment jsdom
// Запасное имя переводится только по признаку unnamed: настоящее имя с той же строкой остаётся как есть.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { ChatJoinRequests } from "../src/ui/chat-join-requests.tsx";
import { ChatMembers } from "../src/ui/chat-members.tsx";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { MessageReactions } from "../src/ui/message-reactions.tsx";
import { PrivacyExceptions } from "../src/ui/privacy-exceptions.tsx";
import { StoryActivity } from "../src/ui/stories.tsx";

afterEach(cleanup);

const variants = [
  ["ru", true, "Пользователь Telegram"],
  ["ru", false, "Telegram user"],
  ["en", true, "Telegram user"],
] as const;
const person = (flagged: boolean) => ({ name: "Telegram user", ...(flagged && { unnamed: true as const }) });

const show = (locale: "ru" | "en", ui: ReactElement) => render(<TelegramLocaleProvider preference={locale}>{ui}</TelegramLocaleProvider>);
const open = (container: HTMLElement) => {
  const details = container.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
};
const names = (container: HTMLElement) => Array.from(container.querySelectorAll("li bdi"), (node) => node.textContent);

test.each(variants)("chat members, %s, unnamed %s", async (locale, flagged, expected) => {
  const { container } = show(locale, <ChatMembers chatId="-42" load={async () => ({ next: null,
    members: [{ id: "9", role: "member" as const, ...person(flagged) }] })} />);
  open(container);
  await screen.findByRole("list");
  expect(names(container)).toEqual([expected]);
});

test.each(variants)("join requests, %s, unnamed %s", async (locale, flagged, expected) => {
  const { container } = show(locale, <ChatJoinRequests chatId="-42" actions={{ review: async () => true,
    load: async () => ({ next: null, requests: [{ userId: "4", date: 1, bio: "", ...person(flagged) }] }) }} />);
  open(container);
  await screen.findByRole("list");
  expect(names(container)).toEqual([expected]);
});

test.each(variants)("privacy exception list and its removal question, %s, unnamed %s", async (locale, flagged, expected) => {
  const page = { version: "v", editable: true, next: null,
    entries: [{ target: { kind: "person" as const, id: "1" }, decision: "allow" as const, ...person(flagged) }] };
  const { container } = show(locale, <PrivacyExceptions setting="phone" updated={() => {}} actions={{ load: async () => page } as never} />);
  open(container);
  await screen.findByRole("list");
  expect(names(container)).toEqual([expected]);
  const remove = container.querySelector("li button")!;
  expect(remove.getAttribute("aria-label")).toBe(locale === "ru" ? `Убрать исключение: ${expected}` : `Remove exception for ${expected}`);
  fireEvent.click(remove);
  expect(container.querySelector("[role=group] bdi")!.textContent).toBe(expected);
});

test.each(variants)("privacy exception search, %s, unnamed %s", async (locale, flagged, expected) => {
  const page = { version: "v", editable: true, next: null, entries: [] };
  const { container } = show(locale, <PrivacyExceptions setting="phone" updated={() => {}} actions={{ load: async () => page,
    search: async () => [{ target: { kind: "person" as const, id: "1" }, ...person(flagged) }] } as never} />);
  open(container);
  fireEvent.change(await screen.findByRole("searchbox"), { target: { value: "Te" } });
  await screen.findByRole("list");
  expect(names(container)).toEqual([expected]);
});

test.each(variants)("story activity, %s, unnamed %s", async (locale, flagged, expected) => {
  const { container } = show(locale, <StoryActivity personal={false} pause={() => {}} load={async () => ({ next: null,
    rows: [{ key: "a", date: 1700000000, kind: "view" as const, ...person(flagged) }] })} />);
  fireEvent.click(screen.getByRole("button", { name: locale === "ru" ? "Показать реакции и просмотры" : "Show story activity" }));
  await screen.findByRole("list");
  expect(names(container)).toEqual([expected]);
});

test.each([
  ["ru", true, "Telegram reactor", "Пользователь Telegram"],
  ["ru", false, "Telegram reactor", "Telegram reactor"],
  ["en", true, "Telegram reactor", "Telegram reactor"],
  ["ru", false, "Anonymous", "Anonymous"],
] as const)("Stars leaderboard, %s, unnamed %s, %s", async (locale, flagged, name, expected) => {
  const { container } = show(locale, <MessageReactions chatId="-42" messageId="25"
    reactions={{ tags: false, items: [{ type: { kind: "paid" }, count: 10, chosen: false }] }}
    actions={{ listReactions: async () => [], setReaction: async () => true, loadPaidPeople: async () => [
      { name, stars: 1, top: true, own: false, anonymous: false, ...(flagged && { unnamed: true as const }) }] }} />);
  fireEvent.click(screen.getByRole("button", { name: locale === "ru" ? "Показать лучшие платные реакции" : "Show top Stars reactions" }));
  await screen.findByRole("list");
  expect(names(container)).toEqual([expected]);
});

test("Stars leaderboard names a hidden reactor in Russian", async () => {
  const { container } = show("ru", <MessageReactions chatId="-42" messageId="25"
    reactions={{ tags: false, items: [{ type: { kind: "paid" }, count: 10, chosen: false }] }}
    actions={{ listReactions: async () => [], setReaction: async () => true,
      loadPaidPeople: async () => [{ name: "Anonymous", stars: 1, top: true, own: false, anonymous: true }] }} />);
  fireEvent.click(screen.getByRole("button", { name: "Показать лучшие платные реакции" }));
  await screen.findByRole("list");
  expect(names(container)).toEqual(["Аноним"]);
});
