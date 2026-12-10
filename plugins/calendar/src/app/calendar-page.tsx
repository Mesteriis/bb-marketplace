import { ZONES, zoneDay, zoneTime, zonedInstant, zoneLabel } from "./calendar-zone";
import { useEffect, useMemo, useRef, useState } from "react";
import { assignCalendarColors } from "./calendar-color";
import { CalendarViews } from "./calendar-views";
import type {
  CalendarEvent,
  CalendarRef,
  EventDraft,
} from "../core/calendar-provider";

export type ScreenEvent = CalendarEvent & {
  meetingIds?: string[];
  alternatives?: CalendarEvent[];
  writeTarget?: CalendarEvent | null;
};
type Mutation = NonNullable<EventDraft["mutation"]>;
type CreateOutcome = { status: 'created' } | { status: 'rejected'; reason: 'invalid' | 'forbidden' } | { status: 'uncertain' };
type EditorFields = { title: string; start: string; end: string; guests: string; allDay: boolean };
type Props = {
  calendars?: CalendarRef[];
  events?: ScreenEvent[];
  firstRun?: boolean;
  initialDate?: Date;
  error?: string | null;
  onConnectMac?: () => void;
  onConnectGoogle?: () => void;
  onRequestMailAccess?: () => void;
  onSkip?: () => void;
  onSelectCalendar?: (calendar: CalendarRef, selected: boolean) => void;
  onCreate?: (calendar: CalendarRef, draft: EventDraft) => Promise<CreateOutcome>;
  onUpdate?: (
    calendar: CalendarRef,
    event: CalendarEvent,
    draft: Partial<EventDraft>,
  ) => Promise<void>;
  onDelete?: (
    calendar: CalendarRef,
    event: CalendarEvent,
    mutation: Mutation,
  ) => Promise<void>;
  onLink?: (event: CalendarEvent) => void;
  onTranscript?: (
    meetingId: string,
  ) => Promise<Array<{ id: number; speaker: string; text: string }>>;
  onTranscriptState?: (meetingId: string) => Promise<{
    state: "preparing" | "ready" | "error" | "unavailable";
    progress: number | null;
    error: string | null;
  }>;
  onGetSeries?: (
    calendar: CalendarRef,
    event: CalendarEvent,
  ) => Promise<CalendarEvent>;
  onMeetingCalendar?: (calendar: CalendarRef | null) => void;
  meetingCalendar?: string;
  onOAuth?: (input: {
    accountId: string;
    clientId: string;
    clientSecret: string;
  }) => Promise<void>;
  accounts?: Array<{ accountId: string; label?: string }>;
  googleAccountId?: string;
  onAccount?: (id: string) => void;
  onLinkCalendars?: (left: CalendarRef, right: CalendarRef) => void;
  hiddenCalendarKeys?: string[];
  onRange?: (from: string, to: string) => void;
  onRefresh?: () => void;
};
const key = (c: CalendarRef) => `${c.source}:${c.accountId}:${c.calendarId}`;
const dateKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const addDays = (d: Date, n: number) => {
  const result = new Date(d);
  result.setDate(result.getDate() + n);
  return result;
};
const nextDate = (value: string) => {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number);
  return dateKey(new Date(year, month - 1, day + 1, 12));
};
const inputTime = (value: string, allDay: boolean, zone: string) =>
  allDay ? value.slice(0, 10) : `${zoneDay(value, zone)}T${zoneTime(value, zone)}`;
const civilDate = (value: string) => { const [year, month, day] = value.split("-").map(Number); return new Date(year, month - 1, day, 12); };
const validateSeries = (occurrence: CalendarEvent, master: CalendarEvent) => {
  if (!occurrence.recurringEventId || master.id !== occurrence.recurringEventId || master.provider !== occurrence.provider || master.accountId !== occurrence.accountId || master.calendarId !== occurrence.calendarId || master.recurringEventId || !master.version) throw new Error('Серия не соответствует событию или не имеет версии');
  return master;
};
export function CalendarPage({
  calendars = [],
  events = [],
  firstRun = false,
  initialDate,
  error,
  onConnectMac,
  onConnectGoogle,
  onRequestMailAccess,
  onSkip,
  onSelectCalendar,
  onCreate,
  onUpdate,
  onDelete,
  onLink,
  onTranscript,
  onTranscriptState,
  onMeetingCalendar,
  meetingCalendar = "",
  onOAuth,
  accounts = [],
  googleAccountId = "",
  onAccount,
  onGetSeries,
  onLinkCalendars,
  hiddenCalendarKeys,
  onRange,
  onRefresh,
}: Props) {
  const calendarColor = useMemo(() => assignCalendarColors(calendars), [calendars]);
  const settingsRef = useRef<HTMLDetailsElement>(null);
  const [timeZone, setTimeZone] = useState(() => {
    const stored = localStorage.getItem("calendar.timeZone");
    const system = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return ZONES.find((zone) => zone.id === stored)?.id ?? ZONES.find((zone) => zone.id === system)?.id ?? "Europe/Madrid";
  });
  const [date, setDate] = useState(() => initialDate ?? civilDate(zoneDay(new Date(), timeZone)));
  const [view, setView] = useState<"day" | "week">("week");
  const [hidden, setHidden] = useState<string[]>(hiddenCalendarKeys ?? []);
  useEffect(() => {
    if (hiddenCalendarKeys) setHidden(hiddenCalendarKeys);
  }, [hiddenCalendarKeys]);
  const [selected, setSelected] = useState<ScreenEvent | null>(null);
  const [seriesEvent, setSeriesEvent] = useState<CalendarEvent | null>(null);
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const editorRevision = useRef(0);
  const editorTarget = useRef<{ event: CalendarEvent | null; calendar: CalendarRef | null } | null>(null);
  const editorFields = useRef<Partial<Record<Mutation['scope'], EditorFields>>>({});
  const editorScope = useRef<Mutation['scope']>('occurrence');
  const masterRef = useRef<CalendarEvent | null>(null);
  const editorReady = useRef(false);
  const [seriesError, setSeriesError] = useState(false);
  const [title, setTitle] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [guests, setGuests] = useState("");
  const [allDay, setAllDay] = useState(false);
  const [calendarId, setCalendarId] = useState("");
  const [scope, setScope] = useState<Mutation["scope"]>("occurrence");
  const [notify, setNotify] = useState<Mutation["sendUpdates"]>("all");
  const transcriptRequest = useRef(0);
  const seriesRequest = useRef(0);
  const draftKey = useRef("");
  const pendingDraft = useRef<EventDraft | null>(null);
  const [lockedDraft, setLockedDraft] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  useEffect(() => {
    editorReady.current = editing && (scope === 'occurrence' || (seriesEvent !== null && seriesEvent === masterRef.current));
  }, [editing, scope, seriesEvent]);
  const [transcript, setTranscript] = useState<{
    event: CalendarEvent;
    lines: Array<{ id: number; speaker: string; text: string }>;
  } | null>(null);
  const [failure, setFailure] = useState("");
  const [transcriptStatus, setTranscriptStatus] = useState("");
  const [email, setEmail] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const days =
    view === "week"
      ? Array.from({ length: 7 }, (_, i) =>
          addDays(date, i - ((date.getDay() + 6) % 7)),
        )
      : [date];
  useEffect(() => {
    const start = dateKey(days[0]);
    const end = dateKey(addDays(days[0], days.length));
    onRange?.(zonedInstant(`${start}T00:00`, timeZone), zonedInstant(`${end}T00:00`, timeZone));
  }, [date.getTime(), view, onRange, timeZone]);
  const visible = events.filter(
    (e) => Number.isFinite(Date.parse(e.start)) && Date.parse(e.end) > Date.parse(e.start) && !hidden.includes(`${e.provider}:${e.accountId}:${e.calendarId}`),
  );
  const next = [...visible]
    .filter((e) => Date.parse(e.end) >= Date.now())
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))[0];
  const refFor = (e: CalendarEvent) =>
    calendars.find(
      (c) =>
        c.source === e.provider &&
        c.accountId === e.accountId &&
        c.calendarId === e.calendarId,
    );
  const mayEditEvent = (event: CalendarEvent) => event.provider === 'eventkit' || event.canEditEvent === true;
  const mayEditGuests = (event: CalendarEvent) => event.provider === 'google' && (event.canAddGuests === true || event.canRemoveGuests === true);
  const fieldsFor = (event: CalendarEvent): EditorFields => ({
    title: event.title, start: inputTime(event.start, event.allDay, timeZone), end: inputTime(event.end, event.allDay, timeZone),
    guests: event.attendees?.map((a) => a.email).join(', ') ?? '', allDay: event.allDay,
  });
  const applyFields = (fields: EditorFields) => {
    setTitle(fields.title); setStart(fields.start); setEnd(fields.end); setGuests(fields.guests); setAllDay(fields.allDay);
  };
  const openEvent = (e: ScreenEvent) => {
    if (editingRef.current) return;
    transcriptRequest.current++;
    seriesRequest.current++;
    setScope("occurrence");
    setSeriesEvent(null);
    setSelected(
      e.writeTarget
        ? {
            ...e.writeTarget,
            alternatives: e.alternatives,
            meetingIds: e.meetingIds,
          }
        : e,
    );
    setTranscript(null);
    setTranscriptStatus("");
  };
  const edit = (e: CalendarEvent | null) => {
    if (editingRef.current || savingRef.current) return;
    const calendar = e ? refFor(e) : calendars.find((c) => c.canWrite);
    if (!calendar) { setFailure('Календарь недоступен'); return; }
    const snapshot = e ? structuredClone(e) : null;
    editorRevision.current++;
    editorReady.current = false;
    setSeriesError(false);
    editorTarget.current = {event: snapshot, calendar: structuredClone(calendar)};
    editorFields.current = {};
    if (snapshot) editorFields.current.occurrence = fieldsFor(snapshot);
    editorScope.current = 'occurrence';
    masterRef.current = null;
    editingRef.current = true;
    if (!e) {
      draftKey.current = crypto.randomUUID();
      pendingDraft.current = null;
      setLockedDraft(false);
    }
    setSelected(snapshot);
    setTitle(e?.title ?? "");
    setStart(e ? inputTime(e.start, e.allDay, timeZone) : `${dateKey(date)}T09:00`);
    setEnd(e ? inputTime(e.end, e.allDay, timeZone) : `${dateKey(date)}T10:00`);
    setGuests(e?.attendees?.map((a) => a.email).join(", ") ?? "");
    setAllDay(e?.allDay ?? false);
    setCalendarId(
      e
        ? key(refFor(e)!)
        : key(
            calendars.find((c) => c.canWrite) ?? {
              source: "google",
              accountId: "",
              calendarId: "",
              name: "",
              canRead: false,
              canWrite: false,
            },
          ),
    );
    seriesRequest.current++;
    setSeriesEvent(null);
    setScope("occurrence");
    setEditing(true);
    setFailure("");
  };
  const save = async () => {
    if (savingRef.current || !editorReady.current) return;
    const target = editorTarget.current;
    const c = target?.event ? target.calendar : calendars.find((x) => key(x) === calendarId);
    if (!c) {
      setFailure("Выберите календарь");
      return;
    }
    const normalizedStart = allDay ? start.slice(0, 10) : start;
    const normalizedEnd = allDay ? end.slice(0, 10) : end;
    if (
      !title.trim() ||
      !start ||
      !end ||
      (allDay && normalizedEnd <= normalizedStart)
    ) {
      setFailure("Укажите название и корректное время окончания");
      return;
    }
    const activeScope = editorScope.current;
    const original = activeScope === "series" ? masterRef.current : target?.event;
    if (target?.event && !original) { setFailure('Сначала загрузите серию'); return; }
    const unchanged = original && original.allDay === allDay;
    const startUnchanged =
      unchanged && start === inputTime(original.start, allDay, timeZone);
    const endUnchanged = unchanged && end === inputTime(original.end, allDay, timeZone);
    let resolvedStart: string;
    let resolvedEnd: string;
    try {
      resolvedStart = startUnchanged ? original.start : allDay ? start.slice(0, 10) : zonedInstant(start, timeZone, original?.start);
      resolvedEnd = endUnchanged ? original.end : allDay ? end.slice(0, 10) : zonedInstant(end, timeZone, original?.end);
      if (!allDay && Date.parse(resolvedEnd) <= Date.parse(resolvedStart)) throw new Error("invalid interval");
    } catch { setFailure("Укажите существующее время и корректное окончание"); return; }
    const draft: EventDraft = {
      accountId: c.accountId,
      calendarId: c.calendarId,
      title,
      start: resolvedStart,
      end: resolvedEnd,
      allDay,
      timeZone: allDay ? undefined : original?.timeZone ?? timeZone,
      idempotencyKey: target?.event ? undefined : draftKey.current,
      attendees:
        c.source === "eventkit"
          ? undefined
          : guests
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
              .map((email) => ({ email })),
      mutation: {
        scope: activeScope,
        sendUpdates: c.source === "eventkit" ? "none" : notify,
        originalStart: target?.event?.originalStart,
      },
    };
    const normalizeGuests = (items: Array<{ email: string }> | undefined) =>
      (items ?? [])
        .map((item) => item.email.trim().toLowerCase())
        .sort()
        .join("\n");
    const changes: Partial<EventDraft> = { mutation: draft.mutation };
    if (original) {
      if (!mayEditEvent(original) && (title !== original.title || !startUnchanged || !endUnchanged || allDay !== original.allDay)) {
        setFailure('Нет права изменять событие'); return;
      }
      if (title !== original.title) changes.title = title;
      if (!startUnchanged || !endUnchanged || allDay !== original.allDay) {
        if (!startUnchanged || allDay !== original.allDay)
          changes.start = draft.start;
        if (!endUnchanged || allDay !== original.allDay)
          changes.end = draft.end;
        changes.allDay = allDay;
        changes.timeZone = draft.timeZone;
      }
      if (
        c.source !== "eventkit" &&
        normalizeGuests(draft.attendees) !== normalizeGuests(original.attendees)
      ) {
        const old = new Set((original.attendees ?? []).map(a => a.email.trim().toLowerCase()));
        const next = new Set((draft.attendees ?? []).map(a => a.email.trim().toLowerCase()));
        if ([...old].some(email => !next.has(email)) && original.canRemoveGuests !== true) { setFailure('Нет права удалять гостей'); return; }
        if ([...next].some(email => !old.has(email)) && original.canAddGuests !== true) { setFailure('Нет права добавлять гостей'); return; }
        changes.attendees = draft.attendees;
      }
    }
    savingRef.current = true;
    setSaving(true);
    try {
      if (target?.event) {
        if (activeScope === "series" && !masterRef.current)
          throw new Error("Сначала загрузите серию");
        await onUpdate?.(c, original!, changes);
      } else {
        pendingDraft.current ??= draft;
        if (!onCreate) throw new Error('Создание недоступно');
        const outcome = await onCreate(c, pendingDraft.current);
        if (outcome.status === 'uncertain') { setLockedDraft(true); setFailure('Результат создания не подтверждён'); return; }
        if (outcome.status === 'rejected') {
          pendingDraft.current = null;
          setLockedDraft(false);
          draftKey.current = crypto.randomUUID();
          setFailure(outcome.reason === 'invalid' ? 'Проверьте поля и гостей: событие не создано.' : 'Нет разрешения создать событие. Проверьте доступ.');
          return;
        }
        pendingDraft.current = null;
        setLockedDraft(false);
      }
      setEditing(false);
      editingRef.current = false;
      editorRevision.current++;
      editorTarget.current = null;
      setSelected(null);
    } catch (e) {
      if (!target?.event) setLockedDraft(true);
      setFailure(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  return (
    <main className="p-6 text-foreground">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Календарь</h1>

        </div>
        <button
          onClick={() => edit(null)}
          disabled={editing || saving || !onCreate || !calendars.some((c) => c.canWrite)}
        >
          + Событие
        </button>
      </header>
      {firstRun && (
        <section
          aria-label="Первый запуск"
          className="my-5 rounded-lg border p-4"
        >
          <h2>Подключите календарь</h2>
          <p>Выберите источники событий или настройте их позже.</p>
          <button onClick={onConnectMac} disabled={!onConnectMac}>
            Подключить Mac
          </button>{" "}
          <button onClick={() => { if (settingsRef.current) settingsRef.current.open = true; onConnectGoogle?.(); }} disabled={!onConnectGoogle}>
            Подключить Google
          </button>{" "}
          <button onClick={onSkip}>Пропустить</button>
        </section>
      )}
      {(error || (!editing && failure)) && <p role="alert">{error || failure}</p>}
      <div className="my-5 flex flex-wrap gap-2">
        <button onClick={() => setDate(civilDate(zoneDay(new Date(), timeZone)))}>Сегодня</button>
        <label><select aria-label="Часовой пояс" disabled={editing} value={timeZone} onChange={(e) => { setTimeZone(e.target.value); localStorage.setItem("calendar.timeZone", e.target.value); }}>{ZONES.map((zone) => <option key={zone.id} value={zone.id}>{zoneLabel(zone.id, new Date(zonedInstant(`${dateKey(date)}T12:00`, zone.id)))}</option>)}</select></label>
        <button
          aria-label="Назад"
          onClick={() => setDate(addDays(date, view === "week" ? -7 : -1))}
        >
          ←
        </button>
        <button
          aria-label="Вперёд"
          onClick={() => setDate(addDays(date, view === "week" ? 7 : 1))}
        >
          →
        </button>
        <strong>
          {new Intl.DateTimeFormat("ru-RU", {
            day: "numeric",
            month: "long",
            year: "numeric",
          }).format(date)}
        </strong>
        <div className="calendar-view-switch">
        <button aria-pressed={view === "day"} onClick={() => setView("day")}>
          Повестка
        </button>
        <button aria-pressed={view === "week"} onClick={() => setView("week")}>
          Неделя
        </button>
        </div>
      </div>
      <div className="calendar-options">
      <details className="calendar-filters"><summary>Календари</summary><div className="flex flex-wrap gap-2" aria-label="Календари">
        {calendars.map((c) => (
          <label key={key(c)}>
            <input
              type="checkbox"
              checked={!hidden.includes(key(c))}
              onChange={(e) => {
                setHidden(
                  e.target.checked
                    ? hidden.filter((x) => x !== key(c))
                    : [...hidden, key(c)],
                );
                onSelectCalendar?.(c, e.target.checked);
              }}
            />{" "}
            <span aria-hidden="true" style={{ color: calendarColor(c) }}>●</span> {c.name} <span aria-hidden="true">· {c.source === "google" ? "Google" : "Mac"}</span>
          </label>
        ))}
      </div>
      </details>
      <details className="calendar-links"><summary>Связи календарей</summary>
      {onLinkCalendars && (
        <details open>
          <summary>Связать зеркала календарей</summary>
          <label>
            Первый календарь{" "}
            <select value={left} onChange={(e) => setLeft(e.target.value)}>
              <option value="">Выберите</option>
              {calendars.map((c) => (
                <option key={key(c)} value={key(c)}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Второй календарь{" "}
            <select value={right} onChange={(e) => setRight(e.target.value)}>
              <option value="">Выберите</option>
              {calendars.map((c) => (
                <option key={key(c)} value={key(c)}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <button
            disabled={!left || !right || left === right}
            onClick={() => {
              const a = calendars.find((c) => key(c) === left);
              const b = calendars.find((c) => key(c) === right);
              if (a && b) onLinkCalendars(a, b);
            }}
          >
            Связать календари
          </button>
        </details>
      )}
      {onMeetingCalendar && (
        <label>
          Календарь для внеплановых встреч{" "}
          <select
            value={meetingCalendar}
            onChange={(e) =>
              onMeetingCalendar(
                calendars.find((c) => key(c) === e.target.value) ?? null,
              )
            }
          >
            <option value="">Не создавать события</option>
            {calendars
              .filter((c) => c.canWrite)
              .map((c) => (
                <option key={key(c)} value={key(c)}>
                  {c.name}
                </option>
              ))}
          </select>
        </label>
      )}
      </details>
      <details className="calendar-settings" ref={settingsRef}><summary>Настройки</summary>{onRefresh && <button onClick={onRefresh}>Обновить календарь</button>}
      {!firstRun && (onConnectMac || onConnectGoogle) && <section aria-label="Источники календаря"><h2>Источники календаря</h2>{onConnectMac && <button onClick={onConnectMac}>Подключить Mac</button>}{onConnectGoogle && <button onClick={onConnectGoogle}>Обновить аккаунты Google из Mail</button>}</section>}
      {onAccount && (
        <label>
          Аккаунт Google из Mail{" "}
          <select value={googleAccountId} onChange={(e) => onAccount(e.target.value)}>
            <option value="">Выберите аккаунт</option>
            {accounts.map((a) => (
              <option key={a.accountId} value={a.accountId}>
                {a.label ?? "Аккаунт Google"}
              </option>
            ))}
          </select>
        </label>
      )}
      {onRequestMailAccess && (
        <button onClick={onRequestMailAccess}>
          Запросить доступ к Google через Mail
        </button>
      )}
      {onOAuth && (
        <details>
          <summary>Отдельное подключение Google</summary>
          <label>
            Адрес Google{" "}
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          <label>
            Client ID{" "}
            <input
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
            />
          </label>
          <label>
            Client Secret{" "}
            <input
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
            />
          </label>
          <button
            onClick={() => {
              const input = { accountId: email, clientId, clientSecret };
              setClientSecret("");
              void onOAuth(input).catch((e) =>
                setFailure(
                  e instanceof Error
                    ? e.message
                    : "Не удалось подключить Google",
                ),
              );
            }}
          >
            Начать OAuth
          </button>
        </details>
      )}
      </details>
      </div>
      {next && (
        <p className="my-4 text-sm">
          Ближайшая встреча:{" "}
          <button disabled={editing} onClick={() => openEvent(next)}>
            {next.title || "Без названия"}
          </button>
        </p>
      )}
      <CalendarViews timeZone={timeZone} calendarColor={calendarColor} view={view} date={date} days={days} events={visible} calendars={calendars} editing={editing} onDate={setDate} onOpen={openEvent} />
      {selected && !editing && (
        <aside aria-label="Карточка события" className="calendar-detail rounded-lg border p-4">
          <h2 style={{ color: calendarColor(selected) }}>{selected.title}</h2>
          {selected.alternatives && selected.alternatives.length > 1 && (
            <label>
              Источник записи{" "}
              <select
                value={`${selected.provider}:${selected.accountId}:${selected.calendarId}:${selected.id}`}
                onChange={(e) => {
                  const target = selected.alternatives?.find(
                    (x) =>
                      `${x.provider}:${x.accountId}:${x.calendarId}:${x.id}` ===
                      e.target.value,
                  );
                  if (target) {
                    transcriptRequest.current++;
                    seriesRequest.current++;
                    setTranscript(null);
                    setSeriesEvent(null);
                    setScope("occurrence");
                    setSelected({
                      ...target,
                      alternatives: selected.alternatives,
                      meetingIds: selected.meetingIds,
                    });
                  }
                }}
              >
                {selected.alternatives
                  .filter((e) => refFor(e)?.canWrite)
                  .map((e) => (
                    <option
                      key={`${e.provider}:${e.accountId}:${e.calendarId}:${e.id}`}
                      value={`${e.provider}:${e.accountId}:${e.calendarId}:${e.id}`}
                    >
                      {refFor(e)?.name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <p>
            {selected.allDay ? selected.start.slice(0, 10) : `${zoneDay(selected.start, timeZone)} ${zoneTime(selected.start, timeZone)}`} — {selected.allDay ? selected.end.slice(0, 10) : `${zoneDay(selected.end, timeZone)} ${zoneTime(selected.end, timeZone)}`}
          </p>
          <p>{selected.location}</p>
          <p>{selected.description}</p>
          {selected.attendees?.map((a) => (
            <p key={a.email}>{a.name || a.email}</p>
          ))}
          {selected.conferenceUrl && (
            <a href={selected.conferenceUrl}>Открыть встречу</a>
          )}{" "}
          {refFor(selected)?.canWrite && (mayEditEvent(selected) || mayEditGuests(selected)) && onUpdate && (
            <button onClick={() => edit(selected)}>Изменить</button>
          )}{" "}
          {refFor(selected)?.canWrite && mayEditEvent(selected) && onDelete && (
            <>
              {selected.recurringEventId && (
                <label>
                  Область удаления{" "}
                  <select
                    value={scope}
                    onChange={(e) => {
                      const value = e.target.value as Mutation["scope"];
                      setScope(value);
                      setSeriesEvent(null);
                      const request = ++seriesRequest.current;
                      if (value === "series" && onGetSeries)
                        void onGetSeries(refFor(selected)!, selected)
                          .then((master) => {
                            if (request === seriesRequest.current)
                              setSeriesEvent(validateSeries(selected, master));
                          })
                          .catch((e) => {
                            if (request === seriesRequest.current)
                              setFailure(String(e));
                          });
                    }}
                  >
                    <option value="occurrence">Этот экземпляр</option>
                    <option
                      value="series"
                      disabled={selected.provider !== "google" || !onGetSeries}
                    >
                      Вся серия
                    </option>
                  </select>
                </label>
              )}
              {scope === "series" && seriesEvent && (
                <p>Серия готова к удалению</p>
              )}
              <button
                disabled={scope === "series" && !seriesEvent}
                onClick={async () => {
                  try {
                    await onDelete(
                      refFor(selected)!,
                      scope === "series" ? seriesEvent! : selected,
                      {
                        scope,
                        sendUpdates: notify,
                        originalStart: selected.originalStart,
                      },
                    );
                    setSelected(null);
                  } catch (e) {
                    setFailure(String(e));
                  }
                }}
              >
                Удалить
              </button>
            </>
          )}{" "}
          {onLink && (
            <button onClick={() => onLink(selected)}>Связать вручную</button>
          )}{" "}
          {onTranscript &&
            [
              ...new Set([
                ...(selected.meetingIds ?? []),
                ...(selected.meetingId ? [selected.meetingId] : []),
              ]),
            ].map((meetingId, i, all) => (
              <button
                key={meetingId}
                onClick={async () => {
                  const event = selected;
                  const request = ++transcriptRequest.current;
                  setTranscript(null);
                  setTranscriptStatus("Загрузка транскрипта…");
                  try {
                    const status = onTranscriptState
                      ? await onTranscriptState(meetingId)
                      : {
                          state: "ready" as const,
                          progress: null,
                          error: null,
                        };
                    if (request !== transcriptRequest.current) return;
                    if (status.state !== "ready") {
                      setTranscriptStatus(
                        status.state === "preparing"
                          ? `Транскрипт готовится${status.progress === null ? "" : `: ${Math.round(status.progress * 100)}%`}`
                          : status.state === "error"
                            ? `Ошибка транскрипта: ${status.error ?? "неизвестная ошибка"}`
                            : "Транскрипт недоступен",
                      );
                      return;
                    }
                    const lines = await onTranscript(meetingId);
                    if (request === transcriptRequest.current) {
                      setTranscript({ event, lines });
                      setTranscriptStatus("");
                    }
                  } catch (e) {
                    if (request === transcriptRequest.current)
                      setTranscriptStatus(
                        `Не удалось загрузить транскрипт: ${String(e)}`,
                      );
                  }
                }}
              >
                {all.length === 1
                  ? "Показать транскрипт"
                  : `Транскрипт встречи ${i + 1}`}
              </button>
            ))}
          {transcriptStatus && <p role="status">{transcriptStatus}</p>}
          <button
            onClick={() => {
              transcriptRequest.current++;
              seriesRequest.current++;
              setSelected(null);
            }}
          >
            Закрыть
          </button>
          {transcript?.event === selected && (
            <section>
              <h3>Транскрипт</h3>
              {transcript.lines.map((s) => (
                <p key={s.id}>
                  <strong>{s.speaker}</strong> {s.text}
                </p>
              ))}
            </section>
          )}
        </aside>
      )}
      {editing && (
        <section
          role="dialog"
          aria-label="Редактор события"
          className="rounded-lg border p-4"
        >
          <h2>{selected ? "Изменить событие" : "Новое событие"}</h2>
          {failure && <p role="alert">{failure}</p>}
          {lockedDraft && (
            <p>
              {calendars.find((c) => key(c) === calendarId)?.source ===
              "eventkit"
                ? "Результат создания не подтверждён. Повторный запрос ищет созданное событие; если оно не найдено, проверьте календарь Mac."
                : "Результат создания не подтверждён. Повторите исходный запрос, чтобы найти событие."}
            </p>
          )}
          <fieldset disabled={lockedDraft || saving}>
            <fieldset disabled={scope === 'series' && !seriesEvent}>
            <label>
              Название{" "}
              <input disabled={!!(editorScope.current === 'series' ? masterRef.current : editorTarget.current?.event) && !mayEditEvent((editorScope.current === 'series' ? masterRef.current : editorTarget.current?.event)!)} value={title} onChange={(e) => setTitle(e.target.value)} />
            </label>
            <label>
              {" "}
              Календарь{" "}
              <select
                value={calendarId}
                disabled={!!selected}
                onChange={(e) => setCalendarId(e.target.value)}
              >
                {calendars
                  .filter((c) => c.canWrite)
                  .map((c) => (
                    <option key={key(c)} value={key(c)}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              {" "}
              Весь день{" "}
              <input
                type="checkbox"
                disabled={!!(editorScope.current === 'series' ? masterRef.current : editorTarget.current?.event) && !mayEditEvent((editorScope.current === 'series' ? masterRef.current : editorTarget.current?.event)!)}
                checked={allDay}
                onChange={(e) => {
                  const checked = e.target.checked;
                  if (checked && start && end) {
                    const startDate = start.slice(0, 10);
                    const endDate = end.slice(0, 10);
                    setStart(startDate);
                    setEnd(endDate <= startDate || (end.length > 10 && end.slice(11, 16) !== '00:00') ? nextDate(endDate < startDate ? startDate : endDate) : endDate);
                  } else if (!checked && start && end) {
                    const lastDate = end.slice(0,10) === nextDate(start) ? start.slice(0,10) : end.slice(0,10);
                    setStart(`${start.slice(0,10)}T09:00`);
                    setEnd(`${lastDate}T10:00`);
                  }
                  setAllDay(checked);
                }}
              />
            </label>
            <label>
              {" "}
              Начало{" "}
              <input
                type={allDay ? "date" : "datetime-local"}
                disabled={!!(editorScope.current === 'series' ? masterRef.current : editorTarget.current?.event) && !mayEditEvent((editorScope.current === 'series' ? masterRef.current : editorTarget.current?.event)!)}
                value={allDay ? start.slice(0, 10) : start}
                onChange={(e) => setStart(e.target.value)}
              />
            </label>
            <label>
              {" "}
              Конец{" "}
              <input
                type={allDay ? "date" : "datetime-local"}
                disabled={!!(editorScope.current === 'series' ? masterRef.current : editorTarget.current?.event) && !mayEditEvent((editorScope.current === 'series' ? masterRef.current : editorTarget.current?.event)!)}
                value={allDay ? end.slice(0, 10) : end}
                onChange={(e) => setEnd(e.target.value)}
              />
            </label>
            <label>
              {" "}
              Гости через запятую{" "}
              <input
                disabled={
                  calendars.find((c) => key(c) === calendarId)?.source === "eventkit" || (!!editorTarget.current?.event && !mayEditGuests((editorScope.current === 'series' ? masterRef.current : editorTarget.current.event) ?? editorTarget.current.event))
                }
                value={guests}
                onChange={(e) => setGuests(e.target.value)}
              />
            </label>
            <label>
              {" "}
              Уведомления{" "}
              <select
                disabled={
                  calendars.find((c) => key(c) === calendarId)?.source ===
                  "eventkit"
                }
                value={notify}
                onChange={(e) =>
                  setNotify(e.target.value as Mutation["sendUpdates"])
                }
              >
                <option value="all">Всем</option>
                <option value="externalOnly">Внешним гостям</option>
                <option value="none">Не отправлять</option>
              </select>
            </label>
            </fieldset>
            {selected?.originalStart && (
              <label>
                {" "}
                Изменить{" "}
                <select
                  value={scope}
                  onChange={(e) => {
                    const value = e.target.value as Mutation["scope"];
                    editorReady.current = false;
                    setSeriesError(false);
                    editorFields.current[editorScope.current] = {title, start, end, guests, allDay};
                    editorScope.current = value;
                    setScope(value);
                    setSeriesEvent(null);
                    const request = ++seriesRequest.current;
                    const revision = editorRevision.current;
                    const target = editorTarget.current;
                    if (value === 'occurrence') {
                      const fields = editorFields.current.occurrence;
                      if (fields) applyFields(fields);
                      return;
                    }
                    if (masterRef.current && editorFields.current.series) {
                      setSeriesEvent(masterRef.current);
                      applyFields(editorFields.current.series);
                      return;
                    }
                    if (value === "series" && target?.event && target.calendar && onGetSeries)
                      void onGetSeries(target.calendar, target.event)
                        .then((master) => {
                          if (request !== seriesRequest.current || revision !== editorRevision.current || !editingRef.current || editorScope.current !== 'series') return;
                          const snapshot = structuredClone(validateSeries(target.event!, master));
                          masterRef.current = snapshot;
                          editorFields.current.series = fieldsFor(snapshot);
                          setSeriesEvent(snapshot);
                          applyFields(editorFields.current.series);
                        })
                        .catch((e) => {
                          if (request === seriesRequest.current && revision === editorRevision.current) {
                            setSeriesError(true);
                            setFailure(String(e));
                          }
                        });
                  }}
                >
                  <option value="occurrence">Этот экземпляр</option>
                  <option
                    value="series"
                    disabled={selected?.provider !== "google" || !onGetSeries || !mayEditEvent(selected)}
                  >
                    Всю серию
                  </option>
                </select>
              </label>
            )}
            {scope === "series" && (
              <p>
                {seriesEvent
                  ? `Серия: ${seriesEvent.title}`
                  : seriesError ? "Не удалось загрузить серию. Выберите экземпляр или отмените редактирование." : "Загрузка серии…"}
              </p>
            )}
          </fieldset>
          <button disabled={saving || (scope === 'series' && !seriesEvent)} onClick={() => void save()}>
            {lockedDraft ? "Повторить исходный запрос" : "Сохранить"}
          </button>
          <button
            disabled={saving || lockedDraft}
            onClick={() => { editingRef.current = false; editorRevision.current++; seriesRequest.current++; editorTarget.current = null; setEditing(false); }}
          >
            Отмена
          </button>
          {lockedDraft &&
            calendars.find((c) => key(c) === calendarId)?.source ===
              "eventkit" && (
              <button
                onClick={() => {
                  pendingDraft.current = null;
                  setLockedDraft(false);
                  editingRef.current = false; editorRevision.current++; seriesRequest.current++; editorTarget.current = null;
                  setEditing(false);
                }}
              >
                Закрыть после проверки календаря
              </button>
            )}
        </section>
      )}
    </main>
  );
}
