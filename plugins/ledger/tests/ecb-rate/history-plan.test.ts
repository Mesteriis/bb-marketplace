// The ECB's history Ledger keeps (rates history slice): five years back from Ledger's today, asked by calendar years —
// the older years backwards from what is covered, the newer days forwards — so what is covered stays one span even when a
// run stops halfway. Today is never taken as covered: before about 16:00 CET it is not published, the next run asks again.
import assert from "node:assert/strict";
import { test } from "node:test";
import { coverAfter, historyFrom, planEcbHistory } from "../../src/core/spain-tax/ecb-history.ts";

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
  assert.deepEqual(coverAfter({ from: "2021-12-08", through: "2026-12-06" }, { from: "2026-12-07", until: "2026-12-08" }, "2026-12-08", true),
    { from: "2021-12-08", through: "2026-12-08" });
  assert.deepEqual(spans(planEcbHistory("USD", "2026-12-08", { from: "2021-12-08", through: "2026-12-06" }, "2026-12-07")), ["2026-12-07..2026-12-07"]);
  assert.deepEqual(planEcbHistory("USD", "2026-12-08", { from: "2021-12-08", through: "2026-12-07" }, "2026-12-07"), []);
});

test("Охват после успешного запроса: сегодняшний день не охвачен; несмежный запрос охват не меняет", () => {
  assert.deepEqual(coverAfter(null, { from: "2026-01-01", until: "2026-12-08" }, "2026-12-08"), { from: "2026-01-01", through: "2026-12-07" });
  assert.deepEqual(coverAfter({ from: "2023-03-01", through: "2026-12-01" }, { from: "2023-01-01", until: "2023-02-28" }, "2026-12-08"),
    { from: "2023-01-01", through: "2026-12-01" });
  assert.deepEqual(coverAfter({ from: "2021-12-08", through: "2026-12-07" }, { from: "2026-12-08", until: "2026-12-08" }, "2026-12-08"),
    { from: "2021-12-08", through: "2026-12-07" });
  assert.deepEqual(coverAfter({ from: "2023-03-01", through: "2026-12-01" }, { from: "2022-01-01", until: "2022-12-31" }, "2026-12-08"),
    { from: "2023-03-01", through: "2026-12-01" });
});
