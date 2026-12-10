import type { CalendarRef } from "../core/calendar-provider";
import type { ScreenEvent } from "./calendar-page";
import { calendarColor } from "./calendar-color";
const dateKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => {
  const result = new Date(d);
  result.setDate(result.getDate() + n);
  return result;
};
const occurs = (e: ScreenEvent, d: Date) => {
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  const end = addDays(start, 1);
  return e.allDay
    ? e.start.slice(0, 10) <= dateKey(d) && e.end.slice(0, 10) > dateKey(d)
    : Date.parse(e.start) < +end && Date.parse(e.end) > +start;
};
const identity = (e: ScreenEvent) =>
  `${e.provider}:${e.accountId}:${e.calendarId}:${e.id}:${e.originalStart ?? ""}`;
const time = (e: ScreenEvent) =>
  e.allDay
    ? "Весь день"
    : new Intl.DateTimeFormat("ru-RU", {
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(e.start));
type Props = {
  view: "week" | "day";
  date: Date;
  days: Date[];
  events: ScreenEvent[];
  calendars: CalendarRef[];
  editing: boolean;
  onDate: (date: Date) => void;
  onOpen: (event: ScreenEvent) => void;
};
export function CalendarViews({
  view,
  date,
  days,
  events,
  calendars,
  editing,
  onDate,
  onOpen,
}: Props) {
  const week = Array.from({ length: 7 }, (_, i) =>
    addDays(date, i - ((date.getDay() + 6) % 7)),
  );
  if (view === "day")
    return (
      <section className="calendar-agenda" aria-label="Повестка">
        <div className="calendar-day-strip">
          {week.map((day) => (
            <button
              key={dateKey(day)}
              aria-pressed={dateKey(day) === dateKey(date)}
              onClick={() => onDate(day)}
            >
              {new Intl.DateTimeFormat("ru-RU", {
                weekday: "short",
                day: "numeric",
              }).format(day)}
            </button>
          ))}
        </div>
        {events
          .filter((e) => occurs(e, date))
          .sort(
            (a, b) =>
              Number(b.allDay) - Number(a.allDay) ||
              Date.parse(a.start) - Date.parse(b.start),
          )
          .map((e) => (
            <button
              key={identity(e)}
              className="calendar-agenda-row"
              disabled={editing}
              onClick={() => onOpen(e)}
              style={{ borderColor: calendarColor(e) }}
            >
              <time>{time(e)}</time>
              <strong>{e.title || "Без названия"}</strong>
              <span>
                {
                  calendars.find(
                    (c) =>
                      c.source === e.provider &&
                      c.accountId === e.accountId &&
                      c.calendarId === e.calendarId,
                  )?.name
                }
              </span>
            </button>
          ))}
        {!events.some((e) => occurs(e, date)) && (
          <p>Событий на этот день нет</p>
        )}
      </section>
    );
  const minutes = (value: string) => {
    const d = new Date(value);
    return d.getHours() * 60 + d.getMinutes();
  };
  const timed = events.filter(
    (e) => !e.allDay && days.some((d) => occurs(e, d)),
  );
  const first = Math.max(
    0,
    Math.min(
      9,
      ...timed.flatMap((e) =>
        days
          .filter((d) => occurs(e, d))
          .map((d) =>
            dateKey(new Date(e.start)) === dateKey(d)
              ? Math.floor(minutes(e.start) / 60)
              : 0,
          ),
      ),
    ),
  );
  const last = Math.min(
    24,
    Math.max(
      17,
      ...timed.flatMap((e) =>
        days
          .filter((d) => occurs(e, d))
          .map((d) =>
            dateKey(new Date(e.end)) === dateKey(d)
              ? Math.ceil(minutes(e.end) / 60)
              : 24,
          ),
      ),
    ),
  );
  return (
    <section className="calendar-week" aria-label="Неделя">
      <div className="calendar-week-header">
        <span>Время</span>
        {days.map((day) => (
          <strong key={dateKey(day)}>
            {new Intl.DateTimeFormat("ru-RU", {
              weekday: "short",
              day: "numeric",
            }).format(day)}
          </strong>
        ))}
      </div>
      <div className="calendar-week-allday">
        <span>Весь день</span>
        {days.map((day) => (
          <div key={dateKey(day)}>
            {events
              .filter((e) => e.allDay && occurs(e, day))
              .map((e) => (
                <button
                  key={identity(e)}
                  disabled={editing}
                  onClick={() => onOpen(e)}
                  style={{ borderColor: calendarColor(e) }}
                >
                  {e.title || "Без названия"}
                </button>
              ))}
          </div>
        ))}
      </div>
      <div
        className="calendar-week-grid"
        style={{ gridTemplateRows: `repeat(${last - first}, 60px)` }}
      >
        {Array.from({ length: last - first }, (_, i) => (
          <div
            className="calendar-week-hour"
            key={i}
            style={{ gridColumn: 1, gridRow: i + 1 }}
          >
            {String(first + i).padStart(2, "0")}:00
          </div>
        ))}
        {days.map((day, column) => {
          const positions = timed
            .filter((e) => occurs(e, day))
            .map((e) => {
              const start =
                dateKey(new Date(e.start)) === dateKey(day)
                  ? minutes(e.start)
                  : 0;
              const finish =
                dateKey(new Date(e.end)) === dateKey(day)
                  ? minutes(e.end)
                  : 1440;
              return {
                e,
                start,
                end: Math.max(start + 20, finish),
                lane: 0,
                count: 1,
              };
            })
            .sort(
              (a, b) =>
                a.start - b.start ||
                Date.parse(a.e.start) - Date.parse(b.e.start),
            );
          let firstInGroup = 0;
          let groupEnd = 0;
          const laneEnds: number[] = [];
          function finishGroup(until: number) {
            for (let i = firstInGroup; i < until; i++)
              positions[i].count = laneEnds.length;
            firstInGroup = until;
            laneEnds.length = 0;
          }
          positions.forEach((position, i) => {
            if (position.start >= groupEnd) finishGroup(i);
            let lane = laneEnds.findIndex((end) => end <= position.start);
            if (lane < 0) lane = laneEnds.length;
            laneEnds[lane] = position.end;
            position.lane = lane;
            groupEnd = Math.max(groupEnd, position.end);
          });
          finishGroup(positions.length);
          return (
            <div
              key={dateKey(day)}
              className="calendar-week-cell"
              style={{
                gridColumn: column + 2,
                gridRow: `1 / span ${last - first}`,
                position: "relative",
              }}
            >
              {positions.map(({ e, start, end, lane: index, count }) => {
                return (
                  <button
                    key={identity(e)}
                    className="calendar-week-event"
                    disabled={editing}
                    onClick={() => onOpen(e)}
                    style={{
                      position: "absolute",
                      top: Math.max(0, start - first * 60),
                      height: Math.max(
                        20,
                        Math.min(last * 60, end) - Math.max(first * 60, start),
                      ),
                      left: `${(index * 100) / count}%`,
                      width: `${100 / count}%`,
                      borderColor: calendarColor(e),
                      color: calendarColor(e),
                    }}
                  >
                    <small>{time(e)}</small> {e.title || "Без названия"}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </section>
  );
}
