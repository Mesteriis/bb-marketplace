import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { createImporter } from "../../src/adapters/bb/import.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";

const header = "id,date,amount,currency,description";
const first = 'bank-1,2026-10-12,59.50,EUR,"Invoice, ""5""\nOctober"';
const second = "bank-2,2026-10-13,40.00,EUR,Invoice 5";
const invoice = { archive: "test-archive", year: 2026, number: 5 };
const operation = { account: "test-account", id: "bank-1" };

function setup(t: TestContext) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  createImporter(db, ".");
  db.prepare("INSERT INTO imported_invoices VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(invoice.archive, invoice.year, invoice.number, "2026-10", "EUR", "10000",
      new Uint8Array(), "record", new Uint8Array(), "pdf");
  return { db, service: createReconciliation(db) };
}

test("предпросмотр CSV не пишет, повтор и пересечение выписок сохраняют одну операцию на ID счёта", t => {
  const { db, service } = setup(t);
  const csv = "\ufeff" + [header, first, first].join("\r\n") + "\r\n";
  const preview = service.previewImport(operation.account, csv);
  assert.deepEqual(preview.counts, { insert: 1, same: 1, conflict: 0 });
  assert.equal(service.unmatched(operation.account).length, 0);
  service.applyImport(operation.account, csv, preview.token);
  service.applyImport(operation.account, csv, preview.token);
  const reopened = createReconciliation(db);
  assert.deepEqual(reopened.previewImport(operation.account, [header, second, first].join("\n")).counts,
    { insert: 1, same: 1, conflict: 0 });
  assert.deepEqual(reopened.unmatched(operation.account), [{
    ...operation, date: "2026-10-12", minor: "5950", currency: "EUR", description: 'Invoice, "5"\nOctober',
  }]);
  assert.equal(reopened.previewImport("another-account", csv).counts.insert, 1);
});

test("конфликт ID блокирует всю партию, устаревший предпросмотр не записывает данные", t => {
  const { service } = setup(t);
  const csv = [header, first].join("\n");
  const original = service.previewImport(operation.account, csv);
  assert.throws(() => service.applyImport(operation.account, [header, second].join("\n"), original.token), /устарел/);
  const conflict = [header, first, first.replace("59.50", "59.51"), second].join("\n");
  const preview = service.previewImport(operation.account, conflict);
  assert.deepEqual(preview.counts, { insert: 2, same: 0, conflict: 1 });
  assert.throws(() => service.applyImport(operation.account, conflict, preview.token), /конфликт/);
  assert.equal(service.unmatched(operation.account).length, 0);
  service.applyImport(operation.account, csv, original.token);
  assert.equal(service.previewImport(operation.account, conflict).counts.conflict, 1);
});

test("ручное подтверждение учитывает чистую сумму, комиссию и частичную оплату один раз", t => {
  const { service } = setup(t);
  const csv = [header, first, second].join("\n");
  service.applyImport(operation.account, csv, service.previewImport(operation.account, csv).token);
  const proposal = service.propose(operation, invoice, "50");
  assert.deepEqual(proposal.balance, { currency: "EUR", totalMinor: "10000", paidMinor: "6000",
    netMinor: "5950", feeMinor: "50", remainingMinor: "4000" });
  assert.equal(service.balance(invoice).remainingMinor, "10000");
  assert.equal(service.unmatched(operation.account).length, 2);
  assert.throws(() => service.confirm(operation, invoice, "0", proposal.token), /устарел/);
  const stale = service.propose({ ...operation, id: "bank-2" }, invoice, "0");
  assert.deepEqual(service.confirm(operation, invoice, "50", proposal.token, "partial_payment_with_fee"), { ...proposal, reason: "partial_payment_with_fee" });
  assert.deepEqual(service.confirm(operation, invoice, "50", proposal.token, "partial_payment_with_fee"), { ...proposal, reason: "partial_payment_with_fee" });
  assert.throws(() => service.confirm(operation, invoice, "51", proposal.token), /сверен/);
  assert.throws(() => service.confirm({ ...operation, id: "bank-2" }, invoice, "0", stale.token), /устарел/);
  const current = service.propose({ ...operation, id: "bank-2" }, invoice, "0");
  service.confirm({ ...operation, id: "bank-2" }, invoice, "0", current.token);
  assert.deepEqual(service.balance(invoice), { currency: "EUR", totalMinor: "10000", paidMinor: "10000",
    netMinor: "9950", feeMinor: "50", remainingMinor: "0" });
  assert.deepEqual(service.unmatched(operation.account), []);
});

test("некорректный CSV, нули, дебет, другая валюта и переплата обрабатываются явно", t => {
  const { service } = setup(t);
  for (const row of ["", "x,2026-02-30,1.00,EUR,x", "x,2026-10-12,0,EUR,x",
    "x,2026-10-12,1.001,EUR,x", 'x,2026-10-12,1,EUR,"unclosed', "x,2026-10-12,1,EUR,x,extra"]) {
    assert.throws(() => service.previewImport(operation.account, [header, row].join("\n")), /CSV/);
  }
  const csv = [header, "debit,2026-10-12,-1.00,EUR,x", "usd,2026-10-12,1.00,USD,x",
    "large,2026-10-12,90071992547409.93,EUR,x"].join("\n");
  service.applyImport(operation.account, csv, service.previewImport(operation.account, csv).token);
  assert.equal(service.unmatched(operation.account).find(row => row.id === "large")?.minor, "9007199254740993");
  assert.throws(() => service.propose({ ...operation, id: "debit" }, invoice, "0"), /поступление/);
  assert.throws(() => service.propose({ ...operation, id: "usd" }, invoice, "0"), /валют/);
  assert.throws(() => service.propose({ ...operation, id: "large" }, invoice, "0"), /остаток/);
  assert.throws(() => service.propose({ ...operation, id: "large" }, invoice, "-1"), /комисси/);
});

test("ошибка SQLite на второй операции откатывает первую и позволяет повторить импорт", t => {
  const { db, service } = setup(t);
  const csv = [header, first, second].join("\n");
  const { token } = service.previewImport(operation.account, csv);
  db.exec(`
    CREATE TRIGGER reject_second BEFORE INSERT ON ledger_bank_operations
    WHEN NEW.id = 'bank-2'
    BEGIN SELECT RAISE(ABORT, 'test write failure'); END;
  `);
  assert.throws(() => service.applyImport(operation.account, csv, token), /test write failure/);
  assert.deepEqual(service.unmatched(operation.account), []);
  db.exec("DROP TRIGGER reject_second");
  assert.deepEqual(service.applyImport(operation.account, csv, token).counts, { insert: 2, same: 0, conflict: 0 });
});

test("предложение сверки пересчитывается после изменения счёта", t => {
  const { db, service } = setup(t);
  const csv = [header, first].join("\n");
  service.applyImport(operation.account, csv, service.previewImport(operation.account, csv).token);
  const { token } = service.propose(operation, invoice, "0");
  db.prepare("UPDATE imported_invoices SET minor=? WHERE archive=? AND year=? AND number=?")
    .run("11000", invoice.archive, invoice.year, invoice.number);
  assert.throws(() => service.confirm(operation, invoice, "0", token), /устарел/);
  assert.equal(service.balance(invoice).remainingMinor, "11000");
  assert.equal(service.unmatched(operation.account).length, 1);
});
