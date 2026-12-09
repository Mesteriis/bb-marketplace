import { expect, it, vi } from "vitest";
import type { CalendarRef } from "../core/calendar-provider";
import { loadAgenda } from "./load-agenda";
it("сохраняет пустой успешный источник и данные другого при ошибке третьего", async () => {
  const calendar = (id: string) => ({
    source: "google" as const,
    accountId: "a",
    calendarId: id,
    name: id,
    canRead: true,
    canWrite: true,
  });
  const calendars = ["one", "two", "three"].map(calendar);
  const fetch = vi.fn(async (c: CalendarRef) => {
    if (c.calendarId === "three") throw Error("offline");
    return c.calendarId === "one" ? [{ id: "e" }] : [];
  });
  const result = await loadAgenda(calendars, [], { from: "a", to: "b" }, fetch);
  expect(result.events).toEqual([{ id: "e" }]);
  expect(result.complete.map((c) => c.calendarId)).toEqual(["one", "two"]);
  expect(result.failures).toEqual(["three"]);
  expect(fetch).toHaveBeenCalledTimes(3);
});
