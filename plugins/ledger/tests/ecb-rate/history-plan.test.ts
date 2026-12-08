// The ECB's history Ledger keeps (rates history slice): five years back from Ledger's today, asked by calendar years —
// the older years backwards from what is covered, the newer days forwards — so what is covered stays one span even when a
// run stops halfway. Today is never taken as covered: before about 16:00 CET it is not published, the next run asks again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cbrMaxEmptyDays, coverAfter, ecbMaxEmptyDays, historyFrom, historyGaps, longEmpty, planEcbHistory } from "../../src/core/spain-tax/ecb-history.ts";

const spans = (plan: ReturnType<typeof planEcbHistory>) => plan.map(row => `${row.from}..${row.until}`);

test("Начало истории — тот же день пять лет назад; 29.02 — 28.02", () => {
  assert.equal(historyFrom("2026-12-08"), "2021-12-08");
  assert.equal(historyFrom("2028-02-29"), "2023-02-28");
});

test("Пустая история: шесть запросов по годам, по возрастанию, от 08.12.2021 до сегодня", () => {
  assert.deepEqual(spans(planEcbHistory("USD", "2026-12-08", null)), ["2021-12-08..2021-12-31", "2022-01-01..2022-12-31", "2023-01-01..2023-12-31",
    "2024-01-01..2024-12-31", "2025-01-01..2025-12-31", "2026-01-01..2026-12-08"]);
  assert.equal(planEcbHistory("USD", "2026-12-08", null)[0].url,
    "https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?startPeriod=2021-12-08&endPeriod=2021-12-31");
});

test("Охвачено 01.03.2023–01.12.2026: старшие годы — назад от охвата, затем новые дни", () => {
  assert.deepEqual(spans(planEcbHistory("USD", "2026-12-08", { from: "2023-03-01", through: "2026-12-01" })),
    ["2023-01-01..2023-02-28", "2022-01-01..2022-12-31", "2021-12-08..2021-12-31", "2026-12-02..2026-12-08"]);
});

test("Охвачено всё до вчера: спрашивается только сегодня", () => {
  assert.deepEqual(spans(planEcbHistory("USD", "2026-12-08", { from: "2021-12-08", through: "2026-12-07" })), ["2026-12-08..2026-12-08"]);
});

test("Сегодняшний курс пришёл — сегодня охвачен; до публикации план только по вчера", () => {
  assert.deepEqual(coverAfter({ from: "2021-12-08", through: "2026-12-06" }, { from: "2026-12-07", until: "2026-12-08" }, "2026-12-08", "2026-12-08"),
    { from: "2021-12-08", through: "2026-12-08" });
  assert.deepEqual(spans(planEcbHistory("USD", "2026-12-08", { from: "2021-12-08", through: "2026-12-06" }, "2026-12-07")), ["2026-12-07..2026-12-07"]);
  assert.deepEqual(planEcbHistory("USD", "2026-12-08", { from: "2021-12-08", through: "2026-12-07" }, "2026-12-07"), []);
});

test("Охват после успешного запроса: сегодняшний день не охвачен; несмежный запрос охват не меняет", () => {
  assert.deepEqual(coverAfter(null, { from: "2026-01-01", until: "2026-12-08" }, "2026-12-08", "2026-12-07"), { from: "2026-01-01", through: "2026-12-07" });
  assert.deepEqual(coverAfter({ from: "2023-03-01", through: "2026-12-01" }, { from: "2023-01-01", until: "2023-02-28" }, "2026-12-08"),
    { from: "2023-01-01", through: "2026-12-01" });
  assert.deepEqual(coverAfter({ from: "2021-12-08", through: "2026-12-07" }, { from: "2026-12-08", until: "2026-12-08" }, "2026-12-08"),
    { from: "2021-12-08", through: "2026-12-07" });
  assert.deepEqual(coverAfter({ from: "2023-03-01", through: "2026-12-01" }, { from: "2022-01-01", until: "2022-12-31" }, "2026-12-08"),
    { from: "2023-03-01", through: "2026-12-01" });
});

// Review 1, finding 1. Thresholds from the real services (coordinator's and own requests, 08.12.2026, five years each): the
// ECB's longest run without a quote is 4 days (Easter Friday–Monday; 25–26.12 with a weekend), the Bank of Russia's — 12
// (31.12.2025 → 13.01.2026; New Year holidays otherwise 9–11). With a margin: 5 and 14.
test("пороги: ЕЦБ — 5 дней без курса, ЦБ РФ — 14", () => {
  assert.deepEqual([ecbMaxEmptyDays, cbrMaxEmptyDays], [5, 14]);
});

test("длинный пустой отрезок: пустой год — отказ; Пасха (4 дня) — нет; хвост у сегодня/вчера не проверяется", () => {
  // The whole of 2024 empty.
  assert.deepEqual(longEmpty([], { from: "2024-01-01", until: "2024-12-31" }, "2026-12-08", 5), { from: "2024-01-01", until: "2024-12-31" });
  // Easter 2025: 17.04 (Thu) → 22.04 (Tue): 18–21.04 without a quote, 4 days.
  assert.equal(longEmpty(["2025-04-17", "2025-04-22"], { from: "2025-04-17", until: "2025-04-22" }, "2026-12-08", 5), null);
  // A year with a hole 01.06–30.06 (30 days).
  assert.deepEqual(longEmpty(["2024-05-31", "2024-07-01"], { from: "2024-05-31", until: "2024-07-01" }, "2026-12-08", 5),
    { from: "2024-06-01", until: "2024-06-30" });
  // A weekend asked on its Sunday: empty and short — no refusal.
  assert.equal(longEmpty([], { from: "2026-11-07", until: "2026-11-08" }, "2026-11-08", 5), null);
  // An empty range ending yesterday or today: only the days before yesterday count (none here).
  assert.equal(longEmpty([], { from: "2026-12-01", until: "2026-12-08" }, "2026-12-08", 14), null);
  assert.deepEqual(longEmpty([], { from: "2026-12-01", until: "2026-12-08" }, "2026-12-08", 5), { from: "2026-12-01", until: "2026-12-06" });
});

test("охват: пустой хвост, доходящий до вчера или сегодня, не охватывается", () => {
  // Monday 07.12: the answer ends with Saturday 05.12 — Sunday and Monday stay uncovered.
  assert.deepEqual(coverAfter({ from: "2021-12-07", through: "2026-12-04" }, { from: "2026-12-05", until: "2026-12-07" }, "2026-12-07", "2026-12-05"),
    { from: "2021-12-07", through: "2026-12-05" });
  // A weekend asked on Sunday, nothing came: the coverage stays (asked again the next day).
  assert.deepEqual(coverAfter({ from: "2021-11-08", through: "2026-11-06" }, { from: "2026-11-07", until: "2026-11-08" }, "2026-11-08", null),
    { from: "2021-11-08", through: "2026-11-06" });
});

test("разрывы в загруженной истории: дни без курса дольше порога внутри охвата — отрезки к повторному запросу", () => {
  const days = ["2023-12-29", "2025-01-02", "2025-01-03", "2025-01-06"];
  assert.deepEqual(historyGaps(days, { from: "2023-12-29", through: "2025-01-06" }, "2026-12-08", 5), [{ from: "2023-12-30", until: "2025-01-01" }]);
  // Empty before the first kept day and after the last, before yesterday: gaps too.
  assert.deepEqual(historyGaps(["2025-01-20"], { from: "2025-01-01", through: "2025-02-28" }, "2026-12-08", 5),
    [{ from: "2025-01-01", until: "2025-01-19" }, { from: "2025-01-21", until: "2025-02-28" }]);
  assert.deepEqual(historyGaps(["2026-12-04"], { from: "2026-12-04", through: "2026-12-07" }, "2026-12-08", 5), []);
});
