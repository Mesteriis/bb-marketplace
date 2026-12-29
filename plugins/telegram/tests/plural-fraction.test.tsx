// @vitest-environment jsdom
// Нецелое число в русском требует той же формы, что 2–4, какой бы ни была его целая часть.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { StarTransactions } from "../src/ui/star-subscriptions.tsx";
import { makeTelegramPlural, TelegramLocaleProvider } from "../src/ui/i18n/index.tsx";

afterEach(cleanup);
const say = (language: "en" | "ru", count: number) => makeTelegramPlural(language)(count, "{0} Stars", "{0} Stars", [count]);

test.each([
  [1, "1 звезда"], [2, "2 звезды"], [5, "5 звёзд"], [21, "21 звезда"], [11, "11 звёзд"], [0, "0 звёзд"],
  [0.5, "0.5 звезды"], [1.5, "1.5 звезды"], [5.5, "5.5 звезды"], [1.000000005, "1.000000005 звезды"],
  [21.0000000001, "21.0000000001 звезды"], [-0.000000005, "-5e-9 звезды"],
])("agrees the Russian noun with %s", (count, expected) => {
  expect(say("ru", count)).toBe(expected);
});

test.each([[1, "star"], [1.5, "stars"], [1.000000005, "stars"], [2, "stars"]])("keeps English plural for %s", (count, noun) => {
  expect(makeTelegramPlural("en")(count, "star", "stars")).toBe(noun);
});

test("agrees the amount of a single transaction", async () => {
  render(<TelegramLocaleProvider preference="ru"><StarTransactions load={async () => ({ next: "", transactions: [
    { id: "a", date: 1700000000, refund: false, label: "Fixture", amount: { stars: 1, nanostars: 500000000 } },
    { id: "b", date: 1700000001, refund: false, label: "Fixture", amount: { stars: 1, nanostars: 0 } },
  ] }) as never} /></TelegramLocaleProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Показать операции со звёздами" }));
  const list = await screen.findByRole("list", { name: "Операции со звёздами" });
  expect(Array.from(list.querySelectorAll("li > div"), (row) => row.textContent?.split(" · ")[0])).toEqual(["1,5 звезды", "1 звезда"]);
});
