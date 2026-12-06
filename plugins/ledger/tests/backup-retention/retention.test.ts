// The owner's retention of nightly copies (decision 05.12.2026): the last copy of each UTC day for the last 30 days, and the
// last successful copy of every calendar month (UTC) forever; every other automatic copy goes. Literals only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { autoCopyTag, parseAutoCopyTag, retainCopies } from "../../src/core/backup/retention.ts";

const copy = (at: string, complete = true) => ({ tag: autoCopyTag(at, "0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01"), at, complete });
const tagOf = (at: string) => autoCopyTag(at, "0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01");

test("тег узнаваем: время UTC и id запуска; чужие и ручные теги не разбираются", () => {
  assert.equal(autoCopyTag("2026-12-06T03:00:05.123Z", "0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01"),
    "ledger-auto-20261206T030005Z-0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01");
  assert.deepEqual(parseAutoCopyTag("ledger-auto-20261206T030005Z-0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01"),
    { at: "2026-12-06T03:00:05Z", id: "0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01" });
  for (const tag of ["v1.0.0", "ledger-manual-20261206T030005Z-0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01", "ledger-auto-20261206T030005Z",
    "ledger-auto-20261306T030005Z-0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01", "xledger-auto-20261206T030005Z-0b0c7a51-8a39-4c71-9d0b-3b7b4f3f9a01"]) {
    assert.equal(parseAutoCopyTag(tag), null, tag);
  }
});

test("30-й день назад остаётся, 31-й удаляется (если он не последний в своём месяце)", () => {
  // Today 2026-12-20: the window is 21.11 … 20.12 (30 UTC days).
  const result = retainCopies([copy("2026-11-20T03:00:00Z"), copy("2026-11-21T03:00:00Z"), copy("2026-11-30T03:00:00Z"), copy("2026-12-20T03:00:00Z")],
    "2026-12-20T03:00:10Z");
  assert.deepEqual(result.drop, [tagOf("2026-11-20T03:00:00Z")]);
  assert.deepEqual(result.keep, [tagOf("2026-11-21T03:00:00Z"), tagOf("2026-11-30T03:00:00Z"), tagOf("2026-12-20T03:00:00Z")]);
});

test("несколько копий в день: остаётся последняя за день", () => {
  const result = retainCopies([copy("2026-12-05T03:00:00Z"), copy("2026-12-05T14:30:00Z"), copy("2026-12-05T23:59:59Z")], "2026-12-06T03:00:00Z");
  assert.deepEqual(result.keep, [tagOf("2026-12-05T23:59:59Z")]);
  assert.deepEqual(result.drop, [tagOf("2026-12-05T03:00:00Z"), tagOf("2026-12-05T14:30:00Z")]);
});

test("конец месяца бессрочно, со сменой года; месяц без копий ничего не ломает", () => {
  // Copies of October and December 2025 (none in November), January 2026; today 2026-06-15 — all outside the 30 days.
  const result = retainCopies([copy("2025-10-30T03:00:00Z"), copy("2025-10-31T03:00:00Z"), copy("2025-12-30T03:00:00Z"), copy("2025-12-31T03:00:00Z"),
    copy("2026-01-01T03:00:00Z"), copy("2026-01-15T03:00:00Z")], "2026-06-15T03:00:00Z");
  assert.deepEqual(result.keep, [tagOf("2025-10-31T03:00:00Z"), tagOf("2025-12-31T03:00:00Z"), tagOf("2026-01-15T03:00:00Z")]);
  assert.deepEqual(result.drop, [tagOf("2025-10-30T03:00:00Z"), tagOf("2025-12-30T03:00:00Z"), tagOf("2026-01-01T03:00:00Z")]);
});

test("UTC: копия 31.01 в 23:30 UTC — январская, даже если в Мадриде уже 1 февраля", () => {
  const result = retainCopies([copy("2026-01-31T23:30:00Z"), copy("2026-02-01T00:30:00Z")], "2026-06-15T03:00:00Z");
  assert.deepEqual(result.keep, [tagOf("2026-01-31T23:30:00Z"), tagOf("2026-02-01T00:30:00Z")]);
  assert.deepEqual(result.drop, []);
});

test("незавершённая копия (черновик, файл не загружен) не хранится и не заменяет успешную копию месяца или дня", () => {
  const result = retainCopies([copy("2026-03-30T03:00:00Z"), copy("2026-03-31T03:00:00Z", false), copy("2026-12-05T03:00:00Z"), copy("2026-12-05T09:00:00Z", false)],
    "2026-12-06T03:00:00Z");
  assert.deepEqual(result.keep, [tagOf("2026-03-30T03:00:00Z"), tagOf("2026-12-05T03:00:00Z")]);
  assert.deepEqual(result.drop, [tagOf("2026-03-31T03:00:00Z"), tagOf("2026-12-05T09:00:00Z")]);
});

test("копия из будущего (часы сервера) не удаляется", () => {
  const result = retainCopies([copy("2026-12-07T03:00:00Z"), copy("2026-12-06T03:00:00Z")], "2026-12-06T03:00:10Z");
  assert.deepEqual(result.drop, []);
});
