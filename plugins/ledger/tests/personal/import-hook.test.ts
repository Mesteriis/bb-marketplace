import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createImporter } from "../../src/adapters/bb/import.ts";
import { createReconciliation } from "../../src/adapters/bb/reconciliation/service.ts";

test("сбой разметки после импорта: операции сохранены, импорт успешен, предупреждение в журнале", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  createImporter(db, ".");
  const warnings: string[] = [];
  const service = createReconciliation(db, undefined, {
    stored() { throw new Error("правило сломано"); },
    warn: message => warnings.push(message),
  });
  const csv = "id,date,amount,currency,description\nh1,2026-11-01,-1.00,EUR,Синтетика\n";
  const preview = service.previewImport("acct", csv);
  assert.deepEqual(service.applyImport("acct", csv, preview.token).counts, { insert: 1, same: 0, conflict: 0 });
  assert.deepEqual(db.prepare("SELECT id FROM ledger_bank_operations").all().map(row => row.id), ["h1"]);
  assert.deepEqual(warnings, ["Операции импортированы, но не размечены правилами: правило сломано"]);
});
