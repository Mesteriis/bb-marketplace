// «Предложить курс ЕЦБ» through the plugin's RPC with the network substituted: only the currency and the days go out
// (redirect refused); the quotes received are kept and never asked again; the proposal only fills the owner's form —
// nothing is written into the invoice; an untrusted answer or no network refuses and keeps nothing. Synthetic data.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fxStand } from "../fx-income/fixture.ts";

const header = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,TITLE";
const row = (day: string, value: string, currency = "USD") => `EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${day},${value},A,"US dollar/Euro"`;
const october = [header, row("2026-10-28", "1.1133"), row("2026-10-29", "1.113"), row("2026-10-30", "1.1172")].join("\n");
const source = "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998)";

function network(t: TestContext, answer: () => Response | Promise<Response>) {
  const asked: { url: string; accept: string | null; redirect: string | undefined }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    asked.push({ url: String(url), accept: new Headers(init.headers).get("accept"), redirect: init.redirect });
    return answer();
  });
  return asked;
}

async function standOn(t: TestContext, issuedOn: string) {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue(issuedOn, [{ description: "Backend development, October 2026", minor: "360000" }]);
  const ecbRows = () => (stand.bb.storage.database() as any).prepare("SELECT currency, day, json_extract(body, '$.value') AS value FROM ledger_ecb_rates ORDER BY day").all()
    .map((item: any) => [item.currency, item.day, item.value]);
  return { stand, invoice, ecbRows };
}

test("Выходной 31.10.2026: запрос 17.10–31.10, предложен курс 30.10 с прямой оговоркой; в счёт ничего не записано", async t => {
  const asked = network(t, () => new Response(october, { headers: { "content-type": "text/csv" } }));
  const { stand, invoice, ecbRows } = await standOn(t, "2026-10-31");
  assert.deepEqual(await stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id }),
    { rate: "1.1172", direction: "units_per_eur", on: "2026-10-30", source, note: "ЕЦБ, 30.10.2026 — на 31.10.2026 курса нет.", euroMinor: "322234" });
  assert.deepEqual(asked, [{ url: "https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?startPeriod=2026-10-17&endPeriod=2026-10-31",
    accept: "text/csv", redirect: "error" }]);
  assert.deepEqual(ecbRows(), [["USD", "2026-10-28", "1.1133"], ["USD", "2026-10-29", "1.113"], ["USD", "2026-10-30", "1.1172"]]);
  assert.deepEqual(await stand.call("spainTax.saleRates"), []);
});

test("Полученная котировка не перезапрашивается: курс дня операции уже есть — сети нет", async t => {
  const asked = network(t, () => new Response(october));
  const { stand, invoice } = await standOn(t, "2026-10-30");
  await stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id });
  const again = await stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id });
  assert.deepEqual([asked.length, again.rate, again.note], [1, "1.1172", "ЕЦБ, официальный справочный курс на 30.10.2026."]);
});

test("Сохранённое предложение: графа 120 — 3 600,00 USD ÷ 1,1172 = 3 222,34 €", async t => {
  network(t, () => new Response(october));
  const { stand, invoice } = await standOn(t, "2026-10-30");
  const { euroMinor: _, note: __, ...proposal } = await stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id });
  await stand.call("spainTax.setSaleRate", { invoiceId: invoice.id, ...proposal });
  const quarter = await stand.call("spainTax.quarter", { year: 2026, quarter: 4 });
  const sale = quarter.rows.find((item: any) => item.kind === "sale");
  assert.deepEqual([sale.baseMinor, sale.boxes, sale.note], ["322234", ["120"], `No sujeta: ст. 69 LIVA. Курс 1,1172 USD за 1 EUR от 30.10.2026 (${source}).`]);
});

test("Недоверенный ответ и сбой сети — отказ с текстом, ничего не сохранено", async t => {
  let answer: () => Response | Promise<Response> = () => new Response([header, row("2026-10-30", "1.1172", "GBP")].join("\n"));
  network(t, () => answer());
  const { stand, invoice, ecbRows } = await standOn(t, "2026-10-30");
  await assert.rejects(stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id }), { message: "Ответ ЕЦБ не по той валюте: GBP вместо USD." });
  answer = () => new Response("", { status: 200 });
  await assert.rejects(stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id }), { message: "ЕЦБ не дал справочный курс USD за 16.10.2026–30.10.2026." });
  answer = () => new Response("busy", { status: 503 });
  await assert.rejects(stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id }), { message: "ЕЦБ ответил кодом 503: курс не получен." });
  answer = () => { throw new TypeError("fetch failed"); };
  await assert.rejects(stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id }), { message: "ЕЦБ не ответил: курс не получен, введите его вручную." });
  answer = () => new Response("x".repeat(300_000));
  await assert.rejects(stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id }), { message: "Ответ ЕЦБ слишком большой: курс не получен." });
  assert.deepEqual(ecbRows(), []);
});
