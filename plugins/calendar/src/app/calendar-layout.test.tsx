// @vitest-environment jsdom
import React from 'react';
import { it, expect, vi } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { CalendarPage } from './calendar-page';
it('показывает часовую неделю и открывает событие в повестке', () => {
  const onRange = vi.fn();
  render(<CalendarPage initialDate={new Date(2026, 11, 10, 12)} onRange={onRange} calendars={[{ source: 'google', accountId: 'a', calendarId: 'c', name: 'Работа', canRead: true, canWrite: false }]} events={[{ provider: 'google', accountId: 'a', calendarId: 'c', id: 'e', title: 'Встреча', start: '2026-12-10T09:30:00', end: '2026-12-10T10:30:00', allDay: false }]} />);
  expect(screen.getByText('09:00')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Повестка' }));
  fireEvent.click(screen.getByRole('button', { name: /Встреча/ }));
  expect(screen.getByLabelText('Карточка события')).toBeTruthy();
  expect(onRange).toHaveBeenCalled();
});

it('размещает пересечения и ночные события внутри сетки', () => {
  const base = { provider: 'google' as const, accountId: 'a', calendarId: 'c', allDay: false };
  const events = [
    { ...base, id: 'a', title: 'Первое', start: '2026-12-10T09:00:00', end: '2026-12-10T11:00:00' },
    { ...base, id: 'b', title: 'Второе', start: '2026-12-10T10:00:00', end: '2026-12-10T12:00:00' },
    { ...base, id: 'c', title: 'Ночное', start: '2026-12-10T23:00:00', end: '2026-12-11T01:00:00' },
  ];
  const { container } = render(<CalendarPage initialDate={new Date(2026, 11, 10)} events={events} />);
  const first = container.querySelectorAll('.calendar-week-event')[0] as HTMLButtonElement;
  const second = container.querySelectorAll('.calendar-week-event')[1] as HTMLButtonElement;
  expect(first.style.left).not.toBe(second.style.left);
  expect(first.style.color).not.toBe('');
  expect(container.querySelector('.calendar-week-grid')?.getAttribute('style')).toContain('repeat(24, var(--calendar-hour-height, 32px))');
  const night = within(container.querySelector<HTMLElement>('.calendar-week-grid')!).getAllByRole('button', { name: /Ночное/ });
  expect(night).toHaveLength(2);
  expect((night[0] as HTMLElement).style.top).toBe('95.83333333333334%');
  expect((night[1] as HTMLElement).style.top).toBe('0%');
});

it('разводит повторяющийся осенью местный час по колонкам', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'Europe/Madrid';
  try {
    const base = { provider: 'google' as const, accountId: 'a', calendarId: 'c', allDay: false };
    const events = [
      { ...base, id: 'a', title: 'Первый час', start: '2026-10-25T02:10:00+02:00', end: '2026-10-25T02:40:00+02:00' },
      { ...base, id: 'b', title: 'Второй час', start: '2026-10-25T02:10:00+01:00', end: '2026-10-25T02:40:00+01:00' },
    ];
    const { container } = render(<CalendarPage initialDate={new Date(2026, 9, 25)} events={events} />);
    const buttons = container.querySelectorAll<HTMLElement>('.calendar-week-event');
    expect(buttons).toHaveLength(2);
    expect(buttons[0].style.top).toBe(buttons[1].style.top);
    expect(buttons[0].style.left).not.toBe(buttons[1].style.left);
  } finally { process.env.TZ = previous; }
});

it('открывает настройки Google при первом запуске и показывает источник календаря', () => {
  const connect = vi.fn();
  const { container } = render(<CalendarPage firstRun onConnectGoogle={connect} calendars={[{ source: 'google', accountId: 'a', calendarId: 'c', name: 'Работа', canRead: true, canWrite: false }]} />);
  fireEvent.click(screen.getByRole('button', { name: 'Подключить Google' }));
  expect(connect).toHaveBeenCalledOnce();
  expect(container.querySelector('.calendar-settings')).toHaveProperty('open', true);
  const filters = container.querySelector('.calendar-filters') as HTMLDetailsElement;
  fireEvent.click(filters.querySelector('summary')!);
  expect(filters.textContent).toContain('Google');
  expect(within(filters).getByRole('checkbox', { name: /Работа/ })).toBeTruthy();
});

it('сортирует повестку по моменту начала с учётом часовых поясов', () => {
  const base = { provider: 'google' as const, accountId: 'a', calendarId: 'c', allDay: false };
  const events = [
    { ...base, id: 'later', title: 'Позже', start: '2026-12-10T09:00:00+01:00', end: '2026-12-10T09:30:00+01:00' },
    { ...base, id: 'early', title: 'Раньше', start: '2026-12-10T10:00:00+03:00', end: '2026-12-10T11:00:00+03:00' },
  ];
  const {container} = render(<CalendarPage initialDate={new Date(2026, 11, 10)} events={events} />);
  fireEvent.click(container.querySelector('button[aria-pressed=false]')!);
  expect(Array.from(container.querySelectorAll('.calendar-agenda-row strong')).map(e => e.textContent)).toEqual(['Раньше', 'Позже']);
});

it('показывает все часы и выделяет рабочее время только в будни', () => {
  const { container } = render(<CalendarPage initialDate={new Date(2026, 11, 10)} />);
  expect(container.querySelectorAll('.calendar-week-hour')).toHaveLength(24);
  expect(container.querySelector('.calendar-week-hour')?.textContent).toBe('00:00');
  expect(container.querySelectorAll('.calendar-week-hour')[23].textContent).toBe('23:00');
  expect(container.querySelectorAll('.calendar-week-cell--workday')).toHaveLength(5);
  expect(container.textContent).toContain('Рабочее время: пн–пт, 09:00–17:00');
});

it('переключает часовой пояс и запрашивает границы недели в выбранной зоне', async () => {
  const onRange = vi.fn();
  const { container } = render(<CalendarPage initialDate={new Date(2026, 11, 10)} onRange={onRange} />);
  fireEvent.change(within(container).getByLabelText('Часовой пояс'), { target: { value: 'Europe/Moscow' } });
  expect(onRange).toHaveBeenLastCalledWith('2026-12-06T21:00:00.000Z', '2026-12-13T21:00:00.000Z');
});

it('группирует плотные встречи и открывает выбранную карточку', () => {
  const base = { provider: 'google' as const, accountId: 'a', calendarId: 'c', allDay: false };
  const events = ['Первая', 'Вторая', 'Третья'].map((title, i) => ({ ...base, id: String(i), title, start: '2026-12-10T09:00:00Z', end: '2026-12-10T10:00:00Z' }));
  const { container } = render(<CalendarPage initialDate={new Date(2026, 11, 10)} events={events} calendars={[{ source: 'google', accountId: 'a', calendarId: 'c', name: 'Команда', canRead: true, canWrite: false }]} />);
  fireEvent.click(within(container).getByRole('button', { name: /3 встречи/ }));
  const dialog = within(container).getByRole('dialog');
  expect(within(dialog).getAllByText('Команда')).toHaveLength(3);
  fireEvent.click(within(dialog).getByRole('button', { name: /Вторая/ }));
  expect(within(container).getByLabelText('Карточка события').textContent).toContain('Вторая');
});
