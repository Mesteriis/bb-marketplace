// @vitest-environment jsdom
import { it, expect, vi, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import React from 'react';
const call = vi.fn(async (name: string) => ({ preferences: { firstRun: false, googleAccountId: 'saved', meetingCalendar: '' }, mailAccounts: [{ accountId: 'saved' }], hiddenCalendars: [], calendars: { calendars: [], failures: [] }, calendarLinks: [], dismissedCalendarLinks: [], uncertainLinks: [] } as Record<string, unknown>)[name]);
vi.mock('@get-bb/plugin-sdk/app', () => ({ useRpc: () => ({ call }), useBbNavigate: () => ({}), definePluginApp: () => ({}) }));
import { CalendarPanel } from './app';
it('loads saved account and refreshes the panel', async () => {
  render(<CalendarPanel />);
  await waitFor(() => expect(screen.getByLabelText('Аккаунт Google из Mail')).toHaveProperty('value', 'saved'));
  fireEvent.click(screen.getByRole('button', { name: 'Обновить календарь' }));
  await waitFor(() => expect(call.mock.calls.filter(([name]) => name === 'mailAccounts').length).toBe(2));
});

afterEach(() => { cleanup(); vi.clearAllMocks(); });
it('renders calendars when the Mail account picker is unavailable', async () => {
  const original = call.getMockImplementation()!;
  const mac = { source: 'eventkit', accountId: 'mac', calendarId: 'local', name: 'Личные встречи', canRead: true, canWrite: true };
  call.mockImplementation(async (name) => {
    if (name === 'mailAccounts') throw Error('Mail недоступен');
    if (name === 'calendars') return { calendars: [mac], failures: [] };
    if (name === 'events') return { events: [] };
    return original(name);
  });
  try {
    render(<CalendarPanel />);
    fireEvent.click(screen.getByText('Календари', {selector: 'summary'}));
    await screen.findByRole('checkbox', {name: /Личные встречи/});
    await waitFor(() => expect(call.mock.calls.some(([name]) => name === 'events')).toBe(true));
  } finally { call.mockImplementation(original); }
});
