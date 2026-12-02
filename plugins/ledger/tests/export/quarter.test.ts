import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { openExpenseStore } from "../../src/adapters/bb/expenses/store.ts";
import { createImporter, type ImportDatabase } from "../../src/adapters/bb/import.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";
import { migrateTaxArchive } from "../../src/adapters/bb/tax-archive/migration.ts";
import { createTaxArchiveStore } from "../../src/adapters/bb/tax-archive/store.ts";
import { createQuarterExport } from "../../src/adapters/bb/export/service.ts";
import type { BillingExportPort, IssuedInvoice } from "../../src/core/export/model.ts";
import { quarterFixture, request as quarterRequest } from "../server/quarter-fixture.ts";

const owner = { id: "owner", role: "owner" } as const;
const request = {
  id: "quarter-first", projectId: "autoname", taxpayerId: "taxpayer", year: 2026, quarter: 4 as const,
  accounts: ["bank"], questions: ["¿Qué porcentaje de afectación corresponde?"],
  expenseTax: [{ expenseId: "pc", value: { eurMinor: "82799", rate: "0.92", date: "2026-11-17",
    source: "Banco de España", basis: "Valor registrado" } }],
};
const pdf = Buffer.from("%PDF-1.7\nsynthetic invoice\n%%EOF\n");
const hash = "6ec5cea761fd7ef7b4fa298d872b72b1dcda18febebe30a51660d250a81a1873";
const invoice = { archive: "historic", year: 2026, number: 5 };

function fixture(t: TestContext) {
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  const expenses = openExpenseStore(storage);
  const reconciliation = createReconciliation(db);
  createImporter(db, ".");
  db.prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("historic", 2026, 5, "2026-10", "EUR", "10000", pdf, hash, pdf, hash);
  const csv = [
    "id,date,amount,currency,description",
    "early,2026-09-30,11.00,EUR,Previo",
    "confirmed,2026-10-01,59.50,EUR,Factura 5",
    "pending,2026-12-31,-1.23,EUR,Revisar movimiento",
    "proposed,2026-12-31,10.00,EUR,Propuesta sin confirmar",
    "next,2027-01-01,12.00,EUR,Siguiente",
  ].join("\n");
  reconciliation.applyImport("bank", csv, reconciliation.previewImport("bank", csv).token);
  const bankKey = { account: "bank", id: "confirmed" };
  reconciliation.confirm(bankKey, invoice, "50", reconciliation.propose(bankKey, invoice, "50").token);
  reconciliation.propose({ account: "bank", id: "proposed" }, invoice, "0");

  migrateTaxArchive(db);
  const taxArchive = createTaxArchiveStore(db);
  taxArchive.add(owner, { kind: "period", id: "oct", taxpayerId: "taxpayer", year: 2026, code: "10" });
  for (const id of ["form", "receipt"]) {
    taxArchive.add(owner, { kind: "document", id, periodId: "oct", name: id + ".pdf",
      contentType: "application/pdf", issuedOn: "2026-11-02", contentBase64: pdf.toString("base64") });
  }
  taxArchive.add(owner, { kind: "declaration", id: "322-oct", periodId: "oct", documentId: "form",
    model: "322", formVersion: "2026.1", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  taxArchive.add(owner, { kind: "payment", id: "tax-paid", periodId: "oct", documentId: "receipt",
    declarationId: "322-oct", paidOn: "2026-11-03", minor: "12345", reference: "NRC-synthetic" });

  const equipment = { projectId: "autoname", id: "pc", supplier: "Laboratorio", category: "equipment" as const,
    date: "2026-11-17", minor: "89999", currency: "USD", basis: "Equipo de trabajo" };
  expenses.save(equipment);
  expenses.save({ ...equipment, id: "precision-limit", minor: "9007199254740993" });
  expenses.save({ ...equipment, id: "other", supplier: "Gestoría", category: "accountant", currency: "EUR", minor: "5999" });
  expenses.save({ ...equipment, id: "secret", projectId: "different", supplier: "otro proyecto" });
  expenses.save({ ...equipment, id: "general-expense", projectId: "_general", supplier: "Gasto general",
    currency: "EUR", minor: "8470", vat: { baseMinor: "7000", rate: "21", vatMinor: "1470" } });
  expenses.saveOriginal({ projectId: "_general", expenseId: "general-expense", id: hash, sha256: hash, size: 33,
    kind: "invoice", name: "general.pdf", format: "application/pdf", provenance: { kind: "manual", verification: "manual" } }, pdf);
  expenses.saveOriginal({ projectId: "autoname", expenseId: "pc", id: hash, sha256: hash, size: 33,
    name: "CON.pdf", kind: "invoice", format: "application/pdf", provenance: { kind: "manual", verification: "manual" } }, pdf);

  const incoming: IssuedInvoice = {
    id: "billing-v1", projectId: "autoname", number: "2026/5", client: "=SUM(1,2) & cliente", documentOn: "2026-10-31",
    operationOn: "2026-10-01", currency: "EUR", minor: "10000", taxableBaseMinor: "10000", vatMinor: "0",
    tax: { eurMinor: "10000", rate: "1", date: "2026-10-01", source: "EUR", basis: "Devengo" },
    contractRate: { rate: "105.25", date: "2026-10-30", source: "Contrato", basis: "RUB/EUR" },
    originals: [{ id: "original-v1", name: "../../C:\\CON.pdf", mediaType: "application/pdf", sha256: hash, bytes: pdf }],
  };
  const invoices = [incoming, { ...incoming, id: "out-of-quarter", documentOn: "2027-01-01", operationOn: "2027-01-01" }];
  const expected: { id: string; month: string }[] = [];
  const billing: BillingExportPort = {
    readExpected: () => expected,
    readIssued(query) {
      assert.deepEqual(query, { projectId: "autoname", from: "2026-10-01", until: "2027-01-01" });
      return invoices;
    },
  };
  const open = () => createQuarterExport(db, { billing, expenses, taxArchive, reconciliation }, scope => scope.taxpayerId === "taxpayer");
  return { db, open, invoices, expenses, expected };
}

function zipReader(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "ledger-quarter-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return (name: string, bytes: Uint8Array) => {
    const file = join(directory, name);
    writeFileSync(file, bytes);
    execFileSync("unzip", ["-tq", file]);
    return {
      names: () => execFileSync("unzip", ["-Z1", file], { encoding: "utf8" }).trim().split("\n"),
      read: (entry: string) => execFileSync("unzip", ["-p", file, entry]),
    };
  };
}

test("квартальные XLSX и ZIP сохраняют причину поступления в контуре выбранного счёта", async t => {
  const { rpc, token, close, attach } = await quarterFixture(t);
  const call = (method: string, input: object) => rpc(method, { token, ...input });
  close("2026-11", 1);
  await attach("2026-11", 1, "2026-12-01");
  await call("registry.add", { kind: "project", id: quarterRequest.projectId, clientId: "customer",
    name: "Synthetic project", jiraInstance: "stub", jiraProjectKey: "TEST" });
  await call("registry.add", { kind: "client", id: "worker", businessId: "test-tax", name: "Synthetic employee" });
  await call("registry.add", { kind: "contract", id: "job", clientId: "worker", reference: "Synthetic employment" });

  const business = { clientId: "customer", contractId: "itq", account: "business-bank" };
  const salary = { clientId: "worker", contractId: "job", account: "salary-bank" };
  async function classify({ account, ...selection }: typeof business, contour: string, amount: string, reason: string) {
    await call("registry.setSettlement", { ...selection, accountId: account, currency: "EUR", contour });
    const statement = { ...selection, account, csv: [
      "id,date,amount,currency,description",
      `interest,2026-12-02,${amount},EUR,Synthetic interest`,
      "next-quarter,2027-01-01,3.21,EUR,Next quarter",
    ].join("\n") };
    const preview = await call("bank.previewImport", statement) as { token: string };
    await call("bank.applyImport", { ...statement, confirmation: preview.token });
    for (const id of ["interest", "next-quarter"]) {
      const saved = await call("bank.accountNonInvoice", { ...selection, operation: { account, id }, reason }) as { reason: string };
      assert.equal(saved.reason, reason);
    }
    assert.deepEqual(await call("bank.unmatched", { ...selection, account }), []);
  }
  await classify(business, "autonomo", "1.23", "Банковские проценты");
  await classify(salary, "employment", "4.56", "Другой контур");
  await assert.rejects(call("export.issueQuarter", { ...quarterRequest, accounts: [salary.account] }), { code: "invalid" });
  await call("export.issueQuarter", { ...quarterRequest, accounts: [business.account] });

  async function download(format: "xlsx" | "zip") {
    const file = await call("export.readQuarter", { id: quarterRequest.id, format }) as { contentBase64: string } | null;
    assert.ok(file);
    return Buffer.from(file.contentBase64, "base64");
  }
  const unpack = zipReader(t);
  const xlsx = await download("xlsx");
  const docs = unpack("classified.zip", await download("zip"));
  const embedded = docs.read("gestoria.xlsx");
  assert.deepEqual(embedded, xlsx);
  for (const [name, bytes] of [["direct.xlsx", xlsx], ["embedded.xlsx", embedded]] as const) {
    const workbook = unpack(name, bytes);
    const sheets = workbook.read("xl/workbook.xml").toString();
    const classified = /<sheet name="Ingresos sin factura" sheetId="(\d+)"/.exec(sheets);
    assert.ok(classified, "В книге должен быть отдельный лист поступлений без счёта");
    const sheet = (n: string) => workbook.read(`xl/worksheets/sheet${n}.xml`).toString();
    assert.match(sheet(classified[1]), /<row r="2">.*>business-bank<.*>interest<.*>2026-12-02<.*>EUR<.*<v>123<\/v>.*>Synthetic interest<.*>Банковские проценты<.*<\/row>/);
    for (const file of workbook.names().filter(path => /^xl\/worksheets\/sheet\d+\.xml$/.test(path))) {
      const xml = workbook.read(file).toString();
      assert.doesNotMatch(xml, /salary-bank|Другой контур|<v>456<\/v>|next-quarter|<v>321<\/v>/);
      if (file !== `xl/worksheets/sheet${classified[1]}.xml`) assert.doesNotMatch(xml, />interest<|Банковские проценты/);
    }
  }
});

test("лист сверки в XLSX и ZIP сохраняет номера выпущенных и импортированных счетов", async t => {
  const { bb, rpc, token, close, pdf: original } = await quarterFixture(t);
  const call = (method: string, input: object) => rpc(method, { token, ...input });
  const selection = { clientId: "customer", contractId: "itq" };
  await call("registry.add", { kind: "project", id: quarterRequest.projectId, clientId: selection.clientId,
    name: "Synthetic project", jiraInstance: "stub", jiraProjectKey: "TEST" });
  await call("registry.setSettlement", { ...selection, accountId: "business-bank", currency: "EUR", contour: "autonomo" });
  for (const [month, number, issuedOn] of [
    ["2026-10", "BB-0007", "2026-11-01"],
    ["2026-11", "0008", "2026-12-01"],
  ]) {
    close(month, 1);
    await call("billing.attach", { contractId: selection.contractId, month, version: 1, kind: "issued", number,
      channel: "accounting", reference: "synthetic", name: "original.pdf", issuedOn, contentBase64: original.toString("base64") });
  }
  bb.storage.database().prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run("test-archive", 2026, 5, "2026-10", "EUR", "1150", pdf, hash, pdf, hash);
  const statement = { ...selection, account: "business-bank", csv: [
    "id,date,amount,currency,description",
    "native-prefix,2026-12-01,29.01,EUR,Native prefix",
    "native-zeroes,2026-12-02,29.01,EUR,Native leading zeros",
    "imported,2026-12-03,11.50,EUR,Imported invoice",
  ].join("\n") };
  const imported = await call("bank.previewImport", statement) as { token: string };
  await call("bank.applyImport", { ...statement, confirmation: imported.token });
  const payments = [["native-prefix", "BB-0007"], ["native-zeroes", "0008"], ["imported", 5]] as const;
  for (const [id, number] of payments) {
    const input = { ...selection, operation: { account: statement.account, id },
      invoice: { archive: "test-archive", year: 2026, number }, feeMinor: "0" };
    const proposal = await call("bank.propose", input) as { token: string };
    await call("bank.confirm", { ...input, confirmation: proposal.token, reason: null });
  }
  await call("export.issueQuarter", { ...quarterRequest, accounts: [statement.account] });

  async function download(format: "xlsx" | "zip") {
    const result = await call("export.readQuarter", { id: quarterRequest.id, format }) as { contentBase64: string } | null;
    assert.ok(result);
    return Buffer.from(result.contentBase64, "base64");
  }
  const unpack = zipReader(t);
  const direct = await download("xlsx");
  const embedded = unpack("payments.zip", await download("zip")).read("gestoria.xlsx");
  assert.deepEqual(embedded, direct);
  for (const [name, bytes] of [["reconciliation.xlsx", direct], ["reconciliation-embedded.xlsx", embedded]] as const) {
    const workbook = unpack(name, bytes);
    const reconciliation = /<sheet name="Conciliación" sheetId="(\d+)"/.exec(workbook.read("xl/workbook.xml").toString());
    assert.ok(reconciliation);
    const sheet = workbook.read(`xl/worksheets/sheet${reconciliation[1]}.xml`).toString();
    assert.match(sheet, /<row r="2">.*>native-prefix<.*<c r="E2"><v>2901<\/v><\/c>.*<c r="J2" t="inlineStr"><is><t xml:space="preserve">BB-0007<\/t>/);
    assert.match(sheet, /<row r="3">.*>native-zeroes<.*<c r="E3"><v>2901<\/v><\/c>.*<c r="J3" t="inlineStr"><is><t xml:space="preserve">0008<\/t>/);
    assert.match(sheet, /<row r="4">.*>imported<.*<c r="E4"><v>1150<\/v><\/c>.*<c r="J4"><v>5<\/v><\/c>/);
  }
});

test("пакет квартала фиксирует источники, точные суммы и оригиналы", t => {
  const { open } = fixture(t);
  const exporter = open();
  const version = exporter.issue(owner, request);
  const { xlsx, zip } = exporter.read(owner, version.id)!;
  const unpack = zipReader(t);
  const docs = unpack("quarter.zip", zip);
  const workbook = unpack("quarter.xlsx", xlsx);
  assert.deepEqual(docs.read("gestoria.xlsx"), xlsx);
  const { documents } = JSON.parse(docs.read("manifest.json").toString());
  assert.equal(documents.length, 3);
  assert.deepEqual(new Set(documents.map((file: { kind: string }) => file.kind)), new Set(["income", "expense", "tax"]));
  for (const file of documents) {
    assert.match(file.path, /^originales\/(income|expense|tax)-[0-9a-f]{64}\.pdf$/);
    assert.deepEqual(docs.read(file.path), pdf);
    assert.equal(file.sha256, hash);
  }
  assert.equal(documents.find((file: { kind: string }) => file.kind === "income").name, "../../C:\\CON.pdf");
  assert.equal(docs.names().length, 5);
  const sheet = (n: number) => workbook.read(`xl/worksheets/sheet${n}.xml`).toString();
  assert.match(workbook.read("xl/workbook.xml").toString(), /Ingresos.*Gastos.*Bienes de inversión.*Pagos AEAT.*Conciliación.*Sin conciliar.*Preguntas/);
  assert.match(sheet(1), /t="inlineStr"[^>]*><is><t[^>]*>=SUM\(1,2\) &amp; cliente/);
  assert.doesNotMatch(sheet(1), /<f[ >]|out-of-quarter/);
  assert.match(sheet(1), /Devengo.*105\.25.*Contrato/);
  assert.match(workbook.read("xl/worksheets/_rels/sheet1.xml.rels").toString(), /Target="originales\/income-/);
  assert.match(sheet(2), /Gestoría/);
  assert.doesNotMatch(sheet(2), /otro proyecto|Laboratorio|Gasto general/);
  assert.doesNotMatch(sheet(3), /Gasto general/);
  assert.match(sheet(3), /89999.*82799.*0\.92.*Banco de España.*9007199254740993/);
  assert.match(sheet(4), /322.*12345.*NRC-synthetic/);
  assert.match(sheet(5), /confirmed.*5950.*50/);
  assert.doesNotMatch(sheet(5), /pending|proposed|early/);
  assert.match(sheet(6), /pending.*-123.*proposed.*1000/);
  assert.doesNotMatch(sheet(6), /confirmed|early|next/);
  assert.match(sheet(7), /porcentaje de afectación.*Falta el justificante.*Confirmar la valoración fiscal.*puesta en servicio/);
  assert.match(sheet(8), /CON\.pdf.*6ec5cea7/);
});

test("выданную версию можно открыть после исправлений, повтор запроса идемпотентен", t => {
  const { open, invoices, db } = fixture(t);
  const first = open().issue(owner, request);
  const issued = open().read(owner, first.id);
  invoices[0] = { ...invoices[0], client: "Cliente corregido" };
  const later = open();
  assert.deepEqual(later.issue(owner, request), first);
  assert.deepEqual(later.read(owner, first.id), issued);
  assert.throws(() => later.issue(owner, { ...request, questions: [] }), /идентификатор/i);
  const second = later.issue(owner, { ...request, id: "quarter-second" });
  assert.equal(second.version, 2);
  assert.notEqual(second.xlsx.sha256, first.xlsx.sha256);
  assert.deepEqual(later.list(owner, request).map(record => record.version), [1, 2]);
  assert.throws(() => later.read(null, first.id), /прав/i);
  db.prepare("UPDATE ledger_gestoria_exports SET zip=? WHERE id=?").run(Buffer.from("bad"), first.id);
  assert.throws(() => open().read(owner, first.id), /целостност/i);
});

test("повреждённый оригинал откатывает выпуск без пропуска номера версии", t => {
  const { open, invoices } = fixture(t);
  const original = invoices[0];
  invoices[0] = { ...original, originals: [{ ...original.originals[0], bytes: Buffer.from("bad") }] };
  assert.throws(() => open().issue(owner, request), /целостност/i);
  assert.deepEqual(open().list(owner, request), []);
  invoices[0] = original;
  assert.equal(open().issue(owner, request).version, 1);
});

test("оригинал за границей квартала не влияет на выпуск, оригинал внутри квартала проверяется", t => {
  const { db, open, expenses } = fixture(t);
  const oldId = "a".repeat(64);
  expenses.save({ projectId: "autoname", id: "september", supplier: "Учебный поставщик", category: "other",
    date: "2026-09-30", minor: "1000", currency: "EUR", basis: "Материалы" });
  expenses.saveOriginal({ projectId: "autoname", expenseId: "september", id: oldId,
    name: "september.pdf", kind: "receipt", format: "application/pdf",
    size: pdf.length, sha256: hash, provenance: { kind: "manual", verification: "manual" } }, pdf);
  const writeBytes = db.prepare("UPDATE ledger_expense_originals SET bytes=? WHERE project_id=? AND id=?");
  const exporter = open();
  assert.equal(exporter.issue(owner, request).version, 1);

  writeBytes.run(Buffer.alloc(pdf.length), "autoname", oldId);
  const version = exporter.issue(owner, { ...request, id: "quarter-second" });
  assert.equal(version.version, 2);
  assert.equal(version.xlsx.sha256, exporter.read(owner, request.id)?.metadata.xlsx.sha256);
  assert.throws(() => [...expenses.readOriginals("autoname")], /целостност/i);

  writeBytes.run(Buffer.alloc(pdf.length), "autoname", hash);
  assert.throws(() => exporter.issue(owner, { ...request, id: "quarter-third" }), /целостност/i);
  assert.deepEqual(exporter.list(owner, request).map(record => record.version), [1, 2]);
});

test("оригинал выбранного расхода с чужим projectId в метаданных блокирует выпуск", t => {
  const { db, open } = fixture(t);
  db.prepare(`
    UPDATE ledger_expense_originals SET details=json_set(details, '$.projectId', ?)
    WHERE project_id=? AND id=?
  `).run("different", "autoname", hash);
  const exporter = open();
  assert.throws(() => exporter.issue(owner, request), /целостност/i);
  assert.deepEqual(exporter.list(owner, request), []);
});

test("ожидаемый счёт блокирует только новый выпуск и не меняет выданный файл", t => {
  const { open, expected } = fixture(t);
  const exporter = open();
  const first = exporter.issue(owner, request);
  const saved = exporter.read(owner, first.id);
  expected.push({ id: "billing-next", month: "2026-11" });
  assert.deepEqual(exporter.readiness(owner, request), {
    ready: false,
    invoices: [
      { status: "issued", id: "billing-v1", number: "2026/5", issuedOn: "2026-10-31" },
      { status: "expected", id: "billing-next", month: "2026-11" },
    ],
  });
  assert.throws(() => exporter.issue(owner, { ...request, id: "quarter-next" }), /счёт/i);
  assert.deepEqual(exporter.issue(owner, request), first);
  assert.deepEqual(exporter.read(owner, first.id), saved);
  assert.deepEqual(exporter.list(owner, request), [first]);
});
