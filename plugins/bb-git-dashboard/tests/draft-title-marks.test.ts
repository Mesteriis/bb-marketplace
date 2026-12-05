import assert from "node:assert/strict";
import { test } from "node:test";
import { markDraft } from "../src/core/pulls/draft-title.ts";

test("marking a draft removes the marks of both forges first, never stacking them", () => {
  assert.equal(markDraft("gitlab", "WIP: x"), "Draft: x");
  assert.equal(markDraft("gitea", "Draft: x"), "WIP: x");
  assert.equal(markDraft("gitlab", "[WIP] Draft: x"), "Draft: x");
  assert.equal(markDraft("gitea", "x"), "WIP: x");
  assert.equal(markDraft("gitlab", "Draft: x"), "Draft: x");
});
