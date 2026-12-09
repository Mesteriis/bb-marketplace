// K3c-3.1: the findings of K3c-3's review — the closing snapshot taken off part by part (303/349 → its IVA part, 130 → its
// IRPF part); an invoice's issue held by a filed 130 under devengo only; a restore writes the snapshots as a start does; a
// year with only a quarter's close is shown. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { dryLines } from "../../src/adapters/bb/periods/dry.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { setup } from "../server/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const db = (s: { bb: { storage: { database(): unknown } } }) => s.bb.storage.database() as any;
async function buy(s: Stand, id: string, date: string) {
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id, supplier: "SYNTHTOOLS SL", category: "other", date, minor: "24200",
    currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: id, regime: "es_vat", supplierName: "Synthtools SL", country: "ES",
    vatNumber: null, reference: `ST-${id}` });
}
async function closedThird(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-08-05T10:00:00Z");
  await s.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-10-05");
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
  return s;
}
const archive130 = async (s: Stand) => {
  for (const record of [
    { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" },
    { kind: "document", id: "f3", periodId: "p3", name: "130-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-10-05" },
    { kind: "declaration", id: "d3", periodId: "p3", model: "130", formVersion: "2026", documentId: "f3", filingYear: 2026, filingDueOn: null,
      directDebitDueOn: null, deadlineSource: null },
  ]) await s.call("taxArchive.add", record);
};
const afterClose = async (s: Stand) => (await s.call("periods.view")).years.find((row: any) => row.year === 2026).quarters.find((row: any) => row.quarter === 3)
  .changed.filter((row: any) => row.kind === "after_close").map((row: any) => row.text);
const journal = (s: Stand) => db(s).prepare("SELECT key, body FROM ledger_period_journal WHERE key LIKE 'close:2026:3%' ORDER BY sequence").all()
  .map((row: any) => [row.key, JSON.parse(row.body).action, JSON.parse(row.body).reason]);

test("п. 1: закрыт → подана 303 — часть IVA заменена, поздний расход IRPF виден в «изменено после закрытия»", async t => {
  const s = await closedThird(t);
  await recordFiling(s.call, "303", 2026, 3, "2026-10-05");
  await buy(s, "late", "2026-09-10");
  assert.deepEqual(await afterClose(s), ["После закрытия III квартала 2026 — IRPF: Synthtools SL — 200,00 €"]);
  assert.deepEqual(journal(s), [["close:2026:3", "closed", null], ["close:2026:3:303", "superseded", null]]);
});

test("п. 1: закрыт → 130 в архиве — часть IRPF заменена, поздняя покупка видна по 303", async t => {
  const s = await closedThird(t);
  await archive130(s);
  await buy(s, "late", "2026-09-10");
  assert.deepEqual(await afterClose(s), ["После закрытия III квартала 2026 — 303: Synthtools SL — база 200,00 €, IVA 42,00 €"]);
  assert.deepEqual(journal(s), [["close:2026:3", "closed", null], ["close:2026:3:130", "superseded", null]]);
});

test("п. 1: поданы обе — снимок закрытия заменён целиком: строк нет, закрытие снято", async t => {
  const s = await closedThird(t);
  await recordFiling(s.call, "303", 2026, 3, "2026-10-05");
  await archive130(s);
  await buy(s, "late", "2026-09-10");
  assert.deepEqual(await afterClose(s), []);
  assert.deepEqual(journal(s), [["close:2026:3", "closed", null], ["close:2026:3:303", "superseded", null], ["close:2026:3:130", "superseded", null],
    ["close:2026:3", "superseded", null]]);
});

async function issued130(t: Parameters<typeof settlementStand>[0], criterion: "accrual" | "cash") {
  const s = await settlementStand(t, [], "2026-08-05T10:00:00Z");
  await s.call("irpf.saveSettings", { ...defaultSettings(2026), incomeCriterion: criterion });
  await s.issue("2026-08-05", [{ description: "Консультации", minor: "60000", vat: "domestic" }]);
  await s.travel("2026-10-05");
  await archive130(s);
  await s.issue("2026-09-20", [{ description: "Консультации", minor: "50000", vat: "domestic" }], {}, false);
  return dryLines(db(s)).filter(row => row.action === "invoice.issue").map(row => row.text);
}

test("п. 2: начисление, в архиве только 130 за III — выпуск счёта 20.09 «отказал бы»: доход квартала в 130 держит счёт", async t => {
  assert.deepEqual(await issued130(t, "accrual"), ["III квартал 2026 подан (130): счёт выпускается датой открытого периода — не раньше 01.10.2026."]);
});

test("п. 2: касса, тот же случай — строки нет: доход держит оплата, а не счёт", async t => {
  assert.deepEqual(await issued130(t, "cash"), []);
});

test("п. 4: восстановление копии без снимков в работающую сборку пишет их, как старт: страж чист без перезапуска", async t => {
  const s = await closedThird(t);
  db(s).prepare("DELETE FROM ledger_period_close_snapshots").run();
  const copy = decode(capture(db(s), "2026-10-05T11:00:00.000Z", 50_000_000));
  const host = await setup(t);
  const token = await host.unlock();
  // The running build: its start is over (a read waits for it) before the copy is restored.
  assert.deepEqual(await host.rpc("periods.check", { token }), { ok: true, findings: [] });
  await restore(db(host), copy);
  assert.deepEqual(await host.rpc("periods.check", { token }), { ok: true, findings: [] });
  assert.deepEqual(db(host).prepare("SELECT json_extract(body, '$.reason') AS reason FROM ledger_period_close_snapshots").all().map((row: any) => row.reason), ["migration"]);
});

test("п. 5: год, где есть только закрытие квартала (пустой IV 2026, закрыт 01.01.2027), виден в «Периодах»", async t => {
  const s = await settlementStand(t, [], "2027-01-01T10:00:00Z");
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: preview.token });
  const view = await s.call("periods.view");
  assert.deepEqual(view.years.map((row: any) => row.year), [2027, 2026]);
  assert.equal(view.years[1].quarters.find((row: any) => row.quarter === 4).state, "closed");
});

test("п. 2, остальные клетки: след в поданной 130 по критерию — счёт и его курс держит 130 при начислении, оплату и зачёт — при кассе", async () => {
  const { periodGate } = await import("../../src/core/periods/gate.ts");
  const base = { closedYears: [], archive: [], quarterCloses: [],
    filings: [{ model: "130" as const, year: 2027, quarter: 2, provisional: false, on: "2027-07-15", amendments: 0 }] };
  const accrual = { ...base, criteria: [{ year: 2027, criterion: "accrual" as const }] };
  const cash = { ...base, criteria: [{ year: 2027, criterion: "cash" as const }] };
  assert.deepEqual(["invoice.issue", "invoice.rate", "payment.bind", "payment.date"].map(action => periodGate(accrual, "2027-05-10", action as any).kind),
    ["refuse", "refuse", "allow", "allow"]);
  assert.deepEqual(["invoice.issue", "invoice.rate", "payment.bind", "payment.date"].map(action => periodGate(cash, "2027-05-10", action as any).kind),
    ["allow", "allow", "late", "refuse"]);
  // No decision for the year: by cash, as the target of 130 counts it.
  assert.equal(periodGate(base, "2027-05-10", "invoice.issue").kind, "allow");
  assert.equal(periodGate(accrual, "2027-05-10", "invoice.rate").text, "II квартал 2027 подан (130): курс счёта датой 10.05.2027 не меняет его — поданное исправляется rectificativa.");
});
