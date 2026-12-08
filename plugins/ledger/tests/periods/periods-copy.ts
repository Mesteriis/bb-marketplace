// K3a: periods.view and periods.check on a copy of a Ledger database, for the owner. The copy is copied once more into
// the fake host's temporary storage — the given file is never written; the plugin starts there as on an install (its
// start-up migrations run on that temporary copy) and reads the periods. Nothing closes, nothing is posted.
//
//   node --disable-warning=ExperimentalWarning --experimental-strip-types tests/periods/periods-copy.ts <copy.db> [ledger-config.json] > result.json
//
// `summary` counts years, quarters and months by state and what changed after a freeze (with the first lines);
// `check` is periods.check; `view` is the whole periods.view. The result names documents of the copy: keep it where
// the copy is.
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { setup } from "../server/fixture.ts";
import { summarizePeriods } from "./copy-summary.ts";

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
  const view = await call("periods.view");
  const check = await call("periods.check");
  console.log(JSON.stringify({ summary: summarizePeriods(view), check, view }, null, 2));
} finally {
  for (const fn of cleanup.reverse()) await fn();
}
