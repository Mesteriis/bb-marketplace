import assert from "node:assert/strict";
import { test } from "node:test";
import { isIdleThread, parseSize, selectApplicable, totalBytes } from "../src/core/cleanup-plan.ts";

const MINUTE = 60_000;
const NOW = 1_800_000_000_000;
const thread = (over = {}) => ({ running: false, busy: false, lastActivityAt: NOW - 60 * MINUTE, ...over });
const row = (id, over = {}) => ({
  id, kind: "terminals", title: id, detail: null, bytes: null, preselected: false, skipped: null, fingerprint: "a", ...over,
});

test("a thread is idle after the whole idle window without activity, and never while it works", () => {
  assert.equal(isIdleThread(thread(), NOW, 60), true);
  assert.equal(isIdleThread(thread({ lastActivityAt: NOW - 60 * MINUTE + 1 }), NOW, 60), false);
  assert.equal(isIdleThread(thread({ lastActivityAt: NOW - 5 * MINUTE }), NOW, 5), true);
  assert.equal(isIdleThread(thread({ running: true, lastActivityAt: 0 }), NOW, 60), false);
  assert.equal(isIdleThread(thread({ busy: true, lastActivityAt: 0 }), NOW, 60), false);
  assert.equal(isIdleThread(thread({ lastActivityAt: null }), NOW, 60), false);
  assert.equal(isIdleThread(thread({ lastActivityAt: NOW + MINUTE }), NOW, 60), false);
});

test("only selected rows that are still there, unchanged and not skipped apply", () => {
  const shown = [row("a"), row("b"), row("c"), row("d"), row("e")];
  const fresh = [
    row("a"),
    row("b", { fingerprint: "changed" }),
    row("c", { skipped: "running a command" }),
    // "d" is gone
    row("e"),
    row("f"),
  ];
  const { apply, stale } = selectApplicable(shown, ["a", "b", "c", "d", "f", "nope"], fresh);
  assert.deepEqual(apply.map((entry) => entry.id), ["a"]);
  assert.deepEqual(stale.map((entry) => entry.id), ["b", "c", "d"]);
});

test("a row that was shown as skipped cannot be applied even when selected", () => {
  const shown = [row("a", { skipped: "started outside BB" })];
  const { apply, stale } = selectApplicable(shown, ["a"], [row("a")]);
  assert.deepEqual([apply, stale.map((entry) => entry.id)], [[], ["a"]]);
});

test("the fresh row is the one applied, and a row selected twice applies once", () => {
  const { apply } = selectApplicable([row("a")], ["a", "a"], [row("a", { title: "now" })]);
  assert.deepEqual(apply.map((entry) => entry.title), ["now"]);
});

test("bytes add up over rows that know their size", () => {
  assert.equal(totalBytes([row("a", { bytes: 5 }), row("b"), row("c", { bytes: 7 })]), 12);
  assert.equal(totalBytes([]), 0);
});

test("Docker's sizes parse in decimal units; anything else is unknown", () => {
  assert.equal(parseSize("141MB"), 141_000_000);
  assert.equal(parseSize("20.72GB"), 20_720_000_000);
  assert.equal(parseSize("20.72GB (35%)"), 20_720_000_000);
  assert.equal(parseSize("2.884kB"), 2_884);
  assert.equal(parseSize("512B"), 512);
  assert.equal(parseSize("0B"), 0);
  assert.equal(parseSize("1.5TB"), 1_500_000_000_000);
  assert.equal(parseSize("N/A"), null);
  assert.equal(parseSize(""), null);
  assert.equal(parseSize("12 parsecs"), null);
});

test("disk sizes read in decimal units, as Docker and Finder show them", async () => {
  const { diskText } = await import("../src/core/cleanup-plan.ts");
  assert.equal(diskText(141_000_000), "141 MB");
  assert.equal(diskText(20_720_000_000), "20.7 GB");
  assert.equal(diskText(7_839_744), "7.8 MB");
  assert.equal(diskText(4_000), "4 kB");
  assert.equal(diskText(512), "512 B");
  assert.equal(diskText(0), "0 B");
  assert.equal(diskText(1_500_000_000_000), "1.5 TB");
  assert.equal(diskText(999_950_000), "1 GB");
});

test("the total leaves out kinds whose sizes overlap", async () => {
  const { summedBytes } = await import("../src/core/cleanup-plan.ts");
  const rows = [row("a", { bytes: 5 }), row("b", { kind: "docker-images", bytes: 100 }), row("c", { kind: "storage", bytes: 7 })];
  assert.equal(summedBytes(rows), 12);
  assert.equal(summedBytes([row("b", { kind: "docker-images", bytes: 100 })]), 0);
});
