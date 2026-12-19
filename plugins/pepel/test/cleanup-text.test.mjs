import assert from "node:assert/strict";
import { test } from "node:test";
import { confirmText, outcomeText, resultText } from "../src/adapters/bb/cleanup-text.ts";

test("an archived subthread reads archived, a failed one not archived", () => {
  assert.equal(resultText("finished-subthreads", true, null), "archived");
  assert.equal(resultText("finished-subthreads", true, "archived"), "archived");
  assert.equal(resultText("finished-subthreads", false, "HTTP 503"), "not archived · HTTP 503");
  assert.equal(resultText("finished-subthreads", false, null), "not archived");
});

test("other kinds keep the removal wording", () => {
  assert.equal(resultText("docker-images", true, null), "removed");
  assert.equal(resultText("terminals", true, "2 stopped"), "removed · 2 stopped");
  assert.equal(resultText("storage", false, "busy"), "not removed · busy");
});

test("the question and the summary follow the kinds: archive is undoable, removal is not", () => {
  assert.equal(confirmText(["finished-subthreads"], "2 items"), "Archive 2 items? Archived threads can be restored.");
  assert.equal(confirmText(["finished-subthreads", "docker-images"], "3 items"), "Remove 3 items? This cannot be undone.");
  const rows = [{ id: "finished:a", kind: "finished-subthreads" }, { id: "finished:b", kind: "finished-subthreads" }, { id: "image:x", kind: "docker-images" }];
  assert.equal(
    outcomeText(rows, { results: [{ id: "finished:a", ok: true }, { id: "finished:b", ok: false }, { id: "image:x", ok: true }], stale: [] }),
    "1 removed, 1 archived, 1 not archived, 0 left alone because they changed.",
  );
});

test("a plan without archive rows keeps the 0.3.0 summary", () => {
  const rows = [{ id: "image:x", kind: "docker-images" }, { id: "image:y", kind: "docker-images" }];
  assert.equal(
    outcomeText(rows, { results: [{ id: "image:x", ok: true }, { id: "image:y", ok: true }], stale: [] }),
    "2 removed, 0 not removed, 0 left alone because they changed.",
  );
});
