// A screen with a table whose row holds forms and actions shows the row's card once: in the table on a narrow page, in
// the right column on a wide one. The page is wide from 1444 px of the screen's own width — the 1500 px pane of the wide
// dashboard less the page's two 28 px gutters.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ownWide, wideOwnWidth } from "../../src/ui/shell/pane-width.ts";

test("a screen is wide from 1444 px of its own width", () => {
  assert.equal(wideOwnWidth, 1444);
  assert.deepEqual([1443, 1444, 2504].map(width => ownWide(width)), [false, true, true]);
  assert.equal(ownWide(0), false);
});
