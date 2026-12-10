// @vitest-environment jsdom
import React from "react";
import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CalendarViews } from "./calendar-views";

it("обновляет минуту и переносит отметку через полночь выбранного пояса", () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T20:59:55Z"));
  const week = Array.from({length: 7}, (_, i) => new Date(2026, 11, 7 + i, 12));
  const props = {view: "week" as const, date: week[3], days: week, events: [], calendars: [], editing: false, calendarColor: () => "#ccc", onOpen: () => {}, onDate: () => {}};
  const page = render(<CalendarViews {...props} timeZone="Europe/Moscow" />);
  try {
    expect(page.getByLabelText("Текущее время 23:59")).toBeTruthy();
    act(() => vi.advanceTimersByTime(5000));
    const label = page.getByLabelText("Текущее время 00:00");
    expect(label.closest<HTMLElement>(".calendar-week-cell")?.style.gridColumn).toBe("6");
    page.rerender(<CalendarViews {...props} timeZone="Europe/Madrid" />);
    expect(page.getByLabelText("Текущее время 22:00").closest<HTMLElement>(".calendar-week-cell")?.style.gridColumn).toBe("5");
  } finally { page.unmount(); vi.useRealTimers(); }
});
