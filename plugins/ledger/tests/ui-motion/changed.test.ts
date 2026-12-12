// «Сумма изменилась»: a figure is marked only when it changed under the owner's eyes — never on its first appearance,
// and never when the owner themselves chose another subject (a month, a contract).
import assert from "node:assert/strict";
import { test } from "node:test";
import { changedMarkMs, nextChanged, type ChangedState } from "../../src/ui/kit/changed.ts";

const start = (value?: string, subject?: string): ChangedState => ({ subject, value, marks: 0 });

test("the first figure that comes is not marked", () => {
  assert.deepEqual(nextChanged(start(), undefined, "1 200,00 €"), { subject: undefined, value: "1 200,00 €", marks: 0 });
});

test("another figure for the same subject is marked, once for each change", () => {
  const first = nextChanged(start("1 200,00 €", "2026-12"), "2026-12", "1 350,00 €");
  assert.deepEqual(first, { subject: "2026-12", value: "1 350,00 €", marks: 1 });
  assert.deepEqual(nextChanged(first, "2026-12", "900,00 €"), { subject: "2026-12", value: "900,00 €", marks: 2 });
});

test("the same figure read again is not marked and the state stays the same object", () => {
  const seen = start("1 200,00 €", "2026-12");
  assert.equal(nextChanged(seen, "2026-12", "1 200,00 €"), seen);
});

test("a figure is kept while the next one is being read, and compared with what comes", () => {
  const seen = start("1 200,00 €", "2026-12");
  const loading = nextChanged(seen, "2026-12", undefined);
  assert.equal(loading, seen);
  assert.deepEqual(nextChanged(loading, "2026-12", "1 350,00 €"), { subject: "2026-12", value: "1 350,00 €", marks: 1 });
});

test("another subject starts anew: its figure is not marked and earlier marks are forgotten", () => {
  const marked: ChangedState = { subject: "2026-12", value: "1 350,00 €", marks: 3 };
  assert.deepEqual(nextChanged(marked, "2026-11", "700,00 €"), { subject: "2026-11", value: "700,00 €", marks: 0 });
  assert.deepEqual(nextChanged(marked, "2026-11", undefined), { subject: "2026-11", value: undefined, marks: 0 });
});

test("the mark stands as long as the theme's highlight lasts", () => {
  assert.equal(changedMarkMs, 600);
});
