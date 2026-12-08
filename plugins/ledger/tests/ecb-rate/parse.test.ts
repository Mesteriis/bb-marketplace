// The ECB's answer is untrusted data: read only rows of the currency asked, against EUR, inside the range asked, with a
// positive number; anything else refuses with a reason, nothing kept. The proposal: the quote of the operation's day, or the
// last working day before it — said plainly. Literals: the quotes the coordinator received on 08.12.2026.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ecbRateRequest, parseEcbCsv, proposeEcbRate } from "../../src/core/spain-tax/ecb-rate.ts";

const header = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,TITLE";
const row = (day: string, value: string, currency = "USD") => `EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${day},${value},A,"US dollar/Euro, ECB reference"`;
const answer = [header, row("2026-10-28", "1.1133"), row("2026-10-29", "1.113"), row("2026-10-30", "1.1172"), row("2026-11-02", "1.1216"),
  row("2026-11-03", "1.1179")].join("\n");
const range = { currency: "USD", from: "2026-10-20", until: "2026-11-03" };

test("Ответ ЕЦБ читается: дни и котировки как опубликованы (запятая в заголовке не мешает)", () => {
  assert.deepEqual(parseEcbCsv(answer, range), { quotes: [
    { day: "2026-10-28", value: "1.1133" }, { day: "2026-10-29", value: "1.113" }, { day: "2026-10-30", value: "1.1172" },
    { day: "2026-11-02", value: "1.1216" }, { day: "2026-11-03", value: "1.1179" }] });
});

test("Недоверенный ответ — отказ с текстом", () => {
  assert.deepEqual(parseEcbCsv("", range), { error: "ЕЦБ не дал справочный курс USD за 20.10.2026–03.11.2026." });
  assert.deepEqual(parseEcbCsv(header, range), { error: "ЕЦБ не дал справочный курс USD за 20.10.2026–03.11.2026." });
  assert.deepEqual(parseEcbCsv([header, row("2026-10-30", "1.1172", "GBP")].join("\n"), range), { error: "Ответ ЕЦБ не по той валюте: GBP вместо USD." });
  assert.deepEqual(parseEcbCsv([header, row("2026-10-30", "NaN")].join("\n"), range), { error: "В ответе ЕЦБ не число: «NaN» на 30.10.2026." });
  assert.deepEqual(parseEcbCsv([header, row("2026-10-30", "0")].join("\n"), range), { error: "В ответе ЕЦБ не число: «0» на 30.10.2026." });
  assert.deepEqual(parseEcbCsv([header, row("2026-11-04", "1.1267")].join("\n"), range), { error: "В ответе ЕЦБ день 04.11.2026 вне запрошенных 20.10.2026–03.11.2026." });
  assert.deepEqual(parseEcbCsv("date,value\n2026-10-30,1.1172", range), { error: "Ответ ЕЦБ не прочитан: нет столбцов TIME_PERIOD и OBS_VALUE." });
});

test("Запрос: валюта и диапазон дат — 14 дней до дня операции; рубль и евро не запрашиваются; день позже сегодняшнего — нет", () => {
  assert.deepEqual(ecbRateRequest("USD", "2026-10-31", "2026-12-08"), { currency: "USD", from: "2026-10-17", until: "2026-10-31",
    url: "https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?startPeriod=2026-10-17&endPeriod=2026-10-31" });
  assert.deepEqual(ecbRateRequest("RUB", "2026-10-31", "2026-12-08"),
    { error: "ЕЦБ не публикует справочный курс рубля с 01.03.2022: курс RUB вводится вручную." });
  assert.deepEqual(ecbRateRequest("EUR", "2026-10-31", "2026-12-08"), { error: "Счёт в EUR: курс не нужен." });
  assert.deepEqual(ecbRateRequest("USD", "2026-12-09", "2026-12-08"),
    { error: "День операции 09.12.2026 позже сегодняшнего: курс ЕЦБ на него ещё не опубликован." });
});

const quotes = parseEcbCsv(answer, range);
const source = "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998)";

test("Предложение: курс дня операции", () => {
  assert.deepEqual(proposeEcbRate("USD", "2026-10-30", "2026-12-08", "quotes" in quotes ? quotes.quotes : []),
    { rate: "1.1172", direction: "units_per_eur", on: "2026-10-30", source, note: "ЕЦБ, официальный справочный курс на 30.10.2026." });
});

test("Предложение: выходной — последний рабочий день до него, сказано прямо", () => {
  assert.deepEqual(proposeEcbRate("USD", "2026-10-31", "2026-12-08", "quotes" in quotes ? quotes.quotes : []),
    { rate: "1.1172", direction: "units_per_eur", on: "2026-10-30", source, note: "ЕЦБ, 30.10.2026 — на 31.10.2026 курса нет." });
});

test("Предложение: сегодня до публикации — курса на день ещё нет, предложен последний опубликованный с датой", () => {
  assert.deepEqual(proposeEcbRate("USD", "2026-11-04", "2026-11-04", "quotes" in quotes ? quotes.quotes : []),
    { rate: "1.1179", direction: "units_per_eur", on: "2026-11-03", source,
      note: "На день операции 04.11.2026 курса ЕЦБ пока нет (публикуется около 16:00 CET); предложен последний опубликованный — от 03.11.2026." });
});

test("Предложение: в окне ни одной котировки — отказ", () => {
  assert.deepEqual(proposeEcbRate("USD", "2026-10-31", "2026-12-08", []), { error: "ЕЦБ не дал курс USD на 31.10.2026 и за 14 дней до него." });
});

test("Проверка 1 среза ЕЦБ: два разных значения на один день — отказ; одинаковый повтор — одна котировка", () => {
  assert.deepEqual(parseEcbCsv([header, row("2026-10-30", "1.1172"), row("2026-10-30", "9.9")].join("\n"), range),
    { error: "В ответе ЕЦБ два значения на 30.10.2026: 1.1172 и 9.9." });
  assert.deepEqual(parseEcbCsv([header, row("2026-10-30", "1.1172"), row("2026-10-30", "1.1172")].join("\n"), range),
    { quotes: [{ day: "2026-10-30", value: "1.1172" }] });
});

test("Проверка 1 среза ЕЦБ: нет столбца валюты — отказ; ключ ряда не той валюты — отказ", () => {
  assert.deepEqual(parseEcbCsv(["KEY,TIME_PERIOD,OBS_VALUE", "EXR.D.USD.EUR.SP00.A,2026-10-30,1.1172"].join("\n"), range),
    { error: "Ответ ЕЦБ не прочитан: нет столбца валюты CURRENCY." });
  assert.deepEqual(parseEcbCsv([header, row("2026-10-30", "1.1172").replace("EXR.D.USD.EUR", "EXR.D.GBP.EUR")].join("\n"), range),
    { error: "Ответ ЕЦБ не по тому ряду: EXR.D.GBP.EUR.SP00.A вместо EXR.D.USD.EUR.SP00.A." });
});
