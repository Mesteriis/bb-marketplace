import { expect, test } from 'vitest';
import { withoutUserHidden } from '../src/core/presentation';

const thread = (id: string, projectId: string, status = 'idle') => ({ id, projectId, status });
const threads = [thread('t1', 'p1'), thread('t2', 'p2'), thread('t3', 'p2', 'active')];

test('Now leaves out a thread the user hid with "Скрыть"', () => {
  expect(withoutUserHidden(threads, { projects: [], threads: ['t1'] }).map(t => t.id)).toEqual(['t2', 't3']);
});

test('Now leaves out the threads of a hidden project', () => {
  expect(withoutUserHidden(threads, { projects: ['p2'], threads: [] }).map(t => t.id)).toEqual(['t1', 't3']);
});

test('a hidden thread that is still running stays, as in the project catalog', () => {
  expect(withoutUserHidden(threads, { projects: [], threads: ['t3'] }).map(t => t.id)).toEqual(['t1', 't2', 't3']);
});

test('nothing hidden leaves every thread', () => {
  expect(withoutUserHidden(threads, { projects: [], threads: [] })).toEqual(threads);
});
