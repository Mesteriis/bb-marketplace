// The client's parties as an invoice was issued with them, for every invoice — not only the new path's (review of the
// K1 audit, 2–3): billing.attach fixes them at issue; invoices that existed before take them from the card at the
// upgrade, marked so; filed 303/349 then never follow a later change of the card. Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { fixMissingParties } from "../../src/adapters/bb/invoices/parties.ts";
import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import { setup } from "../server/fixture.ts";
import { settlementStand } from "./fixture.ts";
import { recordFiling } from "./filing.ts";
import { legacyArchive, seedLegacy } from "./legacy-seed.ts";

type Call = (method: string, input?: object) => Promise<any>;
/**
 * The AEAT archive holds the given model of the quarter as filed. While the quarter runs (05.12.2026, IV) only an earlier
 * build let one in (K3d-6b): loaded after the quarter, its record dated 05.12 as that build wrote it, the clock back.
 */
async function file(stand: { call: Call; travel?(day: string): Promise<void>; bb: { storage: { database(): unknown } } }, year: number, quarter: number, model: "303" | "349") {
  const { call } = stand;
  const running = new Date().toISOString().slice(0, 10) <= new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10);
  if (running) await stand.travel!("2027-01-02");
  const period = `p${year}-${quarter}-${model}`;
  await call("taxArchive.add", { kind: "period", id: period, taxpayerId: "biz", year, code: `${quarter}T` });
  await call("taxArchive.add", { kind: "document", id: `${period}-doc`, periodId: period, name: `${model}-${quarter}T.pdf`,
    contentType: "application/pdf", contentBase64: "YWJj", issuedOn: "2026-12-04" });
  await call("taxArchive.add", { kind: "declaration", id: `${period}-d`, periodId: period, model, formVersion: String(year),
    documentId: `${period}-doc`, filingYear: year, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  // The owner records the filing (review 3 of the K1 audit) on the form's day.
  await recordFiling(call, model, year, quarter, "2026-12-04" > new Date(Date.UTC(year, quarter * 3, 0)).toISOString().slice(0, 10) ? "2026-12-04" : null);
  if (!running) return;
  (stand.bb.storage.database() as { exec(sql: string): void }).exec(`UPDATE ledger_tax_archive SET recorded_at='2026-12-05T10:00:00.000Z' WHERE period_id='${period}' OR id='${period}'`);
  await stand.travel!("2026-12-05");
}
const toUs = { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "US", taxId: "98-7654321",
  taxKind: "non_eu_business", address: "1 Main Street, Springfield" };
const pdf = Buffer.from("%PDF-1.4\n% synthetic invoice\n").toString("base64");

test("проверка 2: billing.attach после K1 (02.11.2026, 45,00 €), 349 IV подана; страна клиента DE → US — 349 IV остаётся 45,00 €", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const { call, bb } = stand;
  (bb.storage.database() as unknown as ImportDatabase).exec("DELETE FROM ledger_invoice_series");
  for (const row of [
    { kind: "contractVersion", id: "deal-v1", contractId: "deal", version: 1, startsOn: "2026-10-01", source: "Синтетические условия" },
    { kind: "project", id: "proj", clientId: "client", name: "Синтетический проект" },
    { kind: "rate", id: "rate", contractId: "deal", projectId: "proj", minor: "4500", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-10-01", endsBefore: null },
  ]) await call("registry.add", row);
  createTimeStore(bb.storage.database() as unknown as ImportDatabase).insert({ id: "w1", source: "manual", sourceId: null, state: "submitted",
    remoteId: null, target: { projectId: "proj", contractId: "deal", taskId: "task", jira: null }, startedAt: "2026-10-12T08:00:00Z", seconds: 3600, comment: "" });
  const preview = await call("billing.preview", { contractId: "deal", month: "2026-10", compensations: [] });
  const saved = await call("billing.close", { contractId: "deal", month: "2026-10", compensations: [], expectedVersion: 0, expectedDigest: preview.digest });
  await call("billing.attach", { contractId: "deal", month: "2026-10", version: saved.version, kind: "issued", name: "45.pdf", number: "45",
    issuedOn: "2026-11-02", channel: "Makosh Ledger", reference: "REF-45", contentBase64: pdf });
  const fourth = async () => (await call("spainTax.quarter", { year: 2026, quarter: 4 })).form349.rows.map((row: any) => [row.country, row.baseMinor]);
  assert.deepEqual(await fourth(), [["DE", "4500"]]);
  await file(stand, 2026, 4, "349");
  await call("registry.update", toUs);
  assert.deepEqual(await fourth(), [["DE", "4500"]]);
  const invoice = await call("invoices.get", { id: "ledger:deal:2026-10:1" });
  assert.deepEqual(invoice.invoice.partiesFixed, { on: "2026-12-05", source: "issue" });
});

test("проверка 3: счета до K1 (5 выпущенных, 3 перенесённых) — реквизиты снимаются при обновлении с пометкой; 349 III 3 300,00 € не пустеет от правки карточки; повтор ничего не меняет", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const { id: account } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES7921000813610123456789", bic: "BBVAESMMXXX" } });
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетический предприниматель" });
  await call("registry.add", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "DE", taxId: "DE999999999",
    taxKind: "eu_business" });
  await call("registry.add", { kind: "contract", id: "deal", clientId: "client", reference: "Договор", conversion: { kind: "none" }, importedArchive: legacyArchive });
  await call("registry.setSettlement", { clientId: "client", contractId: "deal", contour: "autonomo", currency: "EUR", accountId: account });
  const db = bb.storage.database() as unknown as ImportDatabase;
  seedLegacy(db, "deal", account, "mactower");
  // What the plugin does on start after the update: 8 invoices without parties take them from the card.
  assert.equal(fixMissingParties(db, "2026-12-05"), 8);
  assert.equal(fixMissingParties(db, "2026-12-06"), 0);
  const third = async () => (await call("spainTax.quarter", { year: 2026, quarter: 3 })).form349.rows.map((row: any) => row.baseMinor);
  assert.deepEqual(await third(), ["330000"]);
  await file({ call, bb }, 2026, 3, "349");
  await call("registry.update", { ...toUs, address: undefined });
  assert.deepEqual(await third(), ["330000"]);
  const invoice = await call("invoices.get", { id: "ledger:deal:2026-07:1" });
  assert.deepEqual(invoice.invoice.partiesFixed, { on: "2026-12-05", source: "upgrade" });
  // A MacTower import after the filing brings an invoice of the filed quarter (what import.apply does: the rows, then
  // the parties as of the import).
  await call("registry.update", { kind: "client", id: "client", businessId: "biz", name: "Синтетический клиент", country: "DE", taxId: "DE999999999",
    taxKind: "eu_business" });
  db.exec(`INSERT INTO imported_invoices VALUES ('${legacyArchive}', 2026, 9, '2026-08', 'EUR', '25000', X'7B7D', 'x', X'25', 'y')`);
  assert.equal(fixMissingParties(db, "2026-12-05", "import"), 1);
  // Not in the filed 349's list (review 3 of the K1 audit): III stays as filed. Never declared, it is no rectification but
  // a complementaria of III, apart from IV's sum (review 4, RIVA arts. 78–81, Orden EHA/769/2010).
  assert.deepEqual(await third(), ["330000"]);
  const fourth = (await call("spainTax.quarter", { year: 2026, quarter: 4 })).form349;
  assert.deepEqual([fourth.rows.map((row: any) => row.baseMinor), fourth.rectifications, fourth.complementary.map((row: any) => [row.key, row.period, row.year, row.baseMinor])],
    [["270000"], undefined, [["S", "3T", 2026, "25000"]]]);
  db.exec(`DELETE FROM imported_invoices WHERE number=9`);
  // A filed quarter whose invoice has no fixed parties (nothing to take them from): a warning, never a silent recount.
  db.prepare("DELETE FROM ledger_invoice_parties WHERE invoice_id=?").run("ledger:deal:2026-07:1");
  const issues = (await call("spainTax.quarter", { year: 2026, quarter: 3 })).issues.filter((issue: string) => issue.startsWith("Квартал счёта"));
  assert.deepEqual(issues, ["Квартал счёта № 5 от 03.08.2026 подан (349), а реквизиты клиента у счёта не зафиксированы: 303 и 349 считают его по нынешней карточке клиента."]);
  // Said in the invoice's quarter only (review 5 of the K1 audit, 4), not in every quarter of the year.
  for (const quarter of [1, 2, 4]) {
    const other = (await call("spainTax.quarter", { year: 2026, quarter })).issues.filter((issue: string) => issue.startsWith("Квартал счёта"));
    assert.deepEqual(other, [], `квартал ${quarter}`);
  }
});

test("проверка 3: копия 3e82031c восстанавливается — реквизиты её 8 счетов сняты при восстановлении с пометкой", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T10:00:00Z") });
  const { rpc, unlock, bb } = await setup(t);
  const token = await unlock();
  const call: Call = (method, input = {}) => rpc(method, { token, ...input }) as Promise<any>;
  const db = bb.storage.database() as unknown as ImportDatabase;
  await restore(db, decode(readFileSync(new URL("./fixtures/snapshot-3e82031c.json", import.meta.url))));
  const invoices = await call("invoices.list", { contractId: "deal" });
  assert.equal(invoices.length, 8);
  assert.deepEqual([...new Set(invoices.map((row: any) => JSON.stringify(row.partiesFixed)))], [JSON.stringify({ on: "2026-12-05", source: "upgrade" })]);
  assert.equal(fixMissingParties(db, "2026-12-06"), 0);
});

test("проверка 2, 2: договор с «:» в id (a:b) — счёт прежнего пути находит свой снимок, ложного предупреждения в поданном квартале нет", async t => {
  const stand = await settlementStand(t, [], "2026-12-05T10:00:00Z");
  const { call, bb } = stand;
  const db = bb.storage.database() as unknown as ImportDatabase;
  db.exec("DELETE FROM ledger_invoice_series");
  const { id: account } = await call("accounts.create", { bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX" } });
  await call("registry.add", { kind: "contract", id: "a:b", clientId: "client", reference: "Договор a:b", conversion: { kind: "none" } });
  await call("registry.setSettlement", { clientId: "client", contractId: "a:b", contour: "autonomo", currency: "EUR", accountId: account });
  for (const row of [
    { kind: "contractVersion", id: "ab-v1", contractId: "a:b", version: 1, startsOn: "2026-10-01", source: "Синтетические условия" },
    { kind: "project", id: "proj", clientId: "client", name: "Синтетический проект" },
    { kind: "rate", id: "rate", contractId: "a:b", projectId: "proj", minor: "4500", currency: "EUR", unit: "hour",
      source: "Синтетическая ставка", startsOn: "2026-10-01", endsBefore: null },
  ]) await call("registry.add", row);
  createTimeStore(db).insert({ id: "w1", source: "manual", sourceId: null, state: "submitted", remoteId: null,
    target: { projectId: "proj", contractId: "a:b", taskId: "task", jira: null }, startedAt: "2026-10-12T08:00:00Z", seconds: 3600, comment: "" });
  const preview = await call("billing.preview", { contractId: "a:b", month: "2026-10", compensations: [] });
  const saved = await call("billing.close", { contractId: "a:b", month: "2026-10", compensations: [], expectedVersion: 0, expectedDigest: preview.digest });
  await call("billing.attach", { contractId: "a:b", month: "2026-10", version: saved.version, kind: "issued", name: "46.pdf", number: "46",
    issuedOn: "2026-11-02", channel: "Makosh Ledger", reference: "REF-46", contentBase64: pdf });
  await file(stand, 2026, 4, "349");
  const fourth = await call("spainTax.quarter", { year: 2026, quarter: 4 });
  assert.deepEqual(fourth.form349.rows.map((row: any) => row.baseMinor), ["4500"]);
  assert.deepEqual(fourth.issues.filter((issue: string) => issue.startsWith("Квартал счёта")), []);
});
