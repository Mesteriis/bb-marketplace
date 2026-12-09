// @vitest-environment jsdom
import React from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { UncertainLinks } from "./uncertain-links";
afterEach(cleanup);
it("предлагает вручную выбрать существующее событие", () => {
  const resolve = vi.fn();
  const event = {
    provider: "google" as const,
    accountId: "a",
    calendarId: "c",
    id: "e",
    title: "План",
    start: "2026-01-01",
    end: "2026-01-02",
    allDay: true,
  };
  render(
    <UncertainLinks
      links={[
        {
          meetingId: "m",
          calendarEventKey: "meeting:m",
          calendarId: "cal",
          eventId: null,
          state: "uncertain",
          updatedAt: 1,
        },
      ]}
      events={[event]}
      onResolve={resolve}
    />,
  );
  fireEvent.change(screen.getByLabelText("Событие для m"), {
    target: { value: JSON.stringify(["google", "a", "c", "e", null]) },
  });
  fireEvent.click(screen.getByRole("button", { name: "Связать встречу m" }));
  expect(resolve).toHaveBeenCalledWith(
    expect.objectContaining({ meetingId: "m" }),
    event,
  );
});
