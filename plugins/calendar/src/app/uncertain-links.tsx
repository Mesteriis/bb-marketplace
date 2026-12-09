import { useState } from "react";
import type { CalendarEvent } from "../core/calendar-provider";
import { eventKey } from "../core/event-linking";
type MeetingLink = {
  meetingId: string;
  calendarEventKey: string;
  calendarId: string;
  eventId: string | null;
  state: "pending" | "attempting" | "linked" | "uncertain";
  updatedAt: number;
};
export function UncertainLinks({
  links,
  events,
  onResolve,
}: {
  links: MeetingLink[];
  events: CalendarEvent[];
  onResolve: (link: MeetingLink, event: CalendarEvent) => void;
}) {
  const [selection, setSelection] = useState<Record<string, string>>({});
  if (!links.length) return null;
  return (
    <section>
      <h2>Встречи без подтверждённой связи</h2>
      <p>Выберите существующее событие в показанном диапазоне.</p>
      {links.map((link) => (
        <div key={link.meetingId} style={{ maxWidth: "100%", overflowWrap: "anywhere" }}>
          <label style={{ maxWidth: "100%" }}>
            {`Событие для ${link.meetingId}`}{" "}
            <select
              style={{ maxWidth: "100%" }}
              value={selection[link.meetingId] ?? ""}
              onChange={(e) =>
                setSelection({ ...selection, [link.meetingId]: e.target.value })
              }
            >
              <option value="">Выберите событие</option>
              {events.map((event) => (
                <option key={eventKey(event)} value={eventKey(event)}>
                  {event.title} — {event.start}
                </option>
              ))}
            </select>
          </label>
          <button
            aria-label={`Связать встречу ${link.meetingId}`}
            disabled={
              selection[link.meetingId] === undefined ||
              selection[link.meetingId] === ""
            }
            onClick={() => {
              const event = events.find(
                (event) => eventKey(event) === selection[link.meetingId],
              );
              if (event) onResolve(link, event);
            }}
          >
            Связать
          </button>
        </div>
      ))}
    </section>
  );
}
