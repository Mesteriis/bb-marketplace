import { useState, useEffect, useRef } from "react";
import { CalendarCluster } from "./calendar-cluster";
import { zoneDay, zoneTime } from "./calendar-zone";
import type { CalendarRef } from "../core/calendar-provider";
import type { ScreenEvent } from "./calendar-page";
const dateKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => {
  const result = new Date(d);
  result.setDate(result.getDate() + n);
  return result;
};
function occurs(e: ScreenEvent, day: Date, zone: string) {
  const key = dateKey(day);
  if (e.allDay) return e.start.slice(0, 10) <= key && e.end.slice(0, 10) > key;
  // Providers represent the end of each timed event as an exclusive instant.
  return (
    zoneDay(e.start, zone) <= key &&
    zoneDay(new Date(Date.parse(e.end) - 1), zone) >= key
  );
}
const identity = (e: ScreenEvent) =>
  `${e.provider}:${e.accountId}:${e.calendarId}:${e.id}:${e.originalStart ?? ""}`;
const time = (event: ScreenEvent, zone: string) =>
  event.allDay ? "Весь день" : zoneTime(event.start, zone);
function minutes(value: Date | string, zone: string) {
  const [hours, mins] = zoneTime(value, zone).split(":").map(Number);
  return hours * 60 + mins;
}
type Props = {
  timeZone: string;
  calendarColor: (event: ScreenEvent) => string;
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
  calendarColor,
  timeZone,
  view,
  date,
  days,
  events,
  calendars,
  editing,
  onDate,
  onOpen,
}: Props) {
  const gridRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const grid = gridRef.current;
    const hour = grid?.querySelector<HTMLElement>(".calendar-week-hour");
    if (grid && hour) grid.scrollTop = hour.getBoundingClientRect().height * 8;
  }, [view]);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [columnWidth, setColumnWidth] = useState(Infinity);
  const [cluster, setCluster] = useState<ScreenEvent[] | null>(null);
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) =>
      setColumnWidth(Math.max(0, (entries[0].contentRect.width - 44) / 7)),
    );
    observer.observe(grid);
    return () => observer.disconnect();
  }, [view]);
  const closeCluster = () => {
    setCluster(null);
    triggerRef.current?.focus();
  };
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    function tick() {
      const current = new Date();
      setNow(current);
      timer = setTimeout(tick, 60000 - (current.getTime() % 60000));
    }
    tick();
    return () => clearTimeout(timer);
  }, []);
  const today = zoneDay(now, timeZone);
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
          .filter((e) => occurs(e, date, timeZone))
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
              <time>{time(e, timeZone)}</time>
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
        {!events.some((e) => occurs(e, date, timeZone)) && (
          <p>Событий на этот день нет</p>
        )}
      </section>
    );
  const timed = events.filter(
    (e) => !e.allDay && days.some((d) => occurs(e, d, timeZone)),
  );
  const first = 0;
  const last = 24;
  return (
    <section className="calendar-week" aria-label="Неделя">
      <p className="calendar-work-legend">Рабочее время: пн–пт, 09:00–17:00</p>
      <div className="calendar-week-header">
        <span aria-label="Время">Часы</span>
        {days.map((day) => (
          <strong
            key={dateKey(day)}
            aria-current={dateKey(day) === today ? "date" : undefined}
          >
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
              .filter((e) => e.allDay && occurs(e, day, timeZone))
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
        ref={gridRef}
        style={{
          gridTemplateRows: `repeat(${last - first}, var(--calendar-hour-height, 32px))`,
        }}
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
            .filter((e) => occurs(e, day, timeZone))
            .map((e) => {
              const start =
                zoneDay(e.start, timeZone) === dateKey(day)
                  ? minutes(e.start, timeZone)
                  : 0;
              const finish =
                zoneDay(e.end, timeZone) === dateKey(day)
                  ? minutes(e.end, timeZone)
                  : 1440;
              // Reserve one readable line, including for events ending at midnight.
              const visualStart = Math.min(start, 1440 - 30);
              return {
                e,
                start: visualStart,
                end: Math.min(1440, Math.max(visualStart + 30, finish)),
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
          const clusters: Array<typeof positions> = [];
          function finishGroup(until: number) {
            if (
              until > firstInGroup &&
              laneEnds.length > 1 &&
              (laneEnds.length >= 3 || columnWidth / laneEnds.length < 90)
            )
              clusters.push(positions.slice(firstInGroup, until));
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
              className={`calendar-week-cell${day.getDay() !== 0 && day.getDay() !== 6 ? " calendar-week-cell--workday" : ""}`}
              style={{
                gridColumn: column + 2,
                gridRow: `1 / span ${last - first}`,
                position: "relative",
              }}
            >
              {dateKey(day) === today && (
                <div
                  className="calendar-now"
                  style={{ top: (minutes(now, timeZone) / 1440) * 100 + "%" }}
                >
                  <time aria-label={"Текущее время " + zoneTime(now, timeZone)}>
                    {zoneTime(now, timeZone)}
                  </time>
                </div>
              )}
              {clusters.map((group) => {
                const start = Math.min(...group.map((item) => item.start));
                const end = Math.max(...group.map((item) => item.end));
                const count = group.length;
                const noun =
                  count % 10 === 1 && count % 100 !== 11
                    ? "встреча"
                    : count % 10 >= 2 &&
                        count % 10 <= 4 &&
                        !(count % 100 >= 12 && count % 100 <= 14)
                      ? "встречи"
                      : "встреч";
                return (
                  <button
                    key={identity(group[0].e)}
                    className="calendar-week-cluster"
                    disabled={editing}
                    onClick={(event) => {
                      triggerRef.current = event.currentTarget;
                      setCluster(group.map((item) => item.e));
                    }}
                    style={{
                      position: "absolute",
                      top: `${(start / 1440) * 100}%`,
                      height: `${((end - start) / 1440) * 100}%`,
                      left: 0,
                      width: "100%",
                    }}
                  >
                    {count} {noun}
                  </button>
                );
              })}
              {positions
                .filter(
                  (position) =>
                    !clusters.some((group) => group.includes(position)),
                )
                .map(({ e, start, end, lane: index, count }) => {
                  return (
                    <button
                      key={identity(e)}
                      className="calendar-week-event"
                      title={
                        time(e, timeZone) + " · " + (e.title || "Без названия")
                      }
                      disabled={editing}
                      onClick={() => onOpen(e)}
                      style={{
                        position: "absolute",
                        top: `${(Math.max(0, start - first * 60) / 1440) * 100}%`,
                        height: `${((end - start) / 1440) * 100}%`,
                        left: `${(index * 100) / count}%`,
                        width: `${100 / count}%`,
                        borderColor: calendarColor(e),
                        color: calendarColor(e),
                      }}
                    >
                      <strong>{e.title || "Без названия"}</strong>{" "}
                      <small>{time(e, timeZone)}</small>
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>
      {cluster && (
        <CalendarCluster
          calendarColor={calendarColor}
          events={cluster}
          calendars={calendars}
          timeZone={timeZone}
          onClose={closeCluster}
          onOpen={(event) => {
            closeCluster();
            onOpen(event);
          }}
        />
      )}
    </section>
  );
}
