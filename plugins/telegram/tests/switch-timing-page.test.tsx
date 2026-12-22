// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { TelegramPage } from "../src/ui/telegram-page.tsx";

afterEach(cleanup);

test("reports the clicked chat and its commit to the switch timer", () => {
  const switchTimer = { start: vi.fn(), committed: vi.fn(), flush: vi.fn() };
  const page = render(<TelegramPage switchTimer={switchTimer} />);
  switchTimer.committed.mockClear();
  fireEvent.click(screen.getByRole("button", { name: /Mia Chen/ }));
  expect(screen.getByRole("heading", { name: "Mia Chen" })).toBeTruthy();
  expect(switchTimer.start).toHaveBeenCalledOnce();
  const [id] = switchTimer.start.mock.calls[0]!;
  expect(switchTimer.committed).toHaveBeenCalledWith(id);
  expect(switchTimer.start.mock.invocationCallOrder[0]).toBeLessThan(switchTimer.committed.mock.invocationCallOrder[0]!);
  page.unmount();
  expect(switchTimer.flush).toHaveBeenCalled();
});
