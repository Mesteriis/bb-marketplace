// The restore from the backups screen (`backup.restore` → `restoreWithReceipt`) into a separate profile: its receipt is
// inserted once, with the copy it names; the restore's later transactions (the first labels, the journal's move) run; a
// failure after its own receipt reaches the owner. A parallel restore of the same copy (the receipt there, written by the
// other one) is a success as today; of another copy — refused, nothing written. Copies of any format (none carries a
// receipt) restore. Synthetic data.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { restoredSnapshot, restoreWithReceipt } from "../../src/adapters/bb/backup-host/target.ts";
import { decode } from "../../src/adapters/bb/backup/snapshot.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { setup } from "../server/fixture.ts";

type Db = ImportDatabase & { exec(sql: string): void };
const profileId = "11111111-1111-4111-8111-111111111111";
const copy = (path: string) => decode(readFileSync(new URL(path, import.meta.url)));
const withOperations = () => copy("../settlements/fixtures/snapshot-3e82031c.json");
const withDeclarations = () => copy("../k3d/fixtures/snapshot-3e82031c-k3dr.json");
const count = (db: Db, table: string) => Number(db.prepare(`SELECT count(*) AS n FROM "${table}"`).get()!.n);
const tables = (db: Db) => Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
  .map(row => String(row.name)).map(name => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all())]));
async function profile(t: TestContext) {
  const db = (await setup(t)).bb.storage.database() as unknown as Db;
  return { db, target: { id: profileId, label: "Отдельный профиль Ledger", db, occupied: false } };
}

test("экран копий: копия восстановлена целиком — первые метки операций на месте, журнал периода перенесён без старта профиля", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-05T10:00:00Z") });
  const labelled = await profile(t);
  await restoreWithReceipt(labelled.target, "snapshot-a", withOperations());
  assert.deepEqual([count(labelled.db, "ledger_bank_operations"), count(labelled.db, "ledger_personal_labels")], [4, 4]);
  const journalled = await profile(t);
  await restoreWithReceipt(journalled.target, "snapshot-b", withDeclarations());
  assert.deepEqual([count(journalled.db, "ledger_period_journal"), restoredSnapshot(journalled.db, profileId)], [2, "snapshot-b"]);
});

test("экран копий: повтор той же копии — успех без записи; другая копия в занятый профиль — отказ, ничего не записано", async t => {
  const { db, target } = await profile(t);
  await restoreWithReceipt(target, "snapshot-a", withOperations());
  const before = tables(db);
  await restoreWithReceipt(target, "snapshot-a", withOperations());
  assert.deepEqual(tables(db), before);
  await assert.rejects(restoreWithReceipt(target, "snapshot-b", withDeclarations()), { message: "Для восстановления нужен пустой профиль Ledger." });
  assert.deepEqual(tables(db), before);
});

test("экран копий: упала транзакция после своей квитанции — владелец видит ошибку, а не успех", async t => {
  const { db } = await profile(t);
  // A fault armed by the first COMMIT (the copy's data and the receipt are in): the journal's move fails.
  let armed = false;
  const faulty: Db = { prepare: sql => db.prepare(sql), exec(sql) {
    db.exec(sql);
    if (sql === "COMMIT" && !armed) {
      armed = true;
      db.exec("CREATE TRIGGER receipt_fault BEFORE INSERT ON ledger_period_journal BEGIN SELECT RAISE(ABORT, 'synthetic fault'); END");
    }
  } };
  await assert.rejects(restoreWithReceipt({ id: profileId, label: "Отдельный профиль Ledger", db: faulty, occupied: false }, "snapshot-b", withDeclarations()),
    { message: "synthetic fault" });
  assert.deepEqual([restoredSnapshot(db, profileId), count(db, "ledger_tax_archive"), count(db, "ledger_period_journal")], ["snapshot-b", 6, 0]);
});
