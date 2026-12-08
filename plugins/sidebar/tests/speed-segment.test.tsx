// @vitest-environment jsdom
import { afterEach, expect, test } from 'vitest';
import { cleanup, waitFor } from '@testing-library/react';
import { loadPluginApp, renderSlot } from '@get-bb/plugin-sdk/testing/app';
import app from '../app';

afterEach(cleanup);

let seq = 0;
const ev = (type: string, createdAt: number, data: Record<string, unknown> = {}) => ({ seq: ++seq, type, createdAt, data });

// 830 output tokens over the 10 s the model wrote: exactly 83 tok/s
const EXACT_83 = [
  ev('turn/started', 0),
  ev('item/agentMessage/delta', 10_000, { itemId: 'a', delta: 'x'.repeat(1000) }),
  ev('thread/tokenUsage/updated', 10_100, { tokenUsage: { last: { outputTokens: 830 } } }),
  ev('turn/completed', 10_100),
];

async function mountSegment(events: ReturnType<typeof ev>[], settings: Record<string, string | number | boolean> = {}, composer: { threadId: string; isRunning: boolean } = { threadId: 't1', isRunning: false }) {
  const definition = await loadPluginApp(() => Promise.resolve({ default: app }));
  const segment = definition.threadContextSegments.find(s => s.id === 'speed');
  expect(segment).toBeDefined();
  const view = renderSlot({ component: segment!.summary }, {
    threadId: 't1', projectId: 'p1', environment: null, segments: [], isExpanded: false, onToggle: () => {},
  }, {
    settings,
    composer: { scope: { kind: 'thread', threadId: composer.threadId }, isRunning: composer.isRunning },
    sdk: { subscribe: () => () => {}, threads: { events: { list: async (q: { order?: string; afterSeq?: string }) => {
    const rows = events.filter(e => e.seq > Number(q.afterSeq ?? 0));
    return (q.order === 'desc' ? [...rows].reverse() : rows) as never;
  } } } },
  });
  return { definition, segment: segment!, view };
}

test('the speed figure no longer sits in the composer action row', async () => {
  const definition = await loadPluginApp(() => Promise.resolve({ default: app }));
  const actions = definition.composerCustomizations.flatMap(c => c.actions ?? []);
  expect(actions.map(a => a.id)).not.toContain('speed');
  expect(actions).toEqual([]);
});

test('the speed figure is a segment of the row under the composer', async () => {
  const { segment } = await mountSegment([]);
  expect(segment.group).toBe('4_speed');
});

test('the segment shows "83 tok/s" at 83 tokens per second', async () => {
  const { view } = await mountSegment(EXACT_83);
  await waitFor(() => expect(view.container.textContent).toBe('83 tok/s'));
  expect(view.container.querySelector('[data-icon="Zap"]')).not.toBeNull();
});

test('the segment draws nothing without a speed', async () => {
  const { view } = await mountSegment([]);
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(view.container.textContent).toBe('');
  expect(view.container.querySelector('[data-icon]')).toBeNull();
});

test('the segment draws nothing when the speed setting is off', async () => {
  const { view } = await mountSegment(EXACT_83, { speed: false });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(view.container.textContent).toBe('');
});

const LIVE = [ev('turn/started', 0), ev('item/started', 3000, { item: { type: 'agentMessage', id: 'a' } }), ev('item/agentMessage/delta', 4000, { itemId: 'a', delta: 'x'.repeat(400) })];

test('the figure is bright while this thread writes, dim when another thread runs', async () => {
  const mine = await mountSegment(LIVE, {}, { threadId: 't1', isRunning: true });
  await waitFor(() => expect(mine.view.container.textContent).toContain('tok/s'));
  expect(mine.view.container.querySelector('span.text-foreground')).not.toBeNull();
  cleanup();
  const other = await mountSegment(LIVE, {}, { threadId: 'other', isRunning: true });
  await waitFor(() => expect(other.view.container.textContent).toContain('tok/s'));
  expect(other.view.container.querySelector('span.text-foreground')).toBeNull();
  expect(other.view.container.querySelector('span.text-muted-foreground')).not.toBeNull();
});
