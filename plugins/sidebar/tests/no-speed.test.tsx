// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { loadPluginApp } from '@get-bb/plugin-sdk/testing/app';
import app from '../app';

// The answer-speed figure moved to Makosh Composer: Sidebar adds nothing to the
// composer action row or to the row under the composer.
test('Sidebar registers no answer-speed figure anywhere in the composer area', async () => {
  const definition = await loadPluginApp(() => Promise.resolve({ default: app }));
  expect(definition.composerCustomizations.flatMap(c => c.actions ?? [])).toEqual([]);
  expect(definition.threadContextSegments).toEqual([]);
});
