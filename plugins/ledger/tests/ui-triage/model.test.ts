// «Разбор»: the proposed transfers one at a time. What is on screen, how far the pass has gone, which pairs are plain
// enough to confirm together, what the last decision was (to take it back), and which key means what — and when a key
// means nothing (the owner is typing, or a dialog is open).
import assert from "node:assert/strict";
import { test } from "node:test";
import { keyAction, obviousPairs, pairKey, sideText, takeBackEach, triageReducer, triageView, type TriageState } from "../../src/ui/triage/model.ts";

const pair = (id: string, fromDate = "2026-11-03", toDate = fromDate, held?: string) => ({
  from: { account: "bbva", id: `${id}-out`, date: fromDate, description: "Transferencia" },
  to: { account: "revolut", id: `${id}-in`, date: toDate, description: "Top-up" }, minor: "50000", currency: "EUR", ...held ? { held } : {},
});
const start: TriageState = { skipped: [], done: [] };

test("a pair's key names both operations", () => {
  assert.equal(pairKey(pair("a")), "bbva/a-out>revolut/a-in");
});

test("the pass shows the first pair, counts from one and knows how many are left", () => {
  const view = triageView([pair("a"), pair("b"), pair("c")], start);
  assert.equal(view.current && pairKey(view.current), "bbva/a-out>revolut/a-in");
  assert.deepEqual([view.position, view.total, view.skipped], [1, 3, 0]);
});

test("a decided pair is gone from the queue: the next is shown and the count goes on", () => {
  const state = triageReducer(start, { type: "decided", entries: [{ key: pairKey(pair("a")), decision: "confirmed", pair: pair("a") }] });
  const view = triageView([pair("b"), pair("c")], state);
  assert.equal(view.current && pairKey(view.current), "bbva/b-out>revolut/b-in");
  assert.deepEqual([view.position, view.total], [2, 3]);
});

test("a skipped pair stays in the queue and is passed by; when only skipped ones are left, the pass says so and can start over", () => {
  let state = triageReducer(start, { type: "skip", key: pairKey(pair("a")) });
  let view = triageView([pair("a"), pair("b")], state);
  assert.equal(view.current && pairKey(view.current), "bbva/b-out>revolut/b-in");
  assert.deepEqual([view.position, view.total, view.skipped], [2, 2, 1]);
  state = triageReducer(state, { type: "skip", key: pairKey(pair("b")) });
  view = triageView([pair("a"), pair("b")], state);
  assert.deepEqual([view.current, view.skipped], [null, 2]);
  view = triageView([pair("a"), pair("b")], triageReducer(state, { type: "again" }));
  assert.equal(view.current && pairKey(view.current), "bbva/a-out>revolut/a-in");
});

test("the last decision is taken back: one pair, or every pair of one confirmation together", () => {
  const one = { key: pairKey(pair("a")), decision: "rejected" as const, pair: pair("a") };
  const many = [pair("b"), pair("c")].map(item => ({ key: pairKey(item), decision: "confirmed" as const, pair: item }));
  let state = triageReducer(start, { type: "decided", entries: [one] });
  state = triageReducer(state, { type: "decided", entries: many });
  assert.deepEqual(triageView([], state).last?.map(entry => entry.key), ["bbva/b-out>revolut/b-in", "bbva/c-out>revolut/c-in"]);
  state = triageReducer(state, { type: "undone" });
  assert.deepEqual(triageView([], state).last?.map(entry => [entry.key, entry.decision]), [["bbva/a-out>revolut/a-in", "rejected"]]);
  state = triageReducer(state, { type: "undone" });
  assert.equal(triageView([], state).last, null);
  assert.deepEqual(triageReducer(state, { type: "undone" }), state);
});

test("plain pairs — the same day and nothing holding them — may be confirmed together; the rest are decided one by one", () => {
  const pairs = [pair("a"), pair("b", "2026-11-03", "2026-11-04"), pair("c", "2026-11-05", "2026-11-05", "В ZenMoney разные счета"), pair("d")];
  assert.deepEqual(obviousPairs(pairs).map(item => item.from.id), ["a-out", "d-out"]);
});

test("a side reads as the account, the day, the signed sum and the bank's words", () => {
  const title = (id: string) => id === "bbva" ? "BBVA ·· 0761" : "Revolut ·· 5547";
  assert.deepEqual(sideText(pair("a").from, "50000", "EUR", "debit", title),
    { account: "BBVA ·· 0761", day: "03.11.2026", sum: "−500,00 €", words: "Transferencia" });
  assert.deepEqual(sideText(pair("a").to, "50000", "EUR", "credit", title),
    { account: "Revolut ·· 5547", day: "03.11.2026", sum: "+500,00 €", words: "Top-up" });
});

test("keys: Enter confirms, Backspace or Delete refuses, → or s skips, z takes back, ? shows the keys", () => {
  const key = (name: string) => keyAction({ key: name, tag: "BODY", editable: false, modified: false, inDialog: false });
  assert.deepEqual(["Enter", "Backspace", "Delete", "ArrowRight", "s", "S", "z", "я", "?", "a"].map(key),
    ["confirm", "reject", "reject", "skip", "skip", "skip", "undo", "undo", "help", null]);
});

test("a key means nothing while the owner types, holds a modifier, or a dialog is open; Enter is left to a focused button", () => {
  const base = { key: "Enter", tag: "BODY", editable: false, modified: false, inDialog: false };
  assert.equal(keyAction({ ...base, tag: "INPUT" }), null);
  assert.equal(keyAction({ ...base, tag: "TEXTAREA" }), null);
  assert.equal(keyAction({ ...base, tag: "SELECT" }), null);
  assert.equal(keyAction({ ...base, editable: true }), null);
  assert.equal(keyAction({ ...base, modified: true }), null);
  assert.equal(keyAction({ ...base, inDialog: true }), null);
  assert.equal(keyAction({ ...base, tag: "BUTTON" }), null);
  assert.equal(keyAction({ ...base, key: "z", tag: "BUTTON" }), "undo");
});

test("taking a step back goes through every pair: one that cannot be taken back any more is passed, one that failed stays for another try", async () => {
  const entries = ["a", "b", "c", "d"].map(id => ({ key: pairKey(pair(id)), decision: "confirmed" as const, pair: pair(id) }));
  const tried: string[] = [];
  const result = await takeBackEach(entries, async entry => {
    tried.push(entry.pair.from.id);
    if (entry.pair.from.id === "b-out") return "gone";
    if (entry.pair.from.id === "c-out") throw new Error("Сеть недоступна.");
    return "undone";
  });
  assert.deepEqual(tried, ["a-out", "b-out", "c-out", "d-out"]);
  assert.deepEqual([result.undone, result.gone, result.kept.map(entry => entry.pair.from.id), result.problem], [2, 1, ["c-out"], "Сеть недоступна."]);
});

test("a step taken back in part keeps only what is left of it; taken back whole, it is gone", () => {
  const entries = ["a", "b"].map(id => ({ key: pairKey(pair(id)), decision: "confirmed" as const, pair: pair(id) }));
  const state = triageReducer(start, { type: "decided", entries });
  assert.deepEqual(triageView([], triageReducer(state, { type: "undone", keep: [entries[1]] })).last?.map(entry => entry.key), ["bbva/b-out>revolut/b-in"]);
  assert.equal(triageView([], triageReducer(state, { type: "undone", keep: [] })).last, null);
  assert.equal(triageView([], triageReducer(state, { type: "undone" })).last, null);
});
