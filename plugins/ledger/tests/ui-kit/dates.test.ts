import assert from "node:assert/strict";
import { test } from "node:test";
import { formatDay, maskDay, monthTitle, parseDay, shiftMonth } from "../../src/ui/kit/dates.ts";

test("месяц по-русски и листание через границу года", () => {
  assert.equal(monthTitle("2026-11"), "Ноябрь 2026");
  assert.equal(monthTitle("2027-01"), "Январь 2027");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2027-01", -1), "2026-12");
  assert.equal(shiftMonth("2026-11", -11), "2025-12");
});

test("дата показывается как дд.мм.гггг", () => {
  assert.equal(formatDay("2026-12-02"), "02.12.2026");
  assert.equal(formatDay("2026-10-13T08:00:00Z"), "13.10.2026");
  assert.equal(formatDay("не дата"), "не дата");
});

test("ввод даты: маска, русский формат и вставка ISO", () => {
  assert.equal(maskDay("02122026"), "02.12.2026");
  assert.equal(maskDay("0212"), "02.12");
  assert.equal(maskDay("02.1"), "02.1");
  assert.equal(maskDay("021220261"), "02.12.2026");
  assert.equal(maskDay("02.122"), "02.12.2");
  assert.equal(maskDay("02.12.20261"), "02.12.2026");
  assert.equal(maskDay("2.12"), "2.12");
  assert.equal(maskDay("2026-12-02"), "2026-12-02");
  assert.equal(parseDay("02.12.2026"), "2026-12-02");
  assert.equal(parseDay("2026-12-02"), "2026-12-02");
  assert.equal(parseDay("31.02.2026"), undefined);
  assert.equal(parseDay("29.02.2028"), "2028-02-29");
  assert.equal(parseDay("2.12.2026"), undefined);
  assert.equal(parseDay(""), undefined);
});

test("квартал месяца: название и сдвиг через границу года", async () => {
  const { quarterTitle, shiftQuarter } = await import("../../src/ui/kit/dates.ts");
  assert.equal(quarterTitle("2026-11"), "4 квартал 2026");
  assert.equal(quarterTitle("2026-01"), "1 квартал 2026");
  assert.equal(shiftQuarter("2026-11", 1), "2027-01");
  assert.equal(shiftQuarter("2026-02", -1), "2025-10");
  assert.equal(shiftQuarter("2026-05", 0), "2026-04");
});
