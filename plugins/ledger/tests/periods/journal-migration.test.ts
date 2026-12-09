// K3b: the move of today's freezes into the period journal. A copy made by main 5d1ee926 (captured with that version's own
// code from tests/periods/freeze-story.ts: F1, F5, F6, F7, F10, F11; no journal) restores with the new build, and the move
// after the restore writes one entry a freeze — reason `migration`, dated by the freeze's own record, nothing recounted. A
// second restore, a second start and reads after it add nothing. The owner's own actions write their entries themselves.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { capture, decode, preview, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { followJournal, periodJournalTable } from "../../src/adapters/bb/periods/journal.ts";
import { registryTransaction } from "../../src/adapters/bb/registry/migration.ts";
import plugin from "../../server.ts";
import { setup } from "../server/fixture.ts";
import { freezeStory } from "./freeze-story.ts";

const at5d1ee926 = readFileSync(new URL("./fixtures/snapshot-5d1ee926.json", import.meta.url));
type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[]; get(...args: unknown[]): Record<string, unknown> | undefined } };
const journal = (db: Db) => db.prepare(`SELECT body FROM ${periodJournalTable} ORDER BY sequence`).all().map(row => JSON.parse(String(row.body)));
const tables = (db: Db) => Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
  .map(row => String(row.name)).map(name => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all())]));
const moved = [
  ["billing:deal:2026-11:1", "month", "2026-11", "closed", "2026-12-05T00:00:00.000Z"],
  ["closed_year:2025", "year", "2025", "closed_year", "2027-01-20T00:00:00.000Z"],
  ["filed:130:2026:4", "quarter", "2026-Q4", "filed", "2027-01-20T00:00:00.000Z"],
  ["filed:303:2026:4", "quarter", "2026-Q4", "filed", "2027-01-20T00:00:00.000Z"],
  ["archive:decl130", "quarter", "2026-Q4", "filed", "2027-01-20T00:00:00.000Z"],
  ["archive:decl303", "quarter", "2026-Q4", "filed", "2027-01-20T00:00:00.000Z"],
  ["archive:decl100", "year", "2025", "filed", "2027-01-20T00:00:00.000Z"],
];

test("копия 5d1ee926: после восстановления перенос пишет по записи на заморозку (migration, дата своей записи); повторный перенос ничего не добавляет", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-01T10:00:00Z") });
  const host = await setup(t);
  const token = await host.unlock();
  const call = (method: string, input: object = {}) => host.rpc(method, { token, ...input }) as Promise<any>;
  const db = host.bb.storage.database() as any;
  const copy = decode(at5d1ee926);
  assert.equal(preview(db, copy)[periodJournalTable] ?? 0, 0);
  await restore(db, copy);
  const entries = journal(db);
  // Seven freezes of the story plus the monitor's write-off: eight entries, all `migration` by «ledger».
  assert.equal(entries.length, 8);
  assert.deepEqual(entries.filter(entry => !entry.key.startsWith("write_off:")).map(entry => [entry.key, entry.level, entry.period, entry.action, entry.at]).sort(),
    [...moved].sort());
  const writeOff = entries.find(entry => entry.key.startsWith("write_off:"));
  assert.deepEqual([writeOff.level, writeOff.period, writeOff.action, writeOff.label, writeOff.at],
    ["year", "2026", "closed", "Списание средства «Монитор (синтетика)» зафиксировано: по таблице", "2027-01-20T00:00:00.000Z"]);
  assert.ok(entries.every(entry => entry.reason === "migration" && entry.actor === "ledger"));
  assert.deepEqual(await call("periods.check"), { ok: true, findings: [] });
  // The next start's move (the same follow) finds nothing to add.
  assert.equal(registryTransaction(db, () => followJournal(db, { actor: "ledger", at: "2027-02-02T10:00:00.000Z", reason: "migration" })), 0);
  assert.equal(journal(db).length, 8);
});

test("перенос при старте: профиль 5d1ee926 без журнала — старт пишет 8 записей migration; второй старт и чтения после него не пишут ни строки", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-02-01T10:00:00Z") });
  const settle = () => new Promise(resolve => setTimeout(resolve, 300));
  const host = await setup(t);
  // The profile as 5d1ee926 left it: the copy's tables, no journal (the restore's own move undone).
  const db = host.bb.storage.database() as any;
  await restore(db, decode(at5d1ee926));
  db.prepare(`DELETE FROM ${periodJournalTable}`).run();
  const started = await host.harness.lifecycle.reload(next => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  await settle();
  const moved = started.bb.storage.database() as any;
  assert.deepEqual(journal(moved).map(entry => [entry.reason, entry.actor]), Array.from({ length: 8 }, () => ["migration", "ledger"]));
  const before = tables(moved);
  const again = await started.harness.lifecycle.reload(next => plugin(next));
  t.after(() => again.harness.lifecycle.dispose());
  await settle();
  const response = await again.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" });
  const { token } = await response.json() as { token: string };
  for (const [method, input] of [["periods.view", {}], ["periods.check", {}], ["irpf.deductions", { year: 2026 }], ["spainTax.quarter", { year: 2026, quarter: 4 }]] as const) {
    await again.harness.behavior.callRpc(method, { token, ...input });
  }
  const after = tables(again.bb.storage.database() as any);
  assert.deepEqual(Object.keys(after), Object.keys(before));
  for (const name of Object.keys(before)) assert.equal(after[name], before[name], `таблица ${name} изменилась`);
});

test("действия владельца пишут журнал сами, в своей транзакции: закрытие месяца, архив, подача 303 — сверка чиста, перенос ничего не добавляет", async t => {
  const stand = await freezeStory(t);
  const db = stand.bb.storage.database() as any;
  const entries = journal(db);
  // In the order of the actions: November closed by the owner; the 130 of IV in the archive (its write-off frozen there); its
  // rows fixed after the archive's transaction; the 303 of IV in the archive (a provisional list), then the owner's filing
  // replacing it; the model 100 of 2025 (the year closed with it).
  assert.deepEqual(entries.map(entry => [entry.key.startsWith("write_off:") ? "write_off" : entry.key, entry.action, entry.reason, entry.actor]), [
    ["billing:deal:2026-11:1", "closed", null, "ledger-owner"],
    ["archive:decl130", "filed", null, "ledger-owner"],
    ["write_off", "closed", null, "ledger-owner"],
    ["filed:130:2026:4", "filed", null, "ledger"],
    ["archive:decl303", "filed", null, "ledger-owner"],
    ["filed:303:2026:4~provisional", "filed", null, "ledger"],
    ["filed:303:2026:4", "filed", null, "ledger-owner"],
    ["filed:303:2026:4~provisional", "superseded", null, "ledger-owner"],
    ["closed_year:2025", "closed_year", null, "ledger-owner"],
    ["archive:decl100", "filed", null, "ledger-owner"],
  ]);
  assert.deepEqual(await stand.call("periods.check"), { ok: true, findings: [] });
});
