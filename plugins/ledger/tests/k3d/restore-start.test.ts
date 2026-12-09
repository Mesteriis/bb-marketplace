// K3d-R (spec §7.3): a restore into the running profile does what the start does from the data, before it answers. Copies
// of three layouts — written by 3e82031c (before a16f58ec: no closed years' inputs, no filed periods), by 97eb0045 and by
// this build, each with 130 of II 2026 and 303 of III 2026 in the AEAT archive and 2025 closed by the owner (synthetic):
// after the restore every read answers as after the restore and a restart, and the restart writes no row. A repeated
// restore is refused and writes nothing; a copy already carrying the start's rows gets no second ones; a failed step fails
// the restore, and the next start finishes it as it does today.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { afterRestore, capture, decode, restore } from "../../src/adapters/bb/backup/snapshot.ts";
import { restoreWithReceipt } from "../../src/adapters/bb/backup-host/target.ts";
import type { ImportDatabase } from "../../src/adapters/bb/import.ts";
import { defaultSettings } from "../../src/core/irpf/settings.ts";
import plugin from "../../server.ts";
import { setup } from "../server/fixture.ts";

type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[] }; exec(sql: string): void };
const tables = (db: Db) => Object.fromEntries(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()
  .map(row => String(row.name)).map(name => [name, JSON.stringify(db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all())]));
const count = (db: Db, table: string) => db.prepare(`SELECT count(*) AS n FROM "${table}"`).all()[0]!.n;
const fixture = (name: string) => decode(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
type Call = (method: string, input?: object) => Promise<unknown>;

const readMethods: readonly [string, object][] = [
  ["periods.view", {}], ["periods.check", {}], ["irpf.rules", {}], ["irpf.settings", { year: 2025 }], ["irpf.settings", { year: 2026 }],
  ["irpf.annual", { year: 2025 }], ["irpf.annual", { year: 2026 }], ["irpf.deductions", { year: 2025 }], ["irpf.deductions", { year: 2026 }],
  ...[1, 2, 3, 4].map(quarter => ["spainTax.quarter", { year: 2026, quarter }] as [string, object]), ["spainTax.reconcile", { year: 2026 }],
  ["cashflow.view", {}], ["settlements.balances", {}], ["settlements.check", {}], ["budget.card", {}], ["forecast.card", {}],
];
async function reads(call: Call) {
  const answers: [string, string][] = [];
  for (const [method, input] of readMethods) {
    const answer = await call(method, input).then(value => value, (error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
    answers.push([`${method} ${JSON.stringify(input)}`, JSON.stringify(answer)]);
  }
  return answers;
}

/** A copy of this build's layout with the same story as the fixtures. */
async function currentCopy(t: TestContext) {
  const host = await setup(t);
  const token = await host.unlock();
  const call: Call = (method, input = {}) => host.rpc(method, { token, ...input });
  await call("registry.add", { kind: "business", id: "biz", name: "Синтетический предприниматель", taxId: "X1234567L", address: "Calle Sintética 1, 46001 València" });
  for (const [code, model] of [["2T", "130"], ["3T", "303"]] as const) {
    await call("taxArchive.add", { kind: "period", id: `p${code}`, taxpayerId: "biz", year: 2026, code });
    await call("taxArchive.add", { kind: "document", id: `f${code}`, periodId: `p${code}`, name: `${model}-${code}.pdf`, contentType: "application/pdf",
      contentBase64: "YWJj", issuedOn: null });
    await call("taxArchive.add", { kind: "declaration", id: `d${code}`, periodId: `p${code}`, model, formVersion: "2026", documentId: `f${code}`, filingYear: 2026,
      filingDueOn: null, directDebitDueOn: null, deadlineSource: null });
  }
  await call("irpf.saveSettings", { ...defaultSettings(2025), closed: true });
  return decode(capture(host.bb.storage.database() as unknown as ImportDatabase, "2026-10-25T10:00:00.000Z", 1e9));
}

async function restored(t: TestContext, copy: ReturnType<typeof decode>) {
  const host = await setup(t);
  const db = host.bb.storage.database() as unknown as Db & ImportDatabase;
  await restore(db, copy);
  const token = await host.unlock();
  return { host, db, call: ((method, input = {}) => host.rpc(method, { token, ...input })) as Call };
}
async function restart(host: Awaited<ReturnType<typeof setup>>, t: TestContext) {
  const started = await host.harness.lifecycle.reload(next => plugin(next));
  t.after(() => started.harness.lifecycle.dispose());
  const response = await started.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" });
  const { token } = await response.json() as { token: string };
  const call: Call = (method, input = {}) => started.harness.behavior.callRpc(method, { token, ...input });
  // The start's own steps are asynchronous: «Периоды» wait for them.
  await call("periods.view");
  return { db: started.bb.storage.database() as unknown as Db, call };
}

for (const [name, copyOf] of [
  ["3e82031c (до a16f58ec)", () => fixture("snapshot-3e82031c-k3dr.json")],
  ["97eb0045", () => fixture("snapshot-97eb0045-k3dr.json")],
  ["текущая раскладка", null],
] as const) {
  test(`K3d-R, копия ${name}: после восстановления ответы чтения — как после восстановления и перезапуска; перезапуск не пишет ни строки`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-26T10:00:00Z") });
    const copy = copyOf ? copyOf() : await currentCopy(t);
    const { host, db, call } = await restored(t, copy);
    const answers = await reads(call);
    const before = tables(db);
    // The start's rows are there at once: the closed year's inputs, the filed 130, the provisional 303.
    assert.deepEqual([count(db, "ledger_irpf_closed_years"), count(db, "ledger_filed_periods")], [1, 2]);
    const again = await restart(host, t);
    assert.deepEqual(await reads(again.call), answers);
    const after = tables(again.db);
    assert.deepEqual(Object.keys(after), Object.keys(before));
    for (const table of Object.keys(before)) assert.equal(after[table], before[table], `таблица ${table} изменилась при перезапуске`);
  });
}

test("K3d-R: копия текущей раскладки уже несёт строки старта — вторых не получает; повторное восстановление отказано и не пишет", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-26T10:00:00Z") });
  const copy = await currentCopy(t);
  const carried = ["ledger_irpf_closed_years", "ledger_filed_periods", "ledger_period_journal"].map(table => copy.tables[table]?.length ?? 0);
  const { db } = await restored(t, copy);
  assert.deepEqual(["ledger_irpf_closed_years", "ledger_filed_periods", "ledger_period_journal"].map(table => count(db, table)), carried);
  const before = tables(db);
  // The refusal is the promise's rejection, never a throw: a caller's `.catch` sees it.
  const refused = await restore(db, copy).then(() => "restored", (error: Error) => error.message);
  assert.equal(refused, "Для восстановления нужен пустой профиль Ledger.");
  assert.deepEqual(tables(db), before);
});

test("K3d-R: шаг старта упал — восстановление отказывает владельцу, данные копии на месте, следующий старт доделывает шаги", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-26T10:00:00Z") });
  const host = await setup(t);
  const db = host.bb.storage.database() as unknown as Db & ImportDatabase;
  // The filed quarters cannot be written: the step `freezeFiled("migration")` fails after the copy is in (a fault set once the
  // copy's layout is checked; the plugin's own steps run after it).
  afterRestore(db, () => db.exec("CREATE TRIGGER k3dr_fault BEFORE INSERT ON ledger_filed_periods BEGIN SELECT RAISE(ABORT, 'k3dr fault'); END"));
  // The owner reads which step is left and that the next start finishes it; the raw text goes to the log.
  await assert.rejects(restore(db, fixture("snapshot-3e82031c-k3dr.json")),
    { message: "Копия восстановлена, но шаг «строки поданных 130» не выполнен — его доделает следующий запуск Ledger." });
  // The copy is in; the closed year's inputs (the step before) are written, the filed periods and the closing snapshots are not.
  assert.deepEqual([count(db, "ledger_tax_archive"), count(db, "ledger_irpf_closed_years"), count(db, "ledger_filed_periods")], [6, 1, 0]);
  db.exec("DROP TRIGGER k3dr_fault");
  const again = await restart(host, t);
  assert.deepEqual([count(again.db, "ledger_irpf_closed_years"), count(again.db, "ledger_filed_periods")], [1, 2]);
});

test("K3d-R, путь владельца: восстановление с экрана копий в отдельный профиль — после его старта ответы те же, что после восстановления в работающий профиль", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-26T10:00:00Z") });
  const copy = fixture("snapshot-3e82031c-k3dr.json");
  // The screen's way (`backup.restore` → `restoreWithReceipt`): the copy is written through the host's wrapper — the running
  // plugin's steps are not asked; the separate profile gets them from its own start.
  const separate = await setup(t);
  const profile = separate.bb.storage.database() as unknown as Db & ImportDatabase;
  const target = { id: "11111111-1111-4111-8111-111111111111", label: "Отдельный профиль Ledger", db: profile, occupied: false };
  // As the route does (`backup-host/index.ts`, `backup.restore`): a failure after the receipt is taken for a parallel restore.
  // Today the receipt is inserted at every COMMIT of the restore: its second transaction (the first labels) fails on the
  // receipt's key and rolls back, the journal's move after it does not run, the route answers success.
  const failure = await restoreWithReceipt(target, "snapshot-k3dr", copy).then(() => null, (error: Error) => error.message);
  assert.equal(failure, "UNIQUE constraint failed: ledger_backup_restore_receipt.singleton");
  assert.deepEqual([count(profile, "ledger_tax_archive"), count(profile, "ledger_irpf_closed_years"), count(profile, "ledger_filed_periods"),
    count(profile, "ledger_period_journal")], [6, 0, 0, 0]);
  const started = await restart(separate, t);
  // The running profile's way (K3d-R): the steps before the restore answers.
  const running = await restored(t, copy);
  assert.deepEqual(await reads(started.call), await reads(running.call));
});
