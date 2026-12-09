// Review of small slice 15 (`review-small-15.md`), taken into small slice 16.2. Literals first, then the code:
// A — a failed currency does not stop the others: an invoice takes its rate when its own currency and day are loaded;
// B — a rate skipped for a closed quarter is put in once the quarter is reopened (a filed or still closed one gets none);
// the holes of the tests — the operation's day, not the issue's; the schedule and the start fill; a load with an error of
// the invoice's own currency fills nothing; the start of the covered history; a new currency is loaded by the next
// scheduled run, not the next day. Synthetic data only.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import plugin from "../../server.ts";
import { autoSaleRate } from "../../src/core/spain-tax/auto-rate.ts";
import { fxStand } from "./fixture.ts";

const head = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,OBS_CONF,OBS_PRE_BREAK,OBS_COM,TIME_FORMAT,BREAKS,COLLECTION,COMPILING_ORG";
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const source = "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998) — подставлен автоматически";
const waiting = "Ждёт официального курса ЕЦБ: курс подставится сам после загрузки курсов.";

/** The ECB stand-in: USD 1.1172 on 30.10.2026 and 1.1000 otherwise, GBP 0.8700; `failing` currencies answer 500. */
function ecb(t: TestContext, published: string, failing: readonly string[] = []) {
  t.mock.method(globalThis, "fetch", async (target: string) => {
    const url = new URL(String(target));
    const currency = /\/D\.([A-Z]{3})\.EUR\./u.exec(url.pathname)?.[1] ?? "";
    if (failing.includes(currency)) return new Response("broken", { status: 500 });
    const rows: string[] = [];
    for (let day = url.searchParams.get("startPeriod") ?? ""; day <= (url.searchParams.get("endPeriod") ?? "") && day <= published; day = shift(day, 1)) {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      const value = currency === "GBP" ? "0.8700" : day === "2026-10-30" ? "1.1172" : "1.1000";
      if (weekday !== 0 && weekday !== 6) rows.push(`EXR.D.${currency}.EUR.SP00.A,D,${currency},EUR,SP00,A,${day},${value},A,F,,,P1D,,A,`);
    }
    return new Response(rows.length ? [head, ...rows].join("\n") : "", { status: 200, headers: { "content-type": "text/csv" } });
  });
}
type Stand = Awaited<ReturnType<typeof fxStand>>;
/** A second client invoiced in GBP on the same account. */
async function gbpClient(stand: Stand) {
  for (const row of [
    { kind: "client", id: "ukco", businessId: "biz", name: "Synthetic Works Ltd", country: "GB", taxId: "GB000000000", taxKind: "non_eu_business",
      address: "1 Synthetic Street, London" },
    { kind: "contract", id: "ukco", clientId: "ukco", reference: "MSA 2026-02/SY", conversion: { kind: "none" } },
  ]) await stand.call("registry.add", row);
  await stand.call("registry.setSettlement", { clientId: "ukco", contractId: "ukco", contour: "autonomo", currency: "GBP", accountId: stand.account });
  const series = { contractId: "ukco", code: "UK", lastBefore: { year: 2026, n: 0 } };
  await stand.call("invoices.setSeries", { ...series, confirmation: (await stand.call("invoices.previewSeries", series)).token });
}
async function issueIn(stand: Stand, scope: { clientId: string; contractId: string }, currency: string, issuedOn: string, extra: object = {}) {
  const draft = await stand.call("invoices.createDraft", { requestId: randomUUID(), fields: { ...scope, issuedOn, period: null, currency, note: "",
    lines: [{ vat: "client", description: "Development", minor: "360000" }], ...extra } });
  const id = draft.id.slice("manual:".length);
  const { token: confirmation } = await stand.call("invoices.previewIssue", { id });
  return stand.call("invoices.issue", { id, confirmation });
}
const rateOf = async (stand: Stand, invoiceId: string) => (await stand.call("spainTax.saleRates")).find((row: any) => row.invoiceId === invoiceId) ?? null;
const notes = async (stand: Stand) => Object.fromEntries((await stand.call("spainTax.autoRateNotes")).map((row: any) => [row.invoiceId, row.note]));
const journal = (stand: Stand) => (stand.bb.storage.database() as any).prepare(`SELECT action, detail FROM ledger_spain_tax_journal
  WHERE action IN ('autoSaleRate', 'saleRate.waiting', 'saleRate.autoSkipped') ORDER BY sequence`).all().map((row: any) => row.action as string);

test("находка A: загрузка с ошибкой GBP (500), USD загружен — счёт в USD получает курс; счёт в GBP ждёт дальше", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  await gbpClient(stand);
  const usd = await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  const gbp = await issueIn(stand, { clientId: "ukco", contractId: "ukco" }, "GBP", "2026-10-31");
  ecb(t, "2026-11-25", ["GBP"]);
  const loaded = await stand.call("spainTax.refreshEcbRates");
  assert.match(loaded.last.error, /^GBP /u);
  assert.deepEqual(await rateOf(stand, usd.id), { invoiceId: usd.id, rate: "1.1172", on: "2026-10-30", source, direction: "units_per_eur" });
  assert.equal(await rateOf(stand, gbp.id), null);
  assert.equal((await notes(stand))[gbp.id], waiting);
});

test("загрузка с ошибкой валюты самого счёта (USD 500) — курс не подставлен, счёт ждёт", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const usd = await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  ecb(t, "2026-11-25", ["USD"]);
  await stand.call("spainTax.refreshEcbRates");
  assert.equal(await rateOf(stand, usd.id), null);
  assert.equal((await notes(stand))[usd.id], waiting);
});

test("находка B: курс, не подставленный из-за закрытого квартала, подставляется после переоткрытия и загрузки; закрытый и поданный — без курса и без повторных записей", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-09-30", [{ description: "Development", minor: "360000" }]);
  const close = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await stand.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: close.token });
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  assert.equal(await rateOf(stand, invoice.id), null);
  // Closed still: a second load writes nothing and puts nothing in.
  await stand.call("spainTax.refreshEcbRates");
  assert.deepEqual(journal(stand), ["saleRate.waiting", "saleRate.autoSkipped"]);
  const reopen = await stand.call("periods.previewReopenQuarter", { year: 2026, quarter: 3 });
  await stand.call("periods.reopenQuarter", { year: 2026, quarter: 3, reason: "Синтетика: курс", confirmation: reopen.token });
  await stand.call("spainTax.refreshEcbRates");
  assert.deepEqual(await rateOf(stand, invoice.id), { invoiceId: invoice.id, rate: "1.1000", on: "2026-09-30", source, direction: "units_per_eur" });
  assert.deepEqual(journal(stand), ["saleRate.waiting", "saleRate.autoSkipped", "autoSaleRate"]);
  assert.equal((await notes(stand))[invoice.id], undefined);
});

test("поданный квартал остаётся без курса и после новых загрузок; заметка советует сохранить курс вручную", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-09-30", [{ description: "Development", minor: "360000" }]);
  const { recordFiling } = await import("../settlements/filing.ts");
  await recordFiling((method, input) => stand.call(method, input ?? {}), "303", 2026, 3, "2026-10-15");
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  await stand.call("spainTax.refreshEcbRates");
  assert.equal(await rateOf(stand, invoice.id), null);
  assert.deepEqual(journal(stand), ["saleRate.waiting", "saleRate.autoSkipped"]);
  assert.equal((await notes(stand))[invoice.id], "Курс сам не подставлен: III квартал 2026 подан (303): курс счёта датой 30.09.2026 не меняет его — поданное исправляется rectificativa. Курс можно сохранить вручную в карточке счёта.");
});

test("курс по дню операции, а не выпуска: выставлен 05.11.2026, операция 31.10.2026 — 1,1172 от 30.10.2026", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  const invoice = await issueIn(stand, stand.scope, "USD", "2026-11-05", { operationOn: "2026-10-31" });
  assert.deepEqual(await rateOf(stand, invoice.id), { invoiceId: invoice.id, rate: "1.1172", on: "2026-10-30", source, direction: "units_per_eur" });
});

test("расписание: помеченный счёт получает курс при запуске «ecb-rates»", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  ecb(t, "2026-11-25");
  await stand.harness.behavior.runSchedule("ecb-rates");
  assert.equal((await rateOf(stand, invoice.id))?.rate, "1.1172");
});

test("старт: помеченный счёт получает курс при запуске Ledger", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  ecb(t, "2026-11-25");
  const started = await stand.harness.lifecycle.reload((next: Parameters<typeof plugin>[0]) => plugin(next));
  const db = started.bb.storage.database() as any;
  const rate = () => db.prepare("SELECT json_extract(body, '$.rate') AS rate FROM ledger_spain_sale_rates WHERE invoice_id=?").get(invoice.id)?.rate ?? null;
  for (let tries = 0; tries < 200 && rate() === null; tries++) await new Promise(resolve => setImmediate(resolve));
  assert.equal(rate(), "1.1172");
});

test("новая валюта, когда день уже загружен (после 17:00 во Франкфурте): ближайший запуск расписания загружает её и подставляет курс", async t => {
  const stand = await fxStand(t, [], "2026-11-25T18:00:00Z");
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  assert.equal((await stand.call("spainTax.ecbRates")).loadedToday, true);
  // A minute later: the stand's clock is frozen, and two runs started at the same instant would tie in the runs' order.
  t.mock.timers.setTime(Date.parse("2026-11-25T18:01:00Z"));
  await gbpClient(stand);
  const gbp = await issueIn(stand, { clientId: "ukco", contractId: "ukco" }, "GBP", "2026-10-30");
  assert.equal((await notes(stand))[gbp.id], waiting);
  await stand.harness.behavior.runSchedule("ecb-rates");
  assert.deepEqual(await rateOf(stand, gbp.id), { invoiceId: gbp.id, rate: "0.8700", on: "2026-10-30", source, direction: "units_per_eur" });
});

test("начало покрытия истории позже окна дня операции — ждёт, даже если курс дня в истории есть", () => {
  assert.deepEqual(autoSaleRate({ currency: "USD", devengo: "2026-10-31", today: "2026-11-25", contour: "autonomo",
    coverage: { from: "2026-10-29", through: "2026-11-24" }, unpublished: false, quotes: [{ day: "2026-10-30", value: "1.1172" }], frozen: null }),
  { kind: "wait" });
});
