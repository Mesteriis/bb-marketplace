// K3c-1, the dry mode over the plugin's RPC: a writer of the autónomo leaves a line «отказал бы» where the table §6.4 would
// not let it through as it is — and writes as before, its answer unchanged; actions outside the rule leave none; a write
// rolled back leaves none. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dryLines } from "../../src/adapters/bb/periods/dry.ts";
import { recordFiling } from "../settlements/filing.ts";
import { settlementStand } from "../settlements/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const lines = (s: Stand) => dryLines(s.bb.storage.database() as any).map(row => [row.action, row.document, row.day, row.period, row.state, row.kind, row.path, row.text]);
const purchase = { projectId: "_general", supplier: "SYNTHTOOLS SL", category: "other", minor: "24200", currency: "EUR", basis: "Licencia (sintética)",
  vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } };
async function third(t: Parameters<typeof settlementStand>[0]) {
  const s = await settlementStand(t, [], "2026-08-05T10:00:00Z");
  await s.issue("2026-08-05", [{ description: "Консультации", minor: "100000", vat: "domestic" }]);
  await s.travel("2026-10-05");
  return s;
}
const closeThird = async (s: Stand) => {
  const preview = await s.call("periods.previewCloseQuarter", { year: 2026, quarter: 3 });
  await s.call("periods.closeQuarter", { year: 2026, quarter: 3, confirmation: preview.token });
};

test("квартал закрыт без подачи: расход его датой записан как прежде (303: 168,00), строка «отказал бы» — отказ с переоткрытием", async t => {
  const s = await third(t);
  await closeThird(s);
  const created = await s.call("expenses.create", { clientId: null, expense: { ...purchase, id: "late", date: "2026-09-10" } });
  assert.equal(created.expense.id, "late");
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
  assert.equal((await s.call("spainTax.quarter", { year: 2026, quarter: 3 })).resultMinor, "16800");
  assert.deepEqual(lines(s), [
    ["expense.create", "expense:_general:late", "2026-09-10", "III квартал 2026", "closed", "refuse", "Переоткрыть квартал",
      "III квартал 2026 закрыт владельцем 05.10.2026: расход датой 10.09.2026 не меняет его. Переоткройте квартал в «Периодах» или запишите датой открытого периода (с 01.10.2026)."],
    ["expense.classify", "expense:_general:late", "2026-09-10", "III квартал 2026", "closed", "refuse", "Переоткрыть квартал",
      "III квартал 2026 закрыт владельцем 05.10.2026: классификация счёта расхода датой 10.09.2026 не меняет его. Переоткройте квартал в «Периодах» или запишите датой открытого периода (с 01.10.2026)."],
  ]);
});

test("подана 303 III: новый расход — поздняя запись, классификация — сторно; счёт датой квартала, закрытого без подачи, — отказ", async t => {
  const s = await third(t);
  await recordFiling(s.call, "303", 2026, 3, "2026-10-05");
  await s.call("expenses.create", { clientId: null, expense: { ...purchase, id: "late", date: "2026-09-10" } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
  assert.deepEqual(lines(s).map(row => [row[0], row[5], row[6]]), [["expense.create", "late", "Поздняя запись"], ["expense.classify", "storno", "Сторно"]]);
  assert.equal(lines(s)[0][7], "III квартал 2026 подан (303): расход датой 10.09.2026 записывается поздней записью в открытом периоде (с 01.10.2026) с отметкой своего квартала.");
});

test("счёт датой квартала, закрытого без подачи, выпускается как прежде, строка «отказал бы»; в открытом квартале строк нет", async t => {
  const s = await third(t);
  await closeThird(s);
  await s.issue("2026-09-30", [{ description: "Консультации", minor: "5000", vat: "domestic" }], {}, false);
  await s.issue("2026-10-05", [{ description: "Консультации", minor: "5000", vat: "domestic" }], {}, false);
  await s.call("expenses.create", { clientId: null, expense: { ...purchase, id: "open", date: "2026-10-02" } });
  assert.deepEqual(lines(s).map(row => [row[0], row[2], row[5]]), [["invoice.issue", "2026-09-30", "refuse"]]);
});

test("средство датой квартала, закрытого без подачи: сохранено как прежде, строка «отказал бы»", async t => {
  const s = await third(t);
  await closeThird(s);
  await s.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-08-20", isNew: true, source: null, costMinor: "45000" });
  assert.deepEqual(lines(s).map(row => [row[0], row[2], row[4], row[5]]), [["asset.save", "2026-08-20", "closed", "refuse"]]);
});

test("вне правила (§6.4 «не запрещается никогда»): черновик счёта, архив AEAT, сверка наличных в закрытом квартале — строк нет", async t => {
  const s = await third(t);
  await closeThird(s);
  const draft = await s.call("invoices.createDraft", { requestId: "11111111-1111-4111-8111-111111111111", fields: { clientId: "client", contractId: "deal", issuedOn: "2026-09-15",
    period: null, currency: "EUR", note: "", lines: [{ description: "Черновик", minor: "1000", vat: "domestic" }] } });
  assert.equal(draft.state, "draft");
  await s.call("taxArchive.add", { kind: "period", id: "p3", taxpayerId: "biz", year: 2026, code: "3T" });
  const wallet = await s.call("accounts.create", { bank: "Наличные EUR", country: "ES", purpose: "personal", kind: "cash", currencies: ["EUR"] });
  const counted = { wallet: wallet.id, on: "2026-09-15", minor: "0" };
  await s.call("accounts.applyCashCount", { ...counted, confirmation: (await s.call("accounts.previewCashCount", counted)).token, lines: [] });
  assert.deepEqual(lines(s), []);
});

test("писатель откатился — строки нет: правка расхода закрытого квартала с переносом в несуществующее место отклонена", async t => {
  const s = await third(t);
  await s.call("expenses.create", { clientId: null, expense: { ...purchase, id: "x", date: "2026-09-10" } });
  await closeThird(s);
  await assert.rejects(s.call("expenses.update", { projectId: "_general", expenseId: "x", clientId: null, expense: { ...purchase, projectId: "nowhere", id: "x", date: "2026-09-11" } }));
  assert.deepEqual(lines(s), []);
});

test("перевод между своими счетами в закрытом квартале — вне правила (меняет только личный бюджет): строки нет", async t => {
  const s = await third(t);
  const { id: personal } = await s.call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "personal", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  const csv = async (id: string, lines: string[]) => {
    const content = ["id,date,amount,currency,description", ...lines].join("\n") + "\n";
    await s.call("accounts.applyImport", { id, format: "csv", content, confirmation: (await s.call("accounts.previewImport", { id, format: "csv", content })).token });
  };
  await csv(s.account, ["a2,2026-09-12,-200.00,EUR,Перевод себе"]);
  await csv(personal, ["p1,2026-09-13,200.00,EUR,Traspaso recibido"]);
  await closeThird(s);
  const { suggested } = await s.call("accounts.transfers");
  assert.equal(suggested.length, 1);
  await s.call("accounts.confirmTransfer", { from: suggested[0].from, to: suggested[0].to });
  assert.deepEqual(lines(s), []);
});
