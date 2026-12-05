// K1b through the plugin's own RPC: Ledger numbers invoices in the contract's series, a rectifying invoice in its own
// series, documents at an invoice; the invoice is made of lines, the month's calculation one of them. Synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { postSettlements } from "../../src/adapters/bb/settlements/register.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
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
  // A new year starts by the owner's 0 (the stand's helper confirms it as the card would); a 2026 invoice dated after the last of 2026 still goes in 2026.
  await stand.travel("2027-01-05");
  assert.equal((await issue("2027-01-04", lines())).reference, "ACME/2027/1");
  assert.equal((await issue("2026-12-30", lines())).reference, "ACME/2026/11");
  await assert.rejects(issue("2026-12-02", lines()),
    { code: "invalid", message: "Дата выпуска раньше последнего счёта серии за этот год (30.12.2026): номера и даты идут в одном порядке." });
  await assert.rejects(issue("2027-02-01", lines()), { code: "invalid", message: "Дата выпуска позже сегодняшней (05.01.2027)." });
  assert.deepEqual(await call("invoices.series", { contractId: "deal" }), { contractId: "deal", code: "ACME", lastBefore: { 2026: 6, 2027: 0 },
    fixed: true, next: { code: "ACME", year: 2027, n: 2 }, start: null });
});

test("смена кода после первого выпуска — отказ; «последний до Ledger» назад — отказ; дата выпуска раньше последнего счёта серии — отказ", async t => {
  const stand = await acme(t);
  await assert.rejects(setSeries(stand, { contractId: "deal", code: "ACME", lastBefore: { year: 2026, n: 5 } }),
    { code: "invalid", message: "Последний номер до Ledger меняется только вперёд." });
  await stand.issue("2026-12-10", lines());
  await assert.rejects(setSeries(stand, { contractId: "deal", code: "ACMX" }),
    { code: "conflict", message: "Код серии не меняется после первого выпущенного счёта." });
  await assert.rejects(stand.issue("2026-12-09", lines()),
    { code: "invalid", message: "Дата выпуска раньше последнего счёта серии за этот год (10.12.2026): номера и даты идут в одном порядке." });
  await assert.rejects(setSeries(stand, { contractId: "deal", code: "acme" }), { code: "invalid" });
});

test("перенесённые №№ 1–5: без подтверждённого «последнего номера» выпуск отклонён; подтверждено 5 → DEAL/2026/6; архив перенесён на другой договор → DEAL/2026/7", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb, account } = stand;
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  seedInvoices(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower", { issued: [],
    imported: [1, 2, 3, 4, 5].map(number => ({ number, period: `2026-0${number}`, minor: "10000" })), payments: [] });
  await assert.rejects(stand.issue("2026-12-01", lines()), { code: "conflict", message: "Серия DEAL за 2026 год не начата: в карточке договора "
    + "подтвердите последний номер до Ledger (предложено 5; заняты №№ 1, 2, 3, 4, 5)." });
  assert.deepEqual((await call("invoices.series", { contractId: "deal" })).start, { year: 2026, suggested: 5, taken: [1, 2, 3, 4, 5] });
  await assert.rejects(setSeries(stand, { contractId: "deal", code: "DEAL", lastBefore: { year: 2026, n: 4 } }),
    { code: "invalid", message: "Последний номер до Ledger меньше уже использованного № 5 за 2026 год." });
  const preview = await call("invoices.previewSeries", { contractId: "deal", code: "DEAL", lastBefore: { year: 2026, n: 5 } });
  assert.deepEqual(preview.taken, [1, 2, 3, 4, 5]);
  await call("invoices.setSeries", { contractId: "deal", code: "DEAL", lastBefore: { year: 2026, n: 5 }, confirmation: preview.token });
  assert.equal((await stand.issue("2026-12-01", lines())).reference, "DEAL/2026/6");
  const imported = (await call("invoices.list", { contractId: "deal" })).find((row: any) => row.number === "3");
  assert.deepEqual([imported.id, imported.reference], [`imported:${legacyArchive}:2026:3`, "DEAL/2026/3"]);
  assert.equal((await call("bank.balance", { clientId: "client", contractId: "deal", archive: legacyArchive, year: 2026, number: 3 })).remainingMinor, "10000");
  // The archive moves to another contract: the counter does not read it.
  await call("registry.add", { kind: "contract", id: "deal2", clientId: "client", reference: "Договор 2", conversion: { kind: "none" } });
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" } });
  await call("registry.update", { kind: "contract", id: "deal2", clientId: "client", reference: "Договор 2", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  // The carried-over invoices moved to another contract: the register waits for the owner's correction, then issues go on.
  await assert.rejects(stand.issue("2026-12-02", lines()), { code: "conflict",
    message: "По этому клиенту ждёт исправления расхождение: сначала проведите исправление («Счета» → «Документы и взаиморасчёты»)." });
  assert.equal(await stand.repair(), true);
  assert.equal((await stand.issue("2026-12-02", lines())).reference, "DEAL/2026/7");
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
  // The year has an earlier document: the owner confirms its number before the series gives one.
  assert.deepEqual((await stand.call("invoices.series", { contractId: "deal" })).start, { year: 2026, suggested: 12, taken: [12] });
  await stand.startSeries();
  assert.equal((await stand.issue("2026-12-06", lines())).reference, "ACME/2026/13");
  // Issued the earlier way with a typed number: not shown in the series' format.
  const earlier = (await stand.call("invoices.list", { contractId: "deal" })).find((row: any) => row.source === "issued");
  assert.deepEqual([earlier.number, earlier.reference], ["12", undefined]);
});

test("номер в формате серии вручную — отказ всегда; с кодом серии «9» при следующем 2 — отказ", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  (stand.bb.storage.database() as unknown as ImportDatabase).exec("DELETE FROM ledger_invoice_series");
  await closedMonth(stand);
  const attach = (extra: object) => stand.call("billing.attach", { contractId: "deal", month: "2026-11", version: 1, kind: "issued", name: "x.pdf",
    issuedOn: "2026-12-05", channel: "Makosh Ledger", reference: "REF", contentBase64: Buffer.from("%PDF-1.4\n%x\n").toString("base64"), ...extra });
  await assert.rejects(attach({ number: "DEAL/2026/11" }), { code: "invalid", message: "Номер в формате серии вручную не вводится: его выдаёт Ledger." });
  await setSeries(stand, { contractId: "deal", code: "DEAL" });
  await stand.issue("2026-12-01", lines());
  assert.equal((await stand.call("invoices.series", { contractId: "deal" })).next.n, 2);
  await assert.rejects(attach({ number: "9" }),
    { code: "invalid", message: "У договора задан код серии DEAL: номер счёта выдаёт Ledger, ручной номер не принимается." });
});

test("перенесённый № 7 другой суммы после того, как серия выдала № 7: «вне серии», конфликта нет, оба — долг договора", async t => {
  const stand = await acme(t);
  const { call, bb } = stand;
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  await stand.issue("2026-12-01", lines("50000"));
  // A carried-over № 7 of another amount appears later (an export of the earlier system after the series took № 7).
  (bb.storage.database() as unknown as ImportDatabase).exec(`INSERT INTO imported_invoices VALUES ('${legacyArchive}', 2026, 7, '2026-11', 'EUR', '40000', X'7B7D', 'x', X'25', 'y')`);
  // The new carried-over invoice is the contract's debt beside the series' one; the register posts it.
  assert.equal(postSettlements(bb.storage.database() as unknown as ImportDatabase, "2026-12-21T10:00:00.000Z"), 1);
  assert.deepEqual(await call("settlements.balances"), [{ clientId: "client", contractId: "deal", currency: "EUR", minor: "90000", advanceMinor: "0" }]);
  const check = await call("settlements.check");
  assert.deepEqual([check.ok, check.conflicts], [true, []]);
  const rows = (await call("invoices.list", { contractId: "deal" })).map((row: any) => [row.source, row.number, row.reference ?? null, row.outOfSeries ?? false]).sort();
  assert.deepEqual(rows, [["imported", "7", null, true], ["manual", "7", "ACME/2026/7", false]]);
});

test("черновик со строкой расчёта v1 90,00, действует v2 135,00: выпуск отклонён, после обновления строки — 135,00", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  await stand.startEmptyYear(2026);
  const { call, bb } = stand;
  for (const row of [
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-11-01", source: "Синтетические условия" },
    { kind: "project", id: "proj", clientId: "client", name: "Синтетический проект" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "proj", minor: "4500", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-11-01", endsBefore: null },
  ]) await call("registry.add", row);
  const time = createTimeStore(bb.storage.database() as unknown as ImportDatabase);
  const worklog = (id: string, seconds: number) => time.insert({ id, source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-11-12T08:00:00Z", seconds, comment: "" });
  const close = async (expectedVersion: number) => {
    const preview = await call("billing.preview", { contractId: "deal", month: "2026-11", compensations: [] });
    await call("billing.close", { contractId: "deal", month: "2026-11", compensations: [], expectedVersion, expectedDigest: preview.digest });
  };
  worklog("w1", 7200);
  await close(0);
  const draft = await call("invoices.draftFromMonth", { requestId: randomUUID(), contractId: "deal", month: "2026-11" });
  const id = draft.id.slice("manual:".length);
  assert.deepEqual([draft.totalMinor, draft.lines[0].calculation], ["9000", { month: "2026-11", version: 1 }]);
  worklog("w2", 3600);
  await close(1);
  await assert.rejects(call("invoices.previewIssue", { id }), { code: "conflict", message: "Расчёт месяца изменился: обновите строку до версии 2 (1 → 2)." });
  const refreshed = await call("invoices.refreshCalculation", { id });
  assert.deepEqual([refreshed.totalMinor, refreshed.lines[0].calculation], ["13500", { month: "2026-11", version: 2 }]);
  const { token, invoice } = await call("invoices.previewIssue", { id });
  assert.deepEqual([invoice.lines[0].calculation.version, invoice.lines[0].minor], [2, "13500"]);
  assert.equal((await call("invoices.issue", { id, confirmation: token })).totalMinor, "13500");
});

test("к аннулированному счёту нельзя создать акт, отчёт или приложение; квитанция оплаты остаётся; исправление после аннулирования — отказ", async t => {
  const stand = await acme(t, [{ id: "r1", date: "2026-12-10", amount: "100.00" }]);
  const { call } = stand;
  const invoice = await stand.issue("2026-12-01", lines("10000"));
  const { payment } = await stand.pay("r1", [{ invoiceId: invoice.id, minor: "10000" }]);
  const unlink = { paymentId: payment.id, on: "2026-12-21", reason: "Не тот счёт" };
  await call("settlements.unlink", { requestId: randomUUID(), ...unlink, confirmation: (await call("settlements.previewUnlink", unlink)).token });
  const input = { id: invoice.id.slice("manual:".length), on: "2026-12-21", reason: "Выставлен по ошибке" };
  await call("invoices.void", { requestId: randomUUID(), ...input, confirmation: (await call("invoices.previewVoid", input)).token });
  await assert.rejects(call("invoices.previewDocument", { invoiceId: invoice.id, kind: "act", on: "2026-12-21" }),
    { code: "conflict", message: "Счёт аннулирован: новых документов при нём нет, квитанции остаются." });
  assert.deepEqual((await call("invoices.documents", { invoiceId: invoice.id })).map((row: any) => [row.number, row.kind, row.unlinked?.on ?? null]),
    [["ACME/2026/7/1", "receipt", "2026-12-21"]]);
  await assert.rejects(call("invoices.previewRectify", { ...input, lines: [{ index: 0, minor: "-100" }] }), { code: "conflict", message: "Счёт уже аннулирован." });
});

test("старт года всегда по слову владельца: без прежних документов выпуск до подтверждения отклонён, подтверждено 0 → DEAL/2026/1", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call } = stand;
  await assert.rejects(stand.issue("2026-12-01", lines(), {}, false), { code: "conflict", message: "Серия DEAL за 2026 год не начата: в карточке договора "
    + "подтвердите последний номер до Ledger (предложено 0)." });
  assert.deepEqual((await call("invoices.series", { contractId: "deal" })).start, { year: 2026, suggested: 0, taken: [] });
  await setSeries(stand, { contractId: "deal", code: "DEAL", lastBefore: { year: 2026, n: 0 } });
  assert.equal((await call("invoices.series", { contractId: "deal" })).start, null);
  assert.equal((await stand.issue("2026-12-01", lines())).reference, "DEAL/2026/1");
});

test("архив закреплён после старта: перенесённые №№ 1–3 2026 года — «вне серии» со своим номером, конфликтов и двойных номеров нет", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb, account } = stand;
  seedInvoices(bb.storage.database() as unknown as ImportDatabase, "deal", account, "mactower", { issued: [],
    imported: [1, 2, 3].map(number => ({ number, period: `2026-0${number}`, minor: "10000" })), payments: [] });
  await setSeries(stand, { contractId: "deal", code: "DEAL", lastBefore: { year: 2026, n: 0 } });
  assert.equal((await stand.issue("2026-12-01", lines())).reference, "DEAL/2026/1");
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  assert.equal((await stand.issue("2026-12-02", lines())).reference, "DEAL/2026/2");
  const rows = (await call("invoices.list", { contractId: "deal" })).map((row: any) => [row.source, row.number, row.reference ?? null, row.outOfSeries ?? false])
    .sort((a: any, b: any) => `${a[0]}${a[1]}`.localeCompare(`${b[0]}${b[1]}`));
  assert.deepEqual(rows, [
    ["imported", "1", null, true], ["imported", "2", null, true], ["imported", "3", null, true],
    ["manual", "1", "DEAL/2026/1", false], ["manual", "2", "DEAL/2026/2", false],
  ]);
  assert.deepEqual((await call("settlements.check")).conflicts, []);
  // The carried-over invoices stay the contract's debt.
  assert.equal((await call("bank.balance", { clientId: "client", contractId: "deal", archive: legacyArchive, year: 2026, number: 3 })).remainingMinor, "10000");
});

test("подтверждено 2 при перенесённых № 1–2; позже экспорт принёс № 3: № 1–2 в серии, № 3 — «вне серии»", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb, account } = stand;
  const db = bb.storage.database() as unknown as ImportDatabase;
  await call("registry.update", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" },
    importedArchive: legacyArchive });
  seedInvoices(db, "deal", account, "mactower", { issued: [], imported: [1, 2].map(number => ({ number, period: `2026-0${number}`, minor: "10000" })), payments: [] });
  await setSeries(stand, { contractId: "deal", code: "DEAL", lastBefore: { year: 2026, n: 2 } });
  db.exec(`INSERT INTO imported_invoices VALUES ('${legacyArchive}', 2026, 3, '2026-03', 'EUR', '10000', X'7B7D', 'x', X'25', 'y')`);
  assert.equal((await stand.issue("2026-12-01", lines())).reference, "DEAL/2026/3");
  const imported = (await call("invoices.list", { contractId: "deal" })).filter((row: any) => row.source === "imported")
    .map((row: any) => [row.number, row.reference ?? null, row.outOfSeries ?? false]).sort();
  assert.deepEqual(imported, [["1", "DEAL/2026/1", false], ["2", "DEAL/2026/2", false], ["3", null, true]]);
  assert.deepEqual((await call("settlements.check")).conflicts, []);
});

test("аудит тех-13: 31.12 23:30 UTC — в Мадриде уже 01.01.2027: счёт от 01.01.2027 принимается, от 02.01 — «позже сегодняшней (01.01.2027)»", async t => {
  const stand = await settlementStand(t, [], "2026-12-31T23:30:00Z");
  await assert.rejects(stand.issue("2027-01-02", lines()), { code: "invalid", message: "Дата выпуска позже сегодняшней (01.01.2027)." });
  assert.equal((await stand.issue("2027-01-01", lines())).reference, "DEAL/2027/1");
  assert.equal((await stand.call("invoices.series", { contractId: "deal" })).next.year, 2027);
});

test("аудит тех-14/15: billing.attach — общие проверки даты и регистра до номера, проведение в той же транзакции", async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const { call, bb } = stand;
  const db = bb.storage.database() as unknown as ImportDatabase;
  await closedMonth(stand);
  await stand.issue("2026-12-18", lines());
  const attach = (issuedOn: string) => call("billing.attach", { contractId: "deal", month: "2026-11", version: 1, kind: "issued", name: "x.pdf",
    issuedOn, channel: "Makosh Ledger", reference: "REF", contentBase64: Buffer.from("%PDF-1.4\n%x\n").toString("base64") });
  await assert.rejects(attach("2026-12-05"), { code: "invalid",
    message: "Дата выпуска раньше последнего счёта серии за этот год (18.12.2026): номера и даты идут в одном порядке." });
  await assert.rejects(attach("2026-12-22"), { code: "invalid", message: "Дата выпуска позже сегодняшней (21.12.2026)." });
  db.exec(`UPDATE ledger_settlement_moves SET minor='999' WHERE kind='invoice'`);
  await assert.rejects(attach("2026-12-19"), { code: "conflict",
    message: "По этому клиенту ждёт исправления расхождение: сначала проведите исправление («Счета» → «Документы и взаиморасчёты»)." });
  assert.equal(await stand.repair(), true);
  const issued = await attach("2026-12-19");
  assert.equal(issued.number, "2");
  // The document and its move in one transaction: the register has it at once, without a restart.
  assert.equal(Number(db.prepare(`SELECT count(*) AS n FROM ledger_settlement_moves WHERE invoice_id LIKE 'ledger:deal:2026-11:%' AND kind='invoice'`).get()?.n), 1);
  assert.equal((await call("settlements.check")).ok, true);
});
