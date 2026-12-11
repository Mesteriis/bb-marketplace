// K2b, stage 3, literals through the RPC: the change of criterion between years (art. 7.4 RIRPF) and the client's advance by
// devengo (art. 14.1.b LIRPF → art. 11.1 LIS), as the calculation counts them and as the books count them — one figure.
// Where the norm is not met or not clear the behaviour stays and the accountant is asked (spec, K2b stage 3). Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { rectify } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

async function crossYear(t: Parameters<typeof settlementStand>[0], criteria: Record<number, "cash" | "accrual">) {
  const stand = await settlementStand(t, [{ id: "r1", date: "2027-01-10", amount: "1210.00" }], "2026-12-05T10:00:00Z");
  for (const year of [2026, 2027]) await stand.call("irpf.saveSettings", { ...defaultSettings(year), incomeCriterion: criteria[year] });
  const invoice = await stand.issue("2026-12-05", [{ description: "Работы", minor: "100000", vat: "domestic" }]);
  await stand.travel("2027-01-10");
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "121000" }]);
  await stand.travel("2027-02-15");
  const income = async (year: number) => (await stand.call("irpf.annual", { year })).incomeMinor;
  const reconcile = await stand.call("books.reconcile");
  const notes = async (year: number) => (await stand.call("irpf.annual", { year })).notes.filter((note: string) => note.startsWith("При смене критерия"));
  return { y2026: await income(2026), reconcile, stand, notes };
}

test("K2b, этап 3, ст. 7.4 RIRPF: 2026 по кассе, 2027 по начислению — счёт 05.12.2026 на 1 000,00, оплачен 10.01.2027: доход 2026 — 0,00 (не оплачен), 2027 по начислению — 0,00 (счёт 2026 года): выпадает; так считает и расчёт, и книга — вопрос бухгалтеру", async t => {
  const { y2026, reconcile, stand, notes } = await crossYear(t, { 2026: "cash", 2027: "accrual" });
  assert.equal(y2026, "0");
  // Said, not changed (coordinator's decision): model 100 and the target of both years name the invoice and its amount.
  const lost = "При смене критерия счёт № DEAL/2026/1 (05.12.2026, 1 000,00 €) не учтён ни в одном году: выставлен в 2026 (по кассе), оплачен в 2027 (по начислению) — ст. 7.4 RIRPF, вопрос бухгалтеру.";
  assert.deepEqual([await notes(2026), await notes(2027)], [[lost], [lost]]);
  assert.ok((await stand.call("cashflow.view")).taxTarget.notes.includes(lost));
  const totals = (await stand.call("cashflow.view")).taxTarget;
  // The target of 15.02.2027 counts 2027: by devengo the invoice of 2026 is not its income.
  assert.deepEqual([totals.year, totals.incomeMinor, totals.source], [2027, "0", "books"]);
  assert.deepEqual([reconcile.ok, reconcile.transition], [true, []]);
});

// Old tails of the tax audit, move 3, item 2: art. 7.4 RIRPF (BOE-A-2007-6820, https://www.boe.es/buscar/act.php?id=BOE-A-2007-6820#a7):
// «En ningún caso, los cambios de criterio de imputación temporal … comportarán que algún gasto o ingreso quede sin computar
// o que se impute nuevamente en otro ejercicio». Counted in 2026 by devengo, the invoice's payment in 2027 by cash is no
// income a second time.
test("хвост 6 (ст. 7.4 RIRPF): 2026 по начислению, 2027 по кассе — счёт 05.12.2026 на 1 000,00, оплачен 10.01.2027: доход 2026 — 1 000,00, в 2027 оплата доходом не считается — учтён один раз", async t => {
  const { y2026, reconcile, stand, notes } = await crossYear(t, { 2026: "accrual", 2027: "cash" });
  assert.equal(y2026, "100000");
  const once = "При смене критерия счёт № DEAL/2026/1 (05.12.2026, 1 000,00 €) учтён один раз — в 2026 по начислению; оплата в 2027 (по кассе) доходом не считается — ст. 7.4 RIRPF.";
  assert.deepEqual([await notes(2026), await notes(2027)], [[once], [once]]);
  assert.ok((await stand.call("cashflow.view")).taxTarget.notes.includes(once));
  const target = (await stand.call("cashflow.view")).taxTarget;
  assert.deepEqual([target.year, target.incomeMinor, target.source], [2027, "0", "books"]);
  assert.equal((await stand.call("irpf.annual", { year: 2027 })).incomeMinor, "0");
  assert.deepEqual([reconcile.ok, reconcile.transition], [true, []]);
});

test("K2b, этап 3, аванс клиента при начислении: оплата 7 744,00, исправление счёта −45,32 — переплата 54,84 доходом не становится (LIS 11.1: devengo, не дата оплаты); доход 2026 — 6 354,68 и в расчёте, и в книге", async t => {
  const stand = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "7744.00" }]);
  await stand.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: "accrual" });
  const invoice = await stand.issue("2026-12-05", [{ description: "Консультации", minor: "640000", vat: "domestic" }]);
  await stand.pay("r1", [{ invoiceId: invoice.id, minor: "774400" }]);
  await rectify(stand, invoice.id, "2026-12-21", "-4532");
  const annual = await stand.call("irpf.annual", { year: 2026 });
  assert.deepEqual([annual.source, annual.incomeMinor], ["books", "635468"]);
  const reconcile = await stand.call("books.reconcile");
  assert.deepEqual([reconcile.ok, reconcile.transition], [true, []]);
});

for (const criterion of ["cash", "accrual"] as const) {
  test(`K2b, этап 3, ст. 7.4 RIRPF: оба года ${criterion === "cash" ? "по кассе (как у владельца)" : "по начислению"} — тот же счёт, заметки о смене критерия нет`, async t => {
    const { notes, stand } = await crossYear(t, { 2026: criterion, 2027: criterion });
    assert.deepEqual([await notes(2026), await notes(2027)], [[], []]);
    assert.equal((await stand.call("cashflow.view")).taxTarget.notes.some((note: string) => note.startsWith("При смене критерия")), false);
  });
}
