// The organisation card on the server: the card saved through `registry.update` (the same again writes nothing), the
// journal without the card's values, an issued invoice's parties unchanged after the card and the address are edited,
// the export in PDF and DOCX in three languages (one page for a typical card; long values — a second page, no row split),
// backups (a copy before the card restores; a new one carries it). Synthetic values only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readZip } from "../../src/adapters/bb/accounts/zip-reader.ts";
import { capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { docxLines } from "../../src/adapters/bb/contract-review/text-source.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { pdfLines } from "../../src/adapters/bb/payroll/pdf-text.ts";
import { registryRecord } from "../../src/core/registry/model.ts";
import { setup } from "../server/fixture.ts";
import { settlementStand } from "../settlements/fixture.ts";

const card = {
  legalStatus: "Autónomo (persona física)", vatId: "ESX1234567L", roi: true,
  taxAddress: { street: "Calle Sintética 1", postalCode: "46001", city: "València", province: "Valencia", region: "Comunitat Valenciana", country: "ES" },
  startedOn: "2024-03-01", signatory: { name: "Juan Sintético", basis: "own" },
  activities: [{ system: "IAE", code: "763", name: "Programadores y analistas de informática" }],
  regimes: { iva: "Régimen general", irpf: "Estimación directa simplificada", social: "RETA" },
  contacts: { phone: "+34 600 000 000", email: "juan@example.com" },
};
/** A client's own account (a business links «Банковские счета», review 2 of the card). */
const clientBank = { bank: "Banco Sintético", bankAddress: "Plaza Sintética 2, 46001 València", iban: "ES9121000418450200051332", bic: "CAIXESBBXXX",
  currency: "EUR", primary: true };

test("карточка: идемпотентная запись, журнал без значений, снимок выставленного счёта прежний, выгрузка на трёх языках, копии", { timeout: 120_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const issued = await stand.issue("2026-12-04", [{ description: "Работы", minor: "100000" }], { period: "2026-11" });
  const snapshotOf = () => JSON.parse(String(db.prepare("SELECT json_extract(body, '$.parties.issuer') AS issuer FROM ledger_invoices WHERE id=?")
    .get(issued.id.slice("manual:".length))!.issuer));
  const original = snapshotOf();
  assert.deepEqual(original, { name: "Синтетический предприниматель", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València", country: null });

  const business = (await stand.call("registry.list", { kind: "business" })).items[0];
  const account = String(db.prepare("SELECT id FROM ledger_owner_accounts").get()!.id);
  const edited = { ...business, address: "Calle Nueva 9, 46002 València", card: { ...card, accounts: [{ id: account, primary: true }] } };
  await stand.call("registry.update", { record: edited, expected: business });
  const journalLength = () => Number(db.prepare("SELECT count(*) AS n FROM ledger_registry_journal").get()!.n);
  const entries = journalLength();
  // The same card again: nothing written.
  assert.deepEqual(await stand.call("registry.update", { record: edited, expected: edited }), edited);
  assert.equal(journalLength(), entries);
  // The journal names the fields that changed, never their values.
  const last = (await stand.call("registry.journal", { newestFirst: true, limit: 1 })).items[0];
  assert.deepEqual([last.kind, last.action, last.changedPersonal], ["business", "update", ["address", "card"]]);
  assert.equal("card" in last.after, false);
  const raw = db.prepare("SELECT group_concat(coalesce(before_body, '') || after_body, '') AS text FROM ledger_registry_journal").get()!.text as string;
  for (const value of ["ES7921000813610123456789", "ESX1234567L", "Calle Nueva 9", "juan@example.com", "BBVAESMMXXX"]) assert.equal(raw.includes(value), false, value);
  // The issued invoice keeps its parties.
  assert.deepEqual(snapshotOf(), original);

  // PDF in Spanish: the title, the values as entered, no IRPF method or social security; one page.
  const pdf = await stand.call("registry.cardExport", { kind: "business", id: "biz", language: "es", format: "pdf" });
  assert.equal(pdf.name, "datos-es-Синтетический-предприниматель.pdf");
  const lines = await pdfLines(Buffer.from(pdf.contentBase64, "base64"));
  assert.equal(lines[0], "Datos para contratos y pagos");
  const text = lines.join("\n");
  for (const value of ["NIF X1234567L", "NIF-IVA (VIES) ESX1234567L", "Inscrito", "Firma los contratos Juan Sintético, en nombre propio",
    "Domicilio fiscal Calle Sintética 1, 46001 València, Valencia, Comunitat", "IBAN ES79 2100 0813 6101 2345 6789", "Entidad BBVA",
    "IVA Régimen general", "Datos vigentes a 21/12/2026. 1 / 1"]) assert.ok(text.includes(value), `${value}\n${text}`);
  assert.equal(/Estimación directa|RETA/u.test(text), false);
  // DOCX in English and Russian.
  const docx = await stand.call("registry.cardExport", { kind: "business", id: "biz", language: "en", format: "docx" });
  assert.equal(docx.name, "details-en-Синтетический-предприниматель.docx");
  const english = docxLines(readZip(Buffer.from(docx.contentBase64, "base64")).get("word/document.xml")!.toString("utf8"));
  assert.deepEqual(english.slice(0, 3), ["Details for contracts and payment", "General", "Name: Синтетический предприниматель"]);
  assert.ok(english.includes("Contracts are signed by: Juan Sintético, in their own name"));
  assert.equal(english.at(-1), "Details valid as of 21 December 2026.");
  const russian = await stand.call("registry.cardExport", { kind: "client", id: "client", language: "ru", format: "pdf" });
  assert.equal((await pdfLines(Buffer.from(russian.contentBase64, "base64")))[0], "Реквизиты для договора и оплаты");

  // Long values: a second page; a row's wrapped lines stay on one page.
  const long = "Avenida de las Cortes Valencianas, edificio Sintético, escalera izquierda, planta veintitrés, puerta cuarenta y dos, ".repeat(2).trim();
  const banks = Array.from({ length: 6 }, (_, index) => ({ ...clientBank, bank: `Banco Sintético ${index + 1}`, bankAddress: long, primary: index === 0 }));
  const client = (await stand.call("registry.list", { kind: "client" })).items[0];
  await stand.call("registry.update", { record: { ...client, card: { taxAddress: { ...card.taxAddress, street: long }, banks } }, expected: client });
  const twoPages = await pdfLines(Buffer.from((await stand.call("registry.cardExport", { kind: "client", id: "client", language: "ru", format: "pdf" })).contentBase64, "base64"));
  assert.ok(twoPages.some(line => line.endsWith("1 / 2")) && twoPages.some(line => line.endsWith("2 / 2")), twoPages.join("\n"));
  const pageBreak = twoPages.findIndex(line => line.endsWith("1 / 2"));
  const addressRows = twoPages.flatMap((line, index) => line.startsWith("Адрес банка") ? [index] : []);
  // Every «Адрес банка» row (3 lines wrapped) ends before the page's foot or starts after it.
  for (const start of addressRows) assert.ok(start + 2 < pageBreak || start > pageBreak, `строка с ${start}, низ страницы ${pageBreak}`);

  // Backups: a new copy carries the card; a copy made by 0df55908 (before the card) restores and its records read.
  const fresh = decode(capture(db, "2026-12-21T10:00:00.000Z", 10_000_000));
  const target = await setup(t);
  const targetDb = target.bb.storage.database() as unknown as ImportDatabase;
  await restore(targetDb, fresh);
  const restored = registryRecord.parse(JSON.parse(String(targetDb.prepare("SELECT body FROM ledger_registry_records WHERE kind='business' AND id='biz'").get()!.body)));
  assert.deepEqual(restored.kind === "business" && [restored.card?.vatId, restored.card?.accounts?.length], ["ESX1234567L", 1]);
  const old = await setup(t);
  const oldDb = old.bb.storage.database() as unknown as ImportDatabase;
  await restore(oldDb, decode(readFileSync(new URL("../contract-actions/fixtures/snapshot-0df55908.json", import.meta.url))));
  const records = oldDb.prepare("SELECT body FROM ledger_registry_records WHERE kind IN ('business', 'client')").all();
  assert.equal(records.length, 2);
  for (const row of records) assert.equal(registryRecord.safeParse(JSON.parse(String(row.body))).success, true);
});

test("один источник IBAN: карточка предпринимателя ссылается на «Банковские счета»; правка IBAN там меняет выгрузку, выставленный счёт прежний", { timeout: 120_000 }, async t => {
  const stand = await settlementStand(t, [], "2026-12-21T10:00:00Z");
  const db = stand.bb.storage.database() as unknown as ImportDatabase;
  const account = String(db.prepare("SELECT id FROM ledger_owner_accounts").get()!.id);
  const issued = await stand.issue("2026-12-04", [{ description: "Работы", minor: "100000" }], { period: "2026-11" });
  const printed = (await stand.call("invoices.print", { id: issued.id })).sha256;
  // The business's accounts to link: masked, never the full IBAN.
  assert.deepEqual((await stand.call("registry.cardAccounts", { businessId: "biz" })).items,
    [{ id: account, label: "BBVA · EUR · •• 6789", currency: "EUR" }]);
  const business = (await stand.call("registry.list", { kind: "business" })).items[0];
  const linked = { ...business, card: { legalStatus: "Autónomo", accounts: [{ id: account, primary: true }] } };
  await stand.call("registry.update", { record: linked, expected: business });
  const exported = async () => (await pdfLines(Buffer.from((await stand.call("registry.cardExport", { kind: "business", id: "biz", language: "es", format: "pdf" })).contentBase64, "base64"))).join("\n");
  const first = await exported();
  for (const value of ["Titular Synthetic Holder", "Entidad BBVA", "IBAN ES79 2100 0813 6101 2345 6789", "BIC / SWIFT BBVAESMMXXX"]) assert.ok(first.includes(value), `${value}\n${first}`);
  // The IBAN changed in «Банковские счета»: the card follows; the issued invoice keeps its requisites and its file.
  await stand.call("accounts.update", { id: account, bank: "BBVA", holder: "Synthetic Holder", country: "ES", purpose: "business", kind: "current",
    currencies: ["EUR"], requisites: { scheme: "sepa", iban: "ES9121000418450200051332", bic: "BBVAESMMXXX", bankAddress: "Plaza Sintética 2, València" } });
  const second = await exported();
  for (const value of ["IBAN ES91 2100 0418 4502 0005 1332", "Domicilio de la entidad Plaza Sintética 2, València"]) assert.ok(second.includes(value), `${value}\n${second}`);
  assert.equal(second.includes("ES79 2100"), false);
  assert.equal((await stand.call("invoices.print", { id: issued.id })).sha256, printed);
  assert.equal(JSON.parse(String(db.prepare("SELECT json_extract(body, '$.parties.payment') AS p FROM ledger_invoices").get()!.p)).iban, "ES7921000813610123456789");
  // The business record carries no IBAN, BIC or bank of its own.
  const body = String(db.prepare("SELECT body FROM ledger_registry_records WHERE kind='business' AND id='biz'").get()!.body);
  for (const value of ["ES9121000418450200051332", "ES7921000813610123456789", "BBVAESMMXXX", "BBVA\""]) assert.equal(body.includes(value), false, value);
});
