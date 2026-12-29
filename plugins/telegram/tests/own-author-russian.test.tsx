// @vitest-environment jsdom
// Автор своего сообщения называется «Вы»; признак — исходящее, а не текст имени: собеседник по имени «You» остаётся «You».
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test } from "vitest";
import { MessageAuthor } from "../src/ui/avatar.tsx";
import { ChatPreview } from "../src/ui/chat-preview.tsx";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";

afterEach(cleanup);
const russian = (node: ReactElement) => render(<TelegramLocaleProvider preference="ru">{node}</TelegramLocaleProvider>);
const own = { id: "1", text: "a", author: "You", time: "", outgoing: true };
const namesake = { id: "2", text: "b", author: "You", time: "" };

test("names the author of an own message in the history", () => {
  russian(<MessageAuthor message={own} search={() => {}} />);
  expect(screen.getByRole("button", { name: "Искать сообщения автора: Вы" }).textContent).toContain("Вы");
});

test("keeps the name of somebody called You", () => {
  russian(<MessageAuthor message={namesake} />);
  expect(screen.getByText("You", { selector: "bdi" })).toBeTruthy();
  expect(screen.queryByText("Вы")).toBeNull();
});

test("tells them apart in the chat preview", async () => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  russian(<ChatPreview chat={{ id: "-42", name: "Fixture" } as never} close={() => {}} open={() => {}} load={async () => ({ messages: [own, namesake] }) as never} />);
  await screen.findByText("Вы", { selector: "bdi" });
  expect(screen.getByText("You", { selector: "bdi" })).toBeTruthy();
});
