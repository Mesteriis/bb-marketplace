import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createLedgerBackup } from "../../src/adapters/bb/backup/index.ts";
import { createBackupVault } from "../../src/adapters/bb/backup-vault/index.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { sha256 } from "../../src/adapters/bb/mactower-snapshot.ts";
import { setup } from "../server/fixture.ts";

const owner = { role: "owner", id: "owner" } as const;

async function profile(t: TestContext, gitDir: string, key: Uint8Array) {
  const { bb, unlock, rpc } = await setup(t);
  const storage = bb.storage.database();
  const db: ImportDatabase = {
    exec: sql => storage.exec(sql),
    prepare: sql => storage.prepare<(string | number | null | Uint8Array)[], Record<string, unknown>>(sql),
  };
  return { db, token: await unlock(), rpc, backup: createLedgerBackup({ db, gitDir, readKey: () => key }) };
}

async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "ledger-server-backup-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const gitDir = join(directory, "backup.git");
  execFileSync("git", ["init", "-q", "--bare", gitDir]);
  const key = randomBytes(32);
  const source = await profile(t, gitDir, key);
  const target = await profile(t, gitDir, key);
  const invoice = { archive: "synthetic-archive", year: 2026, number: 5 };
  const pdf = Buffer.from("%PDF-1.7\nSynthetic receipt\n%%EOF\n");
  const record = Buffer.from(JSON.stringify({
    connectionID: "test", createdAt: 0, seller: {}, payer: {}, pdf: pdf.toString("base64"),
    draft: { number: "5", date: 0, month: "2026-10", currency: "EUR", amount: "100.00" },
  }));
  source.db.prepare(`INSERT INTO imported_invoices VALUES (?, ?, ?, '2026-10', 'EUR', '10000', ?, ?, ?, ?)`)
    .run(invoice.archive, invoice.year, invoice.number, record, sha256(record), pdf, sha256(pdf));
  const { rpc, token } = source;
  const account = "synthetic-bank";
  const csv = "id,date,amount,currency,description\nop,2026-10-12,59.50,EUR,Synthetic";
  const batch = await rpc("bank.previewImport", { token, account, csv }) as { token: string };
  await rpc("bank.applyImport", { token, account, csv, confirmation: batch.token });
  const payment = { operation: { account, id: "op" }, invoice, feeMinor: "50" };
  const proposal = await rpc("bank.propose", { token, ...payment }) as { token: string };
  const confirm = { ...payment, confirmation: proposal.token, reason: "partial_payment_with_fee" };
  const receipt = await rpc("bank.confirm", { token, ...confirm });

  for (const row of [
    { kind: "business", id: "business", name: "Учебное дело" },
    { kind: "client", id: "client", businessId: "business", name: "Учебный клиент" },
    { kind: "project", id: "test", clientId: "client", name: "Учебный проект" },
  ]) await rpc("registry.add", { token, ...row });
  const expense = { projectId: "test", expenseId: "expense" };
  await rpc("expense_save", { token, projectId: expense.projectId, id: expense.expenseId, supplier: "Учебный поставщик",
    category: "other", date: "2026-10-12", minor: "2499", currency: "EUR", basis: "Учебный чек" });
  const { id: receiptId } = await rpc("expense_original_upload", { token, ...expense, kind: "receipt", name: "test.pdf",
    source: { kind: "manual" }, content: pdf.toString("base64") }) as { id: string };
  // An earlier version's receipt confirmation, as it lies in the database.
  source.db.prepare("INSERT INTO ledger_confirmed_compensations VALUES (?, ?, ?, '2499', 'EUR', '2026-10-13T00:00:00.000Z')")
    .run(expense.projectId, expense.expenseId, receiptId);
  const compensation = { state: "due", clientId: "client" };
  return { source, target, gitDir, key, confirm, receipt, expense, compensation };
}

test("сервер повторяет confirm с исходной причиной и читает подтверждённую компенсацию после восстановления", async t => {
  const { source, target, confirm, receipt, expense, compensation } = await fixture(t);
  const saved = await source.backup.save(owner);
  assert.equal(saved.state, "saved");
  const preview = await target.backup.preview(owner, saved.snapshotId);
  assert.equal(preview.counts.ledger_bank_payments, 1);
  assert.equal(preview.counts.ledger_confirmed_compensations, 1);
  await target.backup.restore(owner, saved.snapshotId);
  assert.deepEqual(await target.rpc("bank.confirm", { token: target.token, ...confirm }), receipt);
  await assert.rejects(target.rpc("bank.confirm", { token: target.token, ...confirm, reason: null }), { code: "invalid" });
  const { rows } = await target.rpc("expenses.compensationLedger", { token: target.token, year: 2026 }) as
    { rows: { expense: { id: string }; compensation: unknown }[] };
  assert.deepEqual(rows.find(row => row.expense.id === expense.expenseId)?.compensation, compensation);
});

test("битая квитанция, несовпадение строки и неправильная причина блокируют предпросмотр и восстановление", async t => {
  const { source, target, gitDir, key, receipt } = await fixture(t);
  const saved = await source.backup.save(owner);
  assert.equal(saved.state, "saved");
  const vault = createBackupVault({ gitDir });
  const raw = Buffer.from(await vault.restore(saved.snapshotId, key)).toString("utf8");
  for (const [label, invalid] of [
    ["битый JSON", "{"],
    ["неполная квитанция", "{}"],
    ["другой платёж", JSON.stringify({ ...(receipt as object), payment: { netMinor: "5951", feeMinor: "50" } })],
    ["другая причина", JSON.stringify({ ...(receipt as object), reason: "bank_fee" })],
  ]) {
    const snapshot = JSON.parse(raw);
    snapshot.tables.ledger_bank_payments[0][8] = invalid;
    const id = randomUUID();
    await vault.write(id, Buffer.from(JSON.stringify(snapshot)), key);
    await assert.rejects(target.backup.preview(owner, id), /целостност/u, label);
    await assert.rejects(target.backup.restore(owner, id), /целостност/u, label);
    assert.deepEqual(target.db.prepare("SELECT id FROM ledger_bank_operations").all(), []);
    assert.deepEqual(target.db.prepare("SELECT id FROM ledger_bank_payments").all(), []);
  }
});

test("проверяются JSON журнала импорта, журнала реестра, времени и отдельных подтверждений курса", async t => {
  const { source, target, gitDir, key } = await fixture(t);
  const saved = await source.backup.save(owner);
  assert.equal(saved.state, "saved");
  const vault = createBackupVault({ gitDir });
  const raw = Buffer.from(await vault.restore(saved.snapshotId, key)).toString("utf8");
  const at = "2026-10-12T10:00:00Z";
  const invalidRecords = [
    ["mactower_import_runs", ["a".repeat(64), at, "{}"]],
    ["ledger_registry_journal", [999, "owner", at, "business", "test", "add", null, "{}"]],
    ["ledger_time_entries", ["test", "draft", null, null, null, "{}"]],
    ["ledger_billing_confirmations", [randomUUID(), "test", "2026-10", "{}"]],
  ] as const;
  for (const [table, row] of invalidRecords) {
    const snapshot = JSON.parse(raw);
    snapshot.tables[table].push(row);
    const id = randomUUID();
    await vault.write(id, Buffer.from(JSON.stringify(snapshot)), key);
    await assert.rejects(target.backup.preview(owner, id), /целостност/u, table);
    await assert.rejects(target.backup.restore(owner, id), /целостност/u, table);
    assert.deepEqual(target.db.prepare("SELECT id FROM ledger_bank_operations").all(), []);
  }
});

test("квитанция старого формата без причины сохраняет штатный повтор confirm", async t => {
  const { source, target, confirm, receipt } = await fixture(t);
  source.db.exec("UPDATE ledger_bank_payments SET receipt=json_remove(receipt, '$.reason')");
  const saved = await source.backup.save(owner);
  assert.equal(saved.state, "saved");
  assert.equal((await target.backup.preview(owner, saved.snapshotId)).counts.ledger_bank_payments, 1);
  await target.backup.restore(owner, saved.snapshotId);
  assert.deepEqual(await target.rpc("bank.confirm", { token: target.token, ...confirm }), receipt);
});

test("накопительный остаток соответствует порядку подтверждений и отвергает неполную историю", async t => {
  const { source, target, gitDir, key, confirm, receipt } = await fixture(t);
  const { rpc, token } = source;
  const { account } = confirm.operation;
  const csv = "id,date,amount,currency,description\na-earlier,2026-10-01,40.00,EUR,Synthetic second confirmation";
  const batch = await rpc("bank.previewImport", { token, account, csv }) as { token: string };
  await rpc("bank.applyImport", { token, account, csv, confirmation: batch.token });
  const payment = { operation: { account, id: "a-earlier" }, invoice: confirm.invoice, feeMinor: "0" };
  const proposal = await rpc("bank.propose", { token, ...payment }) as { token: string };
  const secondConfirm = { ...payment, confirmation: proposal.token, reason: null };
  const secondReceipt = await rpc("bank.confirm", { token, ...secondConfirm });
  source.db.exec("UPDATE ledger_bank_payments SET receipt=json_remove(receipt, '$.reason') WHERE id='op'");

  const saved = await source.backup.save(owner);
  assert.equal(saved.state, "saved");
  const vault = createBackupVault({ gitDir });
  const raw = Buffer.from(await vault.restore(saved.snapshotId, key)).toString("utf8");
  for (const [label, changePayments] of [
    ["пропуск первой оплаты", (rows: unknown[]) => rows.slice(1)],
    ["обратный порядок подтверждений", (rows: unknown[]) => rows.slice().reverse()],
  ] as const) {
    const snapshot = JSON.parse(raw);
    assert.deepEqual(snapshot.tables.ledger_bank_payments.map((row: unknown[]) => row[1]), ["op", "a-earlier"]);
    snapshot.tables.ledger_bank_payments = changePayments(snapshot.tables.ledger_bank_payments);
    const invalid = randomUUID();
    await vault.write(invalid, Buffer.from(JSON.stringify(snapshot)), key);
    await assert.rejects(target.backup.preview(owner, invalid), /целостност/u, label);
    await assert.rejects(target.backup.restore(owner, invalid), /целостност/u, label);
    assert.deepEqual(target.db.prepare("SELECT id FROM ledger_bank_operations").all(), []);
    assert.deepEqual(target.db.prepare("SELECT id FROM ledger_bank_payments").all(), []);
    assert.deepEqual(target.db.prepare("SELECT number FROM imported_invoices").all(), []);
  }

  assert.equal((await target.backup.preview(owner, saved.snapshotId)).counts.ledger_bank_payments, 2);
  await target.backup.restore(owner, saved.snapshotId);
  assert.deepEqual(await target.rpc("bank.confirm", { token: target.token, ...confirm }), receipt);
  assert.deepEqual(await target.rpc("bank.confirm", { token: target.token, ...secondConfirm }), secondReceipt);
  assert.deepEqual(await target.rpc("bank.balance", { token: target.token, ...confirm.invoice }), {
    currency: "EUR", totalMinor: "10000", paidMinor: "10000", netMinor: "9950", feeMinor: "50", remainingMinor: "0",
  });
});
