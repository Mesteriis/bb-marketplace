import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// Threads in the list are separated by spacing, not by rules.
test('no rule is drawn between thread groups in the list', () => {
  const css = readFileSync(new URL('../sidebar.css', import.meta.url), 'utf8');
  const rules = css.split('}').filter(rule => /\.active-groups>\.thread-branch\s*\{/.test(rule));
  expect(rules.length).toBeGreaterThan(0);
  for (const rule of rules) expect(rule).not.toMatch(/border(-bottom|-top)?\s*:/);
});
