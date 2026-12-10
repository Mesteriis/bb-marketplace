import { it, expect, vi } from 'vitest';
import { mailAccountLabels } from './mail-account-labels';
it('resolves each primary email independently and hides opaque IDs on failure', async () => {
  const token = vi.fn(async (id: string) => { if (id === 'broken') throw Error('secret'); return { accessToken: id }; });
  const request = vi.fn(async (_url: string, init: RequestInit) => new Response(JSON.stringify({ id: (init.headers as Record<string, string>).Authorization === 'Bearer one' ? 'one@example.invalid' : 'opaque' })));
  expect(await mailAccountLabels(['one', 'two', 'broken'], token, request as typeof fetch)).toEqual([{ accountId: 'one', label: 'one@example.invalid' }, { accountId: 'two', label: 'Аккаунт Google 2' }, { accountId: 'broken', label: 'Аккаунт Google 3' }]);
});
