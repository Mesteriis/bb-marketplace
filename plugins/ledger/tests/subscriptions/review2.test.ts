// Review 2 of ed8b1c67: the reviewer's data sets as literals (synthetic, seeded).
import assert from "node:assert/strict";
import { test } from "node:test";
import { detect, type Charge } from "../../src/core/subscriptions/detect.ts";
import type { Decision } from "../../src/core/subscriptions/model.ts";
import { resolveSubscriptions } from "../../src/core/subscriptions/resolve.ts";

/** mulberry32: the same «random» purchases on every run. */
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
function charge(date: string, minor: number | string, description: string, extra: Partial<Charge> = {}): Charge {
  sequence++;
  return { account: "acct-es", id: `v-${String(sequence).padStart(6, "0")}`, date, minor: typeof minor === "number" ? `-${minor}` : minor,
    currency: "EUR", description, region: "ES", sphere: "personal", category: null, ...extra };
}
const day0 = Date.UTC(2025, 0, 1);
const iso = (offset: number) => new Date(day0 + offset * 86_400_000).toISOString().slice(0, 10);
/** The day `day` (pulled in to the month's end) of each month of 2025–2026, shifted by `shift(index)` days. */
function eachMonth(day: number, shift: (index: number) => number = () => 0) {
  return Array.from({ length: 24 }, (_, index) => {
    const last = new Date(Date.UTC(2025, index + 1, 0)).getUTCDate();
    return new Date(Date.UTC(2025, index, Math.min(day, last) + shift(index))).toISOString().slice(0, 10);
  });
}

/** Two years of an ordinary life: 12 subscriptions and frequent purchases without categories. */
function ordinaryLife() {
  const random = seeded(20261203);
  const rows: Charge[] = [];
  const jitter = (index: number) => [0, 1, -1, 2, -2, 0, 1, -1][index % 8];
  eachMonth(7, jitter).forEach(date => rows.push(charge(date, 1399, "NETFLIX.COM")));
  eachMonth(20, jitter).forEach(date => rows.push(charge(date, 1099, "Spotify P1234ABCD")));
  eachMonth(13, jitter).forEach(date => rows.push(charge(date, 299, "APPLE.COM/BILL")));
  eachMonth(28, jitter).forEach(date => rows.push(charge(date, 1099, "APPLE.COM/BILL")));
  eachMonth(5, index => jitter(index + 3)).forEach(date => rows.push(charge(date, 6500 + Math.floor(random() * 3000), "IBERDROLA CLIENTES")));
  eachMonth(31, index => index % 3 === 0 ? 1 : 0).forEach(date => rows.push(charge(date, 4500, "Movistar Fibra")));
  eachMonth(15, jitter).forEach(date => rows.push(charge(date, 850 + Math.floor(random() * 150), "GITHUB, INC.")));
  eachMonth(2, jitter).forEach(date => rows.push(charge(date, 3500, "Recibo · GIMNASIO SINTESIS")));
  rows.push(charge("2025-03-10", 12000, "Adobe Systems"), charge("2026-03-12", 12000, "Adobe Systems"));
  ["2025-01-20", "2025-04-20", "2025-07-21", "2025-10-20", "2026-01-19", "2026-04-20", "2026-07-20", "2026-10-21"]
    .forEach(date => rows.push(charge(date, 9000, "Seguro Hogar Sintetico")));
  eachMonth(22, jitter).forEach(date => {
    rows.push(charge(date, 199, "GOOGLE *Google One"));
    rows.push(charge(date, 299, "Google *Play Pass"));
  });
  for (let day = 0; day < 730; day++) {
    if (random() < 3 / 7) rows.push(charge(iso(day), 2000 + Math.floor(random() * 4000), "MERCADONA SINTESIS"));
    if (random() < 5 / 7) rows.push(charge(iso(day), 150 + Math.floor(random() * 300), "Bar Sintesis"));
    if (random() < 1 / 8) rows.push(charge(iso(day), 4000 + Math.floor(random() * 3000), "REPSOL ES 1234"));
    if (random() < 3 / 30) rows.push(charge(iso(day), random() < 0.4 ? 499 : 1000 + Math.floor(random() * 7000), "AMZN Mktp ES"));
    if (random() < 2 / 30) rows.push(charge(iso(day), 1500 + Math.floor(random() * 2000), "Glovo Sintetico"));
    if (random() < 1 / 7) rows.push(charge(iso(day), 600 + Math.floor(random() * 1400), "UBER *TRIP"));
  }
  return rows;
}

test("1: два года, 12 подписок и частые покупки без категорий — ровно 12 «Подписок» (ложные — не выше «Похоже»)", () => {
  const found = detect(ordinaryLife(), "2027-01-05").filter(row => row.confidence === "high");
  assert.deepEqual(found.map(row => [row.title, row.period, row.operations.length]), [
    ["Adobe Systems", "year", 2],
    ["APPLE.COM/BILL", "month", 24], ["APPLE.COM/BILL", "month", 24],
    ["GIMNASIO SINTESIS", "month", 24],
    ["GITHUB, INC.", "month", 24],
    ["GOOGLE *Google One", "month", 24], ["Google *Play Pass", "month", 24],
    ["IBERDROLA CLIENTES", "month", 24],
    ["Movistar Fibra", "month", 24],
    ["NETFLIX.COM", "month", 24],
    ["Seguro Hogar Sintetico", "quarter", 8],
    ["Spotify P1234ABCD", "month", 24],
  ]);
});

test("1: Mercadona 2–3 раза в неделю, Lidl раз в неделю 45–55 €, Amazon с частыми 4,99 — не «Подписка»", () => {
  const random = seeded(7);
  const rows: Charge[] = [];
  for (let day = 0; day < 730; day++) {
    if (random() < 2.5 / 7) rows.push(charge(iso(day), 2000 + Math.floor(random() * 4000), "MERCADONA SINTESIS"));
    if (day % 7 === 3) rows.push(charge(iso(day), 4500 + Math.floor(random() * 1000), "LIDL SINTETICO"));
    if (random() < 4 / 30) rows.push(charge(iso(day), random() < 0.5 ? 499 : 1500 + Math.floor(random() * 5000), "AMZN Mktp ES"));
  }
  assert.deepEqual(detect(rows, "2027-01-05").filter(row => row.confidence === "high").map(row => row.title), []);
});

test("2: коммуналка 65–95 € раз в месяц — одна подписка «сумма меняется», активная, все 24 списания", () => {
  const random = seeded(11);
  const rows = eachMonth(5, index => [0, 2, -2, 1, -1][index % 5]).map(date => charge(date, 6500 + Math.floor(random() * 3000), "IBERDROLA CLIENTES"));
  const found = detect(rows, "2027-01-10");
  assert.deepEqual(found.map(row => [row.period, row.operations.length, row.amount.kind, row.state]), [["month", 24, "variable", "active"]]);
  // A bill with ±25 % around 100 € too.
  const water = eachMonth(18).map((date, index) => charge(date, [10000, 12500, 7600, 11800, 8200, 9900][index % 6], "Aigues Sintetic"));
  assert.deepEqual(detect(water, "2027-01-10").map(row => [row.period, row.operations.length]), [["month", 24]]);
});

test("3: два места в один день — две подписки; OpenAI 20 и 22 € в один день — две", () => {
  const seats = eachMonth(9).flatMap(date => [charge(date, 899, "Disney Plus"), charge(date, 899, "Disney Plus")]);
  assert.deepEqual(detect(seats, "2027-01-05").map(row => [row.expectedMinor, row.operations.length]), [["899", 24], ["899", 24]]);
  const plans = eachMonth(3).flatMap(date => [charge(date, 2000, "OpenAI *ChatGPT"), charge(date, 2200, "OPENAI *CHATGPT SUBSCR")]);
  assert.deepEqual(detect(plans, "2027-01-05").map(row => [row.expectedMinor, row.operations.length]), [["2000", 24], ["2200", 24]]);
});

test("5: переводы людям, аренда, переводы между счетами и пополнения — не подписка", () => {
  const rows = [
    ...eachMonth(1).map(date => charge(date, 50000, "Transferencia a Juan Sintetico · alquiler")),
    ...eachMonth(2).map(date => charge(date, 20000, "Перевод между счетами", { currency: "RUB", region: "RU" })),
    ...eachMonth(3).map(date => charge(date, 10000, "Revolut Top-up · Apple Pay")),
    ...eachMonth(4).map(date => charge(date, 5000, "Top-up by card *1111")),
    ...eachMonth(5).map(date => charge(date, 300000, "Пополнение. Система быстрых платежей", { currency: "RUB", region: "RU" })),
  ];
  assert.deepEqual(detect(rows, "2027-01-05"), []);
});

test("6: решение «скрыта», все операции которого исчезли, — в скрытых с отметкой «операции не найдены»", () => {
  const rows = eachMonth(10).slice(0, 6).map(date => charge(date, 999, "Synthetic Radio"));
  const [found] = detect(rows, "2025-07-01");
  const decisions: Decision[] = [{ id: found.id, kind: "detected", anchor: found.operations.map(row => [row.account, row.id]),
    seen: { title: "Synthetic Radio", currency: "EUR", region: "ES", period: "month" }, hidden: true, title: "Радио" }];
  const result = resolveSubscriptions([], decisions, "2025-07-01");
  assert.deepEqual(result.map(row => [row.id, row.title, row.hidden, row.orphan, row.operations.length, row.currency]),
    [[found.id, "Радио", true, true, 0, "EUR"]]);
});

test("4: 20 000 операций — ядро не дольше 30 мс", () => {
  const random = seeded(3);
  const rows: Charge[] = [];
  const syllables = ["ka", "lo", "mi", "ru", "te", "so", "vi", "na", "pe", "zu", "do", "ri"];
  for (let index = 0; index < 150; index++) {
    const name = `${syllables[index % 12]}${syllables[Math.floor(index / 12) % 12]}${syllables[(index * 7) % 12]}x`;
    const day = 1 + (index % 27);
    eachMonth(day).forEach(date => rows.push(charge(date, 300 + index * 17, `${name.toUpperCase()} SERVICE`)));
  }
  const shops = ["MERCADONA SINTESIS", "Bar Sintesis", "REPSOL ES 1234", "AMZN Mktp ES", "Glovo Sintetico", "UBER *TRIP", "LIDL SINTETICO"];
  while (rows.length < 20_000) {
    rows.push(charge(iso(Math.floor(random() * 730)), 150 + Math.floor(random() * 8000), shops[Math.floor(random() * shops.length)]));
  }
  // CPU time of this thread, the best of thirty warm runs: the code's own cost. The other test files running beside it
  // stretch the wall clock and the process's helper threads, not this.
  const times: number[] = [];
  let found = detect(rows, "2027-01-05");
  for (let run = 0; run < 30; run++) {
    const started = process.threadCpuUsage();
    found = detect(rows, "2027-01-05");
    const used = process.threadCpuUsage(started);
    times.push((used.user + used.system) / 1000);
  }
  const sure = found.filter(row => row.confidence === "high");
  assert.equal(sure.length, 150);
  assert.equal(sure.some(row => shops.includes(row.title)), false);
  const elapsed = Math.min(...times);
  assert.ok(elapsed <= 30, `ядро заняло ${elapsed.toFixed(1)} мс`);
});
