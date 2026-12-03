// Two tiers (owner's decision after review 3): «Подписка» (high) and «Похоже на подписку» (medium, «Проверьте»).
import assert from "node:assert/strict";
import { test } from "node:test";
import { detect, payeeKey, type Charge } from "../../src/core/subscriptions/detect.ts";
import { forecast } from "../../src/core/subscriptions/forecast.ts";
import type { Decision } from "../../src/core/subscriptions/model.ts";
import { resolveSubscriptions } from "../../src/core/subscriptions/resolve.ts";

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
function charge(date: string, minor: number, description: string, extra: Partial<Charge> = {}): Charge {
  sequence++;
  return { account: "acct-es", id: `t-${String(sequence).padStart(6, "0")}`, date, minor: `-${minor}`, currency: "EUR", description,
    region: "ES", sphere: "personal", category: null, ...extra };
}
/** Day `day` of each month from January 2025, `count` months, pulled in to the month's end and shifted by `shift`. */
const months = (day: number, count = 24, shift: (index: number) => number = () => 0) => Array.from({ length: count }, (_, index) => {
  const last = new Date(Date.UTC(2025, index + 1, 0)).getUTCDate();
  return new Date(Date.UTC(2025, index, Math.min(day, last) + shift(index))).toISOString().slice(0, 10);
});
const jitter = (index: number) => [0, 1, -1, 2, -2, 0, 1, -1][index % 8];
const dayOf = (offset: number) => new Date(Date.UTC(2025, 0, 1 + offset)).toISOString().slice(0, 10);
/** Purchases at the payee on random days: `rate` a day, amounts from `pick`. */
function purchases(seed: number, rate: number, description: string, pick: (random: () => number) => number, days = 730) {
  const random = seeded(seed);
  const rows: Charge[] = [];
  for (let day = 0; day < days; day++) if (random() < rate) rows.push(charge(dayOf(day), pick(random), description));
  return rows;
}
const tiered = (rows: readonly { expectedMinor: string; confidence: string; operations: readonly unknown[] }[]) =>
  rows.map(row => [row.expectedMinor, row.confidence, row.operations.length]);

test("ключ — отличительное имя целиком: amazon prime ≠ amazon, google one ≠ google play, glovo prime ≠ glovo; Disney+ = Disney Plus", () => {
  assert.deepEqual(["Amazon prime*A1B2C3", "AMZN Mktp ES", "Amazon.es compra", "GOOGLE *Google One", "Google One g.co/helppay#",
    "GOOGLE *Google Play", "Glovo Prime", "GLOVO SINTETICO", "Disney+", "Disney Plus", "Яндекс Плюс", "YANDEX*PLUS",
    "NETFLIX.COM Amsterdam NL", "Netflix.com"].map(payeeKey), [
    "amazon prime", "amazon", "amazon", "google one", "google one", "google", "glovo prime", "glovo", "disney plus", "disney plus",
    "yandex plus", "yandex plus", "netflix", "netflix",
  ]);
});

test("плотные получатели: Prime, Google One, Glovo Prime среди покупок — «Подписка»", () => {
  const rows = [
    ...months(1, 24, jitter).map(date => charge(date, 499, "Amazon prime*A1B2C3")),
    ...purchases(1, 0.13, "AMZN Mktp ES", random => 500 + Math.floor(random() * 6000)),
    ...months(22, 24, jitter).map(date => charge(date, 199, "GOOGLE *Google One")),
    ...purchases(2, 0.15, "GOOGLE *Google Play", random => [99, 199, 299, 499][Math.floor(random() * 4)]),
    ...months(8, 24, jitter).map(date => charge(date, 599, "Glovo Prime")),
    ...purchases(3, 0.1, "GLOVO SINTETICO", random => 300 + Math.floor(random() * 1200)),
  ];
  const found = detect(rows, "2027-01-05");
  // In title order: «Amazon prime…», «Glovo Prime», «GOOGLE *Google One».
  assert.deepEqual(tiered(found.filter(row => row.confidence === "high")), [["499", "high", 24], ["599", "high", 24], ["199", "high", 24]]);
});

test("Prime 4,99 с тем же текстом «AMZN Mktp ES» среди покупок 1–10 € — хотя бы «Похоже», не потеряна", () => {
  const rows = [...months(3, 24, jitter).map(date => charge(date, 499, "AMZN Mktp ES")),
    ...purchases(4, 0.13, "AMZN Mktp ES", random => 100 + Math.floor(random() * 900))];
  const prime = detect(rows, "2027-01-05").filter(row => row.expectedMinor === "499");
  assert.equal(prime.length, 1);
  assert.ok(prime[0].operations.length >= 20 && ["high", "medium"].includes(prime[0].confidence), JSON.stringify(tiered(prime)));
});

test("Apple: пять подписок (1,29 / 2,99→3,99 / 4,99 / 9,99 / 19,99); рост цены — одна подписка; разовая 4,49 не рост; разовая 9,99 не рвёт", () => {
  const apple = "APPLE.COM/BILL";
  const base = () => [
    ...months(5, 12, jitter).map(date => charge(date, 129, apple)),
    ...months(13, 12, index => jitter(index + 2)).map((date, index) => charge(date, index < 7 ? 299 : 399, apple)),
    ...months(17, 12, index => jitter(index + 4)).map(date => charge(date, 499, apple)),
    ...months(24, 12, index => jitter(index + 1)).map(date => charge(date, 999, apple)),
    ...months(28, 12, index => jitter(index + 3)).map(date => charge(date, 1999, apple)),
  ];
  const summary = (rows: Charge[]) => detect(rows, "2026-01-05").map(row => [row.expectedMinor, row.operations.length, row.priceRise, row.state]);
  const expected = [["129", 12, false, "active"], ["399", 12, true, "active"], ["499", 12, false, "active"], ["999", 12, false, "active"],
    ["1999", 12, false, "active"]];
  assert.deepEqual(summary(base()), expected);
  assert.deepEqual(summary([...base(), charge("2025-06-15", 449, apple)]), expected);
  assert.deepEqual(summary([...base(), charge("2025-06-09", 999, apple)]), expected);
});

test("Apple с покупками той же суммы 8,99 в другие дни и разовыми — все пять подписок «Подписка»", () => {
  const apple = "APPLE.COM/BILL";
  const rows = [
    ...months(20, 12, jitter).map(date => charge(date, 299, apple)),
    ...months(13, 12, index => jitter(index + 2)).map(date => charge(date, 399, apple)),
    ...months(14, 12, index => jitter(index + 4)).map(date => charge(date, 899, apple)),
    ...months(28, 12, index => jitter(index + 1)).map(date => charge(date, 1099, apple)),
    ...months(23, 12, index => jitter(index + 3)).map((date, index) => charge(date, index < 5 ? 3399 : 3899, apple)),
    charge("2025-02-26", 899, apple), charge("2025-06-27", 899, apple), charge("2025-10-26", 899, apple),
    ...purchases(5, 0.1, apple, random => [99, 199, 499, 1499, 2199, 4999][Math.floor(random() * 6)], 365),
  ];
  assert.deepEqual(tiered(detect(rows, "2026-01-05")), [
    ["299", "high", 12], ["399", "high", 12], ["899", "high", 12], ["1099", "high", 12], ["3899", "high", 12],
  ]);
});

/** Review 3's set: two years, 12 subscriptions, and a supermarket, a café with five prices, a petrol station, Amazon, Glovo, Uber. */
function reviewThree(seed: number) {
  const random = seeded(seed);
  const rows: Charge[] = [];
  months(7, 24, jitter).forEach(date => rows.push(charge(date, 1399, "NETFLIX.COM")));
  months(20, 24, jitter).forEach(date => rows.push(charge(date, 1099, "Spotify P1234ABCD")));
  months(13, 24, jitter).forEach(date => rows.push(charge(date, 299, "APPLE.COM/BILL")));
  months(28, 24, jitter).forEach(date => rows.push(charge(date, 1099, "APPLE.COM/BILL")));
  months(5, 24, index => jitter(index + 3)).forEach(date => rows.push(charge(date, 6500 + Math.floor(random() * 3000), "IBERDROLA CLIENTES")));
  months(31, 24, index => index % 3 === 0 ? 1 : 0).forEach(date => rows.push(charge(date, 4500, "Movistar Fibra")));
  months(15, 24, jitter).forEach(date => rows.push(charge(date, 850 + Math.floor(random() * 150), "GITHUB, INC.")));
  months(2, 24, jitter).forEach(date => rows.push(charge(date, 3500, "Recibo · GIMNASIO SINTESIS")));
  rows.push(charge("2025-03-10", 12000, "Adobe Systems"), charge("2026-03-12", 12000, "Adobe Systems"));
  ["2025-01-20", "2025-04-20", "2025-07-21", "2025-10-20", "2026-01-19", "2026-04-20", "2026-07-20", "2026-10-21"]
    .forEach(date => rows.push(charge(date, 9000, "Seguro Hogar Sintetico")));
  months(22, 24, jitter).forEach(date => {
    rows.push(charge(date, 199, "GOOGLE *Google One"));
    rows.push(charge(date, 299, "Google *Play Pass"));
  });
  const prices = [150, 180, 220, 250, 320];
  for (let day = 0; day < 730; day++) {
    if (random() < 0.43) rows.push(charge(dayOf(day), 1500 + Math.floor(random() * 7000), "MERCADONA SINTESIS"));
    if (random() < 0.7) rows.push(charge(dayOf(day), prices[Math.floor(random() * prices.length)], "Bar Sintesis"));
    if (random() < 1 / 8) rows.push(charge(dayOf(day), 4000 + Math.floor(random() * 3000), "REPSOL ES 1234"));
    if (random() < 3 / 30) rows.push(charge(dayOf(day), random() < 0.4 ? 499 : 1000 + Math.floor(random() * 7000), "AMZN Mktp ES"));
    if (random() < 2 / 30) rows.push(charge(dayOf(day), 1500 + Math.floor(random() * 2000), "Glovo Sintetico"));
    if (random() < 1 / 7) rows.push(charge(dayOf(day), 600 + Math.floor(random() * 1400), "UBER *TRIP"));
  }
  return rows;
}
const real = ["Adobe Systems", "APPLE.COM/BILL", "GIMNASIO SINTESIS", "GITHUB, INC.", "GOOGLE *Google One", "Google *Play Pass",
  "IBERDROLA CLIENTES", "Movistar Fibra", "NETFLIX.COM", "Seguro Hogar Sintetico", "Spotify P1234ABCD"];

for (const seed of [9, 10, 11, 12, 13, 14]) {
  test(`набор третьей проверки, seed ${seed}: 12 настоящих — «Подписка», ложные — не выше «Похоже», в прогнозе только настоящие`, () => {
    const found = resolveSubscriptions(reviewThree(seed), [], "2027-01-05");
    const high = found.filter(row => row.confidence === "high");
    assert.deepEqual(high.map(row => row.title), ["Adobe Systems", "APPLE.COM/BILL", "APPLE.COM/BILL", "GIMNASIO SINTESIS", "GITHUB, INC.",
      "GOOGLE *Google One", "Google *Play Pass", "IBERDROLA CLIENTES", "Movistar Fibra", "NETFLIX.COM", "Seguro Hogar Sintetico",
      "Spotify P1234ABCD"]);
    const month = forecast(found, "2027-01-05", "30d");
    assert.deepEqual(month.payments.filter(row => !real.includes(row.title)), []);
  });
}

test("«Похоже» не входит в прогноз; подтверждённая владельцем — подписка", () => {
  // Purchases of the very price now and then: the 4,99 cannot be told apart for sure.
  const rows = [...months(3, 12, jitter).map(date => charge(date, 499, "AMZN Mktp ES")),
    ...purchases(4, 0.13, "AMZN Mktp ES", random => random() < 0.3 ? 499 : 100 + Math.floor(random() * 900), 365)];
  const doubtful = detect(rows, "2025-12-20").find(row => row.expectedMinor === "499" && row.confidence === "medium");
  assert.ok(doubtful, "нужна подписка «Похоже» для проверки");
  assert.deepEqual(forecast(resolveSubscriptions(rows, [], "2025-12-20"), "2025-12-20", "30d").payments, []);
  const decisions: Decision[] = [{ id: doubtful.id, kind: "detected", anchor: doubtful.operations.map(row => [row.account, row.id]),
    confirmed: true }];
  const confirmed = resolveSubscriptions(rows, decisions, "2025-12-20").find(row => row.id === doubtful.id)!;
  assert.equal(confirmed.confidence, "high");
  assert.deepEqual(forecast([confirmed], "2025-12-20", "30d").payments.map(row => [row.date, row.minor]), [["2026-01-05", "499"]]);
});

test("перевод на свой счёт (Traspaso) — не подписка; аренда ПО по карте — может быть подпиской", () => {
  const rows = [...months(1, 12).map(date => charge(date, 30000, "Traspaso a cuenta ahorro")),
    ...months(9, 12).map(date => charge(date, 4900, "Alquiler software sintetico"))];
  assert.deepEqual(detect(rows, "2026-01-05").map(row => [row.title, row.confidence]), [["Alquiler software sintetico", "high"]]);
});
