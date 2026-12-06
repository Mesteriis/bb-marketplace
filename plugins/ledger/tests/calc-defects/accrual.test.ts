// Calculation defects found by the books (small slice 5), item 4: by devengo the income of an invoice is the year of the
// operation — and only that year (art. 14.1.b LIRPF: «se imputarán conforme a lo dispuesto en la normativa reguladora del
// Impuesto sobre Sociedades»; art. 11.1 LIS: «se imputarán al período impositivo en que se produzca su devengo»). It was taken
// from the sales as 303 places them: a December invoice imported after IV was filed went to 303 I of the next year, so into
// model 100 of 2026 and the 130 of 2027 both. One document — one period of IRPF: its own date.
// A correction made next year (a rectifying invoice of 10.02.2027 to one of December): which year it belongs to is not
// settled by the norm — left as it is, said as the accountant's question. By cobros nothing changes. Synthetic data only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { rectify, recordFiling } from "../settlements/filing.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
async function accrual(stand: Stand) {
  for (const year of [2026, 2027]) await stand.call("irpf.saveSettings", { ...defaultSettings(year), incomeCriterion: "accrual" });
}
/** A paid invoice of December, 303 IV filed, then MacTower's December invoice of 980,24 imported (b7 of the review). */
async function lateDecember(t: Parameters<typeof settlementStand>[0], criterion: "accrual" | "cash") {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-12", amount: "1210.00" }], "2026-12-05T10:00:00Z");
  if (criterion === "accrual") await accrual(stand);
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await stand.travel("2026-12-14");
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await stand.travel("2027-01-20");
  await recordFiling(stand.call, "303", 2026, 4, "2027-01-20");
  await stand.travel("2027-01-28");
  stand.bb.storage.database().prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, 1, '2026-12', 'EUR', '98024', x'00', 'h', x'00', 'p')").run();
  await stand.call("registry.add", { kind: "contract", id: "arc", clientId: "client", reference: "C-arch", importedArchive: "arch" });
  await stand.travel("2027-04-05");
  return stand;
}
async function seen(stand: Stand) {
  const target = (await stand.call("cashflow.view")).taxTarget;
  const quarter = (await stand.call("spainTax.quarter", { year: 2027, quarter: 1 })).rows
    .filter((row: { kind: string }) => row.kind === "sale").map((row: { date: string; baseMinor: string }) => [row.date, row.baseMinor]);
  return { annual2026: (await stand.call("irpf.annual", { year: 2026 })).incomeMinor, target: [target.year, target.incomeMinor], quarter };
}

test("4. devengo: декабрьский счёт MacTower после подачи 303 IV — в 100 за 2026 и не в 130 за 2027; 303 I 2027 держит его, как было", async t => {
  const stand = await lateDecember(t, "accrual");
  // Was: model 100 of 2026 — 1 980,24 and the 130 of 2027 — 980,24 (the same invoice twice).
  assert.deepEqual(await seen(stand), { annual2026: "198024", target: [2027, "0"], quarter: [["2027-01-01", "98024"]] });
});

test("4. cobros (как у владельца): тот же сценарий — цифры прежние", async t => {
  const stand = await lateDecember(t, "cash");
  // By cobros the income is the receipts: 1 000,00 in 2026 (the receipt of 1 210,00 less its IVA), nothing in 2027.
  assert.deepEqual(await seen(stand), { annual2026: "100000", target: [2027, "0"], quarter: [["2027-01-01", "98024"]] });
});

test("4. devengo: исправление 10.02.2027 декабрьского счёта — как было (2026: 900,00), с заметкой «вопрос бухгалтеру»", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await accrual(stand);
  await stand.call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Cliente sintético", country: "ES", taxId: "B99999999",
    taxKind: "es_business", address: "Calle Sintética 2, 46002 València" });
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await stand.travel("2027-02-10");
  await rectify(stand, invoice.id, "2027-02-10", "-10000");
  const note = "Исправление счёта DEAL/2026/1 от 10.02.2027 (счёт от 05.12.2026) при начислении отнесено к 2026 году (−100,00 €): "
    + "к году счёта или к году исправления — вопрос бухгалтеру (исправление ошибки — к году операции, скидка, данная позже, — к году, "
    + "когда дана). Ledger не выбирает и считает как раньше.";
  const [a2026, a2027] = await Promise.all([2026, 2027].map(year => stand.call("irpf.annual", { year })));
  const target = (await stand.call("cashflow.view")).taxTarget;
  assert.deepEqual({ income: [a2026.incomeMinor, a2027.incomeMinor, target.incomeMinor],
    notes: [a2026.notes.filter((row: string) => row.startsWith("Исправление счёта")), a2027.notes.filter((row: string) => row.startsWith("Исправление счёта")),
      target.notes.filter((row: string) => row.startsWith("Исправление счёта"))] },
  { income: ["90000", "0", "0"], notes: [[note], [], []] });
});
