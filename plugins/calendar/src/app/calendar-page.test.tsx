// @vitest-environment jsdom
import React from "react";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CalendarPage } from "./calendar-page";
afterEach(cleanup);
it("предлагает подключить Mac или пропустить первый запуск", () => {
  const connect = vi.fn(),
    skip = vi.fn();
  render(
    <CalendarPage
      calendars={[]}
      events={[]}
      firstRun
      onConnectMac={connect}
      onSkip={skip}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Подключить Mac" }));
  fireEvent.click(screen.getByRole("button", { name: "Пропустить" }));
  expect(connect).toHaveBeenCalledOnce();
  expect(skip).toHaveBeenCalledOnce();
});
it("переходит к событию и показывает транскрипт по запросу", async () => {
  const transcript = vi
    .fn()
    .mockResolvedValue([{ id: 1, speaker: "Анна", text: "Привет" }]);
  render(
    <CalendarPage
      calendars={[
        {
          source: "google",
          accountId: "a",
          calendarId: "c",
          name: "Работа",
          canRead: true,
          canWrite: true,
        },
      ]}
      events={[
        {
          provider: "google", canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
          accountId: "a",
          calendarId: "c",
          id: "e",
          title: "Планирование",
          start: "2026-12-09T10:00:00",
          end: "2026-12-09T11:00:00",
          allDay: false,
          meetingId: "m",
        },
      ]}
      initialDate={new Date(2026, 11, 9)}
      onTranscript={transcript}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Планирование/ }));
  fireEvent.click(screen.getByRole("button", { name: "Показать транскрипт" }));
  expect(await screen.findByText("Привет")).toBeTruthy();
  expect(transcript).toHaveBeenCalledWith("m");
});
it("выбирает календарь для внеплановых встреч", () => {
  const choose = vi.fn();
  render(
    <CalendarPage
      calendars={[
        {
          source: "google",
          accountId: "a",
          calendarId: "c",
          name: "Работа",
          canRead: true,
          canWrite: true,
        },
      ]}
      events={[]}
      onMeetingCalendar={choose}
    />,
  );
  fireEvent.change(screen.getByLabelText("Календарь для внеплановых встреч"), {
    target: { value: "google:a:c" },
  });
  expect(choose).toHaveBeenCalledWith(
    expect.objectContaining({ calendarId: "c" }),
  );
});
it("передаёт OAuth данные только при явном подключении", async () => {
  const connect = vi.fn().mockResolvedValue(undefined);
  render(<CalendarPage calendars={[]} events={[]} onOAuth={connect} />);
  fireEvent.click(screen.getByText("Отдельное подключение Google"));
  fireEvent.change(screen.getByLabelText("Адрес Google"), {
    target: { value: "person@example.test" },
  });
  fireEvent.change(screen.getByLabelText("Client ID"), {
    target: { value: "client" },
  });
  fireEvent.change(screen.getByLabelText("Client Secret"), {
    target: { value: "secret" },
  });
  expect(connect).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Начать OAuth" }));
  expect(connect).toHaveBeenCalledWith({
    accountId: "person@example.test",
    clientId: "client",
    clientSecret: "secret",
  });
});
it("не показывает поздний транскрипт другого события", async () => {
  let finish!: (
    value: Array<{ id: number; speaker: string; text: string }>,
  ) => void;
  const transcript = vi.fn(
    () =>
      new Promise<Array<{ id: number; speaker: string; text: string }>>(
        (resolve) => {
          finish = resolve;
        },
      ),
  );
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const base = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "a",
    calendarId: "c",
    start: "2026-12-09T10:00:00",
    end: "2026-12-09T11:00:00",
    allDay: false,
  };
  render(
    <CalendarPage
      calendars={[c]}
      events={[
        { ...base, id: "a", title: "Первая", meetingId: "ma" },
        { ...base, id: "b", title: "Вторая", meetingId: "mb" },
      ]}
      initialDate={new Date(2026, 11, 9)}
      onTranscript={transcript}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Первая/ }));
  fireEvent.click(screen.getByRole("button", { name: "Показать транскрипт" }));
  fireEvent.click(screen.getByRole("button", { name: /Вторая/ }));
  finish([{ id: 1, speaker: "А", text: "Чужой текст" }]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByText("Чужой текст")).toBeNull();
});
it("позволяет выбрать источник записи объединённого события", () => {
  const c1 = {
    source: "google" as const,
    accountId: "a",
    calendarId: "g",
    name: "Google",
    canRead: true,
    canWrite: true,
  };
  const c2 = {
    source: "eventkit" as const,
    accountId: "a",
    calendarId: "m",
    name: "Mac",
    canRead: true,
    canWrite: true,
  };
  const event = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "a",
    calendarId: "g",
    id: "g1",
    title: "Общее",
    start: "2026-12-09T10:00:00",
    end: "2026-12-09T11:00:00",
    allDay: false,
  };
  const mac = {
    ...event,
    provider: "eventkit" as const,
    calendarId: "m",
    id: "m1",
  };
  render(
    <CalendarPage
      calendars={[c1, c2]}
      events={[{ ...event, alternatives: [event, mac] }]}
      initialDate={new Date(2026, 11, 9)}
      onUpdate={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Общее/ }));
  fireEvent.change(screen.getByLabelText("Источник записи"), {
    target: { value: "eventkit:a:m:m1" },
  });
  expect(
    (screen.getByLabelText("Источник записи") as HTMLSelectElement).value,
  ).toBe("eventkit:a:m:m1");
});
it("передаёт выбранную вручную связь календарей", () => {
  const link = vi.fn();
  const a = {
    source: "google" as const,
    accountId: "a",
    calendarId: "g",
    name: "Google",
    canRead: true,
    canWrite: true,
  };
  const b = {
    source: "eventkit" as const,
    accountId: "a",
    calendarId: "m",
    name: "Mac",
    canRead: true,
    canWrite: true,
  };
  render(
    <CalendarPage calendars={[a, b]} events={[]} onLinkCalendars={link} />,
  );
  fireEvent.change(screen.getByLabelText("Первый календарь"), {
    target: { value: "google:a:g" },
  });
  fireEvent.change(screen.getByLabelText("Второй календарь"), {
    target: { value: "eventkit:a:m" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Связать календари" }));
  expect(link).toHaveBeenCalledWith(a, b);
});
it("показывает последний выбранный транскрипт при обратном порядке ответов", async () => {
  const pending: Record<
    string,
    (v: Array<{ id: number; speaker: string; text: string }>) => void
  > = {};
  const transcript = vi.fn(
    (id: string) =>
      new Promise<Array<{ id: number; speaker: string; text: string }>>(
        (resolve) => {
          pending[id] = resolve;
        },
      ),
  );
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const event = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "a",
    calendarId: "c",
    id: "e",
    title: "Встреча",
    start: "2026-12-09T10:00:00",
    end: "2026-12-09T11:00:00",
    allDay: false,
    meetingIds: ["a", "b"],
  };
  render(
    <CalendarPage
      calendars={[c]}
      events={[event]}
      initialDate={new Date(2026, 11, 9)}
      onTranscript={transcript}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Встреча/ }));
  fireEvent.click(screen.getByRole("button", { name: "Транскрипт встречи 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Транскрипт встречи 2" }));
  pending.b([{ id: 2, speaker: "B", text: "Второй" }]);
  expect(await screen.findByText("Второй")).toBeTruthy();
  pending.a([{ id: 1, speaker: "A", text: "Первый" }]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.queryByText("Первый")).toBeNull();
  expect(screen.getByText("Второй")).toBeTruthy();
});
it("передаёт master при редактировании всей серии", async () => {
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const instance = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "a",
    calendarId: "c",
    id: "i",
    recurringEventId: "master",
    originalStart: "2026-12-09T10:00:00Z",
    title: "Серия",
    start: "2026-12-09T10:00:00Z",
    end: "2026-12-09T11:00:00Z",
    allDay: false,
    version: "instance",
  };
  const master = {
    ...instance,
    id: "master",
    recurringEventId: undefined,
    originalStart: undefined,
    version: "master-version",
  };
  const update = vi.fn().mockResolvedValue(undefined);
  render(
    <CalendarPage
      calendars={[c]}
      events={[instance]}
      initialDate={new Date(2026, 11, 9)}
      onGetSeries={async () => master}
      onUpdate={update}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Серия/ }));
  fireEvent.click(screen.getByRole("button", { name: "Изменить" }));
  fireEvent.change(screen.getByLabelText("Изменить"), {
    target: { value: "series" },
  });
  expect(await screen.findByText("Серия: Серия")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await vi.waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      c,
      expect.objectContaining({ id: "master", version: "master-version" }),
      expect.objectContaining({
        mutation: expect.objectContaining({ scope: "series" }),
      }),
    ),
  );
});
it("при удалении серии использует версию master", async () => {
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const instance = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "a",
    calendarId: "c",
    id: "i",
    recurringEventId: "master",
    originalStart: "2026-12-09T10:00:00Z",
    title: "Серия",
    start: "2026-12-09T10:00:00Z",
    end: "2026-12-09T11:00:00Z",
    allDay: false,
    version: "instance",
  };
  const master = {
    ...instance,
    id: "master",
    recurringEventId: undefined,
    originalStart: undefined,
    version: "master-version",
  };
  const remove = vi.fn().mockResolvedValue(undefined);
  render(
    <CalendarPage
      calendars={[c]}
      events={[instance]}
      initialDate={new Date(2026, 11, 9)}
      onGetSeries={async () => master}
      onDelete={remove}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Серия/ }));
  fireEvent.change(screen.getByLabelText("Область удаления"), {
    target: { value: "series" },
  });
  expect(await screen.findByText("Серия готова к удалению")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Удалить" }));
  await vi.waitFor(() =>
    expect(remove).toHaveBeenCalledWith(
      c,
      expect.objectContaining({ id: "master", version: "master-version" }),
      expect.objectContaining({ scope: "series" }),
    ),
  );
});
it("показывает одно событие зеркал и изменяет один выбранный источник", async () => {
  const { aggregateAgenda } = await import("../core/agenda");
  const g = {
    source: "google" as const,
    accountId: "g",
    calendarId: "g",
    name: "Google",
    canRead: true,
    canWrite: true,
  };
  const m = {
    source: "eventkit" as const,
    accountId: "m",
    calendarId: "m",
    name: "Mac",
    canRead: true,
    canWrite: true,
  };
  const a = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "g",
    calendarId: "g",
    id: "g1",
    iCalUID: "uid",
    originalStart: "2026-12-09T10:00:00Z",
    title: "Общее",
    start: "2026-12-09T10:00:00Z",
    end: "2026-12-09T11:00:00Z",
    allDay: false,
  };
  const b = {
    ...a,
    provider: "eventkit" as const,
    accountId: "m",
    calendarId: "m",
    id: "m1",
  };
  const agenda = aggregateAgenda(
    [a, b],
    [g, m],
    [{ left: g, right: m }],
    {},
    [],
    [],
    [g, m],
  );
  expect(agenda.cards).toHaveLength(1);
  const card = agenda.cards[0];
  const update = vi.fn().mockResolvedValue(undefined);
  render(
    <CalendarPage
      calendars={[g, m]}
      events={[
        {
          ...card.displayEvent,
          alternatives: card.events,
          writeTarget: card.writeEvent,
        },
      ]}
      initialDate={new Date(2026, 11, 9)}
      onUpdate={update}
    />,
  );
  expect(screen.getAllByRole("button", { name: /Общее/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: /Общее/ }));
  fireEvent.click(screen.getByRole("button", { name: "Изменить" }));
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][0].source).toBe("google");
  expect(update.mock.calls[0][1].id).toBe("g1");
});
it("не меняет время и часовой пояс при переименовании", async () => {
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const event = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "a",
    calendarId: "c",
    id: "e",
    title: "Исходное",
    start: "2026-12-09T10:00:30+03:00",
    end: "2026-12-09T11:00:30+03:00",
    timeZone: "Europe/Moscow",
    allDay: false,
  };
  const update = vi.fn().mockResolvedValue(undefined);
  render(
    <CalendarPage
      calendars={[c]}
      events={[event]}
      initialDate={new Date(2026, 11, 9)}
      onUpdate={update}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Исходное/ }));
  fireEvent.click(screen.getByRole("button", { name: "Изменить" }));
  fireEvent.change(screen.getByLabelText("Название"), {
    target: { value: "Новое" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await vi.waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      c,
      event,
      expect.objectContaining({ title: "Новое" }),
    ),
  );
});
it("показывает что транскрипт ещё готовится, не запрашивая сегменты", async () => {
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const event = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "a",
    calendarId: "c",
    id: "e",
    title: "Встреча",
    start: "2026-12-09T10:00:00",
    end: "2026-12-09T11:00:00",
    allDay: false,
    meetingId: "m",
  };
  const transcript = vi.fn();
  render(
    <CalendarPage
      calendars={[c]}
      events={[event]}
      initialDate={new Date(2026, 11, 9)}
      onTranscript={transcript}
      onTranscriptState={async () => ({
        state: "preparing",
        progress: 0.4,
        error: null,
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /Встреча/ }));
  fireEvent.click(screen.getByRole("button", { name: "Показать транскрипт" }));
  expect(await screen.findByText("Транскрипт готовится: 40%")).toBeTruthy();
  expect(transcript).not.toHaveBeenCalled();
});
it("повтор создания использует тот же ключ черновика", async () => {
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const create = vi
    .fn()
    .mockRejectedValueOnce(Error("потерян ответ"))
    .mockResolvedValueOnce({status:"created"});
  render(
    <CalendarPage
      calendars={[c]}
      events={[]}
      initialDate={new Date(2026, 11, 9)}
      onCreate={create}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "+ Событие" }));
  fireEvent.change(screen.getByLabelText("Название"), {
    target: { value: "Встреча" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await screen.findByText("потерян ответ");
  fireEvent.click(
    screen.getByRole("button", { name: "Повторить исходный запрос" }),
  );
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[0][1].idempotencyKey).toBeTruthy();
  expect(create.mock.calls[1][1].idempotencyKey).toBe(
    create.mock.calls[0][1].idempotencyKey,
  );
});
it("не предлагает приглашения для календаря Mac", () => {
  const c = {
    source: "eventkit" as const,
    accountId: "mac",
    calendarId: "c",
    name: "Mac",
    canRead: true,
    canWrite: true,
  };
  render(
    <CalendarPage
      calendars={[c]}
      events={[]}
      initialDate={new Date(2026, 11, 9)}
      onCreate={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "+ Событие" }));
  expect(
    (screen.getByLabelText("Гости через запятую") as HTMLInputElement).disabled,
  ).toBe(true);
  expect(
    (screen.getByLabelText("Уведомления") as HTMLSelectElement).disabled,
  ).toBe(true);
});
it("показывает событие по локальной дате и времени", () => {
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const event = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "a",
    calendarId: "c",
    id: "e",
    title: "Ночной звонок",
    start: "2026-12-08T23:30:00Z",
    end: "2026-12-09T00:30:00Z",
    allDay: false,
  };
  render(
    <CalendarPage
      calendars={[c]}
      events={[event]}
      initialDate={new Date(2026, 11, 9)}
    />,
  );
  expect(screen.getByRole("button", { name: /Ночной звонок/ })).toBeTruthy();
});
it("после неопределённого создания блокирует изменения исходного черновика", async () => {
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const create = vi
    .fn()
    .mockRejectedValueOnce(Error("потерян ответ"))
    .mockResolvedValueOnce({status:"created"});
  render(
    <CalendarPage
      calendars={[c]}
      events={[]}
      initialDate={new Date(2026, 11, 9)}
      onCreate={create}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "+ Событие" }));
  fireEvent.change(screen.getByLabelText("Название"), {
    target: { value: "Оригинал" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await screen.findByText("потерян ответ");
  expect(screen.getByLabelText("Название").matches(":disabled")).toBe(true);
  fireEvent.click(
    screen.getByRole("button", { name: "Повторить исходный запрос" }),
  );
  await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1][1]).toEqual(create.mock.calls[0][1]);
});
it("не отправляет гостей повторно при переименовании", async () => {
  const c = {
    source: "google" as const,
    accountId: "a",
    calendarId: "c",
    name: "Работа",
    canRead: true,
    canWrite: true,
  };
  const event = {
    provider: "google" as const, canEditEvent: true, canAddGuests: true, canRemoveGuests: true,
    accountId: "a",
    calendarId: "c",
    id: "e",
    title: "До",
    start: "2026-12-09T10:00:00Z",
    end: "2026-12-09T11:00:00Z",
    allDay: false,
    attendees: [{ email: "guest@example.test" }],
  };
  const update = vi.fn().mockResolvedValue(undefined);
  render(
    <CalendarPage
      calendars={[c]}
      events={[event]}
      initialDate={new Date(2026, 11, 9)}
      onUpdate={update}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /До/ }));
  fireEvent.click(screen.getByRole("button", { name: "Изменить" }));
  expect(
    (screen.getByLabelText("Календарь") as HTMLSelectElement).disabled,
  ).toBe(true);
  fireEvent.change(screen.getByLabelText("Название"), {
    target: { value: "После" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await vi.waitFor(() => expect(update).toHaveBeenCalled());
  expect(update.mock.calls[0][2]).not.toHaveProperty("attendees");
  expect(
    (screen.queryByLabelText("Календарь") as HTMLSelectElement | null)
      ?.disabled ?? true,
  ).toBe(true);
});
it("синхронно отклоняет двойное сохранение", async () => {
  const c = {
    source: "eventkit" as const,
    accountId: "mac",
    calendarId: "c",
    name: "Mac",
    canRead: true,
    canWrite: true,
  };
  let done!: () => void;
  const create = vi.fn(
    () =>
      new Promise<{status:"created"}>((resolve) => {
        done = () => resolve({status:"created"});
      }),
  );
  render(
    <CalendarPage
      calendars={[c]}
      events={[]}
      initialDate={new Date(2026, 11, 9)}
      onCreate={create}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "+ Событие" }));
  fireEvent.change(screen.getByLabelText("Название"), {
    target: { value: "Встреча" },
  });
  const save = screen.getByRole("button", { name: "Сохранить" });
  fireEvent.click(save);
  fireEvent.click(save);
  expect(create).toHaveBeenCalledTimes(1);
  done();
});
it('показывает продолжающееся многодневное событие на следующий день',()=>{
 const c={source:'google' as const,accountId:'a',calendarId:'c',name:'Работа',canRead:true,canWrite:true};const event={provider:'google' as const,accountId:'a',calendarId:'c',id:'e',title:'Отпуск',start:'2026-12-08',end:'2026-12-11',allDay:true};render(<CalendarPage calendars={[c]} events={[event]} initialDate={new Date(2026,11,9)}/>);expect(within(document.querySelector('.calendar-week-allday')!).getAllByRole('button',{name:/Отпуск/})).toHaveLength(3);
});
it('сохраняет неизменённый повторный час при редактировании в выбранной зоне', async () => {
  localStorage.setItem('calendar.timeZone', 'Europe/Madrid');
  const c = { source: 'google' as const, accountId: 'a', calendarId: 'c', name: 'Работа', canRead: true, canWrite: true };
  const event = { provider: 'google' as const, accountId: 'a', calendarId: 'c', id: 'repeat', title: 'Повтор', start: '2026-10-25T02:10:00+01:00', end: '2026-10-25T02:40:00+01:00', timeZone: 'Europe/Moscow', allDay: false, canEditEvent: true };
  const update = vi.fn().mockResolvedValue(undefined);
  render(<CalendarPage calendars={[c]} events={[event]} initialDate={new Date(2026, 9, 25)} onUpdate={update} />);
  fireEvent.click(screen.getByRole('button', { name: /Повтор/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Изменить' }));
  expect(screen.getByLabelText('Начало')).toHaveProperty('value', '2026-10-25T02:10');
  expect(screen.getByLabelText('Часовой пояс')).toHaveProperty('disabled', true);
  fireEvent.change(screen.getByLabelText('Название'), { target: { value: 'Новое' } });
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }));
  await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
  expect(update.mock.calls[0][2]).not.toHaveProperty('start');
  expect(update.mock.calls[0][2]).not.toHaveProperty('end');
  expect(update.mock.calls[0][2]).not.toHaveProperty('timeZone');
  localStorage.removeItem('calendar.timeZone');
});
