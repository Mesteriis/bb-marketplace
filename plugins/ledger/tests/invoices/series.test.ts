// K1b through the plugin's own RPC: Ledger numbers invoices in the contract's series, a rectifying invoice in its own
// series, documents at an invoice; the invoice is made of lines, the month's calculation one of them. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { legacyArchive, seedInvoices } from "../settlements/legacy-seed.ts";
import { closedMonth, invoiceOfMonth } from "./stand.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;

/** The stand's contract with the code ACME and the last number before Ledger in 2026: 6. */
async function acme(t: TestContext, receipts: { id: string; date: string; amount: string }[] = []) {
  const stand = await settlementStand(t, receipts, "2026-12-21T10:00:00Z");
  await setSeries(stand, { contractId: "deal", code: "ACME", lastBefore: { year: 2026, n: 6 } });
  return stand;
}
async function setSeries(stand: Stand, change: object) {
  const { token } = await stand.call("invoices.previewSeries", change);
  return stand.call("invoices.setSeries", { ...change, confirmation: token });
}
const lines = (minor = "100") => [{ description: "Работы", minor }];

test("серия ACME, последний до Ledger за 2026 — 6: ACME/2026/7, /8; два одновременных — подряд; черновик номера не занимает; 2027 — ACME/2027/1", async t => {
  const stand = await acme(t);
  const { call, issue } = stand;
  assert.equal((await issue("2026-12-01", lines())).reference, "ACME/2026/7");
  // A draft made and never issued takes no number.
  await call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal", issuedOn: "2026-12-02",
    period: null, currency: "EUR", note: "", lines: [{ description: "Отменён", minor: "100", vat: "client" }] } });
  assert.equal((await issue("2026-12-02", lines())).reference, "ACME/2026/8");
  const both = await Promise.all([issue("2026-12-03", lines()), issue("2026-12-03", lines())]);
  assert.deepEqual(both.map(row => row.reference).sort(), ["ACME/2026/10", "ACME/2026/9"]);
  assert.equal((await issue("2027-01-04", lines())).reference, "ACME/2027/1");
  assert.deepEqual(await call("invoices.series", { contractId: "deal" }), { contractId: "deal", code: "ACME", lastBefore: { 2026: 6 },
    fixed: true, next: { code: "ACME", year: 2026, n: 11 } });
});

test("смена кода после первого выпуска — отказ; «последний до Ledger» назад — отказ; дата выпуска раньше последнего счёта серии — отказ", async t => {
  const stand = await acme(t);
  await assert.rejects(setSeries(stand, { contractId: "deal", code: "ACME", lastBefore: { year: 2026, n: 5 } }),
    { code: "invalid", message: "Последний номер до Ledger меняется только вперёд." });
  await stand.issue("2026-12-10", lines());
  await assert.rejects(setSeries(stand, { contractId: "deal", code: "ACMX" }),
    { code: "conflict", message: "Код серии не меняется после первого выпущенного счёта." });
  await assert.rejects(stand.issue("2026-12-09", lines()),
    { code: "invalid", message: "Дата выпуска раньше последнего счёта серии (10.12.2026): номера и даты идут в одном порядке." });
  await assert.rejects(setSeries(stand, { contractId: "deal", code: "acme" }), { code: "invalid" });
});

test("перенесённый № 3 за 2026 показывается как ACME/2026/3 и сверяется как раньше; «последний до Ledger» не меньше перенесённых", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb, account } = stand;
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  seedInvoices(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower",
    { issued: [], imported: [{ number: 3, period: "2026-03", minor: "70000" }], payments: [] });
  await assert.rejects(setSeries(stand, { contractId: "deal", code: "ACME", lastBefore: { year: 2026, n: 2 } }),
    { code: "invalid", message: "Последний номер до Ledger меньше уже использованного № 3 за 2026 год." });
  await setSeries(stand, { contractId: "deal", code: "ACME" });
  const imported = (await call("invoices.list", { contractId: "deal" })).find((row: any) => row.source === "imported");
  assert.deepEqual([imported.id, imported.number, imported.reference], [`imported:${legacyArchive}:2026:3`, "3", "ACME/2026/3"]);
  // Without a last number before Ledger the series goes on after the carried-over № 3.
  assert.equal((await stand.issue("2026-12-01", lines())).reference, "ACME/2026/4");
  assert.equal((await call("bank.balance", { clientId: "client", contractId: "deal", archive: legacyArchive, year: 2026, number: 3 })).remainingMinor, "70000");
});

test("счёт из строк: расчёт месяца 5 854,68 + надбавка 2 001,32 = 7 856,00; вторая строка расчёта того же месяца — отказ", async t => {
  const stand = await acme(t);
  await closedMonth(stand);
  const invoice = await invoiceOfMonth(stand);
  assert.deepEqual([invoice.reference, invoice.totalMinor, invoice.lines.map((line: any) => line.kind)],
    ["ACME/2026/7", "785600", ["calculation", "markup"]]);
  await assert.rejects(stand.call("invoices.draftFromMonth", { requestId: randomUUID(), contractId: "deal", month: "2026-11" }),
    { code: "conflict", message: "Расчёт за 11.2026 уже в другом действующем счёте." });
  // The earlier way cannot issue the same month again.
  await assert.rejects(stand.call("billing.attach", { contractId: "deal", month: "2026-11", version: 1, kind: "issued", name: "x.pdf",
    issuedOn: "2026-12-05", channel: "Makosh Ledger", reference: "REF", contentBase64: Buffer.from("%PDF-1.4\n%x\n").toString("base64") }),
    { code: "conflict", message: "Расчёт этого месяца уже в счёте Ledger." });
  // The calculation's line is its total: another sum is refused.
  await assert.rejects(stand.call("invoices.createDraft", { requestId: randomUUID(), fields: { clientId: "client", contractId: "deal",
    issuedOn: "2026-12-02", period: null, currency: "EUR", note: "", lines: [{ kind: "calculation", description: "Расчёт", minor: "100",
      vat: "client", calculation: { month: "2026-11", version: 1 } }] } }), { code: "invalid" });
});

test("исправительный ACME/2026/R/1 на −7 856,00 к ACME/2026/7: регистр 0, исходный не изменён; второй — ACME/2026/R/2", async t => {
  const stand = await acme(t);
  const { call } = stand;
  const first = await stand.issue("2026-12-01", [{ description: "Работы", minor: "785600" }]);
  const second = await stand.issue("2026-12-02", lines());
  const rectify = async (invoice: any) => {
    const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Выставлен по ошибке" };
    const { token } = await call("invoices.previewVoid", input);
    await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: token });
    return (await call("invoices.get", { id: invoice.id }));
  };
  const card = await rectify(first);
  assert.deepEqual([card.invoice.reference, card.invoice.totalMinor, card.invoice.lines[0].minor, card.invoice.voided.reference,
    card.invoice.voided.amountMinor, card.restMinor], ["ACME/2026/7", "785600", "785600", "ACME/2026/R/1", "-785600", "0"]);
  assert.equal((await rectify(second)).invoice.voided.reference, "ACME/2026/R/2");
});

test("документы при счёте: отчёт о времени ACME/2026/7/1, акт /7/2, квитанция первой оплаты /7/3; отвязка квитанцию не удаляет", async t => {
  const stand = await acme(t, [{ id: "r1", date: "2026-12-10", amount: "1000.00" }]);
  const { call } = stand;
  await closedMonth(stand);
  const invoice = await invoiceOfMonth(stand);
  const create = async (kind: string) => {
    const preview = await call("invoices.previewDocument", { invoiceId: invoice.id, kind, on: "2026-12-05" });
    await call("invoices.createDocument", { requestId: randomUUID(), invoiceId: invoice.id, kind, on: "2026-12-05", confirmation: preview.token });
    return preview.number;
  };
  assert.deepEqual([await create("time_report"), await create("act")], ["ACME/2026/7/1", "ACME/2026/7/2"]);
  const { payment } = await stand.pay("r1", [{ invoiceId: invoice.id, minor: "100000" }]);
  const listed = async () => (await call("invoices.documents", { invoiceId: invoice.id }))
    .map((row: any) => [row.number, row.kind, row.kind === "receipt" ? [row.content.minor, row.content.restAfterMinor] : null, row.unlinked?.on ?? null]);
  assert.deepEqual(await listed(), [
    ["ACME/2026/7/1", "time_report", null, null], ["ACME/2026/7/2", "act", null, null], ["ACME/2026/7/3", "receipt", ["100000", "685600"], null],
  ]);
  const unlink = { paymentId: payment.id, on: "2026-12-21", reason: "Платёж по другому счёту" };
  const { token } = await call("settlements.previewUnlink", unlink);
  await call("settlements.unlink", { requestId: randomUUID(), ...unlink, confirmation: token });
  assert.deepEqual(await listed(), [
    ["ACME/2026/7/1", "time_report", null, null], ["ACME/2026/7/2", "act", null, null], ["ACME/2026/7/3", "receipt", ["100000", "685600"], "2026-12-21"],
  ]);
  await assert.rejects(create("compensations"), { code: "invalid", message: "В счёте нет строк компенсации расходов." });
});

test("прежний путь billing.attach: без кода серии — номер вручную (и он в серии); с кодом — номер выдаёт серия, ручной — отказ", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  // The stand's series is DEAL; a contract without a code: drop it for this check.
  (stand.bb.storage.database() as unknown as ImportDatabase).exec("DELETE FROM ledger_invoice_series");
  await closedMonth(stand);
  const attach = (extra: object) => call("billing.attach", { contractId: "deal", month: "2026-11", version: 1, kind: "issued", name: "x.pdf",
    issuedOn: "2026-12-05", channel: "Makosh Ledger", reference: "REF", contentBase64: Buffer.from("%PDF-1.4\n%x\n").toString("base64"), ...extra });
  await assert.rejects(attach({}), { code: "invalid", message: "Укажите номер счёта." });
  await setSeries(stand, { contractId: "deal", code: "ACME", lastBefore: { year: 2026, n: 6 } });
  await assert.rejects(attach({ number: "7" }),
    { code: "invalid", message: "У договора задан код серии ACME: номер счёта выдаёт Ledger, ручной номер не принимается." });
  assert.equal((await attach({})).number, "7");
  const issued = (await call("invoices.list", { contractId: "deal" })).find((row: any) => row.source === "issued");
  assert.deepEqual([issued.number, issued.reference], ["7", "ACME/2026/7"]);
  // The next Ledger invoice goes on after it.
  assert.equal((await stand.issue("2026-12-06", lines())).reference, "ACME/2026/8");
});

test("прежний путь без кода: ручной номер принимается и потом учитывается в серии", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  (stand.bb.storage.database() as unknown as ImportDatabase).exec("DELETE FROM ledger_invoice_series");
  await closedMonth(stand);
  const recorded = await stand.call("billing.attach", { contractId: "deal", month: "2026-11", version: 1, kind: "issued", name: "x.pdf", number: "12",
    issuedOn: "2026-12-05", channel: "Makosh Ledger", reference: "REF", contentBase64: Buffer.from("%PDF-1.4\n%x\n").toString("base64") });
  assert.equal(recorded.number, "12");
  await setSeries(stand, { contractId: "deal", code: "ACME" });
  assert.equal((await stand.issue("2026-12-06", lines())).reference, "ACME/2026/13");
});
