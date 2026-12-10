// @vitest-environment jsdom
import { it, expect, vi } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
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
