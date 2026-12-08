import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const css = readFileSync(new URL('../sidebar.css', import.meta.url), 'utf8');
const rulesFor = (selector: string) => css.split('}').filter(rule => rule.includes(selector)).join('}');

// The ▸ and ⋯ glyphs end on the right edge of the counters and badge in the row above.
test('the ⋯ button has no right padding, so its glyph meets the right edge of the card', () => {
  expect(rulesFor('.thread-card>.thread-card-menu .thread-menu')).toMatch(/padding:\s*3px 0 3px 5px/);
});

test('the ▸ button puts its glyph on its right edge, like ⋯', () => {
  expect(rulesFor('.thread-card>.plan-history-toggle')).toMatch(/justify-content:\s*flex-end/);
});
