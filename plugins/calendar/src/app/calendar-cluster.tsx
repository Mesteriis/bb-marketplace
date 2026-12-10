import { useEffect, useRef } from "react";
import type { CalendarRef } from "../core/calendar-provider";
import type { ScreenEvent } from "./calendar-page";
import { zoneDay, zoneTime } from "./calendar-zone";

type Props = {
  calendarColor: (event: ScreenEvent) => string;
  events: ScreenEvent[];
  calendars: CalendarRef[];
  timeZone: string;
  onClose: () => void;
  onOpen: (event: ScreenEvent) => void;
};
export function CalendarCluster({
  events,
  calendarColor,
  calendars,
  timeZone,
  onClose,
  onOpen,
}: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    closeRef.current?.focus();
  }, []);
  return (
    <div
      className="calendar-cluster-dialog"
      role="dialog"
      aria-modal="true"
      aria-label="Встречи"
      onKeyDown={(event) => {
        if (event.key === "Escape") onClose();
        if (event.key === "Tab") {
          const buttons = Array.from(
            event.currentTarget.querySelectorAll<HTMLButtonElement>(
              "button:not(:disabled)",
            ),
          );
          const first = buttons[0];
          const last = buttons[buttons.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }
      }}
    >
      <h2>Встречи</h2>
      <button ref={closeRef} onClick={onClose}>
        Закрыть
      </button>
      <div className="calendar-cluster-list">
        {events.map((event) => (
          <button
            className="calendar-cluster-item"
            style={{ borderLeft: "4px solid " + calendarColor(event) }}
            key={JSON.stringify([
              event.provider,
              event.accountId,
              event.calendarId,
              event.id,
              event.originalStart,
            ])}
            onClick={() => onOpen(event)}
          >
            <strong>{event.title || "Без названия"}</strong>
            <time>
              {zoneDay(event.start, timeZone)} {zoneTime(event.start, timeZone)}
              –{zoneTime(event.end, timeZone)}
            </time>
            <span>
              {calendars.find(
                (calendar) =>
                  calendar.source === event.provider &&
                  calendar.accountId === event.accountId &&
                  calendar.calendarId === event.calendarId,
              )?.name ?? "Календарь"}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
