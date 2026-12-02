import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { lastWorkingDate } from "../../src/core/billing-fx/calendar.ts";
import { importMacTowerCalendar } from "../../src/core/billing-fx/mactower-calendar.ts";

const resource = JSON.parse(readFileSync(new URL("./russian-work-calendar-2026.json", import.meta.url), "utf8"));

test("разворачивает подлинный календарь MacTower и учитывает перенос выходного 31 декабря", () => {
  const december = importMacTowerCalendar("2026-12", resource, true);
  assert.ok(december);
  assert.equal(Object.keys(december.days).length, 31);
  assert.equal(december.days["2026-12-01"], true);
  assert.equal(december.days["2026-12-05"], false);
  assert.equal(december.days["2026-12-31"], false);
  assert.equal(lastWorkingDate("2026-12", december), "2026-12-30");
});

test("считает сокращённый рабочий день рабочим", () => {
  const april = importMacTowerCalendar("2026-04", resource, true);
  assert.ok(april);
  assert.equal(Object.keys(april.days).length, 30);
  assert.equal(lastWorkingDate("2026-04", april), "2026-04-30");
});

test("требует подтверждённый ресурс нужного года с валидными исключениями", () => {
  assert.equal(importMacTowerCalendar("2026-12", resource, false), undefined);
  assert.equal(importMacTowerCalendar("2027-12", resource, true), undefined);
  assert.equal(importMacTowerCalendar("2026-13", resource, true), undefined);
  for (const invalid of [
    { ...resource, days: undefined },
    { ...resource, timezone: "UTC" },
    { ...resource, provenance: [] },
    { ...resource, provenance: [{ ...resource.provenance[0], url: "invalid" }] },
    { ...resource, days: { "2026-02-29": 0 } },
    { ...resource, days: { "2026-12-31": 9 } },
    { ...resource, days: { "2027-12-31": 0 } },
  ]) assert.equal(importMacTowerCalendar("2026-12", invalid, true), undefined);
});
