export async function mailAccountLabels(accountIds: string[], token: (id: string) => Promise<{ accessToken: string } | null>, request: typeof fetch = fetch) {
  return Promise.all(accountIds.map(async (accountId, index) => {
    let label = `Аккаунт Google ${index + 1}`;
    try {
      const credential = await token(accountId);
      if (credential) {
        const response = await request('https://www.googleapis.com/calendar/v3/users/me/calendarList/primary', { headers: { Authorization: `Bearer ${credential.accessToken}` } });
        if (response.ok) {
          const body: unknown = await response.json();
          const id = (body as { id?: unknown })?.id;
          if (typeof id === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id)) label = id;
        }
      }
    } catch { /* An unavailable account does not block the others. */ }
    return { accountId, label };
  }));
}
