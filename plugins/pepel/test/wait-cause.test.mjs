import assert from "node:assert/strict";
import { test } from "node:test";
import { causeLabel, waitCause, waitedFor, waitedText } from "../src/core/wait-cause.ts";

test("waitCause reads the code back from the text admission wrote", () => {
  assert.equal(waitCause("4 of 4 subthreads running"), "limit");
  assert.equal(waitCause("2 of 2 places of this main thread used; a free place is kept for another"), "share");
  assert.equal(waitCause("held by something else"), null);
});

test("causeLabel is short for a known cause and the text itself otherwise", () => {
  assert.equal(causeLabel("limit", "4 of 4 subthreads running"), "limit full");
  assert.equal(causeLabel("share", "x"), "place kept for another main thread");
  assert.equal(causeLabel(null, "held by something else"), "held by something else");
});

test("waitedFor and waitedText round to minutes", () => {
  assert.equal(waitedText(0, 30_000), "waited under a minute");
  assert.equal(waitedText(0, 240_000), "waited 4 min");
  assert.equal(waitedText(0, 5_400_000), "waited 1 h 30 min");
  assert.equal(waitedFor(0, 30_000), "under a minute");
  assert.equal(waitedFor(0, 240_000), "4 min");
  assert.equal(waitedFor(0, 7_200_000), "2 h");
  assert.equal(waitedFor(5_000, 1_000), "under a minute", "a clock that went back is not negative");
});
