// Small slice 15, the owner's decision of 09.12.2026: an invoice in another currency takes the ECB's official rate by
// itself — the value, day, direction and source `spainTax.proposeSaleRate` would offer, the source saying Ledger put it in.
// No rate of the day yet: «нужна сумма в EUR», marked «ждёт официального курса», filled after a successful load of the
// rates — those marked only. A rate the owner saved is never touched; a closed or filed quarter gets none; an invoice
// issued before this build is never marked. Literals from the requirements; synthetic data.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fxStand } from "./fixture.ts";

const head = "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,OBS_STATUS,OBS_CONF,OBS_PRE_BREAK,OBS_COM,TIME_FORMAT,BREAKS,COLLECTION,COMPILING_ORG";
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const source = "ЕЦБ, официальный справочный курс (cambio oficial, ст. 36 Ley 46/1998) — подставлен автоматически";
const waiting = "Ждёт официального курса ЕЦБ: курс подставится сам после загрузки курсов.";

/** The ECB stand-in: working days up to `published`, 1.1172 on 30.10.2026, 1.1000 otherwise; `missing` days have none. */
function ecb(t: TestContext, published: string, missing: (day: string) => boolean = () => false) {
  t.mock.method(globalThis, "fetch", async (target: string) => {
    const url = new URL(String(target));
    const rows: string[] = [];
    for (let day = url.searchParams.get("startPeriod") ?? ""; day <= (url.searchParams.get("endPeriod") ?? "") && day <= published; day = shift(day, 1)) {
      const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
      if (weekday !== 0 && weekday !== 6 && !missing(day)) rows.push(`EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,${day},${day === "2026-10-30" ? "1.1172" : "1.1000"},A,F,,,P1D,,A,`);
    }
    return new Response(rows.length ? [head, ...rows].join("\n") : "", { status: 200, headers: { "content-type": "text/csv" } });
  });
}
type Stand = Awaited<ReturnType<typeof fxStand>>;
const saleRow = async (stand: Stand, quarter = 4) => {
  const view = await stand.call("spainTax.quarter", { year: 2026, quarter });
  const own = view.rows.filter((row: any) => row.kind === "sale");
  assert.equal(own.length, 1);
  return { treatment: own[0].treatment, baseMinor: own[0].baseMinor, boxes: own[0].boxes, note: own[0].note,
    box120: view.boxes.find((box: any) => box.box === "120")?.minor ?? null };
};
const journal = (stand: Stand): [string, string, string | null][] => (stand.bb.storage.database() as any).prepare(`SELECT actor_id, action, detail FROM ledger_spain_tax_journal
  WHERE action IN ('autoSaleRate', 'saleRate.waiting', 'saleRate.autoSkipped', 'setSaleRate') ORDER BY sequence`).all()
  .map((row: any): [string, string, string | null] => [row.actor_id, row.action, JSON.parse(row.detail).rate ?? JSON.parse(row.detail).reason ?? null]);

test("3 600,00 USD от 31.10.2026 (суббота) до загрузки — «ждёт официального курса»; загрузка — курс 1,1172 от 30.10.2026, 3 222,34 € в графе 120, ровно один раз", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const invoice = await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  assert.deepEqual(await saleRow(stand), { treatment: "foreign_currency", baseMinor: "360000", boxes: [], note: `Счёт в USD: нужна сумма в EUR. ${waiting}`, box120: "0" });
  assert.deepEqual(await stand.call("spainTax.saleRates"), []);
  // The card reads the same mark.
  assert.deepEqual(await stand.call("spainTax.autoRateNotes"), [{ invoiceId: invoice.id, note: waiting }]);
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  assert.deepEqual(await stand.call("spainTax.autoRateNotes"), []);
  assert.deepEqual(await stand.call("spainTax.saleRates"), [{ invoiceId: invoice.id, rate: "1.1172", on: "2026-10-30", source, direction: "units_per_eur" }]);
  assert.deepEqual(await saleRow(stand), { treatment: "non_eu", baseMinor: "322234", boxes: ["120"],
    note: `No sujeta: ст. 69 LIVA. Курс 1,1172 USD за 1 EUR от 30.10.2026 (${source}).`, box120: "322234" });
  assert.deepEqual(journal(stand), [["ledger:ecb", "saleRate.waiting", null], ["ledger:ecb", "autoSaleRate", "1.1172"]]);
  // A second load writes nothing.
  await stand.call("spainTax.refreshEcbRates");
  assert.deepEqual(journal(stand), [["ledger:ecb", "saleRate.waiting", null], ["ledger:ecb", "autoSaleRate", "1.1172"]]);
});

test("выпуск после загрузки: курс подставлен при выпуске, без сети; журнал — «подставлен автоматически»", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  t.mock.method(globalThis, "fetch", async () => { throw new Error("сеть не нужна"); });
  const invoice = await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  assert.deepEqual(await stand.call("spainTax.saleRates"), [{ invoiceId: invoice.id, rate: "1.1172", on: "2026-10-30", source, direction: "units_per_eur" }]);
  assert.deepEqual(journal(stand), [["ledger:ecb", "autoSaleRate", "1.1172"]]);
});

// The loader refuses a run of empty working days as a broken answer (ecbMaxEmptyDays): such a hole never becomes covered
// history, the invoice keeps waiting. A history with the hole is made here as it is kept: loaded, then the days taken out.
const withHole = async (t: TestContext, from: string, until: string) => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  (stand.bb.storage.database() as any).prepare("DELETE FROM ledger_ecb_rates WHERE currency='USD' AND day BETWEEN ? AND ?").run(from, until);
  t.mock.method(globalThis, "fetch", async () => { throw new Error("сеть не нужна"); });
  return stand;
};

test("история без курса за 26–30.10.2026: в пределах порога — курс 23.10.2026 (1,1000), 3 272,73 €", async t => {
  const stand = await withHole(t, "2026-10-26", "2026-10-30");
  const invoice = await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  assert.deepEqual(await stand.call("spainTax.saleRates"), [{ invoiceId: invoice.id, rate: "1.1000", on: "2026-10-23", source, direction: "units_per_eur" }]);
  assert.equal((await saleRow(stand)).baseMinor, "327273");
});

test("история без курса за 16–30.10.2026: за порогом — не подставлен, «нужна сумма в EUR» с причиной", async t => {
  const stand = await withHole(t, "2026-10-16", "2026-10-30");
  await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  assert.deepEqual(await stand.call("spainTax.saleRates"), []);
  const row = await saleRow(stand);
  assert.equal(row.treatment, "foreign_currency");
  assert.match(row.note, /^Счёт в USD: нужна сумма в EUR\. Курс сам не подставлен: /u);
  assert.deepEqual(journal(stand).map(entry => entry[1]), ["saleRate.autoSkipped"]);
});

test("дыра в ответе ЕЦБ за 26–30.10.2026 при загрузке: история её не покрывает, счёт продолжает ждать", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  ecb(t, "2026-11-25", day => day >= "2026-10-26" && day <= "2026-10-30");
  await stand.call("spainTax.refreshEcbRates");
  assert.deepEqual(await stand.call("spainTax.saleRates"), []);
  assert.equal((await saleRow(stand)).note, `Счёт в USD: нужна сумма в EUR. ${waiting}`);
  assert.deepEqual(journal(stand).map(entry => entry[1]), ["saleRate.waiting"]);
});

test("курс владельца 0,9050 EUR за 1 USD — до загрузки и после подстановки — остаётся прежним", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  const owner = { rate: "0.9050", on: "2026-10-31", source: "Banco de España, tipo vendedor" };
  const after = await stand.issue("2026-10-30", [{ description: "Support", minor: "10000" }]);
  const before = await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  await stand.call("spainTax.setSaleRate", { invoiceId: before.id, ...owner });
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  assert.deepEqual((await stand.call("spainTax.saleRates")).find((row: any) => row.invoiceId === before.id), { invoiceId: before.id, ...owner });
  // After an automatic rate the owner replaces it: the automation does not come back.
  assert.equal((await stand.call("spainTax.saleRates")).find((row: any) => row.invoiceId === after.id).source, source);
  await stand.call("spainTax.setSaleRate", { invoiceId: after.id, ...owner });
  await stand.call("spainTax.refreshEcbRates");
  assert.deepEqual((await stand.call("spainTax.saleRates")).find((row: any) => row.invoiceId === after.id), { invoiceId: after.id, ...owner });
});

for (const [kind, freeze] of [
  ["закрытом", async (stand: Stand) => {
    const close = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
    await stand.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: close.token });
  }],
  ["поданном", async (stand: Stand) => {
    const { recordFiling } = await import("../settlements/filing.ts");
    await recordFiling((method, input) => stand.call(method, input ?? {}), "303", 2026, 3, "2026-10-15");
  }],
] as const) {
  test(`счёт в ${kind} квартале: курс сам не подставляется, остаётся предложение; причина названа`, async t => {
    const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
    const invoice = await stand.issue("2026-09-30", [{ description: "Development", minor: "360000" }]);
    await freeze(stand);
    ecb(t, "2026-11-25");
    await stand.call("spainTax.refreshEcbRates");
    assert.deepEqual(await stand.call("spainTax.saleRates"), []);
    const skipped = journal(stand).filter(entry => entry[1] === "saleRate.autoSkipped");
    assert.equal(skipped.length, 1);
    assert.match(String(skipped[0][2]), /^III квартал 2026 (закрыт|подан)/u);
    if (kind === "закрытом") assert.match((await saleRow(stand, 3)).note, /^Счёт в USD: нужна сумма в EUR\. Курс сам не подставлен: III квартал 2026 закрыт/u);
    // The proposal is still there for the owner.
    assert.equal((await stand.call("spainTax.proposeSaleRate", { invoiceId: invoice.id })).rate, "1.1000");
  });
}

test("счёт без курса, выставленный до этой сборки: после обновления и загрузки курсов — без изменений, ответы расчётов равны", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  // Issued by an earlier build: no mark in the journal.
  (stand.bb.storage.database() as any).exec("DELETE FROM ledger_spain_tax_journal WHERE action='saleRate.waiting'");
  const calls = [["spainTax.quarter", { year: 2026, quarter: 4 }], ["spainTax.saleRates", {}], ["irpf.deductions", { year: 2026 }], ["irpf.annual", { year: 2026 }],
    ["books.view", { book: "issued", year: 2026, quarter: 4 }], ["books.view", { book: "received", year: 2026, quarter: 4 }],
    ["books.view", { book: "assets", year: 2026, quarter: null }], ["books.view", { book: "provisions", year: 2026, quarter: null }], ["books.check", {}],
    ["periods.view", {}], ["periods.check", {}], ["cashflow.view", {}], ["budget.month", { month: "2026-10" }], ["forecast.view", {}],
    ["personal.operations", {}], ["settlements.balances", { clientId: "devco" }]] as const;
  const answers = async () => { const out: string[] = []; for (const [method, input] of calls) out.push(JSON.stringify(await stand.call(method, input))); return out; };
  const before = await answers();
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  assert.deepEqual(await answers(), before);
  assert.deepEqual(journal(stand), []);
});

test("счёт российского контура: курс ЕЦБ сам не подставляется, причина в журнале", async t => {
  const stand = await fxStand(t, [], "2026-11-25T10:00:00Z");
  (stand.bb.storage.database() as any).exec("UPDATE ledger_registry_records SET body=json_set(body, '$.contour', 'employment') WHERE kind='settlement'");
  ecb(t, "2026-11-25");
  await stand.call("spainTax.refreshEcbRates");
  await stand.issue("2026-10-31", [{ description: "Development", minor: "360000" }]);
  assert.deepEqual(await stand.call("spainTax.saleRates"), []);
  assert.deepEqual(journal(stand), [["ledger:ecb", "saleRate.autoSkipped", "Счёт российского контура: курс ЕЦБ сам не подставляется."]]);
});
