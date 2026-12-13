// A moment in the owner's words (src/ui/kit/moments.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { momentText } from "../../src/ui/kit/moments.ts";

const utc = (iso: string) => ({ day: iso.slice(0, 10), time: iso.slice(11, 16) });

test("today, yesterday and an older day — across a month's and a year's end", () => {
  assert.equal(momentText("2026-12-13T08:05:00Z", "2026-12-13T12:00:00Z", utc), "сегодня в 08:05");
  assert.equal(momentText("2026-12-12T18:20:00Z", "2026-12-13T08:00:00Z", utc), "вчера в 18:20");
  assert.equal(momentText("2026-12-05T09:00:00Z", "2026-12-13T08:00:00Z", utc), "05.12.2026 в 09:00");
  assert.equal(momentText("2026-12-31T23:59:00Z", "2027-01-01T00:10:00Z", utc), "вчера в 23:59");
  assert.equal(momentText("2026-02-28T07:00:00Z", "2026-03-01T07:00:00Z", utc), "вчера в 07:00");
});
