import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { definePluginApp, useRpc, useBbNavigate } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import type { CalendarEvent, CalendarRef } from "./src/core/calendar-provider";
import { CalendarPage } from "./src/app/calendar-page";
import { loadAgenda } from "./src/app/load-agenda";
import { aggregateAgenda } from "./src/core/agenda";
import type { CalendarLink } from "./src/core/event-linking";
import { UncertainLinks } from "./src/app/uncertain-links";

import "./src/app/calendar.css";

export function CalendarPanel() {
  const currentRpc = useRpc<typeof rpcContract>();
  const rpcRef = useRef(currentRpc);
  rpcRef.current = currentRpc;
  const rpc = useMemo(() => ({ call: (...args: Parameters<typeof currentRpc.call>) => rpcRef.current.call(...args) }) as typeof currentRpc, []);
  const navigate = useBbNavigate();
  const [calendars, setCalendars] = useState<CalendarRef[]>([]);
  const [events, setEvents] = useState<
    Array<CalendarEvent & { meetingIds?: string[] }>
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [firstRun, setFirstRun] = useState(false);
  const [meetingCalendar, setMeetingCalendar] = useState("");
  const [googleAccountId, setGoogleAccountId] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [mailError, setMailError] = useState("");
  const [accounts, setAccounts] = useState<Array<{ accountId: string; label: string }>>([]);
  const [uncertain, setUncertain] = useState<
    Array<{
      meetingId: string;
      calendarEventKey: string;
      calendarId: string;
      eventId: string | null;
      state: "pending" | "attempting" | "linked" | "uncertain";
      updatedAt: number;
    }>
  >([]);
  const [links, setLinks] = useState<CalendarLink[]>([]);
  const [dismissedLinks, setDismissedLinks] = useState<CalendarLink[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [complete, setComplete] = useState<CalendarRef[]>([]);
  const [range, setRange] = useState(() => {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    const e = new Date(d);
    e.setDate(e.getDate() + 1);
    return { from: d.toISOString(), to: e.toISOString() };
  });
  const [flow, setFlow] = useState<{ flowId: string; url: string } | null>(
    null,
  );
  const load = useCallback(async () => {
    try {
      const prefs = await rpc.call("preferences", null);
      setFirstRun(prefs.firstRun);
      setGoogleAccountId(prefs.googleAccountId);
      setHidden(await rpc.call("hiddenCalendars", null));
      const result = await rpc.call("calendars", null);
      setCalendars(result.calendars);
      setLinks(await rpc.call("calendarLinks", null));
      setDismissedLinks(await rpc.call("dismissedCalendarLinks", null));
      const selected = result.calendars.find(
        (c) =>
          JSON.stringify([c.source, c.accountId, c.calendarId]) ===
          prefs.meetingCalendar,
      );
      setMeetingCalendar(
        selected
          ? `${selected.source}:${selected.accountId}:${selected.calendarId}`
          : "",
      );
      setError(
        result.failures.map((f) => `${f.source}: ${f.message}`).join("; ") ||
          null,
      );
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Не удалось загрузить календарь",
      );
    }
  }, [rpc]);
  const mailRequest = useRef(0);
  const refreshAccounts = useCallback(async () => {
    const request = ++mailRequest.current;
    try {
      const result = await rpc.call("mailAccounts", null);
      if (request === mailRequest.current) {
        setAccounts(result);
        setMailError("");
      }
    } catch {
      if (request === mailRequest.current) setMailError("Не удалось загрузить список аккаунтов Mail.");
    }
  }, [rpc]);
  useEffect(() => {
    void refreshAccounts();
    return () => { mailRequest.current++; };
  }, [refreshAccounts, refreshVersion]);
  useEffect(() => {
    void load();
  }, [load, refreshVersion]);
  useEffect(() => {
    let active = true;
    void rpc
      .call("uncertainLinks", null)
      .then((links) => {
        if (active) setUncertain(links);
      })
      .catch(() => {
        if (active)
          setError("Не удалось загрузить неподтверждённые связи встреч");
      });
    return () => {
      active = false;
    };
  }, [rpc, refreshVersion]);
  useEffect(() => {
    let active = true;
    setEvents([]);
    setComplete([]);
    void loadAgenda(
      calendars,
      hidden,
      range,
      async (calendar, window) =>
        (await rpc.call("events", { calendar, ...window })).events,
    )
      .then((result) => {
        if (active) {
          setEvents(result.events);
          setComplete(result.complete);
          if (result.failures.length)
            setError(`Не загружены: ${result.failures.join(", ")}`);
        }
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [rpc, calendars, hidden, range, refreshVersion]);
  const hiddenKeys = useMemo(
    () =>
      calendars
        .filter((c) =>
          hidden.includes(
            JSON.stringify([c.source, c.accountId, c.calendarId]),
          ),
        )
        .map((c) => `${c.source}:${c.accountId}:${c.calendarId}`),
    [calendars, hidden],
  );
  const rangeChanged = useCallback(
    (from: string, to: string) =>
      setRange((previous) =>
        previous.from === from && previous.to === to ? previous : { from, to },
      ),
    [],
  );
  const agenda = aggregateAgenda(
    events,
    calendars.filter(
      (c) =>
        !hidden.includes(JSON.stringify([c.source, c.accountId, c.calendarId])),
    ),
    links,
    {},
    [],
    dismissedLinks,
    complete,
    calendars.map((calendar) => ({
      calendar,
      status: complete.some(
        (c) =>
          c.source === calendar.source &&
          c.accountId === calendar.accountId &&
          c.calendarId === calendar.calendarId,
      )
        ? ("complete" as const)
        : ("absent" as const),
    })),
  );
  const display = agenda.cards.map((card) => {
    const base = card.displayEvent;
    const all = [...card.events, ...(card.recordings ?? [])] as Array<CalendarEvent & { meetingIds?: string[] }>;
    return {
      ...base,
      meetingIds: [...new Set(all.flatMap((e) => [...(e.meetingIds ?? []), ...(e.meetingId ? [e.meetingId] : [])]))],
      alternatives: card.events,
      writeTarget: card.writeEvent,
    };
  });
  return (
    <div className="mk-calendar">
      <CalendarPage
        onRefresh={() => setRefreshVersion((version) => version + 1)}
        calendars={calendars}
        events={display}
        error={error || mailError}
        firstRun={firstRun}
        accounts={accounts}
        googleAccountId={googleAccountId}
        onLinkCalendars={(a, b) => {
          const identity = (c: CalendarRef) => ({
            source: c.source,
            accountId: c.accountId,
            calendarId: c.calendarId,
          });
          const next = [...links, { left: identity(a), right: identity(b) }];
          void rpc
            .call("saveCalendarLinks", next)
            .then(() => setLinks(next))
            .catch((e) => setError(String(e)));
        }}
        hiddenCalendarKeys={hiddenKeys}
        onRange={rangeChanged}
        onSelectCalendar={(c, selected) => {
          const id = JSON.stringify([c.source, c.accountId, c.calendarId]);
          const next = selected
            ? hidden.filter((x) => x !== id)
            : [...hidden, id];
          setHidden(next);
          void rpc
            .call("saveHiddenCalendars", next)
            .catch((e) => setError(String(e)));
        }}
        onConnectMac={() => {
          void rpc
            .call("connectMac", null)
            .then((r) =>
              r.granted
                ? load()
                : setError("Доступ к календарю Mac не предоставлен"),
            )
            .catch((e) => setError(String(e)));
        }}
        onConnectGoogle={refreshAccounts}
        onRequestMailAccess={() => {
          void rpc
            .call("requestMailAccess", null)
            .then(() =>
              setError(
                "Запрос отправлен в Mail. Подтвердите доступ и обновите список аккаунтов.",
              ),
            )
            .catch((e) => setError(String(e)));
        }}
        onAccount={(accountId) => {
          if (accountId)
            void rpc
              .call("savePreferences", {
                googleAccountId: accountId,
                firstRun: false,
              })
              .then(load)
              .catch((e) => setError(String(e)));
        }}
        onOAuth={async (input) => {
          setFlow(await rpc.call("startGoogleOAuth", input));
        }}
        meetingCalendar={meetingCalendar}
        onMeetingCalendar={(c) => {
          void rpc
            .call("savePreferences", {
              meetingCalendar: c
                ? JSON.stringify([c.source, c.accountId, c.calendarId])
                : "",
            })
            .then(() =>
              setMeetingCalendar(
                c ? `${c.source}:${c.accountId}:${c.calendarId}` : "",
              ),
            )
            .catch((e) => setError(String(e)));
        }}
        onSkip={() => {
          void rpc
            .call("savePreferences", { firstRun: false })
            .then(() => setFirstRun(false))
            .catch((e) => setError(String(e)));
        }}
        onTranscript={async (id) => rpc.call("transcript", { id })}
        onTranscriptState={async (id) => rpc.call("transcriptState", { id })}
        onGetSeries={async (calendar, event) =>
          (await rpc.call("getSeries", { calendar, event })).event
        }
        onCreate={async (calendar, draft) => {
          const outcome = await rpc.call("create", { calendar, draft });
          if (outcome.status === 'created') await load();
          return outcome;
        }}
        onUpdate={async (calendar, event, changes) => {
          await rpc.call("update", { calendar, event, changes });
          await load();
        }}
        onDelete={async (calendar, event, mutation) => {
          await rpc.call("delete", { calendar, event, mutation });
          await load();
        }}
      />
      {agenda.calendarCandidates.length > 0 && (
        <section>
          <h2>Возможные зеркала</h2>
          <p>
            Подтвердите связь только для календарей с одинаковыми событиями.
          </p>
          {agenda.calendarCandidates.map((pair) => {
            const name = (ref: CalendarLink["left"]) =>
              calendars.find(
                (c) =>
                  c.source === ref.source &&
                  c.accountId === ref.accountId &&
                  c.calendarId === ref.calendarId,
              )?.name ?? ref.calendarId;
            return (
              <div key={JSON.stringify(pair)}>
                {name(pair.left)} — {name(pair.right)}{" "}
                <button
                  onClick={() => {
                    const next = [...links, pair];
                    void rpc
                      .call("saveCalendarLinks", next)
                      .then(() => setLinks(next))
                      .catch((e) => setError(String(e)));
                  }}
                >
                  Связать
                </button>{" "}
                <button
                  onClick={() => {
                    const next = [...dismissedLinks, pair];
                    void rpc
                      .call("saveDismissedCalendarLinks", next)
                      .then(() => setDismissedLinks(next))
                      .catch((e) => setError(String(e)));
                  }}
                >
                  Не предлагать
                </button>
              </div>
            );
          })}
        </section>
      )}
      {agenda.unmatched.length > 0 && (
        <section>
          <h2>Ожидают сверки зеркала</h2>
          <p>Эти события сохранены для ручной связи со встречами.</p>
          <ul>
            {agenda.unmatched.map(({ event, status }) => (
              <li
                key={JSON.stringify([
                  event.provider,
                  event.accountId,
                  event.calendarId,
                  event.id,
                  event.originalStart,
                ])}
              >
                {event.title || "Без названия"} —{" "}
                {status === "awaiting-mirror"
                  ? "ожидается зеркало"
                  : status === "snapshot-incomplete"
                    ? "неполная загрузка"
                    : status === "snapshot-absent"
                      ? "источник недоступен"
                      : "состояние источника неизвестно"}
              </li>
            ))}
          </ul>
        </section>
      )}
      <UncertainLinks
        links={uncertain}
        events={events}
        onResolve={(link, event) => {
          void rpc
            .call("resolveLink", {
              id: link.meetingId,
              calendarEventKey: link.calendarEventKey,
              calendarId: JSON.stringify([
                event.provider,
                event.accountId,
                event.calendarId,
              ]),
              eventId: event.id,
              originalStart: event.originalStart ?? null,
            })
            .then(async () => {
              setUncertain(await rpc.call("uncertainLinks", null));
              await load();
            })
            .catch((e) => setError(String(e)));
        }}
      />
      {flow && (
        <section>
          <p>Продолжите подключение в Google, затем проверьте его состояние.</p>
          <button onClick={() => navigate.openUrl(flow.url)}>
            Открыть Google
          </button>
          <button
            onClick={() => {
              void rpc
                .call("googleOAuthStatus", { flowId: flow.flowId })
                .then((result) => {
                  if (result.status === "done") {
                    setFlow(null);
                    void load();
                  } else
                    setError(
                      result.status === "pending"
                        ? "Ожидается подтверждение Google"
                        : "Не удалось подключить Google",
                    );
                })
                .catch((e) => setError(String(e)));
            }}
          >
            Проверить подключение
          </button>
        </section>
      )}
    </div>
  );
}
export default definePluginApp((app) => {
  app.slots.navPanel({
    id: "calendar",
    title: "Календарь",
    icon: "Calendar",
    path: "calendar",
    component: CalendarPanel,
  });
});
