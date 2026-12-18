import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMIT_DRAFT_ATTRIBUTE, escapeBelongsToDraft } from "../src/core/limit-draft.ts";

const inside = { closest: (selector) => (selector === `[${LIMIT_DRAFT_ATTRIBUTE}]` ? {} : null) };
const outside = { closest: () => null };

test("an Escape pressed in the open limit field belongs to the field", () => {
  assert.equal(LIMIT_DRAFT_ATTRIBUTE, "data-limit-draft");
  assert.equal(escapeBelongsToDraft(inside), true);
});

test("an Escape anywhere else, or with no target, is the popover's", () => {
  assert.equal(escapeBelongsToDraft(outside), false);
  assert.equal(escapeBelongsToDraft(null), false);
  assert.equal(escapeBelongsToDraft({}), false);
});
