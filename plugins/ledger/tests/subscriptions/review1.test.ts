// Review 1 of 4052689d: the reviewer's experiments as literals (synthetic data).
import assert from "node:assert/strict";
import { test } from "node:test";
import { detect, type Charge } from "../../src/core/subscriptions/detect.ts";
import { forecast } from "../../src/core/subscriptions/forecast.ts";
import type { Decision } from "../../src/core/subscriptions/model.ts";
import { resolveSubscriptions } from "../../src/core/subscriptions/resolve.ts";

let sequence = 0;
function charge(date: string, minor: string, description: string, extra: Partial<Charge> = {}): Charge {
  sequence++;
  return { account: "acct-es", id: `r-${String(sequence).padStart(5, "0")}`, date, minor, currency: "EUR", description,
    region: "ES", sphere: "personal", category: null, ...extra };
}
const monthly = (from: number, count: number, day: string, minor: string, description: string, extra: Partial<Charge> = {}) =>
  Array.from({ length: count }, (_, index) => {
    const month = from + index;
    const date = `${2025 + Math.floor((month - 1) / 12)}-${String((month - 1) % 12 + 1).padStart(2, "0")}-${day}`;
    return charge(date, minor, description, extra);
  });
const refs = (rows: readonly Charge[]) => rows.map(row => [row.account, row.id] as [string, string]);

test("1: объединение держится за якорь операций: пришли старые операции — Family с Solo остаются одной подпиской", () => {
  // Months are numbered from January 2025: 12 is December 2025.
  const family = monthly(19, 4, "05", "-1799", "SPOTIFY FAMILY");
  const solo = monthly(12, 11, "20", "-1099", "SPOTIFY P1234ABCD SPOTIFY.COM");
  const decisions: Decision[] = [{ id: "d-family", kind: "detected", anchor: refs(family), merged: [{ from: "d-solo", anchor: refs(solo) }],
    title: "Spotify дома" }];
  const before = resolveSubscriptions([...family, ...solo], decisions, "2026-11-25");
  assert.deepEqual(before.map(row => [row.id, row.title, row.operations.length]), [["d-family", "Spotify дома", 15]]);
  const older = [charge("2025-10-20", "-1099", "SPOTIFY P1234ABCD SPOTIFY.COM"), charge("2025-11-20", "-1099", "Spotify")];
  const after = resolveSubscriptions([...older, ...family, ...solo], decisions, "2026-11-25");
  assert.deepEqual(after.map(row => [row.id, row.title, row.operations.length]), [["d-family", "Spotify дома", 17]]);
});

test("1: цепочка C→A→T — одна подписка со всеми операциями; смена описаний решение не переносит", () => {
  const t = monthly(13, 6, "03", "-500", "Synthetic Tee");
  const a = monthly(13, 6, "12", "-900", "Other Alpha");
  const c = monthly(13, 6, "21", "-1500", "Third Gamma");
  const decisions: Decision[] = [{ id: "d-t", kind: "detected", anchor: refs(t), merged: [{ from: "d-a", anchor: refs(a) }, { from: "d-c", anchor: refs(c) }],
    sphere: "business" }];
  const result = resolveSubscriptions([...t, ...a, ...c], decisions, "2026-07-01");
  assert.deepEqual(result.map(row => [row.id, row.operations.length, row.sphere]), [["d-t", 18, "business"]]);
  // The bank renamed every description: the stable operation keys keep the decision where it was.
  const renamed = [...t, ...a, ...c].map(row => ({ ...row, description: row.description.toUpperCase() + " · NEW NAME" }));
  assert.deepEqual(resolveSubscriptions(renamed, decisions, "2026-07-01").map(row => [row.id, row.operations.length]), [["d-t", 18]]);
  // Operations of the decision are gone: it is not carried to another subscription; it stays hidden, «операции не найдены».
  const other = monthly(13, 6, "15", "-700", "Unrelated Delta");
  assert.deepEqual(resolveSubscriptions(other, decisions, "2026-07-01").map(row => [row.id, row.sphere, row.hidden, row.orphan]),
    [["d-t", "business", true, true], [detect(other, "2026-07-01")[0].id, "personal", false, false]]);
});

test("4: одно отличительное имя — Netflix, Яндекс Плюс, Disney Plus, Google One пишутся по-разному, подписка одна", () => {
  const spellings = (names: string[], from: number, day: string, minor: string, extra: Partial<Charge> = {}) =>
    names.map((name, index) => monthly(from + index, 1, day, minor, name, extra)[0]);
  const rows = [
    ...spellings(["Netflix.com", "NETFLIX.COM Amsterdam NL", "Netflix.com", "NETFLIX.COM Amsterdam NL"], 19, "07", "-1399"),
    ...spellings(["Яндекс Плюс", "YANDEX*PLUS", "Яндекс Плюс", "YANDEX*PLUS"], 19, "10", "-39900", { currency: "RUB", region: "RU" }),
    ...spellings(["Disney Plus", "Disney+", "DISNEY PLUS", "Disney+"], 19, "14", "-899"),
    ...spellings(["GOOGLE *Google One", "Google One g.co/helppay#", "GOOGLE*GOOGLE ONE", "GOOGLE *Google One",
      "Google One g.co/helppay#", "GOOGLE*GOOGLE ONE"], 17, "22", "-199"),
  ];
  const found = detect(rows, "2026-11-25");
  assert.deepEqual(found.map(row => [row.currency, row.period, row.operations.length, row.expectedMinor]).sort(), [
    ["EUR", "month", 4, "1399"], ["EUR", "month", 4, "899"], ["EUR", "month", 6, "199"], ["RUB", "month", 4, "39900"],
  ]);
});

test("5: второе списание в тот же день — отметка «двойное списание», подписка жива", () => {
  const rows = monthly(19, 5, "09", "-999", "Synthetic Music");
  rows.push(charge("2026-09-09", "-999", "Synthetic Music"));
  const [found] = detect(rows, "2026-11-20");
  assert.deepEqual([found.period, found.operations.length, found.doubleCharges, found.nextDate], ["month", 6, ["2026-09-09"], "2026-12-09"]);
});

test("6: «возможно отменена» — отдельной строкой «под вопросом», в 12 месяцах не дальше трёх периодов от последнего списания", () => {
  const rows = [...monthly(19, 4, "01", "-3500", "Gimnasio Sintesis"), ...monthly(18, 6, "05", "-999", "Synthetic Stream")];
  const subscriptions = resolveSubscriptions(rows, [], "2026-11-10");
  assert.deepEqual(subscriptions.map(row => [row.title, row.state]),
    [["Gimnasio Sintesis", "maybe_cancelled"], ["Synthetic Stream", "active"]]);
  const month = forecast(subscriptions, "2026-11-10", "30d");
  assert.deepEqual(month.totals, [{ region: "ES", currency: "EUR", sphere: "personal", minor: "999", count: 1, reimbursableMinor: "0" }]);
  assert.deepEqual(month.doubtful, [{ region: "ES", currency: "EUR", sphere: "personal", minor: "3500", count: 1, reimbursableMinor: "0" }]);
  const year = forecast(subscriptions, "2026-11-10", "12m");
  // Last charge 01.10.2026: three periods later is 01.01.2027 — no gym payment after it.
  assert.deepEqual(year.payments.filter(row => row.title === "Gimnasio Sintesis").map(row => row.date), ["2026-12-01", "2027-01-01"]);
});

test("7: отмена с будущей датой — списания до неё в прогнозе; списания после даты отмены помечены", () => {
  const rows = monthly(18, 6, "15", "-1200", "Synthetic Cloud");
  const [found] = detect(rows, "2026-12-01");
  const decisions: Decision[] = [{ id: found.id, kind: "detected", anchor: refs(found.operations), cancelled: "2027-02-01" }];
  const [future] = resolveSubscriptions(rows, decisions, "2026-12-01");
  assert.deepEqual([future.state, future.cancelledOn, future.afterCancel], ["active", "2027-02-01", 0]);
  assert.deepEqual(forecast([future], "2026-12-01", "12m").payments.map(row => row.date), ["2026-12-15", "2027-01-15"]);
  const past: Decision[] = [{ ...decisions[0], cancelled: "2026-09-01" } as Decision];
  const [cancelled] = resolveSubscriptions(rows, past, "2026-12-01");
  assert.deepEqual([cancelled.state, cancelled.afterCancel], ["cancelled", 3]);
});

test("8: переводы людям и пополнения карт — не подписка", () => {
  const rows = [
    ...monthly(19, 6, "01", "-45000", "Bizum enviado a Synthetic Person"),
    ...monthly(19, 6, "02", "-30000", "Transferencia realizada · Alquiler sintetico"),
    ...monthly(19, 6, "03", "-500000", "Перевод по номеру телефона +7 900 *** 00 00", { currency: "RUB", region: "RU" }),
    ...monthly(19, 6, "04", "-200000", "Перевод СБП Синтетическому Получателю", { currency: "RUB", region: "RU" }),
    ...monthly(19, 6, "05", "-10000", "Internal transfer to contract 4000000000"),
    ...monthly(19, 6, "06", "-2000", "Recarga de tarjetas prepago · Synthetic"),
  ];
  assert.deepEqual(detect(rows, "2026-12-01"), []);
});

test("9: неделя — только при стабильной сумме (±2 %) и ≥4 списаниях с шагом 7±1; 180 €/мес и разовые ~187 € — только месяц", () => {
  const shop = ["2026-10-05", "2026-10-12", "2026-10-19", "2026-10-26", "2026-11-02"].map((date, index) =>
    charge(date, ["-5000", "-5400", "-4700", "-5200", "-4900"][index], "Mercado Sintetico"));
  assert.deepEqual(detect(shop, "2026-11-05"), []);
  const three = ["2026-10-05", "2026-10-12", "2026-10-19"].map(date => charge(date, "-1500", "Yoga Sintetico"));
  assert.deepEqual(detect(three, "2026-10-20"), []);
  const four = ["2026-10-05", "2026-10-12", "2026-10-20", "2026-10-26"].map(date => charge(date, "-1500", "Clase Sintetica"));
  assert.deepEqual(detect(four, "2026-10-27").map(row => [row.period, row.operations.length]), [["week", 4]]);
  const coach = [...monthly(19, 6, "10", "-18000", "Coach Sintetico"),
    // Separate payments of about 187 €, not on a weekly step.
    ...["2026-08-13", "2026-08-19", "2026-08-28", "2026-09-03"].map((date, index) =>
      charge(date, ["-18650", "-18800", "-18590", "-18760"][index], "Coach Sintetico"))];
  const found = detect(coach, "2026-11-20");
  assert.deepEqual(found.map(row => [row.period, row.expectedMinor, row.operations.length]), [["month", "18000", 6]]);
});
