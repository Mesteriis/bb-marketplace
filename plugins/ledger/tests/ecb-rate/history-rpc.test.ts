// Rates history slice through the plugin's RPC with the network substituted: the owner's «Обновить» fills the ECB's
// official history of the data's currencies (here USD — the contract's settlement and its invoice), the state says what is
// kept; «Предложить курс ЕЦБ» for a covered day — a weekend too — asks nothing. Synthetic data.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fxStand } from "../fx-income/fixture.ts";

// The real header (coordinator's request of 08.12.2026).
const head = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,OBS_CONF,OBS_PRE_BREAK,OBS_COM,TIME_FORMAT,BREAKS,COLLECTION,COMPILING_ORG";
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** The ECB stand-in: working days of the range up to `published`, 1.1172 for 30.10.2026 and 1.1000 otherwise. */
function ecb(t: TestContext, published: string) {
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (target: string) => {
    asked.push(String(target));
    const url = new URL(String(target));
    const rows: string[] = [];
    for (let day = url.searchParams.get("startPeriod") ?? ""; day <= (url.searchParams.get("endPeriod") ?? "") && day <= published; day = shift(day, 1)) {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (weekday !== 0 && weekday !== 6) rows.push(`EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,${day},${day === "2026-10-30" ? "1.1172" : "1.1000"},A,F,,,P1D,,A,`);
    }
    return new Response(rows.length ? [head, ...rows].join("\n") : "", { status: 200, headers: { "content-type": "text/csv" } });
  });
  return asked;
}

test("«Обновить»: история USD за пять лет годами; состояние — с/по, дней, последний запуск; предложение на выходной без сети", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  const asked = ecb(t, "2026-11-25");
  const view = await stand.call("spainTax.refreshEcbRates");
  // 10:00 UTC is 11:00 in Frankfurt: today is not published yet — the history runs through yesterday.
  assert.deepEqual(asked.map(url => new URL(url).search), ["?startPeriod=2021-11-25&endPeriod=2021-12-31", "?startPeriod=2022-01-01&endPeriod=2022-12-31",
    "?startPeriod=2023-01-01&endPeriod=2023-12-31", "?startPeriod=2024-01-01&endPeriod=2024-12-31", "?startPeriod=2025-01-01&endPeriod=2025-12-31",
    "?startPeriod=2026-01-01&endPeriod=2026-11-24"]);
  // 25.11.2021 (Thu) … 24.11.2026 (Tue): 1 304 working days (counted apart from the code).
  assert.deepEqual(view.currencies, [{ currency: "USD", from: "2021-11-25", through: "2026-11-24", days: 1304, first: "2021-11-25", last: "2026-11-24", gaps: [], error: null, unpublished: false }]);
  assert.equal(view.source, "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998)");
  assert.equal(view.loadedToday, false);
  assert.deepEqual([view.last.trigger, view.last.received, view.last.left, view.last.error], ["button", 1304, 0, null]);
  assert.deepEqual(await stand.call("spainTax.ecbRates"), view);
  // The weekend's proposal reads the history: the Friday's quote, no request.
  const proposal = await stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id });
  assert.deepEqual([proposal.rate, proposal.on, proposal.euroMinor], ["1.1172", "2026-10-30", "322234"]);
  assert.equal(asked.length, 6);
});

test("Состояние до первой загрузки: валюта данных без истории, запусков нет; чтение состояния не ходит в сеть и ничего не пишет", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const asked = ecb(t, "2026-11-25");
  const db = stand.bb.storage.database() as any;
  const before = db.prepare("SELECT count(*) AS n FROM ledger_ecb_runs").get().n;
  const view = await stand.call("spainTax.ecbRates");
  assert.deepEqual([view.last, view.loadedToday, asked.length, db.prepare("SELECT count(*) AS n FROM ledger_ecb_runs").get().n],
    [null, false, 0, before]);
  assert.deepEqual(view.currencies, [{ currency: "USD", from: null, through: null, days: 0, first: null, last: null, gaps: [], error: null, unpublished: false }]);
});
