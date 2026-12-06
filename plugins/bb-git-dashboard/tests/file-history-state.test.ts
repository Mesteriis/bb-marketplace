import test from "node:test";
import assert from "node:assert/strict";
import { applyPage, blameKey, emptyList, isCurrent, startList } from "../src/ui/history/file-history-state.ts";
import type { FileHistoryEntry, FileHistoryPage } from "../src/core/history/file.ts";

const entry = (n: number): FileHistoryEntry => ({hash: n.toString(16).padStart(40, "0"), short: "s" + n, parents: [], authorName: "A", authorEmail: "a@example.invalid",
  date: "2026-12-06T00:00:00+00:00", subject: "c" + n, status: "modified", path: "f", exact: true});
const page = (from: number, count: number, more: boolean, truncated = false): FileHistoryPage =>
  ({path: "f", revision: null, entries: Array.from({length: count}, (_, i) => entry(from + i)), offset: from, more, truncated});

test("pages are appended in order, one after another", () => {
  let list = startList(emptyList);
  list = applyPage(list, {generation: list.generation, offset: 0, page: page(0, 3, true)});
  list = applyPage(list, {generation: list.generation, offset: 3, page: page(3, 2, false)});
  assert.deepEqual([list.entries.map(e => e.subject), list.more], [["c0", "c1", "c2", "c3", "c4"], false]);
});

test("an answer of an earlier load is dropped after a new load started, and a page that does not continue the list is dropped", () => {
  let list = startList(emptyList);
  const old = list.generation;
  list = startList(list);
  const same = applyPage(list, {generation: old, offset: 0, page: page(0, 3, true)});
  assert.equal(same, list);
  list = applyPage(list, {generation: list.generation, offset: 0, page: page(0, 3, true)});
  // A second answer for offset 0 (a doubled request) or one that skips ahead is not merged.
  assert.equal(applyPage(list, {generation: list.generation, offset: 0, page: page(0, 3, true)}), list);
  assert.equal(applyPage(list, {generation: list.generation, offset: 5, page: page(5, 2, false)}), list);
  assert.equal(list.entries.length, 3);
});

test("an overlapping page leaves no entry twice, so keys stay unique", () => {
  let list = startList(emptyList);
  list = applyPage(list, {generation: list.generation, offset: 0, page: page(0, 3, true)});
  list = applyPage(list, {generation: list.generation, offset: 3, page: page(2, 3, false)});
  const keys = list.entries.map(e => e.hash);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(keys.length, 5);
});

test("an empty page that says more follows is taken as the end, marked cut", () => {
  let list = startList(emptyList);
  list = applyPage(list, {generation: list.generation, offset: 0, page: {...page(0, 0, true), truncated: false}});
  assert.deepEqual([list.more, list.truncated], [false, true]);
});

test("the blame key is the same for the same read and differs by copy, path and revision", () => {
  assert.equal(blameKey("c1", "a/b.txt", undefined), blameKey("c1", "a/b.txt", undefined));
  const keys = new Set([blameKey("c1", "a", undefined), blameKey("c2", "a", undefined), blameKey("c1", "b", undefined), blameKey("c1", "a", "h".repeat(40)), blameKey("c1", "a\u0000b", undefined)]);
  assert.equal(keys.size, 5);
  assert.equal(isCurrent(blameKey("c1", "a", undefined), blameKey("c1", "a", undefined)), true);
  assert.equal(isCurrent(blameKey("c1", "b", undefined), blameKey("c1", "a", undefined)), false);
});
