// Tails of K3 (K3b, «clipLabel режет составные знаки»): a journal label is clipped to 300 UTF-16 units by whole graphemes —
// an emoji with a skin tone or a ZWJ family goes whole or not at all, never a half of it. Synthetic labels.
import assert from "node:assert/strict";
import { test } from "node:test";
import { clipLabel } from "../../src/core/periods/journal.ts";

test("clipLabel: тон кожи и семья ZWJ на границе не режутся пополам", () => {
  assert.equal(clipLabel(`${"a".repeat(296)}👍🏽bbbb`), `${"a".repeat(296)}…`);
  assert.equal(clipLabel(`${"a".repeat(292)}👩‍👩‍👧${"b".repeat(10)}`), `${"a".repeat(292)}…`);
  assert.equal(clipLabel(`${"a".repeat(290)}👍🏽${"b".repeat(10)}`), `${"a".repeat(290)}👍🏽${"b".repeat(5)}…`);
  assert.equal(clipLabel("a".repeat(301)), `${"a".repeat(299)}…`);
});
