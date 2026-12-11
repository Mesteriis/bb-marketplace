import { openDocumentStore } from "../../src/adapters/bb/documents/store.ts";
import { issuedBilling } from "../../src/adapters/bb/composition/financials.ts";
import { ledgerConfig } from "../../src/adapters/bb/composition/config.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createImporter, type ImportDatabase } from "../../src/adapters/bb/import.ts";
import { migrateRegistry } from "../../src/adapters/bb/registry/migration.ts";
import { createRegistryStore } from "../../src/adapters/bb/registry/store.ts";
import { openExpenseStore } from "../../src/adapters/bb/expenses/store.ts";
import { legacyCompensationsTable } from "../../src/adapters/bb/expenses/marks.ts";
import { openBillingStore } from "../../src/adapters/bb/billing/store.ts";
import { calculateItq } from "../../src/core/billing/calculation.ts";
import { calculation as calculationSchema } from "../../src/core/billing/contracts.ts";

import { createTimeStore } from "../../src/adapters/bb/time/store.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";
import { createTaxArchiveStore } from "../../src/adapters/bb/tax-archive/store.ts";
import { migrateTaxArchive } from "../../src/adapters/bb/tax-archive/migration.ts";
import { createQuarterExport } from "../../src/adapters/bb/export/service.ts";
import { createTaxPaymentComparison } from "../../src/adapters/bb/tax-planning/payments.ts";
import { createTaxPlanningStore } from "../../src/adapters/bb/tax-planning/store.ts";
import { createLedgerBackup } from "../../src/adapters/bb/backup/index.ts";
import { createBackupVault } from "../../src/adapters/bb/backup-vault/index.ts";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { pluginEnvFor } from "../support/plugin-env.ts";

const owner = { id: "owner", role: "owner" } as const;
const incoming = Buffer.from("%PDF-1.7\nSynthetic incoming original\n%%EOF");
const outgoing = Buffer.from("%PDF-1.7\nSynthetic outgoing original\n%%EOF");
const month = { contractId: "contract", month: "2026-10" };
const documentKey = { ...month, version: 1, revision: 1 };

function profile(t: TestContext) {
  // Its own fake host, not the fixture: it isolates the live plugin's variables itself (LEDGER_AUTONAME_CONFIG is read below).
  pluginEnvFor(t);
  const { bb, harness } = createFakePluginHost({ pluginId: "makosh-ledger" });
  t.after(() => harness.lifecycle.dispose());
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  createImporter(db, ".");
  migrateRegistry(db);
  const registry = createRegistryStore(db);
  createTimeStore(db);
  const billing = openBillingStore(db);
  const expenses = openExpenseStore(storage);
  openDocumentStore(db);
  // The receipt confirmations of earlier versions are kept for backups.
  db.exec(legacyCompensationsTable);
  const reconciliation = createReconciliation(db);
  migrateTaxArchive(db);
  const taxArchive = createTaxArchiveStore(db);
  const exports = createQuarterExport(db, { billing: issuedBilling(billing, registry, owner, {
    ...ledgerConfig(), contractId: month.contractId, billingProjectId: "test",
  }), expenses, reconciliation, taxArchive }, scope => scope.taxpayerId === "synthetic");
  const planning = createTaxPlanningStore(db, { read: () => ({
    source: "Synthetic books",
    gaps: [],
    data: {
      entries: [{ side: "output", recognizedOn: "2026-07-14", vatMinor: "21000" }],
      previousTurnoverMinor: "8500000", reference: { kind: "previous-filings", balanceMinor: "40000" },
    },
  }) }, () => "2026-10-12");
  const payments = createTaxPaymentComparison(db, taxArchive, reconciliation);
  return { db, billing, expenses, registry, exports, taxArchive, planning, payments };
}

function seed(source: ReturnType<typeof profile>) {
  source.registry.add(owner, { kind: "business", id: "business", name: "Synthetic company" });
  source.registry.add(owner, { kind: "client", id: "client", businessId: "business", name: "Synthetic client" });
  source.registry.add(owner, { kind: "contract", id: "contract", clientId: "client", reference: "T-1" });
  source.registry.add(owner, { kind: "contractVersion", id: "v1", contractId: "contract", version: 1,
    startsOn: "2026-10-01", source: "Synthetic contract" });
  source.registry.add(owner, { kind: "signedFile", id: "signed", versionId: "v1", name: "contract.pdf",
    contentType: "application/pdf", signedOn: "2026-10-01", contentBase64: incoming.toString("base64") });
  const expense = source.expenses.save({ id: "expense", projectId: "test", category: "equipment", supplier: "Synthetic supplier",
    date: "2026-10-10", minor: "1000", currency: "EUR", basis: "Synthetic equipment" });
  const original = source.expenses.saveOriginal({ id: sha256(incoming), projectId: "test", expenseId: "expense", kind: "invoice",
    name: "incoming.pdf", format: "application/pdf", size: incoming.length, sha256: sha256(incoming),
    provenance: { kind: "manual", verification: "manual" } }, incoming);
  assert.ok(original);
  const calculation = calculationSchema.parse(calculateItq({
    month: month.month, contract: { contractId: "contract", versionId: "v1", source: "Synthetic contract",
      eurSurcharge: "0", surchargeSource: "Synthetic contract", issuanceChannel: "accounting" },
    calendar: { from: "2026-10-01", through: "2026-10-31", entries: [], readyToClose: true, totalSeconds: 0 },
    compensations: [{ projectId: "test", expenseId: "expense", eurMinor: "1000", basis: "Synthetic expense",
      expense, originals: [original] }], fx: { status: "official", date: "2026-10-30", source: "Synthetic rate",
      calendarSource: "Synthetic calendar", baseCurrency: "RUB",
      rates: { RUB: { nominal: 1, value: "1" }, EUR: { nominal: 1, value: "100" }, USD: { nominal: 1, value: "90" } } },
  }, () => null));
  source.billing.close({ ...month, calculation, digest: sha256(JSON.stringify(calculation)),
    closedAt: "2026-11-01T10:00:00Z", closedBy: owner.id, confirmationId: null }, 0);
  source.billing.attach({ ...month, version: 1, number: "T-001", issuedOn: "2026-11-01", reference: "T-001",
    channel: "accounting", kind: "issued", name: "outgoing.pdf" }, outgoing, owner.id, "2026-11-01T10:00:00Z");
}

function vault(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "ledger-backup-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const bare = (name: string) => {
    const path = join(directory, name + ".git");
    execFileSync("git", ["init", "-q", "--bare", path]);
    return path;
  };
  return { bare, key: randomBytes(32) };
}

async function seedPeriod(source: ReturnType<typeof profile>) {
  source.taxArchive.add(owner, { kind: "period", id: "october", taxpayerId: "synthetic", year: 2026, code: "10" });
  source.taxArchive.add(owner, { kind: "document", id: "filing", periodId: "october", issuedOn: "2026-10-30",
    name: "filing.pdf", contentType: "application/pdf", contentBase64: incoming.toString("base64") });
  source.taxArchive.add(owner, { kind: "declaration", id: "vat", periodId: "october", documentId: "filing",
    model: "322", formVersion: "2026.1", filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  source.taxArchive.add(owner, { kind: "payment", id: "vat-payment", periodId: "october", documentId: "filing",
    declarationId: "vat", paidOn: "2026-10-30", minor: "1000", reference: "Synthetic receipt" });
  source.exports.issue(owner, { id: "quarter", projectId: "test", taxpayerId: "synthetic", year: 2026, quarter: 4,
    accounts: [], questions: [], expenseTax: [] });
  source.exports.archive(owner, "quarter");

  source.planning.saveProfile(owner, { id: "general", taxpayerId: "synthetic", startsOn: "2026-01-01", endsBefore: null,
    regime: { territory: "common", rule: "vat-general", cadence: "quarterly" },
    verification: { checkedOn: "2026-01-05", gestor: "Synthetic gestoría", reference: "Synthetic 036" } });
  source.planning.saveScenario(owner, { id: "equipment", taxpayerId: "synthetic", reason: "Synthetic scenario",
    vatEntries: [{ side: "deductible", recognizedOn: "2026-09-30", vatMinor: "2100" }] });
  await source.planning.saveForecast(owner, { id: "q3", taxpayerId: "synthetic", on: "2026-09-30", profileId: "general" });
  source.planning.acknowledge(owner, "synthetic", source.planning.notifications(owner, "synthetic")[0].id);
  await source.planning.saveForecast(owner, { id: "corrected", taxpayerId: "synthetic", on: "2026-09-30",
    profileId: "general", scenarioId: "equipment", correction: { amountMinor: "14000", reason: "Synthetic adjustment" } });
}

test("согласованный снимок восстанавливает оба оригинала после переноса зашифрованной ссылки", async t => {
  const source = profile(t);
  const target = profile(t);
  seed(source);
  await seedPeriod(source);
  source.db.exec("CREATE TABLE unrelated_settings (secret TEXT); INSERT INTO unrelated_settings VALUES ('synthetic-private')");
  const { bare, key } = vault(t);
  const gitDir = bare("local");
  const remote = bare("remote");
  let confirmed = false;
  const backup = createLedgerBackup({ db: source.db, gitDir, readKey: () => key, async privateDestination() {
    if (!confirmed) return null;
    return { async send(snapshotId, commit) {
      execFileSync("git", ["--git-dir", gitDir, "-c", "protocol.file.allow=always", "push", "--quiet", remote,
        `${commit}:refs/ledger-backups/${snapshotId}`]);
    } };
  } });
  const result = await backup.save(owner);
  assert.equal(result.state, "saved");
  await assert.rejects(backup.sync(owner, result.snapshotId), /не подтверждено/u);
  confirmed = true;
  await backup.sync(owner, result.snapshotId);
  const restore = createLedgerBackup({ db: target.db, gitDir: remote, readKey: () => key });
  const preview = await restore.preview(owner, result.snapshotId);
  assert.equal(preview.counts.ledger_expense_originals, 1);
  assert.equal(preview.counts.ledger_billing_documents, 1);
  assert.equal(preview.counts.ledger_registry_files, 1);
  assert.equal(preview.counts.ledger_tax_archive, 6);
  assert.equal(preview.counts.ledger_gestoria_exports, 1);
  assert.equal(preview.counts.ledger_tax_planning_ack, 1);
  assert.equal(preview.counts.unrelated_settings, undefined);
  assert.equal(target.billing.readFile(documentKey), null);
  await restore.restore(owner, result.snapshotId);
  assert.deepEqual([...target.expenses.readOriginals("test")].map(original => original.bytes), [incoming]);
  assert.deepEqual(target.billing.readFile(documentKey)?.bytes, outgoing);
  assert.equal(target.registry.file(owner, "signed").contentBase64, incoming.toString("base64"));
  assert.equal(target.taxArchive.file(owner, "filing").contentBase64, incoming.toString("base64"));
  assert.equal(target.taxArchive.get(owner, "vat-payment")?.kind, "payment");
  assert.equal(target.exports.read(owner, "quarter")?.metadata.version, 1);
  assert.deepEqual(target.exports.archived(owner), source.exports.archived(owner));
  assert.deepEqual(target.exports.read(owner, "quarter")?.zip, source.exports.read(owner, "quarter")?.zip);
  assert.deepEqual(target.planning.notifications(owner, "synthetic").map(notice => notice.dueOn), ["2026-10-20"]);
  assert.equal(target.planning.getForecast(owner, "corrected")?.reserveMinor, "14000");
  await assert.rejects(restore.restore(owner, result.snapshotId), /пустой профиль/u);
});

test("повреждённый оригинал останавливает снимок и восстановление остаётся атомарным", async t => {
  const source = profile(t);
  seed(source);
  const { bare, key } = vault(t);
  const gitDir = bare("local");
  const backup = createLedgerBackup({ db: source.db, gitDir, readKey: () => key });
  const result = await backup.save(owner);
  assert.equal(result.state, "saved");
  if (result.state !== "saved") return;
  const store = createBackupVault({ gitDir });
  const bytes = await store.restore(result.snapshotId, key);
  const malformed = JSON.parse(Buffer.from(bytes).toString("utf8"));
  malformed.tables.ledger_expense_originals[0].at(-1).base64 = "AAAA";
  const badId = "beae086f-362e-48f3-9093-758259d489e6";
  await store.write(badId, Buffer.from(JSON.stringify(malformed)), key);
  const target = profile(t);
  const restore = createLedgerBackup({ db: target.db, gitDir, readKey: () => key });
  await assert.rejects(restore.preview(owner, badId), /целостност/u);
  await assert.rejects(restore.restore(owner, badId), /целостност/u);
  assert.equal(target.billing.readFile(documentKey), null);
  assert.deepEqual(target.expenses.list("test"), []);
  source.db.exec("UPDATE ledger_billing_documents SET pdf=X'00'");
  assert.equal((await backup.save(owner)).state, "failed");
});

test("периодическая копия повторяет публикацию с тем же UUID и исходными данными", async t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const source = profile(t);
  seed(source);
  const { bare, key } = vault(t);
  const gitDir = bare("local");
  let unlocked = false;
  const backup = createLedgerBackup({ db: source.db, gitDir, readKey: () => unlocked ? key : null });
  t.after(() => backup.close());
  await assert.rejects(backup.save(null), /права владельца/u);
  assert.throws(() => backup.schedule(owner, 59_999), /Интервал/u);
  backup.schedule(owner, 60_000);
  t.mock.timers.tick(60_000);
  await delay(0);

  const failed = backup.status(owner);
  assert.equal(failed.state, "failed");
  if (failed.state !== "failed") return;
  assert.equal(failed.code, "key");
  assert.equal(failed.retry, true);
  source.db.exec("UPDATE ledger_billing_documents SET pdf=X'00'");
  unlocked = true;
  t.mock.timers.tick(60_000);
  for (let i = 0; i < 80 && backup.status(owner).state === "running"; i++) await delay(25);
  const saved = backup.status(owner);
  assert.equal(saved.state, "saved");
  if (saved.state !== "saved") return;
  assert.equal(saved.snapshotId, failed.snapshotId);
  const target = profile(t);
  const restore = createLedgerBackup({ db: target.db, gitDir, readKey: () => key });
  await restore.restore(owner, saved.snapshotId);
  assert.deepEqual(target.billing.readFile(documentKey)?.bytes, outgoing);
  backup.schedule(owner, null);
  t.mock.timers.tick(120_000);
  assert.deepEqual(backup.status(owner), saved);
});

test("лимит, другой ключ и несовместимая схема блокируют применение снимка", async t => {
  const source = profile(t);
  seed(source);
  const { bare, key } = vault(t);
  const gitDir = bare("local");
  const limited = createLedgerBackup({ db: source.db, gitDir, readKey: () => key, maxPackageBytes: 512 });
  const failure = await limited.save(owner);
  assert.equal(failure.state, "failed");
  if (failure.state !== "failed") return;
  assert.equal(failure.code, "size");
  assert.equal(failure.retry, false);
  assert.equal(execFileSync("git", ["--git-dir", gitDir, "for-each-ref"]).length, 0);
  const backup = createLedgerBackup({ db: source.db, gitDir, readKey: () => key });
  const saved = await backup.save(owner);
  assert.equal(saved.state, "saved");
  const target = profile(t);
  const invalidKey = createLedgerBackup({ db: target.db, gitDir, readKey: () => randomBytes(32) });
  await assert.rejects(invalidKey.restore(owner, saved.snapshotId), { code: "authentication" });
  target.db.exec("ALTER TABLE ledger_billing_documents ADD COLUMN unavailable TEXT");
  const restore = createLedgerBackup({ db: target.db, gitDir, readKey: () => key });
  await assert.rejects(restore.restore(owner, saved.snapshotId), /несовместима/u);
  assert.deepEqual(target.expenses.list("test"), []);
});

async function seedAnnualPayment(source: ReturnType<typeof profile>) {
  source.planning.saveProfile(owner, { id: "annual-iva", taxpayerId: "synthetic", startsOn: "2027-01-01",
    endsBefore: null, regime: { territory: "common", rule: "vat-annual" },
    verification: { checkedOn: "2027-01-05", gestor: "Synthetic gestoría", reference: "Synthetic 036" } });
  const forecast = await source.planning.saveForecast(owner, { id: "april", taxpayerId: "synthetic",
    on: "2027-04-03", profileId: "annual-iva", component: "advance" });
  source.taxArchive.add(owner, { kind: "period", id: "annual", taxpayerId: "synthetic", year: 2027, code: "0A" });
  source.taxArchive.add(owner, { kind: "document", id: "annual-receipt", periodId: "annual", name: "test.pdf",
    contentType: "application/pdf", issuedOn: "2027-04-20", contentBase64: incoming.toString("base64") });
  for (const [id, model] of [["annual-form", "999"], ["income-form", "100"]]) {
    source.taxArchive.add(owner, { kind: "declaration", id, periodId: "annual", model, formVersion: "Synthetic form",
      documentId: "annual-receipt", filingYear: 2027, filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
    source.taxArchive.add(owner, { kind: "payment", id: id + "-payment", periodId: "annual", declarationId: id,
      documentId: "annual-receipt", paidOn: "2027-04-20", minor: "9000", reference: "Synthetic receipt" });
  }
  source.payments.linkAnnualPayment(owner, forecast, { id: forecast.id, paymentId: "annual-form-payment",
    reason: "Synthetic April advance" });
}

test("годовой платёж IVA после восстановления остаётся связан с подтверждённым апрельским авансом", async t => {
  // The clock in the campaign of the 100 for 2027 the seed loads (these tests ran on the real clock; tails of K3, move 1:
  // a declaration for a period not ended is refused).
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2028-05-04T10:00:00Z") });
  const source = profile(t);
  await seedAnnualPayment(source);
  const target = profile(t);
  const { bare, key } = vault(t);
  const gitDir = bare("local");
  const backup = createLedgerBackup({ db: source.db, gitDir, readKey: () => key });
  const saved = await backup.save(owner);
  assert.equal(saved.state, "saved");
  const restore = createLedgerBackup({ db: target.db, gitDir, readKey: () => key });
  const preview = await restore.preview(owner, saved.snapshotId);
  assert.equal(preview.counts.ledger_tax_planning_annual_payments, 1);
  assert.equal(target.planning.getForecast(owner, "april"), null);
  await restore.restore(owner, saved.snapshotId);
  const forecast = target.planning.getForecast(owner, "april");
  assert.ok(forecast);
  const comparison = target.payments.compare(owner, forecast);
  assert.equal(comparison.paidMinor, "9000");
  assert.equal(comparison.differenceMinor, "-1000");
  assert.equal(comparison.payments[0].linkReason, "Synthetic April advance");
});

test("снимок отклоняет отсутствующее обязательство, чужой профиль, месячный платёж и платёж IRPF", async t => {
  // The clock in the campaign of the 100 for 2027 the seed loads (these tests ran on the real clock; tails of K3, move 1:
  // a declaration for a period not ended is refused).
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2028-05-04T10:00:00Z") });
  const source = profile(t);
  seed(source);
  await seedPeriod(source);
  source.planning.closeProfile(owner, { id: "general", taxpayerId: "synthetic", endsBefore: "2027-01-01", reason: "Synthetic regime change" });
  await seedAnnualPayment(source);
  const { bare, key } = vault(t);
  const gitDir = bare("local");
  const backup = createLedgerBackup({ db: source.db, gitDir, readKey: () => key });
  const saved = await backup.save(owner);
  assert.equal(saved.state, "saved");
  const store = createBackupVault({ gitDir });
  const raw = Buffer.from(await store.restore(saved.snapshotId, key)).toString("utf8");
  const target = profile(t);
  const restore = createLedgerBackup({ db: target.db, gitDir, readKey: () => key });
  const invalidCases = [
    { payment: "annual-form-payment", obligation: "missing-obligation" },
    { payment: "vat-payment" },
    { payment: "income-form-payment" },
    { payment: "annual-form-payment", taxpayer: "another-taxpayer" },
  ];
  for (const invalid of invalidCases) {
    const snapshot = JSON.parse(raw);
    const link = snapshot.tables.ledger_tax_planning_annual_payments[0];
    link[0] = invalid.payment;
    if (invalid.obligation) link[1] = invalid.obligation;
    if (invalid.taxpayer) {
      const row = snapshot.tables.ledger_tax_archive.find((row: unknown[]) => row[1] === "annual");
      row[4] = JSON.stringify({ ...JSON.parse(row[4]), taxpayerId: invalid.taxpayer });
    }
    const snapshotId = randomUUID();
    await store.write(snapshotId, Buffer.from(JSON.stringify(snapshot)), key);
    await assert.rejects(restore.preview(owner, snapshotId), /целостност/u);
    await assert.rejects(restore.restore(owner, snapshotId), /целостност/u);
    assert.deepEqual(target.db.prepare("SELECT payment_id FROM ledger_tax_planning_annual_payments").all(), []);
    assert.equal(target.planning.getForecast(owner, "april"), null);
    assert.equal(target.taxArchive.get(owner, "annual"), null);
  }
  source.db.exec("UPDATE ledger_tax_planning_annual_payments SET obligation='missing-obligation'");
  const rejected = await backup.save(owner);
  assert.equal(rejected.state, "failed");
  assert.equal(rejected.code, "snapshot");
});

test("расход без оригинала проверяется по схеме и ключу при сохранении, предпросмотре и восстановлении", async t => {
  const source = profile(t);
  seed(source);
  const standalone = source.expenses.save({ id: "standalone", projectId: "test", category: "other",
    supplier: "Synthetic supplier", date: "2026-10-12", minor: "350", currency: "EUR", basis: "Synthetic charge" });
  const { bare, key } = vault(t);
  const gitDir = bare("local");
  const backup = createLedgerBackup({ db: source.db, gitDir, readKey: () => key });
  const saved = await backup.save(owner);
  assert.equal(saved.state, "saved");
  const store = createBackupVault({ gitDir });
  const raw = Buffer.from(await store.restore(saved.snapshotId, key)).toString("utf8");

  const target = profile(t);
  const restore = createLedgerBackup({ db: target.db, gitDir, readKey: () => key });
  for (const [label, details] of [
    ["повреждённый JSON", "{"],
    ["неверная сумма", JSON.stringify({ ...standalone, minor: "-350" })],
    ["другой расход", JSON.stringify({ ...standalone, id: "other-id" })],
    ["другой проект", JSON.stringify({ ...standalone, projectId: "other-project" })],
  ]) {
    const snapshot = JSON.parse(raw);
    const row = snapshot.tables.ledger_expenses.find((item: unknown[]) => item[1] === "standalone");
    assert.ok(row);
    row[2] = details;
    const invalid = randomUUID();
    await store.write(invalid, Buffer.from(JSON.stringify(snapshot)), key);
    await assert.rejects(restore.preview(owner, invalid), /целостност/u, label);
    await assert.rejects(restore.restore(owner, invalid), /целостност/u, label);
    assert.deepEqual(target.expenses.list("test"), []);
    assert.equal(target.billing.readFile(documentKey), null);
  }

  await restore.restore(owner, saved.snapshotId);
  assert.deepEqual(target.expenses.list("test", "expense"), [standalone]);

  source.db.prepare("UPDATE ledger_expenses SET details=? WHERE id=?").run("{", "standalone");
  const failed = await backup.save(owner);
  assert.equal(failed.state, "failed");
  assert.equal(failed.code, "snapshot");
});
