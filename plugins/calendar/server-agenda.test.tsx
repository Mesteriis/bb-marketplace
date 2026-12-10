// @vitest-environment jsdom
import React from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { aggregateAgenda } from "./src/core/agenda";
import { CalendarPage } from "./src/app/calendar-page";
const fixtures = vi.hoisted(() => {
  const g = {
    source: "google",
    accountId: "g",
    calendarId: "g",
    name: "Google",
    canRead: true,
    canWrite: true,
  };
  const m = {
    source: "eventkit",
    accountId: "m",
    calendarId: "m",
    name: "Mac",
    canRead: true,
    canWrite: true,
  };
  const a = {
    provider: "google", canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "g",
    calendarId: "g",
    id: "g1",
    iCalUID: "uid",
    originalStart: "2026-12-09T10:00:00Z",
    start: "2026-12-09T10:00:00Z",
    end: "2026-12-09T11:00:00Z",
    title: "План",
    allDay: false,
  };
  const b = {
    ...a,
    provider: "eventkit",
    accountId: "m",
    calendarId: "m",
    id: "m1",
  };
  const update = vi.fn(async (_c: unknown, e: unknown) => e);
  const listLinks = vi.fn(async (..._args: unknown[]) => []);
  return { g, m, a, b, update, listLinks };
});
vi.mock("./src/adapters/bb/google-calendar.ts", () => ({
  createGoogleCalendarProvider: () => ({
    kind: "google",
    listCalendars: async () => [fixtures.g],
    listEvents: async () => [fixtures.a],
    updateEvent: fixtures.update,
  }),
}));
vi.mock("./src/adapters/bb/eventkit-host-bridge.ts", () => ({
  createEventKitHostBridge: () => ({
    status: async () => ({ authorization: 3 }),
    dispose: () => {},
  }),
}));
vi.mock("./src/adapters/bb/eventkit-calendar.ts", () => ({
  createEventKitCalendarProvider: () => ({
    kind: "eventkit",
    listCalendars: async () => [fixtures.m],
    listEvents: async () => [fixtures.b],
    requestAccess: async () => true,
    updateEvent: fixtures.update,
  }),
}));
vi.mock("./src/meetings-integration.ts", () => ({
  createMeetingsIntegration: () => ({ listLinksForEvent: fixtures.listLinks }),
}));
import plugin from "./server";
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it.skipIf(process.platform !== "darwin")(
  "RPC двух источников даёт одну карточку и отправляет изменение одному",
  async () => {
    let handlers: Record<
      string,
      (input: unknown, ctx: unknown) => Promise<any>
    > = {};
    const ctx = { experimental_caller: { kind: "client" } };
    const settings = {
      get: async () => ({
        googleAccountId: "g",
        googleAuthSource: "mail",
        meetingCalendar: "",
        firstRun: false,
        macEnabled: true,
      }),
      onChange: vi.fn(),
      experimental_set: vi.fn(),
    };
    const bb = {
      settings: { define: () => settings },
      storage: { database: () => ({}) },
      rpc: {
        register: (_c: unknown, h: typeof handlers) => {
          handlers = h;
        },
      },
      background: { service: vi.fn() },
      onDispose: vi.fn(),
    };
    await plugin(bb as never);
    const calendars = (await handlers.calendars(null, ctx)).calendars;
    expect(calendars).toHaveLength(2);
    const pages = await Promise.all(
      calendars.map((calendar: unknown) =>
        handlers.events(
          {
            calendar,
            from: "2026-12-09T00:00:00Z",
            to: "2026-12-10T00:00:00Z",
          },
          ctx,
        ),
      ),
    );
    expect(fixtures.listLinks).toHaveBeenCalledWith(JSON.stringify(["eventkit","m","m"]),"m1","2026-12-09T10:00:00Z");
    const result = aggregateAgenda(
      pages.flatMap((p) => p.events),
      calendars,
      [{ left: fixtures.g as never, right: fixtures.m as never }],
      {},
      [],
      [],
      calendars,
    );
    expect(result.cards).toHaveLength(1);
    const card = result.cards[0];
    render(
      <CalendarPage
        calendars={calendars}
        events={[
          {
            ...card.displayEvent,
            alternatives: card.events,
            writeTarget: card.writeEvent,
          },
        ]}
        initialDate={new Date(2026, 11, 9)}
        onUpdate={async (calendar, event, changes) => {
          await handlers.update({ calendar, event, changes }, ctx);
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /План/ }));
    fireEvent.click(screen.getByRole("button", { name: "Изменить" }));
    fireEvent.change(screen.getByLabelText("Название"), {
      target: { value: "Новый план" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
    await vi.waitFor(() => expect(fixtures.update).toHaveBeenCalledTimes(1));
    expect(fixtures.update.mock.calls[0][1]).toMatchObject({ id: "g1" });
  },
);
