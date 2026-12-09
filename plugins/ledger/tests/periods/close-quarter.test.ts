// K3b (б): the owner's «Закрыть квартал без подачи» and «Переоткрыть» (preview → token → the journal's entry), the month
// closed only when every contract with work in it closed its calculation, the rectificativa in the journal, a reopened year
// with freezes left (discrepancy 6), and the start's move as the reads see it. Synthetic data; literals by hand.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import plugin from "../../server.ts";
import { closedMonth } from "../invoices/stand.ts";
import { settlementStand } from "../settlements/fixture.ts";
import { setup } from "../server/fixture.ts";

type Stand = Awaited<ReturnType<typeof settlementStand>>;
const quarterOf = (view: any, year: number, quarter: number) => view.years.find((row: any) => row.year === year).quarters.find((row: any) => row.quarter === quarter);
const work = (stand: Stand, id: string, contractId: string, startedAt: string) => createTimeStore(stand.bb.storage.database() as unknown as ImportDatabase).insert({ id,
  source: "manual", sourceId: null, state: "submitted", remoteId: null, target: { projectId: "proj", contractId, taskId: "task", jira: null }, startedAt, seconds: 3600, comment: "" });
const journal = (stand: Stand) => (stand.bb.storage.database() as any).prepare("SELECT body FROM ledger_period_journal ORDER BY sequence").all()
  .map((row: any) => JSON.parse(row.body));

/** November closed by contract «deal», December worked and not closed, an invoice of 05.12 the books have not posted. */
async function quarterStand(t: Parameters<typeof settlementStand>[0]) {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await closedMonth(stand);
  await stand.issue("2026-12-05", [{ description: "Работы (синтетика)", minor: "100000", vat: "domestic" }]);
  work(stand, "w-dec", "deal", "2026-12-03T08:00:00Z");
  return stand;
}

test("«Закрыть квартал без подачи»: preview — что фиксируется и предупреждения списком; запись журнала; квартал «closed»; повтор ничего не меняет", async t => {
  const stand = await quarterStand(t);
  const preview = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  assert.deepEqual([preview.title, preview.fixed, preview.warnings], ["Закрыть IV квартал 2026 без подачи", ["Расчёт месяца: ноябрь 2026 · договор «Договор» (Синтетический клиент), версия 1",
    // K3c-3: the quarter's composition — the invoice of 05.12, unpaid (income by cash: none).
    "Состав 303: продажи — 1, база 1 000,00 €, IVA 210,00 €; покупки — 0, база 0,00 €, IVA 0,00 €", "Вычеты IRPF: строк 0 — 0,00 €", "Доход квартала (IRPF): строк 0 — 0,00 €"], [
    // The coordinator's probe: 05.12 is inside the quarter — said first.
    "IV квартал 2026 ещё не закончился: последний день — 31.12.2026.",
    "Расчёт не закрыт: договор «Договор» (Синтетический клиент), декабрь 2026; счёт за этот месяц выйдет в открытом периоде.",
    "Не проведено в книгах: 05.12.2026 · Счёт DEAL/2026/1 · Синтетический клиент · 1 210,00 €",
  ]]);
  assert.equal(preview.note, "Закрытие фиксирует состояние квартала и показывает «изменено после закрытия»; правки в закрытом квартале пока не запрещены.");
  await assert.rejects(stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: "0".repeat(64) }), { code: "conflict" });
  assert.deepEqual(await stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: preview.token }), { changed: true });
  const q4 = quarterOf(await stand.call("periods.view"), 2026, 4);
  // K3 tails: the quarter's issued invoice (F3) is told after the close, among the freezes of documents.
  assert.deepEqual([q4.state, q4.frozen, q4.months.map((row: any) => [row.month, row.state])], ["closed",
    [{ kind: "quarter_close", label: "Квартал закрыт без подачи", on: "2026-12-05" },
      { kind: "invoices", label: "Счета выставлены: 1 — номер, строки и стороны не правятся; исправление — новым документом", on: "2026-12-05" }],
    [["2026-10", "closed"], ["2026-11", "closed"], ["2026-12", "closed"]]]);
  assert.deepEqual(q4.journal.map((row: any) => [row.action, row.label, row.reason, row.actor, row.at]),
    [["closed", "Квартал закрыт без подачи", null, "ledger-owner", "2026-12-05T10:00:00.000Z"]]);
  const entry = journal(stand).at(-1);
  assert.deepEqual([entry.key, entry.level, entry.period, entry.ref, entry.fixed], ["close:2026:4", "quarter", "2026-Q4",
    { store: "ledger_period_journal", id: "close:2026:4" }, [{ store: "ledger_billing_versions", id: "deal:2026-11:1" }, { store: "ledger_period_close_snapshots", id: entry.id }]]);
  assert.deepEqual(await stand.call("periods.check"), { ok: true, findings: [] });
  const again = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  assert.deepEqual(await stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: again.token }), { changed: false });
  assert.equal(journal(stand).filter((row: any) => row.key === "close:2026:4").length, 1);
});

test("«Переоткрыть» квартал, закрытый без подачи: причина обязательна; запись журнала с причиной; квартал снова «open»", async t => {
  const stand = await quarterStand(t);
  const close = await stand.call("periods.previewCloseQuarter", { year: 2026, quarter: 4 });
  await stand.call("periods.closeQuarter", { year: 2026, quarter: 4, confirmation: close.token });
  const preview = await stand.call("periods.previewReopenQuarter", { year: 2026, quarter: 4 });
  assert.equal(preview.text, "IV квартал 2026 снова откроется: закрытие без подачи снимается, запись остаётся в журнале периода.");
  await assert.rejects(stand.call("periods.reopenQuarter", { year: 2026, quarter: 4, reason: "  ", confirmation: preview.token }),
    { code: "invalid", message: "Укажите причину переоткрытия." });
  assert.deepEqual(await stand.call("periods.reopenQuarter", { year: 2026, quarter: 4, reason: "Пришёл счёт за декабрь", confirmation: preview.token }), { changed: true });
  const q4 = quarterOf(await stand.call("periods.view"), 2026, 4);
  assert.deepEqual([q4.state, q4.journal.map((row: any) => [row.action, row.reason])], ["open",
    [["closed", null], ["reopened", "Пришёл счёт за декабрь"]]]);
  await assert.rejects(stand.call("periods.previewReopenQuarter", { year: 2026, quarter: 4 }), { code: "invalid",
    message: "IV квартал 2026 не закрыт без подачи: переоткрывать нечего." });
});

test("поданный квартал: закрыть без подачи нечего; переоткрыть нельзя — только rectificativa; rectificativa — своя запись журнала", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-25T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  const db = host.bb.storage.database() as any;
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетическое дело" });
  await call("registry.add", { kind: "client", id: "cl", businessId: "biz", name: "Cliente Síntesis", country: "ES", taxKind: "es_business", taxId: "B00000000" });
  await call("registry.add", { kind: "contract", id: "ct", clientId: "cl", reference: "C-1", importedArchive: "arch" });
  const sale = (number: number, month: string, minor: string) =>
    db.prepare("INSERT INTO imported_invoices VALUES ('arch', 2026, ?, ?, 'EUR', ?, x'00', 'h', x'00', 'p')").run(number, month, minor);
  sale(1, "2026-10", "100000");
  const filing = { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-20" };
  await call("spainTax.recordFiling", { ...filing, choices: {}, confirmation: (await call("spainTax.previewFiling", filing)).token });
  await assert.rejects(call("periods.previewCloseQuarter", { year: 2026, quarter: 4 }), { code: "invalid",
    message: "IV квартал 2026 подан (модель 303): закрывать без подачи нечего." });
  await assert.rejects(call("periods.previewReopenQuarter", { year: 2026, quarter: 4 }), { code: "invalid",
    message: "IV квартал 2026 подан (модель 303): поданный период не переоткрывается — исправление подаётся rectificativa (303) или complementaria (349) за этот квартал." });
  // A sale of IV the filed form never had: the rectificativa adds it.
  sale(2, "2026-11", "50000");
  const amendment = await call("spainTax.previewAmendment", { model: "303", year: 2026, quarter: 4 });
  await call("spainTax.recordAmendment", { model: "303", year: 2026, quarter: 4, filedOn: "2027-01-25", resultMinor: amendment.quotaMinor, confirmation: amendment.token });
  const journal = db.prepare("SELECT body FROM ledger_period_journal ORDER BY sequence").all().map((row: any) => JSON.parse(row.body));
  assert.deepEqual(journal.filter((row: any) => row.key.startsWith("filed:")).map((row: any) => [row.key, row.action, row.reason, row.actor, row.ref, row.label]), [
    ["filed:303:2026:4", "filed", null, "ledger-owner", { store: "ledger_filed_periods", id: "303:2026:4" }, "Модель 303: подача записана"],
    ["filed:amend:303:2026:4:1", "filed", null, "ledger-owner", { store: "ledger_filed_periods", id: "amend:303:2026:4:1" }, "Модель 303: rectificativa 1"],
  ]);
  // The filing has no declaration in the archive (a finding of K3a); the journal agrees with the freezes.
  assert.deepEqual((await call("periods.check")).findings.filter((row: any) => row.text.includes("журнал")), []);
});

test("месяц «closed», только когда закрыты расчёты всех договоров с работой; иначе «open» — «закрыто договоров: 1 из 2»", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await closedMonth(stand);
  // The work counts as the month's calculation counts it: a contract of the registry with a rate for the project.
  for (const row of [
    { kind: "contract", id: "other", clientId: "client", reference: "Второй договор", conversion: { kind: "none" } },
    { kind: "contractVersion", id: "other-v1", contractId: "other", version: 1, startsOn: "2026-11-01", source: "Синтетические условия" },
    { kind: "rate", id: "rate-other", contractId: "other", projectId: "proj", minor: "5000", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-11-01", endsBefore: null },
  ]) await stand.call("registry.add", row);
  work(stand, "w-other", "other", "2026-11-20T08:00:00Z");
  const november = quarterOf(await stand.call("periods.view"), 2026, 4).months.find((row: any) => row.month === "2026-11");
  assert.deepEqual([november.state, november.contracts], ["open", { closed: 1, total: 2 }]);
});

test("год 2026 переоткрыт, строки поданного 130 и списание в его датах остаются — это правило подачи, не расхождение (K3c-7, расхождение 6)", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  await stand.call("irpf.saveAsset", { id: null, title: "Монитор (синтетика)", group: "information", inServiceOn: "2026-10-05", isNew: true, source: null, costMinor: "45000" });
  await stand.travel("2027-01-20");
  await stand.call("taxArchive.add", { kind: "period", id: "p4", taxpayerId: "biz", year: 2026, code: "4T" });
  await stand.call("taxArchive.add", { kind: "document", id: "d4", periodId: "p4", name: "130-4T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  await stand.call("taxArchive.add", { kind: "declaration", id: "decl4", periodId: "p4", model: "130", formVersion: "2026", documentId: "d4", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  await stand.call("irpf.saveSettings", { year: 2026, advanceRatePercent: null, withholdingMinor: "0", foreign: null, review: "needs_review", closed: true });
  const reopen = await stand.call("irpf.previewReopen", { year: 2026 });
  await stand.call("irpf.reopenYear", { year: 2026, confirmation: reopen.token });
  const view = await stand.call("periods.view");
  const year = view.years.find((row: any) => row.year === 2026);
  // K3c-7 (§6.6): the filed 130 of IV holds its rows and the asset's write-off (05.10 is within its dates) — a rule, not a
  // leftover: neither the screen nor the guard names them.
  assert.deepEqual([year.state, year.changed.filter((row: any) => row.kind === "reopen").map((row: any) => row.text)], ["open", []]);
  assert.deepEqual(year.journal.map((row: any) => [row.action, row.label]).filter((row: string[]) => row[1].startsWith("Год")),
    [["closed_year", "Год закрыт владельцем"], ["reopened", "Год закрыт владельцем"]]);
  assert.deepEqual((await stand.call("periods.check")).findings, []);
});

test("окно переноса при старте: чтение ждёт перенос и не даёт ложных находок; отказ переноса виден в страже", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-01T10:00:00Z") });
  const fixture = readFileSync(new URL("./fixtures/snapshot-5d1ee926.json", import.meta.url));
  const host = await setup(t);
  const token = async (harness: any) => (await (await harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" })).json()).token;
  const db = host.bb.storage.database() as any;
  await restore(db, decode(fixture));
  db.prepare("DELETE FROM ledger_period_journal").run();
  const started = await host.harness.lifecycle.reload(next => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  // At once after the start, no wait: the read waits for the move, writes nothing itself, and finds the journal in place.
  assert.deepEqual(await started.harness.behavior.callRpc("periods.check", { token: await token(started.harness) }), { ok: true, findings: [] });
  assert.equal((started.bb.storage.database() as any).prepare("SELECT count(*) AS n FROM ledger_period_journal").get().n, 8);
  // The move refused (the journal's table refuses a row): the guard says so, the start does not fail.
  const broken = started.bb.storage.database() as any;
  broken.prepare("DELETE FROM ledger_period_journal").run();
  broken.exec("CREATE TRIGGER zz_refuse BEFORE INSERT ON ledger_period_journal BEGIN SELECT RAISE(ABORT, 'refused'); END;");
  const failing = await started.harness.lifecycle.reload(next => plugin(next));
  t.after(() => failing.harness.lifecycle.dispose());
  const check = await failing.harness.behavior.callRpc("periods.check", { token: await token(failing.harness) }) as any;
  assert.equal(check.ok, false);
  assert.deepEqual(check.findings[0], { period: "Журнал периода", text: "Перенос заморозок в журнал периода при запуске не выполнен: заморозки сверяются с неполным журналом. Перезапустите плагин; если повторится — сообщите." });
  assert.equal(check.findings.filter((row: any) => row.text.includes("не записана в журнал периода")).length, 8);
  // Review 2, low: a writer then completes the move in its own transaction — the journal agrees, the guard is silent before a restart.
  (failing.bb.storage.database() as any).exec("DROP TRIGGER zz_refuse");
  const call = async (method: string, input: object = {}) => failing.harness.behavior.callRpc(method, { token: await token(failing.harness), ...input }) as any;
  const close = await call("periods.previewCloseQuarter", { year: 2027, quarter: 1 });
  await call("periods.closeQuarter", { year: 2027, quarter: 1, confirmation: close.token });
  assert.deepEqual(await call("periods.check"), { ok: true, findings: [] });
});
