// Review 3 of the second queue, finding 4 (probe t16): a broken row of the move log does not stop a copy — the snapshot is
// taken without it and the run says so; restoring that copy works (it holds only sound rows).
import assert from "node:assert/strict";
import { test } from "node:test";
import { capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { setup } from "../server/fixture.ts";

test("испорченная строка журнала переносов: снимок снят без неё, отчёт называет её; копия восстанавливается", async t => {
  const { bb } = await setup(t);
  const source = bb.storage.database();
  const insert = source.prepare("INSERT INTO ledger_expense_moves (from_key, to_key, at) VALUES (?, ?, ?)");
  insert.run("pr\u0000inv-9", "_general\u0000inv-9", "2026-10-25T10:01:00.000Z");
  insert.run("pr\u0000inv-8", "nonul", "2026-10-25T10:02:00.000Z");
  insert.run("pr\u0000inv-7", "pr\u0000inv-7", "2026-10-25T10:03:00.000Z");
  const ledger = (storage: typeof source) => ({ exec: (sql: string) => storage.exec(sql), prepare: (sql: string) => storage.prepare(sql) }) as never;
  const notes: string[] = [];
  const snapshot = decode(capture(ledger(source), "2026-12-03T10:00:00.000Z", 64 * 1024 * 1024, note => notes.push(note)));
  assert.deepEqual(snapshot.tables.ledger_expense_moves.map(row => [row[1], row[2]]), [["pr\u0000inv-9", "_general\u0000inv-9"]]);
  assert.deepEqual(notes, ["Журнал переносов расходов: испорченных строк 2 — в копию не вошли, сверьте журнал."]);
  const target = (await setup(t)).bb.storage.database();
  restore(ledger(target), snapshot);
  assert.equal((target.prepare("SELECT count(*) AS n FROM ledger_expense_moves").get() as { n: number }).n, 1);
});

test("запуск копии: состояние «сохранена» с заметкой о пропущенной строке журнала", async t => {
  const { execFileSync } = await import("node:child_process");
  const { randomBytes } = await import("node:crypto");
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createLedgerBackup } = await import("../../src/adapters/bb/backup/index.ts");
  const { bb } = await setup(t);
  const storage = bb.storage.database();
  storage.prepare("INSERT INTO ledger_expense_moves (from_key, to_key, at) VALUES (?, ?, ?)").run("pr\u0000inv-8", "nonul", "2026-10-25T10:02:00.000Z");
  const directory = mkdtempSync(join(tmpdir(), "ledger-moves-backup-"));
  const gitDir = join(directory, "backup.git");
  execFileSync("git", ["init", "-q", "--bare", gitDir]);
  const key = randomBytes(32);
  const backup = createLedgerBackup({ db: { exec: (sql: string) => storage.exec(sql), prepare: (sql: string) => storage.prepare(sql) } as never, gitDir, readKey: () => key });
  t.after(() => { backup.close(); key.fill(0); rmSync(directory, { recursive: true, force: true }); });
  const saved = await backup.save({ id: "owner", role: "owner" } as never);
  assert.equal(saved.state, "saved");
  assert.deepEqual((saved as { notes?: string[] }).notes, ["Журнал переносов расходов: испорченных строк 1 — в копию не вошли, сверьте журнал."]);
});
