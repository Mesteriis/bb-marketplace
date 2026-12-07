// K2a: books.reconcile on a copy of a Ledger database, for the owner. The copy is copied once more into the fake host's
// temporary storage — the given file is never written; the plugin starts there as on an install (its start-up
// migrations run on that temporary copy), posts the books and reconciles them with 303, 349 and the IRPF of each year.
//
//   node --disable-warning=ExperimentalWarning --experimental-strip-types tests/books/reconcile-copy.ts <copy.db> [ledger-config.json] > result.json
//
// The result names documents and counterparties of the copy: keep it where the copy is.
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { setup } from "../server/fixture.ts";

const [source, config] = process.argv.slice(2);
if (!source || !existsSync(source)) {
  console.error("Укажите путь к копии базы Ledger (файл SQLite).");
  process.exit(2);
}
const cleanup: (() => unknown)[] = [];
const t = { after: (fn: () => unknown) => cleanup.push(fn), mock: { timers: { enable() {} } } } as never;
try {
  const { rpc, unlock } = await setup(t, undefined, config, bb => {
    const db = bb.storage.database() as unknown as { name: string; close(): void };
    const target = db.name;
    db.close();
    for (const suffix of ["-wal", "-shm"]) rmSync(target + suffix, { force: true });
    copyFileSync(source, target);
  });
  const token = await unlock();
  const call = (method: string) => rpc(method, { token }) as Promise<any>;
  const posted = await call("books.post");
  const result = await call("books.reconcile");
  const summary: Record<string, number> = {};
  for (const row of result.differences) {
    const key = `${row.area} · ${row.explained === null ? "без объяснения" : row.explained}`;
    summary[key] = (summary[key] ?? 0) + 1;
  }
  // K2b: the transition — the IRPF of the books against the calculation's former selection by year (empty: old = new).
  console.log(JSON.stringify({ posted: posted.added, ok: result.ok, check: result.check, summary, differences: result.differences,
    accrual: result.accrual, transition: result.transition }, null, 2));
} finally {
  for (const fn of cleanup.reverse()) await fn();
}
