import { test } from "node:test";
import assert from "node:assert/strict";
import { trackingTip } from "../src/core/merge/branches.ts";

const sep = "\u001f";
const row = (ref: string, target: string) => [ref, target, "", "", "", "2024-01-01T00:00:00Z", "Someone", "Subject"].join(sep);
const listing = [row("refs/heads/main", "1".repeat(40)), row("refs/remotes/origin/main", "2".repeat(40)), row("refs/remotes/origin/HEAD", "2".repeat(40)),
  row("refs/remotes/origin/topic", "3".repeat(40))].join("\n");

test("the tip of a remote-tracking branch is the one of the remote, never of a local branch of that name", () => {
  assert.equal(trackingTip(listing, "origin/main"), "2".repeat(40));
  assert.equal(trackingTip(listing, "origin/topic"), "3".repeat(40));
  assert.equal(trackingTip(listing, "main"), null);
});

test("no upstream, or one that is not listed, gives no tip", () => {
  assert.equal(trackingTip(listing, null), null);
  assert.equal(trackingTip(listing, undefined), null);
  assert.equal(trackingTip(listing, "origin/gone"), null);
});
