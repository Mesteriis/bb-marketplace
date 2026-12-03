// Forms of the owner's live data (run of 52e6268b on a copy of the base), as synthetic literals.
import assert from "node:assert/strict";
import { test } from "node:test";
import { detect, type Charge } from "../../src/core/subscriptions/detect.ts";

function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
let sequence = 0;
function charge(date: string, minor: number, description: string): Charge {
  sequence++;
  return { account: "acct-es", id: `w-${String(sequence).padStart(6, "0")}`, date, minor: `-${minor}`, currency: "EUR", description,
    region: "ES", sphere: "personal", category: null };
}
/** Day `day` of each of the 12 months of 2026 (pulled in to the month's end), shifted by `shift(index)`. */
const months = (day: number, shift: (index: number) => number = () => 0) => Array.from({ length: 12 }, (_, index) => {
  const last = new Date(Date.UTC(2026, index + 1, 0)).getUTCDate();
  return new Date(Date.UTC(2026, index, Math.min(day, last) + shift(index))).toISOString().slice(0, 10);
});
const jitter = (index: number) => [0, 1, -1, 2, -2, 0, 1, -1][index % 8];
const brief = (rows: readonly { title: string; expectedMinor: string; operations: readonly unknown[] }[]) =>
  rows.map(row => [row.title, row.expectedMinor, row.operations.length]);

test("Apple: пять подписок; разовая покупка той же суммы 8,99 в другой день — шум, цепочка жива", () => {
  const random = seeded(41);
  const apple = "APPLE.COM/BILL";
  const rows = [
    ...months(20, jitter).map(date => charge(date, 299, apple)),
    ...months(13, index => jitter(index + 2)).map(date => charge(date, 399, apple)),
    ...months(14, index => jitter(index + 4)).map(date => charge(date, 899, apple)),
    ...months(28, index => jitter(index + 1)).map(date => charge(date, 1099, apple)),
    ...months(23, index => jitter(index + 3)).map((date, index) => charge(date, index < 5 ? 3399 : 3899, apple)),
    // The same 8,99 bought once now and then, around the 26th–27th.
    charge("2026-02-26", 899, apple), charge("2026-06-27", 899, apple), charge("2026-10-26", 899, apple),
  ];
  // Other purchases of other amounts, about three a month.
  for (let day = 0; day < 365; day++) {
    if (random() < 0.1) {
      rows.push(charge(new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10), [99, 199, 499, 1499, 2199, 4999][Math.floor(random() * 6)], apple));
    }
  }
  assert.deepEqual(brief(detect(rows, "2027-01-05")), [
    ["APPLE.COM/BILL", "299", 12], ["APPLE.COM/BILL", "399", 12], ["APPLE.COM/BILL", "899", 12], ["APPLE.COM/BILL", "1099", 12],
    ["APPLE.COM/BILL", "3899", 12],
  ]);
});

test("Amazon: Prime 4,99 около 1-го (31-го и 1-го через границу месяца) среди покупок Amazon/AMZN — одна подписка", () => {
  const random = seeded(42);
  const prime = ["2026-01-01", "2026-01-31", "2026-03-01", "2026-04-01", "2026-05-01", "2026-05-31", "2026-07-01", "2026-08-01",
    "2026-08-31", "2026-10-01", "2026-11-01", "2026-12-01"].map((date, index) => charge(date, 499, `Amazon prime*A1B2C${index}`));
  const rows = [...prime];
  for (let day = 0; day < 365; day++) {
    const date = new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10);
    if (random() < 0.12) rows.push(charge(date, random() < 0.3 ? 499 : 900 + Math.floor(random() * 6000), "AMZN Mktp ES"));
    if (random() < 0.06) rows.push(charge(date, 1500 + Math.floor(random() * 4000), "Amazon.es compra"));
  }
  assert.deepEqual(brief(detect(rows, "2026-12-10")), [["Amazon prime*A1B2C11", "499", 12]]);
});

test("Google Play: подписка 5,49 каждый месяц среди разовых покупок Play — одна", () => {
  const random = seeded(43);
  const rows = months(10, jitter).map(date => charge(date, 549, "GOOGLE *Google Play"));
  for (let day = 0; day < 365; day++) {
    if (random() < 0.08) {
      rows.push(charge(new Date(Date.UTC(2026, 0, 1 + day)).toISOString().slice(0, 10), [99, 199, 299, 1099, 1999][Math.floor(random() * 5)], "GOOGLE *Google Play"));
    }
  }
  assert.deepEqual(brief(detect(rows, "2027-01-05")), [["GOOGLE *Google Play", "549", 12]]);
});

test("прежняя подписка прекратилась, началась другая с плавающим днём — прежняя остаётся «вероятно отменена»", () => {
  const rows = [
    ...months(22).slice(0, 6).map(date => charge(date, 2178, "Coach Sintetico")),
    ...["2026-07-03", "2026-08-17", "2026-09-09", "2026-10-25", "2026-11-12"].map(date => charge(date, 18000, "Coach Sintetico")),
  ];
  const found = detect(rows, "2026-12-03");
  assert.deepEqual(found.map(row => [row.expectedMinor, row.operations.length, row.state]), [["2178", 6, "likely_cancelled"]]);
});
