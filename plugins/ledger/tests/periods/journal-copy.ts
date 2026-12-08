// K3b: the move of the freezes into the period journal, tried on a copy of a Ledger database, for the coordinator. The copy
// is copied once more into the fake host's temporary storage — the given file is never written. The plugin starts there as
// on an install (the move is a named write of the start), then starts again; the result says what the move wrote, that the
// second start wrote nothing, and the guard's findings. Nothing closes, nothing is posted.
//
//   node --disable-warning=ExperimentalWarning --experimental-strip-types tests/periods/journal-copy.ts <copy.db> [ledger-config.json] > journal.json
//
// `moved` counts the entries by level and action; `secondStart` — entries the second start added (0 expected); `check` —
// periods.check (journal findings included); `summary` — periods.view by state. The result names the copy's periods and
// contracts: keep it where the copy is.
import { copyFileSync, existsSync, rmSync } from "node:fs";
import plugin from "../../server.ts";
import { setup } from "../server/fixture.ts";
import { summarizePeriods } from "./copy-summary.ts";

const [source, config] = process.argv.slice(2);
if (!source || !existsSync(source)) {
  console.error("Укажите путь к копии базы Ledger (файл SQLite).");
  process.exit(2);
}
const cleanup: (() => unknown)[] = [];
const t = { after: (fn: () => unknown) => cleanup.push(fn), mock: { timers: { enable() {} } } } as never;
const settle = () => new Promise(resolve => setTimeout(resolve, 2_000));
type Db = { prepare(sql: string): { all(...args: unknown[]): Record<string, unknown>[] } };
const entries = (db: Db) => db.prepare("SELECT body FROM ledger_period_journal ORDER BY sequence").all().map(row => JSON.parse(String(row.body)) as Record<string, string>);
try {
  const { harness, bb } = await setup(t, undefined, config, host => {
    const db = host.storage.database() as unknown as { name: string; close(): void };
    const target = db.name;
    db.close();
    for (const suffix of ["-wal", "-shm"]) rmSync(target + suffix, { force: true });
    copyFileSync(source, target);
  });
  await settle();
  const moved = entries(bb.storage.database() as unknown as Db);
  const again = await harness.lifecycle.reload(next => plugin(next));
  cleanup.push(() => again.harness.lifecycle.dispose());
  await settle();
  const after = entries(again.bb.storage.database() as unknown as Db);
  const response = await again.harness.behavior.fetchHttp("POST", "/owner/unlock", {
    headers: { authorization: `Bearer ${"A".repeat(43)}`, "content-type": "application/json" }, body: "{}" });
  const { token } = await response.json() as { token: string };
  const call = (method: string) => again.harness.behavior.callRpc(method, { token }) as Promise<any>;
  const count: Record<string, number> = {};
  for (const entry of moved) count[`${entry.level} ${entry.action} ${entry.reason ?? "action"}`] = (count[`${entry.level} ${entry.action} ${entry.reason ?? "action"}`] ?? 0) + 1;
  console.log(JSON.stringify({ moved: count, entries: moved.length, secondStart: after.length - moved.length, check: await call("periods.check"),
    summary: summarizePeriods(await call("periods.view")) }, null, 2));
} finally {
  for (const fn of cleanup.reverse()) await fn();
}
