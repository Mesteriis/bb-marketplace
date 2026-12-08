// Rates history slice: what «Официальные курсы» in the settings shows — one row per source and currency: the span loaded,
// the days with a rate, the latest run in Ledger's day and time (Madrid), what is left and the error. Literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { officialRatesRows } from "../../src/ui/settings/official-rates-model.ts";

const ecb = {
  source: "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998)", loadedToday: true,
  currencies: [
    { currency: "GBP", from: null, through: null, days: 0, first: null, last: null, gaps: [],
      error: "08.12.2021–31.12.2021: ЕЦБ ответил кодом 503: курс не получен.", unpublished: false },
    { currency: "USD", from: "2021-12-08", through: "2026-12-08", days: 1282, first: "2021-12-08", last: "2026-12-08",
      gaps: [{ from: "2024-01-01", until: "2024-12-31" }], error: null, unpublished: false },
    { currency: "GEL", from: null, through: null, days: 0, first: null, last: null, gaps: [], error: null, unpublished: true },
  ],
  last: { trigger: "auto" as const, startedAt: "2026-12-08T16:20:00.000Z", finishedAt: "2026-12-08T16:20:09.000Z", received: 2, left: 0, error: null },
};
const cbr = { source: "ЦБ РФ, официальный курс евро", loadedToday: false, from: "2021-12-08", through: "2026-12-06", days: 1230, first: "2021-12-08",
  last: "2026-12-05", gaps: [], run: { trigger: "button" as const, startedAt: "2026-12-08T07:00:00.000Z", finishedAt: "2026-12-08T07:00:30.000Z", received: 0,
    left: 3, error: "07.12.2026–08.12.2026: ЦБ РФ ответил кодом 503: курсы не получены." } };

test("строки: ЕЦБ по валютам, ЦБ РФ — евро; с/по, дней, запуск по Мадриду, ошибка и что осталось", () => {
  assert.deepEqual(officialRatesRows({ status: "ready", value: ecb }, { status: "ready", value: cbr }), [
    { id: "ecb:GBP", source: "ЕЦБ", currency: "GBP", span: "ещё не загружено", days: "0", run: "08.12.2026 17:20, автоматически: получено 2 — сегодня загружено",
      problem: "08.12.2021–31.12.2021: ЕЦБ ответил кодом 503: курс не получен." },
    { id: "ecb:USD", source: "ЕЦБ", currency: "USD", span: "08.12.2021 – 08.12.2026", days: "1282", run: "08.12.2026 17:20, автоматически: получено 2 — сегодня загружено",
      problem: "Разрыв 01.01.2024–31.12.2024: курсов нет, запросится снова." },
    { id: "ecb:GEL", source: "ЕЦБ", currency: "GEL", span: "ещё не загружено", days: "0", run: "08.12.2026 17:20, автоматически: получено 2 — сегодня загружено",
      problem: "ЕЦБ не публикует официальный курс этой валюты: проверяется раз в сутки." },
    { id: "cbr:EUR", source: "ЦБ РФ", currency: "EUR", span: "08.12.2021 – 06.12.2026", days: "1230", run: "08.12.2026 08:00, по кнопке: получено 0 — сегодня ещё не загружено",
      problem: "Осталось 3 дн. 07.12.2026–08.12.2026: ЦБ РФ ответил кодом 503: курсы не получены." },
  ]);
});

test("до первой загрузки и при сбое чтения состояния: это видно строкой источника", () => {
  const empty = { ...cbr, from: null, through: null, days: 0, first: null, last: null, gaps: [], run: null };
  assert.deepEqual(officialRatesRows({ status: "error", message: "нет связи" }, { status: "ready", value: empty }), [
    { id: "ecb:error", source: "ЕЦБ", currency: "—", span: "—", days: "—", run: "—", problem: "Состояние не прочитано: нет связи" },
    { id: "cbr:EUR", source: "ЦБ РФ", currency: "EUR", span: "ещё не загружено", days: "0", run: "запусков ещё не было", problem: "" },
  ]);
});
