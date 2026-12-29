// @vitest-environment jsdom
// Оплата подписки с неизвестным исходом: повторное списание только после отдельного согласия.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";
import { InviteResult } from "../src/ui/telegram-page.tsx";

afterEach(cleanup);
const url = "https://t.me/+fixtureinvite";
const invite = { title: "Paid", kind: "Channel" as const, mode: "subscription" as const,
  subscription: { stars: 50, period: 2592000, reusable: false, payable: true } };

test.each([["en", "Confirm Stars subscription", "Could not tell whether the subscription payment went through. Stars may be charged again. Pay again?", "Pay again", "Do not pay"],
  ["ru", "Оформить подписку за звёзды", "Не удалось узнать, прошла ли оплата подписки. Звёзды могут списаться повторно. Оплатить ещё раз?", "Оплатить ещё раз", "Не оплачивать"]] as const)(
  "asks before paying an unconfirmed subscription again (%s)", async (language, confirm, question, again, keep) => {
  const join = vi.fn().mockResolvedValueOnce("confirm_repeat").mockResolvedValueOnce("confirm_repeat").mockResolvedValue("subscribed");
  render(<TelegramLocaleProvider preference={language}><InviteResult url={url} invite={invite} join={join} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: confirm }));
  expect(await screen.findByText(question)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: keep }));
  fireEvent.click(screen.getByRole("button", { name: keep }));
  expect(screen.queryByText(question)).toBeNull();
  expect(join).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: confirm }));
  fireEvent.click(await screen.findByRole("button", { name: again }));
  await vi.waitFor(() => expect(join).toHaveBeenCalledTimes(3));
  expect(join.mock.calls.map((call) => call[2])).toEqual([undefined, undefined, true]);
});
