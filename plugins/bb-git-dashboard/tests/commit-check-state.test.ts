import { test } from "node:test";
import assert from "node:assert/strict";
import { checkReducer, failureReason, type CheckState } from "../src/core/commit-check-state.ts";

const check = {findings: [], hash: "a".repeat(64)};

test("reading, then a failure that shows its reason, then a retry that reads again and ends ready", () => {
  let state: CheckState = {status: "reading"};
  state = checkReducer(state, {kind: "fail", reason: "GIT_REJECTED"});
  assert.deepEqual(state, {status: "failed", reason: "GIT_REJECTED"});
  state = checkReducer(state, {kind: "start"});
  assert.deepEqual(state, {status: "reading"});
  state = checkReducer(state, {kind: "ok", check});
  assert.deepEqual(state, {status: "ready", check});
});

test("a new read of the same form starts from reading, whatever came before", () => {
  assert.deepEqual(checkReducer({status: "ready", check}, {kind: "start"}), {status: "reading"});
});

test("an answer without a check is a failure, not a silent wait", () => {
  assert.deepEqual(checkReducer({status: "reading"}, {kind: "ok", check: undefined}), {status: "failed", reason: "NO_CHECK"});
});

test("the reason is the error's text, or the thing as text", () => {
  assert.equal(failureReason(new Error("GIT_OUTPUT_LIMIT")), "GIT_OUTPUT_LIMIT");
  assert.equal(failureReason("odd"), "odd");
});
