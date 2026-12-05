import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { settlementStand } from "./fixture.ts";

const scope = { clientId: "client", contractId: "deal", currency: "EUR" };

test("ручной счёт 7 856,00 € от 04.12: оплаты 5 000,00 € 10.12 и 2 856,00 € 20.12 → остаток 2 856,00, затем 0; повтор ничего не добавляет", async t => {
  const { call, issue, pay, account } = await settlementStand(t, [
    { id: "r1", date: "2026-12-10", amount: "5000.00" }, { id: "r2", date: "2026-12-20", amount: "2856.00" }]);
  const invoice = await issue("2026-12-04", [{ description: "Консультации, декабрь", minor: "785600" }]);
  assert.deepEqual([invoice.state, invoice.totalMinor, invoice.source, invoice.number, invoice.reference], ["issued", "785600", "manual", "1", "DEAL/2026/1"]);
  const first = await pay("r1", [{ invoiceId: invoice.id, minor: "500000" }]);
  assert.deepEqual(await call("settlements.balances", { clientId: "client" }), [{ ...scope, minor: "285600", advanceMinor: "0" }]);
  const second = await pay("r2", [{ invoiceId: invoice.id, minor: "285600" }]);
  assert.deepEqual(await call("settlements.balances", { clientId: "client" }), [{ ...scope, minor: "0", advanceMinor: "0" }]);
  const { moves } = await call("settlements.moves", { clientId: "client" });
  assert.deepEqual(moves.map((row: any) => [row.date, row.kind, row.invoiceId, row.minor]), [
    ["2026-12-04", "invoice", invoice.id, "785600"],
    ["2026-12-10", "payment", invoice.id, "-500000"],
    ["2026-12-20", "payment", invoice.id, "-285600"],
  ]);
  // Every action again: the same answer, no new move.
  assert.deepEqual(await call("settlements.applyPayment", first.input), first.payment);
  assert.deepEqual(await call("settlements.applyPayment", second.input), second.payment);
  const id = invoice.id.slice("manual:".length);
  await assert.rejects(call("invoices.previewIssue", { id }), { code: "conflict" });
  assert.equal((await call("settlements.moves", { clientId: "client" })).moves.length, 3);
  assert.deepEqual(await call("settlements.check"), { ok: true, missing: [], extra: [], changed: [], negative: [], doubleLinked: [], unassigned: [], withoutVat: [], unassignedPayments: [], advanceWithVat: [], duplicates: [], conflicts: [], moves: 3 });
  // The same receipt cannot be linked twice.
  await assert.rejects(call("settlements.previewPayment", { operation: { account, id: "r1" }, clientId: "client", contractId: "deal",
    feeMinor: "0", allocations: [] }), { code: "conflict" });
});

test("один платёж 3 000 € на счета 1 000 и 2 500: предложение по старшим; первый оплачен, у второго остаток 500", async t => {
  const { call, issue, pay, account } = await settlementStand(t, [{ id: "r", date: "2026-12-15", amount: "3000.00" }]);
  const early = await issue("2026-11-30", [{ description: "Работы", minor: "100000" }]);
  const late = await issue("2026-12-01", [{ description: "Работы", minor: "250000" }]);
  const proposal = await call("settlements.proposeAllocation", { operation: { account, id: "r" }, clientId: "client", contractId: "deal", feeMinor: "0" });
  assert.deepEqual(proposal, { allocations: [{ invoiceId: early.id, minor: "100000" }, { invoiceId: late.id, minor: "200000" }], advanceMinor: "0" });
  await pay("r", proposal.allocations);
  const rest = async (id: string) => (await call("invoices.get", { id })).restMinor;
  assert.deepEqual([await rest(early.id), await rest(late.id)], ["0", "50000"]);
});

test("переплата: счёт 1 000, платёж 1 200 → аванс 200; следующий счёт 500 с зачётом аванса → остаток 300", async t => {
  const { call, issue, pay } = await settlementStand(t, [{ id: "r", date: "2026-12-05", amount: "1200.00" }]);
  const a = await issue("2026-12-01", [{ description: "Работы", minor: "100000" }]);
  const { payment } = await pay("r", [{ invoiceId: a.id, minor: "100000" }]);
  assert.equal(payment.advanceMinor, "20000");
  assert.deepEqual(await call("settlements.balances", { clientId: "client" }), [{ ...scope, minor: "-20000", advanceMinor: "20000" }]);
  const b = await issue("2026-12-10", [{ description: "Работы", minor: "50000" }]);
  const offset = { clientId: "client", contractId: "deal", invoiceId: b.id, minor: "20000", on: "2026-12-10" };
  const preview = await call("settlements.previewOffset", offset);
  assert.deepEqual(preview.advanceMinor, "20000");
  const requestId = randomUUID();
  await call("settlements.offset", { requestId, ...offset, confirmation: preview.token });
  await call("settlements.offset", { requestId, ...offset, confirmation: preview.token });
  assert.deepEqual(await call("settlements.balances", { clientId: "client" }), [{ ...scope, minor: "30000", advanceMinor: "0" }]);
  assert.equal((await call("invoices.get", { id: b.id })).restMinor, "30000");
  await assert.rejects(call("settlements.previewOffset", offset), { code: "invalid" });
});

test("аннулирование: исходный счёт не изменён, сторно в регистре, остаток 0; оплаченный — отказ, пока оплата не отвязана; отвязка — сторно", async t => {
  // The stand's clock: 09.12.2026 — a void is dated today or later.
  const { call, issue, pay } = await settlementStand(t, [{ id: "r", date: "2026-12-08", amount: "400.00" }], "2026-12-09T10:00:00Z");
  const invoice = await issue("2026-12-04", [{ description: "Работы", minor: "50000" }]);
  const id = invoice.id.slice("manual:".length);
  const { payment } = await pay("r", [{ invoiceId: invoice.id, minor: "40000" }]);
  await assert.rejects(call("invoices.previewVoid", { id, on: "2026-12-09", reason: "Ошибка в реквизитах" }),
    { code: "conflict", message: "Счёт оплачен: сначала отвяжите оплату." });

  const unlink = { paymentId: payment.id, on: "2026-12-09", reason: "Платёж по другому договору" };
  const preview = await call("settlements.previewUnlink", unlink);
  const requestId = randomUUID();
  await call("settlements.unlink", { requestId, ...unlink, confirmation: preview.token });
  await call("settlements.unlink", { requestId, ...unlink, confirmation: preview.token });
  const afterUnlink = (await call("settlements.moves", { clientId: "client" })).moves;
  assert.deepEqual(afterUnlink.map((row: any) => [row.date, row.kind, row.minor, row.reverses]), [
    ["2026-12-04", "invoice", "50000", null],
    ["2026-12-08", "payment", "-40000", null],
    ["2026-12-09", "payment", "40000", `["payment","${payment.id}",0]`],
  ]);

  const voidInput = { id, on: "2026-12-09", reason: "Ошибка в реквизитах" };
  const { token } = await call("invoices.previewVoid", voidInput);
  const voidRequest = randomUUID();
  const voided = await call("invoices.void", { requestId: voidRequest, ...voidInput, confirmation: token });
  assert.deepEqual(await call("invoices.void", { requestId: voidRequest, ...voidInput, confirmation: token }), voided);
  assert.deepEqual([voided.state, voided.totalMinor, voided.issuedOn, voided.lines, voided.voided.on],
    ["void", invoice.totalMinor, invoice.issuedOn, invoice.lines, "2026-12-09"]);
  assert.deepEqual(await call("settlements.balances", { clientId: "client" }), [{ ...scope, minor: "0", advanceMinor: "0" }]);
  const last = (await call("settlements.moves", { clientId: "client" })).moves.at(-1);
  assert.deepEqual([last.kind, last.minor, last.reverses], ["void", "-50000", `["invoice","${invoice.id}"]`]);
  await assert.rejects(call("invoices.updateDraft", { id, expectedRevision: 1, fields: { clientId: "client", contractId: "deal", 
    issuedOn: "2026-12-04", period: null, currency: "EUR", note: "", lines: [{ description: "Другое", minor: "1", vat: "client" }] } }), { code: "conflict" });
  assert.equal((await call("settlements.check")).ok, true);
});

test("черновик без номера; валюта не той, что у расчётов договора, — отказ", async t => {
  const { call } = await settlementStand(t, []);
  const fields = { clientId: "client", contractId: "deal", issuedOn: "2027-01-10", period: null, currency: "EUR", note: "",
    lines: [{ description: "Работы", minor: "100", vat: "client" }] };
  const next = await call("invoices.createDraft", { requestId: randomUUID(), fields });
  assert.deepEqual([next.state, next.number, next.reference], ["draft", "", undefined]);
  // A number typed by hand is refused by the contract itself: Ledger gives it at issue.
  await assert.rejects(call("invoices.createDraft", { requestId: randomUUID(), fields: { ...fields, number: "41" } }));
  await assert.rejects(call("invoices.createDraft", { requestId: randomUUID(), fields: { ...fields, currency: "RUB" } }), { code: "invalid" });
});

test("чтения не пишут: регистр и таблицы не меняются после всех чтений", async t => {
  const { call, issue, account, bb } = await settlementStand(t, [{ id: "r", date: "2026-12-08", amount: "10.00" }]);
  const invoice = await issue("2026-12-04", [{ description: "Работы", minor: "1000" }]);
  const db = bb.storage.database();
  const changes = () => db.prepare("SELECT total_changes() AS n").get() as { n: number };
  const before = JSON.stringify(await call("settlements.moves", { clientId: "client" }));
  const written = changes().n;
  for (const [method, input] of [["invoices.list", {}], ["invoices.get", { id: invoice.id }], ["settlements.balances", {}],
    ["settlements.openInvoices", { clientId: "client", contractId: "deal" }], ["settlements.check", {}],
    ["settlements.proposeAllocation", { operation: { account, id: "r" }, clientId: "client", contractId: "deal", feeMinor: "0" }],
    ["settlements.previewPayment", { operation: { account, id: "r" }, clientId: "client", contractId: "deal", feeMinor: "0", allocations: [] }],
  ] as const) await call(method, input);
  assert.equal(JSON.stringify(await call("settlements.moves", { clientId: "client" })), before);
  assert.equal((await call("invoices.list")).length, 1);
  assert.equal(changes().n, written);
});

test("аудит K1-2: счёт 100 € выпущен, расчёты договора переведены на рублёвый счёт; 100 ₽ на старый счёт — отказ, долг 100 € остаётся", async t => {
  const stand = await settlementStand(t, []);
  const { call, issue } = stand;
  const invoice = await issue("2026-12-01", [{ description: "Работы", minor: "10000" }]);
  const { id: rub } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["RUB"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "RUB", accountId: rub });
  const content = "id,date,amount,currency,description\nr-rub,2026-12-10,100.00,RUB,Synthetic client payment\n";
  await call("accounts.applyImport", { id: rub, format: "csv", content, confirmation: (await call("accounts.previewImport", { id: rub, format: "csv", content })).token });
  const input = { operation: { account: rub, id: "r-rub" }, clientId: "client", contractId: "deal", feeMinor: "0", allocations: [{ invoiceId: invoice.id, minor: "10000" }] };
  await assert.rejects(call("settlements.previewPayment", input), { code: "invalid" });
  assert.deepEqual((await call("settlements.proposeAllocation", { operation: input.operation, clientId: "client", contractId: "deal", feeMinor: "0" })).allocations, []);
  assert.equal((await call("invoices.get", { id: invoice.id })).restMinor, "10000");
  assert.deepEqual((await call("settlements.balances")).map((row: any) => [row.currency, row.minor]), [["EUR", "10000"]]);
});

test("аудит K1-9: аннулирование и исправление датой позже сегодняшней (01.06.2027 при 21.12.2026) — отказ, долг 100 € остаётся", async t => {
  const { call, issue } = await settlementStand(t, []);
  const invoice = await issue("2026-12-01", [{ description: "Услуги", minor: "10000" }]);
  const data = { id: invoice.id.slice(7), on: "2027-06-01", reason: "Ошибка даты" };
  await assert.rejects(call("invoices.previewVoid", data), { code: "invalid", message: "Дата аннулирования позже сегодняшней (21.12.2026)." });
  await assert.rejects(call("invoices.previewRectify", { ...data, lines: [{ index: 0, minor: "-100" }] }),
    { code: "invalid", message: "Дата аннулирования позже сегодняшней (21.12.2026)." });
  assert.equal((await call("invoices.get", { id: invoice.id })).restMinor, "10000");
});

test("аудит K1-11: требование 100 € и аванс 120 € — прогноз не ждёт новых денег; аванс 30 € — ждёт 70 € «после аванса»", async t => {
  const { call, issue, pay } = await settlementStand(t, [{ id: "r1", date: "2026-12-05", amount: "120.00" }]);
  await pay("r1", []);
  await issue("2026-12-10", [{ description: "Работы", minor: "10000" }]);
  const income = async () => (await call("forecast.view", {})).ES.base.rows.flatMap((row: any) => row.sources.income.map((source: any) => [row.month, source.minor, source.label]));
  assert.deepEqual((await call("settlements.balances")).map((row: any) => [row.minor, row.advanceMinor]), [["-2000", "12000"]]);
  assert.deepEqual(await income(), []);
  await issue("2026-12-11", [{ description: "Работы", minor: "5000" }]);
  assert.deepEqual(await income(), [["2027-01", "3000", "Счёт № DEAL/2026/2 от 11.12.2026 (после аванса), ожидается 10.01.2027"]]);
});

test("аудит K1-13: поступление 02.11 раньше счёта от 01.12 — предпросмотр предупреждает о предоплате", async t => {
  const { call, issue, account } = await settlementStand(t, [{ id: "pre", date: "2026-11-02", amount: "90.00" }]);
  const invoice = await issue("2026-12-01", [{ description: "Работы", minor: "10000" }]);
  const preview = await call("settlements.previewPayment", { operation: { account, id: "pre" }, clientId: "client", contractId: "deal", feeMinor: "1000",
    allocations: [{ invoiceId: invoice.id, minor: "10000" }] });
  assert.deepEqual(preview.warnings, ["Поступление 02.11.2026 раньше счёта DEAL/2026/1 от 01.12.2026: это предоплата — квитанция будет датирована днём поступления."]);
});

test("аудит K1-13: события K1 в «Истории» — выпуск, исправление, оплата и квитанция, отвязка, акт", async t => {
  const { call, issue, pay } = await settlementStand(t, [{ id: "r1", date: "2026-12-10", amount: "50.00" }]);
  const invoice = await issue("2026-12-01", [{ description: "Работы", minor: "10000" }]);
  const input = { id: invoice.id.slice(7), on: "2026-12-21", reason: "Скидка", lines: [{ index: 0, minor: "-1000" }] };
  await call("invoices.rectify", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewRectify", input)).token });
  const { payment } = await pay("r1", [{ invoiceId: invoice.id, minor: "5000" }]);
  const act = await call("invoices.previewDocument", { invoiceId: invoice.id, kind: "act", on: "2026-12-21" });
  await call("invoices.createDocument", { requestId: randomUUID(), invoiceId: invoice.id, kind: "act", on: "2026-12-21", confirmation: act.token });
  const unlink = { paymentId: payment.id, on: "2026-12-21", reason: "Не тот счёт" };
  await call("settlements.unlink", { requestId: randomUUID(), ...unlink, confirmation: (await call("settlements.previewUnlink", unlink)).token });
  const events = (await call("workspace.activity")).map((row: any) => [row.title, row.detail]).sort();
  assert.deepEqual(events, [
    ["Выпуск счёта Ledger", "№ DEAL/2026/1 от 01.12.2026"],
    ["Документ при счёте", "DEAL/2026/1/1 · квитанция от 10.12.2026"],
    ["Документ при счёте", "DEAL/2026/1/2 · акт от 21.12.2026"],
    ["Исправительный счёт", "№ DEAL/2026/R/1 от 21.12.2026 · -10,00 EUR"],
    ["Оплата отвязана", "поступление от 10.12.2026 · 21.12.2026"],
    ["Оплата привязана", "поступление от 10.12.2026 · 50,00 EUR"],
  ]);
});
