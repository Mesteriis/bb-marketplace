import React from "react";
import { createRoot } from "react-dom/client";
import { CalendarPage } from "../src/app/calendar-page";
import { UncertainLinks } from "../src/app/uncertain-links";
import "../src/app/calendar.css";
import "./style.css";
const calendar = {
  source: "google" as const,
  accountId: "example",
  calendarId: "work",
  name: "Работа",
  canRead: true,
  canWrite: true,
};
const mac = {
  source: "eventkit" as const,
  accountId: "mac",
  calendarId: "personal",
  name: "Личный",
  canRead: true,
  canWrite: true,
};
const event = {
  provider: "google" as const,
  accountId: "example",
  calendarId: "work",
  id: "1",
  recurringEventId: 'series',
  originalStart: '2026-12-09T10:00:00',
  version: 'occurrence-v1',
  canEditEvent: true,
  canAddGuests: true,
  canRemoveGuests: true,
  title: "Планирование проекта",
  start: "2026-12-09T10:00:00",
  end: "2026-12-09T11:00:00",
  allDay: false,
  meetingId: "meeting",
  attendees: [{ email: "example@example.test" }],
};
createRoot(document.getElementById("root")!).render(
  <div className="mk-calendar">
    <CalendarPage
      calendars={[calendar, mac]}
      events={[event]}
      initialDate={new Date(2026, 11, 9)}
      firstRun
      onConnectMac={() => {}}
      onConnectGoogle={() => {}}
      onRequestMailAccess={() => {}}
      onAccount={() => {}}
      accounts={[{ accountId: "example" }]}
      onOAuth={async () => {}}
      onSkip={() => {}}
      onLinkCalendars={() => {}}
      onMeetingCalendar={() => {}}
      onCreate={async (_calendar,draft) => draft.attendees?.some(a=>a.email === 'bad') ? ({status:'rejected',reason:'invalid'}) : ({ status: "created" })}
      onGetSeries={async () => { await new Promise(resolve=>setTimeout(resolve,2000)); return {...event,id:'series',recurringEventId:undefined,originalStart:undefined,version:'series-v1'}; }}
      onUpdate={async () => {}}
      onDelete={async () => {}}
      onLink={() => {}}
      onTranscript={async () => [
        { id: 1, speaker: "Анна", text: "Обсудим план проекта." },
      ]}
    />
    <UncertainLinks
      links={[
        {
          meetingId: "synthetic",
          calendarEventKey: "meeting:synthetic",
          calendarId: "",
          eventId: null,
          state: "uncertain",
          updatedAt: 1,
        },
      ]}
      events={[event]}
      onResolve={() => {}}
    />
  </div>,
);
