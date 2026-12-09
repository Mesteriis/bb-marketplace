// K3d-6a (review of K3d-2, 1): what a declaration holds is counted before the archive's transaction and written only while
// the data it read stands. A substituted source changes the data exactly between the count and the write (a purchase moves
// into the quarter at the archive's freshness check): the list is counted again and holds the purchase — never the stale
// count. The start's and the restore's moves write by the same check (`writeCounted`). Synthetic data.
import assert from "node:assert/strict";
import { test } from "node:test";
import { writeCounted } from "../../src/adapters/bb/periods/counted-write.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { settlementStand } from "../settlements/fixture.ts";

test("K3d-6a: данные изменились между расчётом и записью — список 303 посчитан заново, устаревший не записан", async t => {
  const s = await settlementStand(t, [], "2026-10-25T10:00:00Z");
  await s.call("expenses.create", { clientId: null, expense: { projectId: "_general", id: "late", supplier: "SYNTHTOOLS SL", category: "other", date: "2026-10-20",
    minor: "24200", currency: "EUR", basis: "Licencia (sintética)", vat: { baseMinor: "20000", rate: "21", vatMinor: "4200" } } });
  await s.call("spainTax.classifyInvoice", { projectId: "_general", expenseId: "late", regime: "es_vat", supplierName: "Synthtools SL", country: "ES", vatNumber: null, reference: "ST-1" });
  await s.call("taxArchive.add", { kind: "period", id: "p3T", taxpayerId: "biz", year: 2026, code: "3T" });
  await s.call("taxArchive.add", { kind: "document", id: "f3T", periodId: "p3T", name: "303-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  // The substituted source: at the archive's freshness check (after the count, before the transaction) the purchase moves
  // into III — once.
  const storage = s.bb.storage.database() as unknown as { prepare(sql: string): unknown; exec(sql: string): void };
  const prepare = storage.prepare.bind(storage);
  let armed = true;
  storage.prepare = (sql: string) => {
    if (armed && sql.includes("total_changes()") && /archiveCountStands/u.test(new Error().stack ?? "")) {
      armed = false;
      storage.exec("UPDATE ledger_expenses SET details = json_set(details, '$.date', '2026-09-20') WHERE id = 'late'");
    }
    return prepare(sql);
  };
  t.after(() => { storage.prepare = prepare; });
  await s.call("taxArchive.add", { kind: "declaration", id: "d3T", periodId: "p3T", model: "303", formVersion: "2026", documentId: "f3T", filingYear: 2026,
    filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  assert.equal(armed, false);
  const list = JSON.parse(String((s.bb.storage.database() as unknown as ImportDatabase).prepare("SELECT body FROM ledger_filed_periods WHERE id='303:2026:3'").get()!.body));
  assert.deepEqual(list.documents.filter((key: string) => key.startsWith("purchase:")), ["purchase:late"]);
});

test("K3d-6a: запись хода старта и восстановления — только пока прочитанные данные те же; иначе пересчёт, после трёх попыток отказ", async t => {
  const s = await settlementStand(t, [], "2026-10-25T10:00:00Z");
  const db = s.bb.storage.database() as unknown as ImportDatabase & { exec(sql: string): void };
  db.exec("CREATE TABLE k3d_probe (n INTEGER) STRICT");
  let counts = 0;
  const changing = async () => { counts++; if (counts === 1) db.exec("INSERT INTO k3d_probe VALUES (1)"); return counts; };
  assert.deepEqual(await writeCounted(db, changing, counted => counted), 2);
  const always = async () => { db.exec("INSERT INTO k3d_probe VALUES (2)"); return 0; };
  await assert.rejects(writeCounted(db, always, () => "written"), { message: "Данные менялись во время записи: повторите действие." });
});

test("K3d-6a, проверка 3: данные меняются при каждой проверке — расчёт не больше трёх раз, затем отказ; декларации нет", async t => {
  const s = await settlementStand(t, [], "2026-10-25T10:00:00Z");
  await s.call("taxArchive.add", { kind: "period", id: "p3T", taxpayerId: "biz", year: 2026, code: "3T" });
  await s.call("taxArchive.add", { kind: "document", id: "f3T", periodId: "p3T", name: "303-3T.pdf", contentType: "application/pdf", contentBase64: "YWJj", issuedOn: null });
  const storage = s.bb.storage.database() as unknown as { prepare(sql: string): unknown; exec(sql: string): void };
  storage.exec("CREATE TABLE k3d_probe (n INTEGER) STRICT");
  const prepare = storage.prepare.bind(storage);
  let checks = 0;
  storage.prepare = (sql: string) => {
    if (sql.includes("total_changes()") && /archiveCountStands/u.test(new Error().stack ?? "")) {
      checks++;
      storage.exec("INSERT INTO k3d_probe VALUES (1)");
    }
    return prepare(sql);
  };
  t.after(() => { storage.prepare = prepare; });
  await assert.rejects(s.call("taxArchive.add", { kind: "declaration", id: "d3T", periodId: "p3T", model: "303", formVersion: "2026", documentId: "f3T",
    filingYear: 2026, filingDueOn: null, directDebitDueOn: null, deadlineSource: null }),
    { message: "Декларация не сохранена в архив: данные менялись во время её загрузки, ничего не записано. Загрузите её снова." });
  assert.equal(checks, 3);
});
