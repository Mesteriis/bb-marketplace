import assert from "node:assert/strict";
import { test } from "node:test";
import { templatesSource } from "../src/core/scaffolds/github-source.ts";

test("the organization hosts the default templates, explicit settings still win", () => {
  assert.deepEqual(templatesSource(" ", ""), {repository: "avm-bb/makosh-scaffolds", branch: "main"});
  assert.deepEqual(templatesSource("other/templates", "stable"), {repository: "other/templates", branch: "stable"});
});
