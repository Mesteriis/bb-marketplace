// @vitest-environment jsdom
// Разбор цены своего объявления в Gram (закрепляет действующее правило): до двух знаков после запятой или точки, больше нуля.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ProfileGifts } from "../src/ui/profile-gifts.tsx";

afterEach(cleanup);

async function typePrice(value: string) {
  const reviewListing = vi.fn(async () => null);
  render(<ProfileGifts id="42" actions={{ collections: async () => [], reviewListing, confirmListing: async () => "changed" as const,
    load: async () => ({ canManage: true, total: 1, next: null, gifts: [{ title: "Cake", receivedId: "g", visible: true, pinned: false, resaleListing: { current: null } }] }) }} />);
  fireEvent.click(screen.getByRole("button", { name: "Gifts" }));
  fireEvent.click(await screen.findByRole("button", { name: "Manage gift resale" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Currency" }), { target: { value: "gram" } });
  fireEvent.change(screen.getByRole("textbox", { name: "Resale price" }), { target: { value } });
  return { reviewListing, review: screen.getByRole<HTMLButtonElement>("button", { name: "Review resale price" }) };
}

test.each([["1,5", 150], ["1.5", 150], ["2", 200], ["1,05", 105], [" 2 ", 200]])("reads %s as a Gram price", async (value, hundredths) => {
  const { reviewListing, review } = await typePrice(value);
  fireEvent.click(review);
  expect(reviewListing).toHaveBeenCalledExactlyOnceWith("42", "g", { currency: "gram", amount: hundredths });
});

test.each(["1,500", "1.500", "", "0", "0,00", "-1", "1,2,3", "abc", "1 000", ",5"])("does not accept %j as a Gram price", async (value) => {
  const { reviewListing, review } = await typePrice(value);
  expect(review.disabled).toBe(true);
  fireEvent.click(review);
  expect(reviewListing).not.toHaveBeenCalled();
});
